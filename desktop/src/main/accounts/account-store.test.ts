// @vitest-environment node
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountStore, osEncryptionUsable, type SafeStorageLike, type StoredAccount } from './account-store';
import { loadOrCreateProfileId, replaceProfileId } from './profile';

const safeStorage: SafeStorageLike = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(`dpapi:${Buffer.from(s).toString('hex')}`),
  decryptString: (b) => {
    const text = b.toString();
    if (!text.startsWith('dpapi:')) throw new Error('cannot decrypt');
    return Buffer.from(text.slice(6), 'hex').toString();
  }
};
const REFRESH = 'refresh-token-plaintext-0123456789';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'hd-accounts-'));
  dirs.push(d);
  return d;
}

function account(store: AccountStore, extra: Partial<StoredAccount> = {}): StoredAccount {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    provider: 'DROPBOX',
    providerAccountId: 'dbid:abc',
    displayName: 'Box',
    email: null,
    rootType: 'USER',
    rootNamespaceId: '777',
    scopes: ['files.content.read'],
    connectedAt: new Date(0).toISOString(),
    status: 'CONNECTED',
    lastErrorCode: null,
    sealedRefreshToken: store.seal(REFRESH),
    ...extra
  };
}

describe('AccountStore (DPAPI-wrapped refresh tokens)', () => {
  it('saves one file per account named by a hash (no provider id), with only the wrapped token', async () => {
    const dir = tempDir();
    const store = new AccountStore(safeStorage, dir, undefined, 'win32');
    const a = account(store);
    await store.save(a);
    const files = readdirSync(dir);
    expect(files).toEqual([AccountStore.fileName('DROPBOX', 'dbid:abc')]);
    expect(files[0]).toMatch(/^[0-9a-f]{32}\.json$/);
    const raw = readFileSync(join(dir, files[0]!), 'utf8');
    expect(raw).not.toContain(REFRESH);
    const [loaded] = await store.loadAll();
    expect(loaded).toEqual(a);
    expect(store.open(loaded!)).toBe(REFRESH);
  });

  it('deletes unreadable or misnamed files and treats an undecryptable token as missing', async () => {
    const dir = tempDir();
    const store = new AccountStore(safeStorage, dir, undefined, 'win32');
    writeFileSync(join(dir, `${'a'.repeat(32)}.json`), '{not json');
    const a = account(store);
    writeFileSync(join(dir, `${'b'.repeat(32)}.json`), JSON.stringify({ v: 1, ...a })); // name doesn't match
    expect(await store.loadAll()).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
    expect(store.open({ ...a, sealedRefreshToken: Buffer.from('garbage').toString('base64') })).toBeNull();
    expect(store.open({ ...a, sealedRefreshToken: null })).toBeNull();
  });

  it('never stores plaintext: without OS encryption it is unavailable and sealing throws', () => {
    const off = new AccountStore({ ...safeStorage, isEncryptionAvailable: () => false }, tempDir(), undefined, 'win32');
    expect(off.available).toBe(false);
    expect(() => off.seal(REFRESH)).toThrow();
    expect(osEncryptionUsable({ ...safeStorage, getSelectedStorageBackend: () => 'basic_text' }, 'linux')).toBe(false);
  });
});

describe('local profile id', () => {
  it('is created once and then reused', async () => {
    const file = join(tempDir(), 'profile.json');
    const first = await loadOrCreateProfileId(file);
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(await loadOrCreateProfileId(file)).toBe(first);
    writeFileSync(file, '{"v":1,"id":"not-a-uuid"}');
    expect(await loadOrCreateProfileId(file)).not.toBe('not-a-uuid');
  });

  it('is replaced by a new random id ("Remove all accounts")', async () => {
    const file = join(tempDir(), 'profile.json');
    const first = await loadOrCreateProfileId(file);
    const second = await replaceProfileId(file);
    expect(second).toMatch(/^[0-9a-f-]{36}$/);
    expect(second).not.toBe(first);
    expect(await loadOrCreateProfileId(file)).toBe(second);
  });
});
