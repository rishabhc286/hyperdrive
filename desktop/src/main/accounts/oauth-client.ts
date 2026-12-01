import type { ProviderOAuthConfig } from './oauth-config';

/**
 * Batch 14 (ADR 0010): the provider calls of the connect flow, made from the main process only.
 * Token exchange and refresh (PKCE, no client secret), the account identity, and Dropbox's token
 * revocation. Responses are parsed strictly; tokens, codes and provider bodies are never logged,
 * never put into errors, and never returned to the renderer.
 */

/** Minimal fetch shape (Node's global fetch in the app; a fake in tests). */
export type FetchLike = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body?: string; signal?: AbortSignal; redirect: 'error' }
) => Promise<{ status: number; text(): Promise<string> }>;

export type OAuthErrorCode =
  | 'invalid_grant'
  | 'client_secret_required'
  | 'token_exchange_failed'
  | 'scope_not_granted'
  | 'identity_invalid'
  | 'unsupported_account'
  | 'rate_limited'
  | 'provider_unavailable';

/** A provider call failed; `code` is fixed and safe to show or log (never provider text). */
export class OAuthError extends Error {
  constructor(readonly code: OAuthErrorCode) {
    super(code);
    this.name = 'OAuthError';
  }
}

export interface TokenSet {
  readonly accessToken: string;
  /** Epoch milliseconds. */
  readonly expiresAt: number;
  /** Only on the first exchange (and when a provider rotates it). */
  readonly refreshToken: string | null;
  readonly scopes: readonly string[];
  readonly idToken: string | null;
}

export interface ProviderIdentity {
  /** Stable provider id: Google OIDC `sub`, Dropbox `account_id`. Never the email. */
  readonly providerAccountId: string;
  readonly displayName: string | null;
  /** Only when the provider reports it verified. */
  readonly email: string | null;
  readonly rootType: 'USER' | 'TEAM' | null;
  readonly rootNamespaceId: string | null;
}

const TOKEN = /^[\x21-\x7e]{16,4096}$/;
const MAX_BODY = 64 * 1024;
const DROPBOX_ACCOUNT = /^dbid:[A-Za-z0-9_-]{1,200}$/;
const NAMESPACE = /^[0-9]{1,64}$/;
const GOOGLE_SUB = /^[A-Za-z0-9_-]{1,255}$/;
const GOOGLE_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
export const DROPBOX_API = 'https://api.dropboxapi.com/2';

/** Google's installed-app secret goes only into the token request body (never a URL, log or error). */
function withSecret(config: ProviderOAuthConfig, form: Record<string, string>): Record<string, string> {
  return config.clientSecret ? { ...form, client_secret: config.clientSecret } : form;
}

export class OAuthClient {
  constructor(
    private readonly fetch: FetchLike,
    private readonly now: () => number = Date.now
  ) {}

  /** authorization_code grant with the PKCE verifier (plus Google's installed-app secret, if configured). */
  exchangeCode(config: ProviderOAuthConfig, code: string, verifier: string, redirectUri: string, signal?: AbortSignal): Promise<TokenSet> {
    return this.token(
      config,
      withSecret(config, { grant_type: 'authorization_code', code, client_id: config.clientId, redirect_uri: redirectUri, code_verifier: verifier }),
      true,
      signal
    );
  }

  /** refresh_token grant (same client authentication). `invalid_grant` = the grant is gone: reconnect. */
  refresh(config: ProviderOAuthConfig, refreshToken: string, signal?: AbortSignal): Promise<TokenSet> {
    return this.token(
      config,
      withSecret(config, { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: config.clientId }),
      false,
      signal
    );
  }

  /** Who the tokens belong to. Google: the ID token from the token endpoint; Dropbox: users/get_current_account. */
  async identify(config: ProviderOAuthConfig, tokens: TokenSet, nonce: string, signal?: AbortSignal): Promise<ProviderIdentity> {
    return config.provider === 'GOOGLE_DRIVE' ? this.googleIdentity(config, tokens, nonce) : this.dropboxIdentity(tokens, signal);
  }

