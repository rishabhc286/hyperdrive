// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountError, AccountManager, REFRESH_MARGIN_MS } from './account-manager';
import { AccountStore, type SafeStorageLike } from './account-store';
import { OAuthError, type OAuthClient, type ProviderIdentity, type TokenSet } from './oauth-client';
import { resolveOAuthConfig } from './oauth-config';
import { OAuthAbortedError, OAuthPortInUseError, OAuthTimeoutError, type OAuthCallback, type OAuthListenerOptions } from './oauth-loopback';
import { challengeFor } from './pkce';

const GOOGLE_ID = '123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com';
const config = resolveOAuthConfig({
  MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_ID: GOOGLE_ID,
  MAIN_VITE_HYPERDRIVE_DROPBOX_APP_KEY: 'abcd1234efgh567'
});
const CODE = 'provider-auth-code-SECRET-1';
const ACCESS = 'access-token-SECRET-0123456789';
const ACCESS2 = 'access-token-SECRET-refreshed-01';
const REFRESH = 'refresh-token-SECRET-0123456789';
const DROPBOX_ID: ProviderIdentity = { providerAccountId: 'dbid:abc', displayName: 'Box', email: null, rootType: 'USER', rootNamespaceId: '777' };
const GOOGLE_IDENTITY: ProviderIdentity = { providerAccountId: '1098', displayName: 'G', email: 'g@example.com', rootType: null, rootNamespaceId: null };

/** Reversible stand-in for DPAPI: the plaintext never appears in what is stored. */
const safeStorage: SafeStorageLike = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(`dpapi:${[...s].reverse().join('')}`),
  decryptString: (b) => {
    const text = b.toString();
    if (!text.startsWith('dpapi:')) throw new Error('bad');
    return [...text.slice(6)].reverse().join('');
  }
};

function memoryFs() {
  const files = new Map<string, string>();
  return {
    files,
    fs: {
      readFile: vi.fn(async (p: string) => {
        const v = files.get(p);
        if (v === undefined) throw new Error('ENOENT');
        return v;
      }),
      writeFile: vi.fn(async (p: string, data: string) => void files.set(p, data)),
      rename: vi.fn(async (a: string, b: string) => {
        files.set(b, files.get(a)!);
        files.delete(a);
      }),
      rm: vi.fn(async (p: string) => void files.delete(p)),
      mkdir: vi.fn(async () => undefined),
      readdir: vi.fn(async (dir: string) => [...files.keys()].filter((k) => dirname(k) === join(dir)).map((k) => basename(k)))
    }
  };
}

let now = 1_800_000_000_000;
let logged: string[] = [];

function setup(options: { listenError?: Error } = {}) {
  const mem = memoryFs();
  const store = new AccountStore(safeStorage, '/data/accounts', mem.fs as never, 'win32');
  let listenerOptions: OAuthListenerOptions | null = null;
  let settle: ((c: OAuthCallback) => void) | null = null;
  let fail: ((e: Error) => void) | null = null;
  const closed = vi.fn();
  const startListener = vi.fn(async (o: OAuthListenerOptions) => {
    if (options.listenError) throw options.listenError;
    listenerOptions = o;
    const result = new Promise<OAuthCallback>((res, rej) => {
      settle = res;
      fail = rej;
    });
    o.signal?.addEventListener('abort', () => fail?.(new OAuthAbortedError()));
    return { port: 53682, redirectUri: 'http://127.0.0.1:53682/callback', result, close: closed, isListening: () => true };
  });
  const tokenSet = (access: string, extra: Partial<TokenSet> = {}): TokenSet => ({
    accessToken: access,
    expiresAt: now + 4 * 3_600_000,
    refreshToken: REFRESH,
    scopes: [],
    idToken: null,
    ...extra
  });
  const client = {
    exchangeCode: vi.fn(async (c: { provider: string }, code: string, verifier: string) => {
      void code;
      void verifier;
      // Google reports the granted scopes; Dropbox may omit them.
      return tokenSet(ACCESS, { scopes: c.provider === 'GOOGLE_DRIVE' ? ['openid', 'https://www.googleapis.com/auth/drive.readonly'] : [] });
    }),
    refresh: vi.fn(async (_c: unknown, refreshToken: string) => {
      void refreshToken;
      return tokenSet(ACCESS2, { refreshToken: null });
    }),
    identify: vi.fn(async (c: { provider: string }, _tokens: unknown, nonce: string) => {
      void nonce;
      return c.provider === 'DROPBOX' ? DROPBOX_ID : GOOGLE_IDENTITY;
    }),
    revokeDropbox: vi.fn(async () => 'confirmed' as const)
  };
  const opened: string[] = [];
  let ids = 0;
  const onAccountsChanged = vi.fn();
  const manager = new AccountManager({
    config,
    store,
    client: client as unknown as OAuthClient,
    startListener,
    openExternal: async (url) => void opened.push(url),
    randomUUID: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    now: () => now,
    onAccountsChanged
  });
  return {
    manager,
    store,
    mem,
    client,
    opened,
    closed,
    startListener,
    onAccountsChanged,
    listener: () => listenerOptions!,
    callback: (c: OAuthCallback) => settle!(c),
    failListener: (e: Error) => fail!(e)
  };
}

