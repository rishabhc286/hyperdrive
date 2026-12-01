import type {
  ConnectedAccount,
  ConnectionStarted,
  ConnectionState,
  ConnectionStatus,
  ProviderAvailability,
  RevokeResult,
  StorageProvider,
  StorageResult
} from '../../shared/storage';
import { STORAGE_PROVIDERS } from '../../shared/storage';
import { challengeFor, createCodeVerifier, createState } from './pkce';
import type { AccountStore, StoredAccount } from './account-store';
import type { OAuthConfig, ProviderOAuthConfig } from './oauth-config';
import { OAuthError, type OAuthClient, type TokenSet } from './oauth-client';
import {
  OAuthAbortedError,
  OAuthPortInUseError,
  OAuthTimeoutError,
  type OAuthListener,
  type OAuthListenerOptions
} from './oauth-loopback';

/** What the agent needs to read one account (handed over the authenticated loopback channel only). */
export interface ReadCredential {
  readonly accountId: string;
  readonly provider: StorageProvider;
  readonly accessToken: string;
  readonly accessTokenExpiresAt: string;
  readonly rootNamespaceId: string | null;
}

/** One account as the virtual drive's direct mount needs it (no names, no tokens). */
export interface MountAccount {
  readonly id: string;
  readonly provider: StorageProvider;
  readonly rootType: 'USER' | 'TEAM' | null;
  readonly status: 'CONNECTED' | 'NEEDS_RECONNECT';
}

export type AccountErrorCode =
  | 'not-found'
  | 'needs-reconnect'
  | 'content-permission-missing'
  | 'provider-unavailable'
  | 'rate-limited';

/** A credential couldn't be provided; `code` is fixed (never provider text or a token). */
export class AccountError extends Error {
  constructor(readonly code: AccountErrorCode) {
    super(code);
    this.name = 'AccountError';
  }
}

export interface AccountManagerDeps {
  readonly config: OAuthConfig;
  readonly store: AccountStore;
  readonly client: OAuthClient;
  readonly startListener: (options: OAuthListenerOptions) => Promise<OAuthListener>;
  /** Opens the provider's consent page in the system browser (only URLs built here). */
  readonly openExternal: (url: string) => Promise<void>;
  readonly randomUUID: () => string;
  readonly now?: () => number;
  /** How long the browser sign-in may take (default 5 minutes). */
  readonly connectTimeoutMs?: number;
  /** Accounts were added, reconnected, removed or changed status. */
  readonly onAccountsChanged?: () => void;
}

interface Attempt {
  readonly transactionId: string;
  readonly provider: StorageProvider;
  readonly expiresAt: string;
  readonly abort: AbortController;
  status: ConnectionState;
  browserOpened: boolean;
  accountId: string | null;
  reconnected: boolean | null;
  errorCode: string | null;
}

interface AccessToken {
  readonly token: string;
  readonly expiresAt: number;
}

/** Refresh when less than this is left (ADR 0010 §3). */
export const REFRESH_MARGIN_MS = 5 * 60_000;
const MAX_ATTEMPTS = 20;

/**
 * Batch 14 (model C, ADR 0010): connected cloud accounts on this PC, with no server.
 *
 * - Connect: system browser → provider consent with PKCE S256, a random `state` (and Google nonce)
 *   per attempt → one-shot 127.0.0.1 listener → code exchanged here, in the main process. The
 *   verifier, state and code exist only in this attempt's closure and are dropped when it ends.
 * - Tokens: the refresh token is stored DPAPI-wrapped (AccountStore); access tokens live in memory
 *   only and are refreshed single-flight when less than 5 minutes are left or the agent reports a
 *   rejection. A refused refresh (`invalid_grant`: revoked, or Google's 7-day Testing expiry) marks
 *   the account "needs reconnect" and deletes the dead refresh token.
 * - Disconnect is local only. "Revoke access and disconnect" (Dropbox) also asks Dropbox to revoke.
 */