  /**
   * Dropbox `auth/token/revoke`: disables this token, its refresh token and that refresh token's
   * other access tokens (source D3). One attempt, body discarded.
   */
  async revokeDropbox(accessToken: string, signal?: AbortSignal): Promise<'confirmed' | 'failed' | 'unknown'> {
    try {
      const response = await this.fetch(`${DROPBOX_API}/auth/token/revoke`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}` },
        redirect: 'error',
        ...(signal ? { signal } : {})
      });
      await response.text().catch(() => '');
      if (response.status >= 200 && response.status < 300) return 'confirmed';
      return response.status === 429 || response.status >= 500 ? 'unknown' : 'failed';
    } catch {
      return 'unknown';
    }
  }

  private async token(
    config: ProviderOAuthConfig,
    form: Record<string, string>,
    initial: boolean,
    signal?: AbortSignal
  ): Promise<TokenSet> {
    let status: number;
    let body: Record<string, unknown>;
    try {
      const response = await this.fetch(config.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams(form).toString(),
        redirect: 'error',
        ...(signal ? { signal } : {})
      });
      status = response.status;
      body = parseObject(await response.text());
    } catch {
      throw new OAuthError('provider_unavailable');
    }
    if (status !== 200) throw new OAuthError(tokenError(status, body));
    const accessToken = body['access_token'];
    const expiresIn = body['expires_in'];
    const refreshToken = body['refresh_token'];
    const scope = body['scope'];
    const idToken = body['id_token'];
    if (
      typeof accessToken !== 'string' ||
      !TOKEN.test(accessToken) ||
      typeof expiresIn !== 'number' ||
      !Number.isSafeInteger(expiresIn) ||
      expiresIn < 60 ||
      expiresIn > 7 * 24 * 3600 ||
      (refreshToken !== undefined && (typeof refreshToken !== 'string' || !TOKEN.test(refreshToken))) ||
      (scope !== undefined && typeof scope !== 'string') ||
      (idToken !== undefined && (typeof idToken !== 'string' || idToken.length > 8192))
    ) {
      throw new OAuthError('token_exchange_failed');
    }
    if (initial && typeof refreshToken !== 'string') {
      // Without a refresh token the connection would die within hours: treat as failed.
      throw new OAuthError('token_exchange_failed');
    }
    return {
      accessToken,
      expiresAt: this.now() + expiresIn * 1000,
      refreshToken: typeof refreshToken === 'string' ? refreshToken : null,
      scopes: typeof scope === 'string' ? scope.split(' ').filter((s) => s.length > 0) : [],
      idToken: typeof idToken === 'string' ? idToken : null
    };
  }

  /**
   * Validates the ID token's claims (issuer, audience, expiry, nonce). It came directly from Google's
   * token endpoint over TLS, which OpenID Connect Core §3.1.3.7 allows in place of checking the
   * signature; it is used only to identify the account, never as an authorization.
   */
  private googleIdentity(config: ProviderOAuthConfig, tokens: TokenSet, nonce: string): ProviderIdentity {
    const claims = decodeJwtPayload(tokens.idToken);
    const aud = claims?.['aud'];
    const sub = claims?.['sub'];
    const exp = claims?.['exp'];
    if (
      !claims ||
      typeof claims['iss'] !== 'string' ||
      !GOOGLE_ISSUERS.has(claims['iss']) ||
      !(aud === config.clientId || (Array.isArray(aud) && aud.includes(config.clientId))) ||
      typeof exp !== 'number' ||
      exp * 1000 <= this.now() ||
      claims['nonce'] !== nonce ||
      typeof sub !== 'string' ||
      !GOOGLE_SUB.test(sub)
    ) {
      throw new OAuthError('identity_invalid');
    }
    const email = claims['email_verified'] === true && typeof claims['email'] === 'string' ? claims['email'] : null;
    return {
      providerAccountId: sub,
      displayName: bounded(claims['name'], 200),
      email: bounded(email, 320),
      rootType: null,
      rootNamespaceId: null
    };
  }

  private async dropboxIdentity(tokens: TokenSet, signal?: AbortSignal): Promise<ProviderIdentity> {
    let status: number;
    let body: Record<string, unknown>;
    try {
      const response = await this.fetch(`${DROPBOX_API}/users/get_current_account`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokens.accessToken}` },
        redirect: 'error',
        ...(signal ? { signal } : {})
      });
      status = response.status;
      body = parseObject(await response.text());
    } catch {
      throw new OAuthError('provider_unavailable');
    }
    if (status === 429) throw new OAuthError('rate_limited');
    if (status >= 500) throw new OAuthError('provider_unavailable');
    if (status !== 200) throw new OAuthError('identity_invalid');
    const accountId = body['account_id'];
    const root = (typeof body['root_info'] === 'object' && body['root_info'] !== null ? body['root_info'] : {}) as Record<string, unknown>;
    const tag = root['.tag'];
    const namespace = root['root_namespace_id'];
    if (typeof accountId !== 'string' || !DROPBOX_ACCOUNT.test(accountId)) throw new OAuthError('identity_invalid');
    if (body['disabled'] === true) throw new OAuthError('unsupported_account');
    if (!(tag === 'user' || tag === 'team') || typeof namespace !== 'string' || !NAMESPACE.test(namespace)) {
      throw new OAuthError('unsupported_account');
    }
    const name = (typeof body['name'] === 'object' && body['name'] !== null ? body['name'] : {}) as Record<string, unknown>;
    return {
      providerAccountId: accountId,
      displayName: bounded(name['display_name'], 200),
      email: body['email_verified'] === true ? bounded(body['email'], 320) : null,
      rootType: tag === 'team' ? 'TEAM' : 'USER',
      rootNamespaceId: namespace
    };
  }
}

/** Token endpoint error → fixed code. Google's "client_secret is missing" is reported distinctly. */
function tokenError(status: number, body: Record<string, unknown>): OAuthErrorCode {
  const error = body['error'];
  const description = typeof body['error_description'] === 'string' ? body['error_description'] : '';
  if (error === 'invalid_grant') return 'invalid_grant';
  if ((error === 'invalid_request' || error === 'invalid_client') && /client_secret/i.test(description)) {
    return 'client_secret_required';
  }
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'provider_unavailable';
  return 'token_exchange_failed';
}

function parseObject(text: string): Record<string, unknown> {
  if (text.length > MAX_BODY) return {};
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function decodeJwtPayload(jwt: string | null): Record<string, unknown> | null {
  if (!jwt) return null;
  const parts = jwt.split('.');
  if (parts.length !== 3 || !/^[A-Za-z0-9_-]+$/.test(parts[1] ?? '')) return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(parts[1] ?? '', 'base64url').toString('utf8'));
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function bounded(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, max) : null;
}