function firstId(manager: AccountManager): string {
  const list = manager.listAccounts();
  if (!list.ok || !list.value[0]) throw new Error('no account');
  return list.value[0].id;
}

async function connect(t: ReturnType<typeof setup>, provider: 'DROPBOX' | 'GOOGLE_DRIVE') {
  const started = await t.manager.beginConnection(provider);
  if (!started.ok) throw new Error(started.error);
  await vi.waitFor(() => expect(t.opened.length).toBeGreaterThan(0));
  t.callback({ type: 'code', code: CODE });
  await vi.waitFor(() => expect(t.manager.getConnectionStatus(started.value.transactionId)).toMatchObject({ value: { status: 'COMPLETED' } }));
  return started.value.transactionId;
}

beforeEach(() => {
  now = 1_800_000_000_000;
  logged = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
  }
});

afterEach(() => {
  // Task 7 (Batch 14): nothing secret is ever printed, in any flow of this suite.
  const all = logged.join('\n');
  for (const secret of [CODE, ACCESS, ACCESS2, REFRESH, 'SECRET']) expect(all).not.toContain(secret);
  vi.restoreAllMocks();
});

describe('AccountManager: connect', () => {
  it('Dropbox: PKCE S256 + per-attempt state, loopback, code exchanged in main, refresh token stored DPAPI-wrapped', async () => {
    const t = setup();
    const tx = await connect(t, 'DROPBOX');
    const url = new URL(t.opened[0]!);
    expect(`${url.origin}${url.pathname}`).toBe('https://www.dropbox.com/oauth2/authorize');
    const p = url.searchParams;
    expect(p.get('response_type')).toBe('code');
    expect(p.get('client_id')).toBe('abcd1234efgh567');
    expect(p.get('redirect_uri')).toBe('http://127.0.0.1:53682/callback');
    expect(p.get('code_challenge_method')).toBe('S256');
    expect(p.get('token_access_type')).toBe('offline');
    expect(p.get('scope')).toBe('account_info.read files.metadata.read files.content.read');
    expect(p.has('client_secret')).toBe(false);
    // The state in the URL is exactly what the listener checks; the challenge matches the verifier used.
    expect(p.get('state')).toBe(t.listener().expectedState);
    expect(t.listener()).toMatchObject({ host: '127.0.0.1', ports: [53682, 53683, 53684] });
    const verifier = t.client.exchangeCode.mock.calls[0]![2];
    expect(p.get('code_challenge')).toBe(challengeFor(verifier));
    expect(t.client.exchangeCode.mock.calls[0]![1]).toBe(CODE);
    expect(t.closed).toHaveBeenCalled();

    const status = t.manager.getConnectionStatus(tx);
    expect(status).toMatchObject({ ok: true, value: { status: 'COMPLETED', reconnected: false, errorCode: null, browserOpened: true } });
    const accounts = t.manager.listAccounts();
    expect(accounts).toMatchObject({ ok: true, value: [{ provider: 'DROPBOX', status: 'CONNECTED', rootType: 'USER', contentReadGranted: true }] });
    expect(JSON.stringify(accounts)).not.toMatch(/SECRET|dbid/);
    const stored = [...t.mem.files.values()].join('');
    expect(stored).not.toContain(REFRESH); // only the DPAPI-wrapped form is on disk
    expect(stored).not.toContain(ACCESS); // access tokens are never written
    expect(t.onAccountsChanged).toHaveBeenCalled();
  });

  it('Google: nonce, offline access and consent prompt; each attempt has its own state and verifier', async () => {
    const t = setup();
    await connect(t, 'GOOGLE_DRIVE');
    const first = new URL(t.opened[0]!).searchParams;
    expect(first.get('access_type')).toBe('offline');
    expect(first.get('prompt')).toBe('consent');
    expect(first.get('nonce')).toBeTruthy();
    expect(t.client.identify.mock.calls[0]![2]).toBe(first.get('nonce'));
    expect(t.listener().ports).toBe('any');

    await connect(t, 'GOOGLE_DRIVE'); // reconnect the same Google account
    const second = new URL(t.opened[1]!).searchParams;
    expect(second.get('state')).not.toBe(first.get('state'));
    expect(second.get('code_challenge')).not.toBe(first.get('code_challenge'));
    const list = t.manager.listAccounts();
    expect(list.ok && list.value).toHaveLength(1); // same provider account → same local account
  });

  it('fails cleanly when the user denies access, the Drive scope is unticked, or Google wants a secret', async () => {
    const denied = setup();
    const a = await denied.manager.beginConnection('DROPBOX');
    await vi.waitFor(() => expect(denied.opened).toHaveLength(1));
    denied.callback({ type: 'error', error: 'access_denied' });
    await vi.waitFor(() =>
      expect(denied.manager.getConnectionStatus(a.ok ? a.value.transactionId : '')).toMatchObject({ value: { status: 'FAILED', errorCode: 'access_denied' } })
    );
    expect(denied.client.exchangeCode).not.toHaveBeenCalled();

    const scope = setup();
    scope.client.exchangeCode.mockResolvedValueOnce({ accessToken: ACCESS, expiresAt: now + 3_600_000, refreshToken: REFRESH, scopes: ['openid', 'email'], idToken: null });
    const b = await scope.manager.beginConnection('GOOGLE_DRIVE');
    await vi.waitFor(() => expect(scope.opened).toHaveLength(1));
    scope.callback({ type: 'code', code: CODE });
    await vi.waitFor(() =>
      expect(scope.manager.getConnectionStatus(b.ok ? b.value.transactionId : '')).toMatchObject({ value: { status: 'FAILED', errorCode: 'drive_scope_not_granted' } })
    );
    expect(scope.mem.files.size).toBe(0);

    const secret = setup();
    secret.client.exchangeCode.mockRejectedValueOnce(new OAuthError('client_secret_required'));
    const c = await secret.manager.beginConnection('GOOGLE_DRIVE');
    await vi.waitFor(() => expect(secret.opened).toHaveLength(1));
    secret.callback({ type: 'code', code: CODE });
    await vi.waitFor(() =>
      expect(secret.manager.getConnectionStatus(c.ok ? c.value.transactionId : '')).toMatchObject({ value: { errorCode: 'client_secret_required' } })
    );
  });

  it('reports timeout, cancellation and a busy port', async () => {
    const slow = setup();
    const a = await slow.manager.beginConnection('DROPBOX');
    await vi.waitFor(() => expect(slow.opened).toHaveLength(1));
    slow.failListener(new OAuthTimeoutError());
    await vi.waitFor(() => expect(slow.manager.getConnectionStatus(a.ok ? a.value.transactionId : '')).toMatchObject({ value: { status: 'EXPIRED' } }));

    const cancel = setup();
    const b = await cancel.manager.beginConnection('DROPBOX');
    await vi.waitFor(() => expect(cancel.opened).toHaveLength(1));
    const id = b.ok ? b.value.transactionId : '';
    expect(cancel.manager.cancelConnection(id)).toMatchObject({ value: { status: 'CANCELLED' } });
    cancel.callback({ type: 'code', code: CODE }); // too late: ignored
    await new Promise((r) => setTimeout(r, 10));
    expect(cancel.client.exchangeCode).not.toHaveBeenCalled();

    const busy = setup({ listenError: new OAuthPortInUseError() });
    const c = await busy.manager.beginConnection('DROPBOX');
    await vi.waitFor(() => expect(busy.manager.getConnectionStatus(c.ok ? c.value.transactionId : '')).toMatchObject({ value: { status: 'FAILED', errorCode: 'port_in_use' } }));
    expect(busy.opened).toHaveLength(0);
  });

  it('is unavailable without a client id or OS encryption', async () => {
    const t = setup();
    const noEncryption = new AccountManager({
      config,
      store: new AccountStore({ ...safeStorage, isEncryptionAvailable: () => false }, '/x', memoryFs().fs as never, 'win32'),
      client: t.client as unknown as OAuthClient,
      startListener: t.startListener,
      openExternal: async () => undefined,
      randomUUID: () => '00000000-0000-4000-8000-000000000001'
    });
    expect(await noEncryption.beginConnection('DROPBOX')).toEqual({ ok: false, error: 'not-configured' });
    expect(noEncryption.listProviders()).toEqual({ ok: true, value: [{ provider: 'GOOGLE_DRIVE', available: false }, { provider: 'DROPBOX', available: false }] });
  });
});

