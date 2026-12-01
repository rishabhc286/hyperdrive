// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cleanupLegacyFiles, describeLegacyCleanup, isWrappedV1 } from './legacy-cleanup';

const root = mkdtempSync(join(tmpdir(), 'hyperdrive-legacy-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const fresh = () => {
  const dir = join(root, `u${++n}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

const WRAPPED = JSON.stringify({ v: 1, data: Buffer.from('dpapi-wrapped-bytes-0123456789').toString('base64') });
const CURRENT_KEY = `${'c'.repeat(32)}.json`;
const OLD_KEY = `${'a'.repeat(32)}.json`;

function oldInstall(userData: string): void {
  mkdirSync(join(userData, 'session'));
  writeFileSync(join(userData, 'session', 'refresh-token.json'), WRAPPED);
  mkdirSync(join(userData, 'cache-keys'));
  writeFileSync(join(userData, 'cache-keys', OLD_KEY), WRAPPED);
  writeFileSync(join(userData, 'cache-keys', CURRENT_KEY), WRAPPED);
  const chunks = join(userData, 'agent', 'cache', 'v1', 'f'.repeat(32));
  mkdirSync(chunks, { recursive: true });
  writeFileSync(join(chunks, `${'1'.repeat(32)}-${'2'.repeat(64)}.hdc`), 'ciphertext');
  writeFileSync(join(userData, 'agent', 'agent.lock'), '');
}

describe('cleanup of files from the old (pre-model-C) app (Batch 15)', () => {
  it('removes the old sign-in file, old cache keys and the old Roaming cache, keeping the current key', async () => {
    const userData = fresh();
    oldInstall(userData);
    const report = await cleanupLegacyFiles({ userData, currentKeyFile: CURRENT_KEY, currentCacheRoot: 'C:\\Local\\HyperDrive\\cache' });
    expect(report).toEqual({ oldSignInFile: 'removed', oldCacheKeys: 1, oldCacheFiles: 1, failed: 0 });
    expect(existsSync(join(userData, 'session'))).toBe(false);
    expect(readdirSync(join(userData, 'cache-keys'))).toEqual([CURRENT_KEY]);
    expect(existsSync(join(userData, 'agent', 'cache'))).toBe(false);
    expect(existsSync(join(userData, 'agent', 'agent.lock'))).toBe(true); // the agent's own file stays
    expect(describeLegacyCleanup(report)).toBe('removed old sign-in file, 1 old cache key file(s), 1 old cache file(s)');

    // Second run: nothing left to do.
    const again = await cleanupLegacyFiles({ userData, currentKeyFile: CURRENT_KEY, currentCacheRoot: 'C:\\Local\\HyperDrive\\cache' });
    expect(again).toEqual({ oldSignInFile: 'absent', oldCacheKeys: 0, oldCacheFiles: 0, failed: 0 });
    expect(describeLegacyCleanup(again)).toBeNull();
  });

  it('leaves anything that does not match the old formats exactly', async () => {
    const userData = fresh();
    mkdirSync(join(userData, 'session'));
    writeFileSync(join(userData, 'session', 'refresh-token.json'), JSON.stringify({ v: 2, data: 'AAAAAAAAAAAAAAAAAAAA' }));
    writeFileSync(join(userData, 'session', 'other.txt'), 'x');
    mkdirSync(join(userData, 'cache-keys'));
    writeFileSync(join(userData, 'cache-keys', OLD_KEY), JSON.stringify({ v: 1, data: 'AAAAAAAAAAAAAAAAAAAA', extra: true }));
    writeFileSync(join(userData, 'cache-keys', 'readme.json'), WRAPPED);
    const report = await cleanupLegacyFiles({ userData, currentKeyFile: null, currentCacheRoot: 'C:\\x' });
    expect(report).toMatchObject({ oldSignInFile: 'kept-unrecognized', oldCacheKeys: 0 });
    expect(readdirSync(join(userData, 'session')).sort()).toEqual(['other.txt', 'refresh-token.json']);
    expect(readdirSync(join(userData, 'cache-keys')).sort()).toEqual([OLD_KEY, 'readme.json']);
  });

  it('keeps a folder with the old file name and an oversized file (read through one open handle)', async () => {
    const userData = fresh();
    mkdirSync(join(userData, 'session', 'refresh-token.json'), { recursive: true }); // a folder, not a file
    mkdirSync(join(userData, 'cache-keys'));
    const big = JSON.stringify({ v: 1, data: 'A'.repeat(9000) });
    writeFileSync(join(userData, 'cache-keys', OLD_KEY), big);
    const report = await cleanupLegacyFiles({ userData, currentKeyFile: CURRENT_KEY, currentCacheRoot: 'C:\\x' });
    expect(report).toMatchObject({ oldSignInFile: 'kept-unrecognized', oldCacheKeys: 0, failed: 0 });
    expect(existsSync(join(userData, 'session', 'refresh-token.json'))).toBe(true);
    expect(readdirSync(join(userData, 'cache-keys'))).toEqual([OLD_KEY]);
  });

  it('touches no key file while the current profile is unknown', async () => {
    const userData = fresh();
    oldInstall(userData);
    const report = await cleanupLegacyFiles({ userData, currentKeyFile: null, currentCacheRoot: 'C:\\x' });
    expect(report.oldCacheKeys).toBe(0);
    expect(readdirSync(join(userData, 'cache-keys')).sort()).toEqual([OLD_KEY, CURRENT_KEY].sort());
  });

  it('never sweeps the cache folder that is in use', async () => {
    const userData = fresh();
    oldInstall(userData);
    const inUse = join(userData, 'agent', 'cache');
    const report = await cleanupLegacyFiles({ userData, currentKeyFile: CURRENT_KEY, currentCacheRoot: inUse.toUpperCase() });
    expect(report.oldCacheFiles).toBe(0);
    expect(existsSync(inUse)).toBe(true);
  });

  it('recognises only {"v":1,"data":<base64>}', () => {
    expect(isWrappedV1(WRAPPED)).toBe(true);
    for (const bad of ['', 'null', '[]', '{"v":1}', '{"v":1,"data":"short"}', '{"v":1,"data":"not base64 !!!!!!!!"}', `{"v":1,"data":"${'A'.repeat(9000)}"}`]) {
      expect(isWrappedV1(bad)).toBe(false);
    }
  });
});