export class AccountManager {
  private readonly accounts = new Map<string, StoredAccount>();
  private readonly tokens = new Map<string, AccessToken>();
  private readonly refreshing = new Map<string, Promise<AccessToken>>();
  private readonly epochs = new Map<string, number>();
  private readonly attempts = new Map<string, Attempt>();
  private readonly now: () => number;

  constructor(private readonly deps: AccountManagerDeps) {
    this.now = deps.now ?? Date.now;
  }

  async init(): Promise<void> {
    for (const account of await this.deps.store.loadAll()) this.accounts.set(account.id, account);
  }

  listAccounts(): StorageResult<readonly ConnectedAccount[]> {
    const items = [...this.accounts.values()]
      .sort((a, b) => a.connectedAt.localeCompare(b.connectedAt))
      .map((a): ConnectedAccount => ({
        id: a.id,
        provider: a.provider,
        displayName: a.displayName,
        email: a.email,
        status: a.status,
        rootType: a.rootType,
        connectedAt: a.connectedAt,
        lastSuccessAt: null,
        lastErrorCode: a.lastErrorCode,
        contentReadGranted: this.hasContentScope(a)
      }));
    return { ok: true, value: items };
  }

  listProviders(): StorageResult<readonly ProviderAvailability[]> {
    return {
      ok: true,
      value: STORAGE_PROVIDERS.map((provider) => ({ provider, available: this.deps.config[provider] !== null && this.deps.store.available }))
    };
  }

  mountAccounts(): MountAccount[] {
    return [...this.accounts.values()].map((a) => ({ id: a.id, provider: a.provider, rootType: a.rootType, status: a.status }));
  }

  has(accountId: string): boolean {
    return this.accounts.has(accountId);
  }

  // --- connect ---------------------------------------------------------------------------------

  async beginConnection(provider: StorageProvider): Promise<StorageResult<ConnectionStarted>> {
    const config = this.deps.config[provider];
    if (!config || !this.deps.store.available) return { ok: false, error: 'not-configured' };
    // One attempt at a time per provider: a new one cancels the previous (its listener closes).
    for (const attempt of this.attempts.values()) {
      if (attempt.provider === provider && attempt.status === 'PENDING') this.finish(attempt, 'CANCELLED', null);
    }
    const timeoutMs = this.deps.connectTimeoutMs ?? 5 * 60_000;
    const attempt: Attempt = {
      transactionId: this.deps.randomUUID(),
      provider,
      expiresAt: new Date(this.now() + timeoutMs).toISOString(),
      abort: new AbortController(),
      status: 'PENDING',
      browserOpened: false,
      accountId: null,
      reconnected: null,
      errorCode: null
    };
    this.remember(attempt);
    void this.run(attempt, config, timeoutMs);
    return { ok: true, value: { transactionId: attempt.transactionId, expiresAt: attempt.expiresAt } };
  }

  getConnectionStatus(transactionId: string): StorageResult<ConnectionStatus> {
    const attempt = this.attempts.get(transactionId);
    return attempt ? { ok: true, value: view(attempt) } : { ok: false, error: 'not-found' };
  }

  cancelConnection(transactionId: string): StorageResult<ConnectionStatus> {
    const attempt = this.attempts.get(transactionId);
    if (!attempt) return { ok: false, error: 'not-found' };
    if (attempt.status === 'PENDING') this.finish(attempt, 'CANCELLED', null);
    return { ok: true, value: view(attempt) };
  }