describe('AccountManager: tokens', () => {
  it('reuses a fresh access token, refreshes when under 5 minutes are left, and on demand after a rejection', async () => {
    const t = setup();
    await connect(t, 'DROPBOX');
    const id = firstId(t.manager);
    expect(await t.manager.credential(id)).toMatchObject({ accessToken: ACCESS, provider: 'DROPBOX', rootNamespaceId: '777' });
    expect(t.client.refresh).not.toHaveBeenCalled();

    now += 4 * 3_600_000 - REFRESH_MARGIN_MS + 1; // under the margin
    const [x, y] = await Promise.all([t.manager.credential(id), t.manager.credential(id)]);
    expect(x.accessToken).toBe(ACCESS2);
    expect(y.accessToken).toBe(ACCESS2);
    expect(t.client.refresh).toHaveBeenCalledTimes(1); // single flight
    expect(t.client.refresh.mock.calls[0]![1]).toBe(REFRESH); // unwrapped from DPAPI only for the call

    await t.manager.credential(id, { forceRefresh: true });
    expect(t.client.refresh).toHaveBeenCalledTimes(2);
  });

  it('a refused refresh (revoked, or Google Testing 7-day expiry) means "needs reconnect" and drops the dead token', async () => {
    const t = setup();
    await connect(t, 'GOOGLE_DRIVE');
    const id = firstId(t.manager);
    t.client.refresh.mockRejectedValueOnce(new OAuthError('invalid_grant'));
    await expect(t.manager.credential(id, { forceRefresh: true })).rejects.toMatchObject({ code: 'needs-reconnect' });
    expect(t.manager.listAccounts()).toMatchObject({ value: [{ status: 'NEEDS_RECONNECT', lastErrorCode: 'refresh_rejected' }] });
    expect([...t.mem.files.values()].join('')).toContain('"sealedRefreshToken":null');
    await expect(t.manager.credential(id)).rejects.toBeInstanceOf(AccountError);
    expect(t.client.refresh).toHaveBeenCalledTimes(1); // no retry loop
  });

  it('Dropbox: a refused refresh needs reconnect, and Reconnect restores the same account (Batch 17)', async () => {
    const t = setup();
    await connect(t, 'DROPBOX');
    const id = firstId(t.manager);
    t.client.refresh.mockRejectedValueOnce(new OAuthError('invalid_grant'));
    await expect(t.manager.credential(id, { forceRefresh: true })).rejects.toMatchObject({ code: 'needs-reconnect' });
    expect(t.manager.listAccounts()).toMatchObject({ value: [{ provider: 'DROPBOX', status: 'NEEDS_RECONNECT' }] });

    const transaction = await connect(t, 'DROPBOX'); // Reconnect = connect the same account again
    expect(t.manager.getConnectionStatus(transaction)).toMatchObject({ value: { status: 'COMPLETED', reconnected: true } });
    const after = t.manager.listAccounts();
    expect(after).toMatchObject({ ok: true, value: [{ provider: 'DROPBOX', status: 'CONNECTED', lastErrorCode: null }] });
    expect(after.ok && after.value).toHaveLength(1); // no duplicate
    expect(firstId(t.manager)).toBe(id);
    await expect(t.manager.credential(id, { forceRefresh: true })).resolves.toMatchObject({ accessToken: expect.any(String) });
  });

  it('a transient refresh failure keeps the account connected', async () => {
    const t = setup();
    await connect(t, 'DROPBOX');
    const id = firstId(t.manager);
    t.client.refresh.mockRejectedValueOnce(new OAuthError('provider_unavailable'));
    await expect(t.manager.credential(id, { forceRefresh: true })).rejects.toMatchObject({ code: 'provider-unavailable' });
    expect(t.manager.listAccounts()).toMatchObject({ value: [{ status: 'CONNECTED' }] });
  });

  it('survives a restart: accounts load from disk, tokens are refreshed on first use', async () => {
    const t = setup();
    await connect(t, 'DROPBOX');
    const again = new AccountManager({
      config,
      store: new AccountStore(safeStorage, '/data/accounts', t.mem.fs as never, 'win32'),
      client: t.client as unknown as OAuthClient,
      startListener: t.startListener,
      openExternal: async () => undefined,
      randomUUID: () => 'unused',
      now: () => now
    });
    await again.init();
    const id = firstId(again);
    expect((await again.credential(id)).accessToken).toBe(ACCESS2);
  });
});

