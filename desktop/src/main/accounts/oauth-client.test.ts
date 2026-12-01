// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { OAuthClient, OAuthError, type FetchLike, type TokenSet } from './oauth-client';
import { resolveOAuthConfig } from './oauth-config';
import { authorizeUrl } from './account-manager';

const GOOGLE_DRIVE_SCOPE_TEXT = 'openid https://www.googleapis.com/auth/drive.readonly';

const GOOGLE_ID = '123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com';
const config = resolveOAuthConfig({
  MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_ID: GOOGLE_ID,
  MAIN_VITE_HYPERDRIVE_DROPBOX_APP_KEY: 'abcd1234efgh567'
});
const google = config.GOOGLE_DRIVE!;
const dropbox = config.DROPBOX!;
const NOW = 1_800_000_000_000;
const ACCESS = 'ya29.fake-access-token-0123456789';
const REFRESH = '1//refresh-token-value-0123456789';

interface Seen {
  url: string;
  headers: Record<string, string>;
  body: string | undefined;
}

function fake(replies: { status: number; body: unknown }[] | (() => never)) {
  const seen: Seen[] = [];
  const fetch: FetchLike = async (url, init) => {
    seen.push({ url, headers: init.headers, body: init.body });
    if (typeof replies === 'function') return replies();
    const next = replies.shift() ?? { status: 500, body: {} };
    return { status: next.status, text: async () => (typeof next.body === 'string' ? next.body : JSON.stringify(next.body)) };
  };
  return { client: new OAuthClient(fetch, () => NOW), seen };
}

