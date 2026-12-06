// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CacheKeyStore } from '../storage/cache-key-store';
import { parseUninstallArgs, runUninstallCleanup } from './uninstall-cleanup';

const root = mkdtempSync(join(tmpdir(), 'hyperdrive-uninstall-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;

const PROFILE = '0b8a7a52-2f1c-4a4e-9d3e-5a0c2b6f1e11';
const WRAPPED = JSON.stringify({ v: 1, data: Buffer.from('dpapi-wrapped-bytes-0123456789').toString('base64') });
const CHUNK = `${'1'.repeat(32)}-${'2'.repeat(64)}.hdc`;

/** A PC with HyperDrive used: settings, profile, current + old cache key, old sign-in, cache chunks. */
function machine(options: { chosenCacheFolder?: boolean } = {}) {
  const base = join(root, `pc${++n}`);
  const userData = join(base, 'Roaming', 'HyperDrive');
  const localAppData = join(base, 'Local');
  mkdirSync(join(userData, 'cache-keys'), { recursive: true });
  mkdirSync(join(userData, 'session'), { recursive: true });
  mkdirSync(join(userData, 'accounts'), { recursive: true });
  writeFileSync(join(userData, 'profile.json'), JSON.stringify({ v: 1, id: PROFILE }));
  const currentKey = CacheKeyStore.fileNameFor(PROFILE);
  writeFileSync(join(userData, 'cache-keys', currentKey), WRAPPED);
  writeFileSync(join(userData, 'cache-keys', `${'a'.repeat(32)}.json`), WRAPPED); // old-format key of the old user id
  writeFileSync(join(userData, 'session', 'refresh-token.json'), WRAPPED); // old HyperDrive sign-in
  writeFileSync(join(userData, 'accounts', 'account.json'), '{}');
  const chosen = join(base, 'D', 'Data');
  const cacheRoot = options.chosenCacheFolder ? join(chosen, 'HyperDrive cache') : join(localAppData, 'HyperDrive', 'cache');
  const defaultRoot = join(localAppData, 'HyperDrive', 'cache');
  writeFileSync(
    join(userData, 'cache-settings.json'),
    JSON.stringify({ v: 1, budgetBytes: 5 * 2 ** 30, pendingAccountPurges: [], cacheFolder: options.chosenCacheFolder ? chosen : null })
  );
  for (const r of new Set([cacheRoot, defaultRoot])) {
    mkdirSync(join(r, 'v1', 'f'.repeat(32)), { recursive: true });
    writeFileSync(join(r, 'v1', 'f'.repeat(32), CHUNK), 'ciphertext');
  }
  mkdirSync(chosen, { recursive: true });
  writeFileSync(join(chosen, 'mine.txt'), 'the user’s own file');
  return { userData, localAppData, currentKey, cacheRoot, defaultRoot, chosen };
}

describe('uninstall cleanup mode (Batch 18)', () => {
  it('runs only with its flag, and deletes the cache only when asked', () => {
    expect(parseUninstallArgs(['HyperDrive.exe'])).toBeNull();
    expect(parseUninstallArgs(['HyperDrive.exe', '--hyperdrive-uninstall-cleanup'])).toEqual({ deleteCache: false });
    expect(parseUninstallArgs(['HyperDrive.exe', '--hyperdrive-uninstall-cleanup', '--delete-cache'])).toEqual({ deleteCache: true });
    expect(parseUninstallArgs(['HyperDrive.exe', '--delete-cache'])).toBeNull();
  });

  it('"delete the cache": removes cache files and empty cache folders, old-format files, and keeps sign-ins and settings', async () => {
    const pc = machine();
    const report = await runUninstallCleanup({ userData: pc.userData, localAppData: pc.localAppData, deleteCache: true });
    expect(report).toMatchObject({ cacheFiles: 1, failed: 0, legacy: { oldSignInFile: 'removed', oldCacheKeys: 1 } });
    expect(existsSync(join(pc.localAppData, 'HyperDrive'))).toBe(false); // nothing else was in it
    expect(existsSync(join(pc.userData, 'session'))).toBe(false);
    expect(readdirSync(join(pc.userData, 'cache-keys'))).toEqual([pc.currentKey]);
    expect(existsSync(join(pc.userData, 'accounts', 'account.json'))).toBe(true);
    expect(existsSync(join(pc.userData, 'cache-settings.json'))).toBe(true);
  });

  it('"keep the cache": only old-format files go', async () => {
    const pc = machine();
    const report = await runUninstallCleanup({ userData: pc.userData, localAppData: pc.localAppData, deleteCache: false });
    expect(report).toMatchObject({ cacheFiles: 0, failed: 0, legacy: { oldSignInFile: 'removed', oldCacheKeys: 1 } });
    expect(existsSync(join(pc.cacheRoot, 'v1', 'f'.repeat(32), CHUNK))).toBe(true);
    expect(readdirSync(join(pc.userData, 'cache-keys'))).toEqual([pc.currentKey]);
  });

  it('a cache in a folder the user chose: only HyperDrive’s own files are removed, the folder and other files stay', async () => {
    const pc = machine({ chosenCacheFolder: true });
    const report = await runUninstallCleanup({ userData: pc.userData, localAppData: pc.localAppData, deleteCache: true });
    expect(report).toMatchObject({ cacheFiles: 2, failed: 0 }); // the chosen root and the old default root
    expect(existsSync(pc.cacheRoot)).toBe(false);
    expect(readdirSync(pc.chosen)).toEqual(['mine.txt']);
  });

  it('without a profile no cache key is touched, and a missing or empty data folder is fine', async () => {
    const pc = machine();
    rmSync(join(pc.userData, 'profile.json'));
    const report = await runUninstallCleanup({ userData: pc.userData, localAppData: pc.localAppData, deleteCache: false });
    expect(report.legacy.oldCacheKeys).toBe(0);
    expect(readdirSync(join(pc.userData, 'cache-keys')).length).toBe(2);
    const empty = await runUninstallCleanup({ userData: join(root, 'nothing-here'), localAppData: join(root, 'nothing-local'), deleteCache: true });
    expect(empty).toMatchObject({ cacheFiles: 0, failed: 0 });
  });
});