describe('AccountManager: disconnect and revoke', () => {
  it('Disconnect is local only: the stored grant goes, nothing is sent to the provider', async () => {
    const t = setup();
    await connect(t, 'DROPBOX');
    const id = firstId(t.manager);
    expect(await t.manager.disconnect(id)).toEqual({ ok: true, value: null });
    expect(t.mem.files.size).toBe(0);
    expect(t.client.revokeDropbox).not.toHaveBeenCalled();
    await expect(t.manager.credential(id)).rejects.toMatchObject({ code: 'not-found' });
    expect(await t.manager.disconnect(id)).toEqual({ ok: false, error: 'not-found' });
  });

  it('Dropbox "Revoke access and disconnect" revokes with the access token, then unlinks', async () => {
    const t = setup();
    await connect(t, 'DROPBOX');
    const id = firstId(t.manager);
    expect(await t.manager.revokeAndDisconnect(id)).toEqual({ ok: true, value: { revocation: 'confirmed', reason: 'revoked', disconnected: true } });
    expect(t.client.revokeDropbox).toHaveBeenCalledWith(ACCESS);
    expect(t.mem.files.size).toBe(0);
  });

  it('Google revoke stays manual: unsupported here, the account is kept', async () => {
    const t = setup();
    await connect(t, 'GOOGLE_DRIVE');
    const id = firstId(t.manager);
    expect(await t.manager.revokeAndDisconnect(id)).toEqual({ ok: false, error: 'revocation-unsupported' });
    expect(t.manager.listAccounts()).toMatchObject({ value: [{ id }] });
  });
});