function jwt(claims: Record<string, unknown>): string {
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part(claims)}.signature`;
}

const tokens = (extra: Partial<TokenSet> = {}): TokenSet => ({
  accessToken: ACCESS,
  expiresAt: NOW + 3_600_000,
  refreshToken: REFRESH,
  scopes: [],
  idToken: null,
  ...extra
});

describe('OAuthClient token calls', () => {
  it('exchanges the code with the PKCE verifier and no client secret', async () => {
    const { client, seen } = fake([
      { status: 200, body: { access_token: ACCESS, expires_in: 3599, refresh_token: REFRESH, scope: 'openid https://www.googleapis.com/auth/drive.readonly', id_token: 'a.b.c' } }
    ]);
    const set = await client.exchangeCode(google, 'auth-code-1', 'verifier-xyz', 'http://127.0.0.1:5555/callback');
    expect(set).toEqual({
      accessToken: ACCESS,
      expiresAt: NOW + 3_599_000,
      refreshToken: REFRESH,
      scopes: ['openid', 'https://www.googleapis.com/auth/drive.readonly'],
      idToken: 'a.b.c'
    });
    expect(seen[0]!.url).toBe('https://oauth2.googleapis.com/token');
    const form = new URLSearchParams(seen[0]!.body);
    expect(Object.fromEntries(form)).toEqual({
      grant_type: 'authorization_code',
      code: 'auth-code-1',
      client_id: GOOGLE_ID,
      redirect_uri: 'http://127.0.0.1:5555/callback',
      code_verifier: 'verifier-xyz'
    });
    expect(seen[0]!.body).not.toContain('client_secret');
  });

  it('refuses a first exchange without a refresh token, and malformed or oversized answers', async () => {
    const noRefresh = fake([{ status: 200, body: { access_token: ACCESS, expires_in: 3600 } }]);
    await expect(noRefresh.client.exchangeCode(dropbox, 'c', 'v', 'r')).rejects.toMatchObject({ code: 'token_exchange_failed' });
    const badJson = fake([{ status: 200, body: 'not json' }]);
    await expect(badJson.client.refresh(dropbox, REFRESH)).rejects.toMatchObject({ code: 'token_exchange_failed' });
    const shortToken = fake([{ status: 200, body: { access_token: 'x', expires_in: 3600 } }]);
    await expect(shortToken.client.refresh(dropbox, REFRESH)).rejects.toMatchObject({ code: 'token_exchange_failed' });
  });

  it('refreshes without a secret and classifies refusals', async () => {
    const ok = fake([{ status: 200, body: { access_token: ACCESS, expires_in: 14400 } }]);
    const set = await ok.client.refresh(dropbox, REFRESH);
    expect(set.refreshToken).toBeNull();
    expect(Object.fromEntries(new URLSearchParams(ok.seen[0]!.body))).toEqual({
      grant_type: 'refresh_token',
      refresh_token: REFRESH,
      client_id: 'abcd1234efgh567'
    });

    const cases: [number, unknown, string][] = [
      [400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 'invalid_grant'],
      [400, { error: 'invalid_request', error_description: 'client_secret is missing.' }, 'client_secret_required'],
      [429, {}, 'rate_limited'],
      [503, {}, 'provider_unavailable'],
      [401, { error: 'invalid_client' }, 'token_exchange_failed']
    ];
    for (const [status, body, code] of cases) {
      const t = fake([{ status, body }]);
      const error = await t.client.refresh(google, REFRESH).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(OAuthError);
      expect((error as OAuthError).code).toBe(code);
      expect(String((error as Error).message)).not.toContain(REFRESH); // errors carry codes only
    }
    const down = fake(() => {
      throw new Error(`connect ECONNREFUSED ${REFRESH}`);
    });
    await expect(down.client.refresh(google, REFRESH)).rejects.toMatchObject({ code: 'provider_unavailable', message: 'provider_unavailable' });
  });
});

describe("OAuthClient with Google's Desktop client secret (owner decision A, 2026-12-01)", () => {
  const SECRET = 'GOCSPX-fake-0123456789abcdefghij';
  const googleWithSecret = resolveOAuthConfig({
    MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_ID: GOOGLE_ID,
    MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_SECRET: SECRET
  }).GOOGLE_DRIVE!;

  it('sends the secret in the body of the code exchange and of every refresh, never in a URL', async () => {
    const { client, seen } = fake([
      { status: 200, body: { access_token: ACCESS, expires_in: 3599, refresh_token: REFRESH, scope: GOOGLE_DRIVE_SCOPE_TEXT, id_token: 'a.b.c' } },
      { status: 200, body: { access_token: ACCESS, expires_in: 3599 } }
    ]);
    await client.exchangeCode(googleWithSecret, 'auth-code-1', 'verifier-xyz', 'http://127.0.0.1:5555/callback');
    await client.refresh(googleWithSecret, REFRESH);
    expect(Object.fromEntries(new URLSearchParams(seen[0]!.body))).toEqual({
      grant_type: 'authorization_code',
      code: 'auth-code-1',
      client_id: GOOGLE_ID,
      client_secret: SECRET,
      redirect_uri: 'http://127.0.0.1:5555/callback',
      code_verifier: 'verifier-xyz' // PKCE stays on
    });
    expect(new URLSearchParams(seen[1]!.body).get('client_secret')).toBe(SECRET);
    for (const s of seen) {
      expect(s.url).toBe('https://oauth2.googleapis.com/token');
      expect(s.url).not.toContain(SECRET);
      expect(JSON.stringify(s.headers)).not.toContain(SECRET);
    }
  });

  it('never puts the secret into the consent URL or into errors', async () => {
    const url = authorizeUrl(googleWithSecret, 'http://127.0.0.1:5555/callback', 'state-1', 'challenge-1', 'nonce-1');
    expect(url).not.toContain(SECRET);
    expect(url).not.toContain('client_secret');
    const refused = fake([{ status: 400, body: { error: 'invalid_grant', error_description: `bad client ${SECRET}` } }]);
    const error = await refused.client.refresh(googleWithSecret, REFRESH).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OAuthError);
    expect(String((error as Error).message)).not.toContain(SECRET);
    expect(JSON.stringify(error)).not.toContain(SECRET);
  });
});

describe('OAuthClient identity', () => {
  const claims = {
    iss: 'https://accounts.google.com',
    aud: GOOGLE_ID,
    exp: NOW / 1000 + 600,
    nonce: 'nonce-1',
    sub: '109876543210',
    email: 'someone@example.com',
    email_verified: true,
    name: 'Some One'
  };

  it('identifies a Google account from the ID token claims (sub, never the email)', async () => {
    const { client, seen } = fake([]);
    const id = await client.identify(google, tokens({ idToken: jwt(claims) }), 'nonce-1');
    expect(id).toEqual({ providerAccountId: '109876543210', displayName: 'Some One', email: 'someone@example.com', rootType: null, rootNamespaceId: null });
    expect(seen).toHaveLength(0); // no extra network call
    const unverified = await client.identify(google, tokens({ idToken: jwt({ ...claims, email_verified: false }) }), 'nonce-1');
    expect(unverified.email).toBeNull();
  });

  it.each([
    ['another audience', { aud: 'other.apps.googleusercontent.com' }],
    ['another issuer', { iss: 'https://evil.example' }],
    ['an expired token', { exp: NOW / 1000 - 1 }],
    ['a wrong nonce', { nonce: 'other' }],
    ['no subject', { sub: undefined }]
  ])('rejects a Google ID token with %s', async (_label, change) => {
    const { client } = fake([]);
    await expect(client.identify(google, tokens({ idToken: jwt({ ...claims, ...change }) }), 'nonce-1')).rejects.toMatchObject({ code: 'identity_invalid' });
  });

  it('identifies a Dropbox account with its root namespace', async () => {
    const { client, seen } = fake([
      {
        status: 200,
        body: {
          account_id: 'dbid:AAH4f99T0taONIb-OurWxbNQ6ywGRopQngc',
          name: { display_name: 'Box User' },
          email: 'box@example.com',
          email_verified: true,
          root_info: { '.tag': 'user', root_namespace_id: '3235641' }
        }
      }
    ]);
    const id = await client.identify(dropbox, tokens(), 'unused');
    expect(id).toEqual({
      providerAccountId: 'dbid:AAH4f99T0taONIb-OurWxbNQ6ywGRopQngc',
      displayName: 'Box User',
      email: 'box@example.com',
      rootType: 'USER',
      rootNamespaceId: '3235641'
    });
    expect(seen[0]).toMatchObject({ url: 'https://api.dropboxapi.com/2/users/get_current_account', headers: { Authorization: `Bearer ${ACCESS}` } });
  });

  it('rejects unusable Dropbox accounts', async () => {
    const bad = fake([{ status: 200, body: { account_id: 'nope', root_info: { '.tag': 'user', root_namespace_id: '1' } } }]);
    await expect(bad.client.identify(dropbox, tokens(), '')).rejects.toMatchObject({ code: 'identity_invalid' });
    const disabled = fake([{ status: 200, body: { account_id: 'dbid:abc', disabled: true, root_info: { '.tag': 'user', root_namespace_id: '1' } } }]);
    await expect(disabled.client.identify(dropbox, tokens(), '')).rejects.toMatchObject({ code: 'unsupported_account' });
  });
});

describe('OAuthClient Dropbox revocation', () => {
  it.each([
    [200, 'confirmed'],
    [401, 'failed'],
    [429, 'unknown'],
    [503, 'unknown']
  ] as const)('maps HTTP %i to %s', async (status, outcome) => {
    const { client, seen } = fake([{ status, body: {} }]);
    expect(await client.revokeDropbox(ACCESS)).toBe(outcome);
    expect(seen[0]).toMatchObject({ url: 'https://api.dropboxapi.com/2/auth/token/revoke', headers: { Authorization: `Bearer ${ACCESS}` } });
  });

  it('treats a network failure as unknown', async () => {
    const { client } = fake(() => {
      throw new Error('offline');
    });
    expect(await client.revokeDropbox(ACCESS)).toBe('unknown');
  });
});