  private async run(attempt: Attempt, config: ProviderOAuthConfig, timeoutMs: number): Promise<void> {
    // Secrets of this attempt: memory only, never stored, logged or returned.
    const verifier = createCodeVerifier();
    const state = createState();
    const nonce = createState();
    let listener: OAuthListener | null = null;
    try {
      try {
        listener = await this.deps.startListener({
          expectedState: state,
          host: config.redirect.host,
          ports: config.redirect.ports,
          timeoutMs,
          signal: attempt.abort.signal
        });
      } catch (error) {
        this.finish(attempt, 'FAILED', error instanceof OAuthPortInUseError ? 'port_in_use' : 'listener_failed');
        return;
      }
      try {
        await this.deps.openExternal(authorizeUrl(config, listener.redirectUri, state, challengeFor(verifier), nonce));
        attempt.browserOpened = true;
      } catch {
        this.finish(attempt, 'FAILED', 'browser_failed');
        return;
      }
      let callback;
      try {
        callback = await listener.result;
      } catch (error) {
        if (error instanceof OAuthTimeoutError) this.finish(attempt, 'EXPIRED', null);
        else if (!(error instanceof OAuthAbortedError)) this.finish(attempt, 'FAILED', 'listener_failed');
        return;
      }
      if (attempt.status !== 'PENDING') return;
      if (callback.type === 'error') {
        this.finish(attempt, 'FAILED', callback.error);
        return;
      }
      const tokens = await this.deps.client.exchangeCode(config, callback.code, verifier, listener.redirectUri, attempt.abort.signal);
      if (!grantsContent(config, tokens)) {
        this.finish(attempt, 'FAILED', config.provider === 'GOOGLE_DRIVE' ? 'drive_scope_not_granted' : 'scope_not_granted');
        return;
      }
      const identity = await this.deps.client.identify(config, tokens, nonce, attempt.abort.signal);
      if (attempt.status !== 'PENDING') return; // cancelled meanwhile: nothing is stored
      const existing = [...this.accounts.values()].find(
        (a) => a.provider === config.provider && a.providerAccountId === identity.providerAccountId
      );
      const account: StoredAccount = {
        id: existing?.id ?? this.deps.randomUUID(),
        provider: config.provider,
        providerAccountId: identity.providerAccountId,
        displayName: identity.displayName,
        email: identity.email,
        rootType: identity.rootType,
        rootNamespaceId: identity.rootNamespaceId,
        scopes: tokens.scopes.length > 0 ? tokens.scopes : config.scopes,
        connectedAt: existing?.connectedAt ?? new Date(this.now()).toISOString(),
        status: 'CONNECTED',
        lastErrorCode: null,
        sealedRefreshToken: this.deps.store.seal(tokens.refreshToken ?? '')
      };
      await this.deps.store.save(account);
      this.bump(account.id); // a refresh of the old grant still in flight is discarded
      this.accounts.set(account.id, account);
      this.tokens.set(account.id, { token: tokens.accessToken, expiresAt: tokens.expiresAt });
      attempt.accountId = account.id;
      attempt.reconnected = existing !== undefined;
      this.finish(attempt, 'COMPLETED', null);
      this.deps.onAccountsChanged?.();
    } catch (error) {
      this.finish(attempt, 'FAILED', error instanceof OAuthError ? error.code : 'connection_failed');
    } finally {
      listener?.close();
    }
  }

  private finish(attempt: Attempt, status: ConnectionState, errorCode: string | null): void {
    if (attempt.status !== 'PENDING') return;
    attempt.status = status;
    attempt.errorCode = errorCode;
    attempt.abort.abort(); // closes the listener and cancels a pending provider call
  }

  private remember(attempt: Attempt): void {
    this.attempts.set(attempt.transactionId, attempt);
    while (this.attempts.size > MAX_ATTEMPTS) {
      const oldest = this.attempts.keys().next().value;
      if (oldest === undefined) break;
      this.attempts.delete(oldest);
    }
  }

  // --- tokens ----------------------------------------------------------------------------------