describe('AccountManager: remove all accounts (Batch 15)', () => {
  it('forgets every account and its stored token locally, cancels a pending connect, and contacts no provider', async () => {
    const t = setup();
    await connect(t, 'DROPBOX');
    await connect(t, 'GOOGLE_DRIVE');
    const listed = t.manager.listAccounts();
    const ids = listed.ok ? listed.value.map((a) => a.id) : [];
    expect(t.mem.files.size).toBe(2);
    const pending = await t.manager.beginConnection('DROPBOX');
    if (!pending.ok) throw new Error('expected ok');

    const result = await t.manager.removeAll();
    expect(result).toEqual({ removedIds: ids, failedFiles: 0 });
    expect(t.mem.files.size).toBe(0);
    expect(t.manager.listAccounts()).toEqual({ ok: true, value: [] });
    expect(t.manager.mountAccounts()).toEqual([]);
    expect(t.manager.getConnectionStatus(pending.value.transactionId)).toMatchObject({ value: { status: 'CANCELLED' } });
    for (const id of ids) await expect(t.manager.credential(id)).rejects.toMatchObject({ code: 'not-found' });
    expect(t.client.revokeDropbox).not.toHaveBeenCalled();
  });
});

describe('Batch 14 logging rule', () => {
  it('the sign-in module never writes to the console (no token, code, verifier or state can be printed)', () => {
    const dir = join(__dirname);
    const sources = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    expect(sources.length).toBeGreaterThanOrEqual(6);
    for (const file of sources) {
      expect(readFileSync(join(dir, file), 'utf8'), file).not.toMatch(/console\.|process\.std(out|err)/);
    }
  });
});
