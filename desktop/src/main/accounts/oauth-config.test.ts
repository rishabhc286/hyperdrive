// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { DEFAULT_DROPBOX_PORTS, GOOGLE_DRIVE_SCOPE, parsePorts, resolveOAuthConfig } from './oauth-config';

const GOOGLE_ID = '123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com';
const DROPBOX_KEY = 'abcd1234efgh567';

describe('resolveOAuthConfig', () => {
  it('builds both providers from their client ids; without a configured secret none is used', () => {
    const config = resolveOAuthConfig({
      MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_ID: GOOGLE_ID,
      MAIN_VITE_HYPERDRIVE_DROPBOX_APP_KEY: DROPBOX_KEY
    });
    expect(config.GOOGLE_DRIVE).toMatchObject({
      clientId: GOOGLE_ID,
      authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token',
      contentScope: GOOGLE_DRIVE_SCOPE,
      redirect: { host: '127.0.0.1', ports: 'any' }
    });
    expect(config.GOOGLE_DRIVE?.scopes).toContain(GOOGLE_DRIVE_SCOPE);
    expect(config.DROPBOX).toMatchObject({
      clientId: DROPBOX_KEY,
      authorizeUrl: 'https://www.dropbox.com/oauth2/authorize',
      tokenUrl: 'https://api.dropboxapi.com/oauth2/token',
      scopes: ['account_info.read', 'files.metadata.read', 'files.content.read'],
      redirect: { host: '127.0.0.1', ports: DEFAULT_DROPBOX_PORTS }
    });
    expect(config.GOOGLE_DRIVE?.clientSecret).toBeNull();
    expect(config.DROPBOX?.clientSecret).toBeNull();
  });

  it("takes Google's Desktop client secret (Google requires it), never one for Dropbox", () => {
    const secret = 'GOCSPX-fake-0123456789abcdefghij';
    const config = resolveOAuthConfig({
      MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_ID: GOOGLE_ID,
      MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_SECRET: `  ${secret}  `,
      MAIN_VITE_HYPERDRIVE_DROPBOX_APP_KEY: DROPBOX_KEY
    });
    expect(config.GOOGLE_DRIVE?.clientSecret).toBe(secret);
    expect(config.DROPBOX?.clientSecret).toBeNull();
    for (const bad of ['short', 'has space inside 0123456789', 'GOCSPX-"quoted"-0123456789', 'x'.repeat(65)]) {
      const c = resolveOAuthConfig({ MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_ID: GOOGLE_ID, MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_SECRET: bad });
      expect(c.GOOGLE_DRIVE?.clientSecret).toBeNull(); // malformed: not sent (Google then answers client_secret_required)
    }
  });

  it('marks a provider unavailable when its id is missing or malformed', () => {
    expect(resolveOAuthConfig({})).toEqual({ GOOGLE_DRIVE: null, DROPBOX: null });
    expect(resolveOAuthConfig({ MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_ID: 'not-an-id' }).GOOGLE_DRIVE).toBeNull();
    expect(resolveOAuthConfig({ MAIN_VITE_HYPERDRIVE_DROPBOX_APP_KEY: 'UPPER CASE' }).DROPBOX).toBeNull();
    expect(
      resolveOAuthConfig({ MAIN_VITE_HYPERDRIVE_DROPBOX_APP_KEY: DROPBOX_KEY, MAIN_VITE_HYPERDRIVE_DROPBOX_REDIRECT_PORTS: '80' }).DROPBOX
    ).toBeNull();
  });

  it('accepts a custom Dropbox port list and the localhost redirect host', () => {
    const config = resolveOAuthConfig({
      MAIN_VITE_HYPERDRIVE_DROPBOX_APP_KEY: DROPBOX_KEY,
      MAIN_VITE_HYPERDRIVE_DROPBOX_REDIRECT_PORTS: '40001, 40002',
      MAIN_VITE_HYPERDRIVE_DROPBOX_REDIRECT_HOST: 'localhost'
    });
    expect(config.DROPBOX?.redirect).toEqual({ host: 'localhost', ports: [40001, 40002] });
  });

  it('parses port lists strictly', () => {
    expect(parsePorts(null)).toEqual(DEFAULT_DROPBOX_PORTS);
    expect(parsePorts('1024,65535')).toEqual([1024, 65535]);
    for (const bad of ['', '1023', '65536', '1,2,3', 'a', '5000,5000', '1,2,3,4,5,6'.split(',').map((p) => `5000${p}`).join(',')]) {
      expect(parsePorts(bad)).toBeNull();
    }
  });
});