  /**
   * A provider access token for the agent with at least 5 minutes left, refreshing when needed.
   * `forceRefresh`: the provider rejected the last one (never hand the same token back).
   */
  async credential(accountId: string, options: { forceRefresh?: boolean } = {}): Promise<ReadCredential> {
    const account = this.accounts.get(accountId);
    if (!account) throw new AccountError('not-found');
    if (account.status === 'NEEDS_RECONNECT') throw new AccountError('needs-reconnect');
    if (!this.hasContentScope(account)) throw new AccountError('content-permission-missing');
    const cached = this.tokens.get(accountId);
    let token: AccessToken;
    if (!options.forceRefresh && cached && cached.expiresAt - this.now() > REFRESH_MARGIN_MS) {
      token = cached;
    } else {
      if (options.forceRefresh && cached) this.tokens.delete(accountId);
      token = await this.refresh(account);
    }
    return {
      accountId,
      provider: account.provider,
      accessToken: token.token,
      accessTokenExpiresAt: new Date(token.expiresAt).toISOString(),
      rootNamespaceId: account.rootNamespaceId
    };
  }

  private refresh(account: StoredAccount): Promise<AccessToken> {
    const pending = this.refreshing.get(account.id);
    if (pending) return pending;
    const run = this.doRefresh(account).finally(() => {
      if (this.refreshing.get(account.id) === run) this.refreshing.delete(account.id);
    });
    this.refreshing.set(account.id, run);
    return run;
  }

  private async doRefresh(account: StoredAccount): Promise<AccessToken> {
    const config = this.deps.config[account.provider];
    const refreshToken = this.deps.store.open(account);
    if (!config || !refreshToken) {
      await this.needsReconnect(account, config ? 'refresh_token_unreadable' : 'provider_not_configured');
      throw new AccountError('needs-reconnect');
    }
    const epoch = this.epochOf(account.id);
    let tokens: TokenSet;
    try {
      tokens = await this.deps.client.refresh(config, refreshToken);
    } catch (error) {
      if (error instanceof OAuthError && error.code === 'invalid_grant') {
        // Revoked by the user, or (Google, Testing status) the 7-day refresh-token expiry.
        if (this.epochOf(account.id) === epoch) await this.needsReconnect(account, 'refresh_rejected');
        throw new AccountError('needs-reconnect');
      }
      throw new AccountError(error instanceof OAuthError && error.code === 'rate_limited' ? 'rate-limited' : 'provider-unavailable');
    }
    const current = this.accounts.get(account.id);
    if (this.epochOf(account.id) !== epoch || !current) throw new AccountError('not-found'); // disconnected meanwhile
    if (tokens.refreshToken && tokens.refreshToken !== refreshToken) {
      // A provider that rotates refresh tokens: keep the new one (still DPAPI-wrapped).
      const updated = { ...current, sealedRefreshToken: this.deps.store.seal(tokens.refreshToken) };
      await this.deps.store.save(updated);
      this.accounts.set(account.id, updated);
    }
    const token = { token: tokens.accessToken, expiresAt: tokens.expiresAt };
    this.tokens.set(account.id, token);
    return token;
  }

  private async needsReconnect(account: StoredAccount, code: string): Promise<void> {
    const current = this.accounts.get(account.id);
    if (!current) return;
    const updated: StoredAccount = { ...current, status: 'NEEDS_RECONNECT', lastErrorCode: code, sealedRefreshToken: null };
    this.tokens.delete(account.id);
    this.accounts.set(account.id, updated);
    await this.deps.store.save(updated).catch(() => undefined);
    this.deps.onAccountsChanged?.();
  }

  // --- disconnect / revoke ---------------------------------------------------------------------

  /** Local unlinking only: deletes the stored grant and in-memory tokens. Nothing is sent to the provider. */
  async disconnect(accountId: string): Promise<StorageResult<null>> {
    const account = this.accounts.get(accountId);
    if (!account) return { ok: false, error: 'not-found' };
    this.bump(accountId);
    this.accounts.delete(accountId);
    this.tokens.delete(accountId);
    this.refreshing.delete(accountId);
    try {
      await this.deps.store.remove(account);
    } catch {
      // The in-memory link is gone either way; a leftover file would be retried on the next disconnect.
    }
    this.deps.onAccountsChanged?.();
    return { ok: true, value: null };
  }

  /**
   * Batch 15, "Remove all accounts from this PC": every account is forgotten locally (stored refresh
   * tokens deleted, access tokens dropped, connection attempts cancelled). Nothing is sent to the
   * providers. Returns the ids that were removed and how many files couldn't be deleted.
   */
  async removeAll(): Promise<{ removedIds: string[]; failedFiles: number }> {
    for (const attempt of this.attempts.values()) {
      if (attempt.status === 'PENDING') this.finish(attempt, 'CANCELLED', null);
    }
    const removedIds = [...this.accounts.keys()];
    for (const id of removedIds) this.bump(id);
    this.accounts.clear();
    this.tokens.clear();
    this.refreshing.clear();
    const failedFiles = await this.deps.store.removeAll().catch(() => 1);
    this.deps.onAccountsChanged?.();
    return { removedIds, failedFiles };
  }

  /**
   * Dropbox only, explicitly confirmed: ask Dropbox to revoke this connection (its refresh token and
   * access tokens), then disconnect locally whatever Dropbox answered. Google: unsupported here
   * (manual revoke in the Google account, owner decision 2026-12-01).
   */
  async revokeAndDisconnect(accountId: string): Promise<StorageResult<RevokeResult>> {
    const account = this.accounts.get(accountId);
    if (!account) return { ok: false, error: 'not-found' };
    if (account.provider !== 'DROPBOX') return { ok: false, error: 'revocation-unsupported' };
    let revocation: RevokeResult['revocation'] = 'failed';
    let reason = 'no_usable_token';
    try {
      const credential = await this.credential(accountId);
      revocation = await this.deps.client.revokeDropbox(credential.accessToken);
      reason = revocation === 'confirmed' ? 'revoked' : revocation === 'failed' ? 'provider_refused' : 'no_clear_answer';
    } catch {
      // No usable token (already revoked or expired): nothing left to revoke from here.
    }
    const disconnected = await this.disconnect(accountId);
    return { ok: true, value: { revocation, reason, disconnected: disconnected.ok } };
  }

  // --- helpers ---------------------------------------------------------------------------------

  private hasContentScope(account: StoredAccount): boolean {
    const config = this.deps.config[account.provider];
    const scope = config?.contentScope ?? (account.provider === 'GOOGLE_DRIVE' ? 'https://www.googleapis.com/auth/drive.readonly' : 'files.content.read');
    return account.scopes.includes(scope);
  }

  private epochOf(accountId: string): number {
    return this.epochs.get(accountId) ?? 0;
  }

  private bump(accountId: string): void {
    this.epochs.set(accountId, this.epochOf(accountId) + 1);
  }
}

function view(a: Attempt): ConnectionStatus {
  return {
    transactionId: a.transactionId,
    provider: a.provider,
    status: a.status,
    browserOpened: a.browserOpened,
    expiresAt: a.expiresAt,
    accountId: a.accountId,
    reconnected: a.reconnected,
    errorCode: a.errorCode
  };
}

/** The provider's consent URL for this attempt (PKCE S256, state; Google also nonce + offline access). */
export function authorizeUrl(config: ProviderOAuthConfig, redirectUri: string, state: string, challenge: string, nonce: string): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: config.clientId,
    redirect_uri: redirectUri,
    scope: config.scopes.join(' '),
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256'
  });
  if (config.provider === 'GOOGLE_DRIVE') {
    params.set('access_type', 'offline');
    params.set('prompt', 'consent'); // always returns a refresh token, also on reconnect
    params.set('nonce', nonce);
  } else {
    params.set('token_access_type', 'offline');
  }
  return `${config.authorizeUrl}?${params.toString()}`;
}

/** Was the content-read scope granted? Dropbox may omit `scope`; then its app permissions apply. */
function grantsContent(config: ProviderOAuthConfig, tokens: TokenSet): boolean {
  if (tokens.scopes.length === 0) return config.provider === 'DROPBOX';
  return tokens.scopes.includes(config.contentScope);
}
