// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { CACHE_SUBFOLDER, cacheRootFor, checkCacheFolder, defaultCacheRoot, isPlainDrivePath, sweepCacheRoot, type DriveInfo } from './cache-folder';

const root = mkdtempSync(join(tmpdir(), 'hyperdrive-cache-folder-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const fresh = () => join(root, `t${++n}`);

const fixedNtfs: DriveInfo = { driveType: 3, fileSystem: 'NTFS' };

describe('cache folder location (Batch 15)', () => {
  it('defaults to %LOCALAPPDATA%\\HyperDrive\\cache, not Roaming', () => {
    expect(defaultCacheRoot('C:\\Users\\me\\AppData\\Local', 'C:\\Users\\me\\AppData\\Roaming\\HyperDrive')).toBe(
      join('C:\\Users\\me\\AppData\\Local', 'HyperDrive', 'cache')
    );
    expect(defaultCacheRoot(undefined, '/data')).toBe(join('/data', 'cache'));
    expect(cacheRootFor(null, 'X')).toBe('X');
    expect(cacheRootFor('D:\\Data', 'X')).toBe(join('D:\\Data', CACHE_SUBFOLDER));
  });

  it('accepts only plain local drive paths', () => {
    for (const ok of ['D:\\', 'D:\\Data', 'e:\\My Files\\Cache']) expect(isPlainDrivePath(ok)).toBe(true);
    for (const bad of ['\\\\server\\share', '\\\\?\\C:\\x', 'relative\\x', 'D:', 'D:\\a\\..\\b', 'D:\\a|b', 'D:\\' + 'x'.repeat(300), 7, null]) {
      expect(isPlainDrivePath(bad)).toBe(false);
    }
  });

  it('refuses the HyperDrive drive, network, removable and optical drives, FAT and unknown drives', async () => {
    const info = (value: DriveInfo | null) => vi.fn(async () => value);
    expect(await checkCacheFolder('H:\\Cache', { vfsLetter: 'H', driveInfo: info(fixedNtfs) })).toBe('folder-not-allowed');
    expect(await checkCacheFolder('\\\\server\\share', { vfsLetter: null, driveInfo: info(fixedNtfs) })).toBe('folder-not-allowed');
    for (const driveType of [2, 4, 5, 6]) {
      expect(await checkCacheFolder('E:\\x', { vfsLetter: null, driveInfo: info({ driveType, fileSystem: 'NTFS' }) })).toBe('folder-not-allowed');
    }
    expect(await checkCacheFolder('E:\\x', { vfsLetter: null, driveInfo: info({ driveType: 3, fileSystem: 'FAT32' }) })).toBe('folder-not-allowed');
    expect(await checkCacheFolder('E:\\x', { vfsLetter: null, driveInfo: info(null) })).toBe('folder-not-allowed');
  });

  it('checks the folder is writable by creating its HyperDrive cache subfolder', async () => {
    const fs = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      rm: vi.fn(async () => undefined)
    };
    expect(await checkCacheFolder('E:\\Data', { vfsLetter: 'H', driveInfo: async () => fixedNtfs, fs: fs as never })).toBeNull();
    expect(fs.mkdir).toHaveBeenCalledWith(join('E:\\Data', CACHE_SUBFOLDER), { recursive: true });
    const denied = { ...fs, writeFile: vi.fn(async () => Promise.reject(new Error('EACCES'))) };
    expect(await checkCacheFolder('E:\\Data', { vfsLetter: 'H', driveInfo: async () => { return { driveType: 3, fileSystem: 'ReFS' }; }, fs: denied as never })).toBe(
      'folder-not-writable'
    );
  });
});

describe('sweeping an old cache folder', () => {
  it('deletes only HyperDrive chunk and temp files, and only empty folders', async () => {
    const cacheRoot = fresh();
    const user = 'a'.repeat(32);
    const dir = join(cacheRoot, 'v1', user);
    mkdirSync(dir, { recursive: true });
    const entry = `${'b'.repeat(32)}-${'c'.repeat(64)}.hdc`;
    writeFileSync(join(dir, entry), 'x');
    writeFileSync(join(dir, `${entry}.0123456789abcdef.tmp`), 'x');
    writeFileSync(join(dir, 'notes.txt'), 'keep');
    const otherUser = join(cacheRoot, 'v1', 'd'.repeat(32));
    mkdirSync(otherUser);
    writeFileSync(join(otherUser, entry), 'x');
    writeFileSync(join(cacheRoot, 'mine.docx'), 'keep');

    expect(await sweepCacheRoot(cacheRoot)).toEqual({ removed: 3, failed: 0 });
    expect(readdirSync(dir)).toEqual(['notes.txt']); // unknown file kept, so its folder stays
    expect(existsSync(otherUser)).toBe(false); // emptied → removed
    expect(existsSync(join(cacheRoot, 'mine.docx'))).toBe(true);
  });

  it('removes the whole tree when only our files were there, and ignores a missing folder', async () => {
    const cacheRoot = fresh();
    const dir = join(cacheRoot, 'v1', 'e'.repeat(32));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${'1'.repeat(32)}-${'2'.repeat(64)}.hdc`), 'x');
    expect(await sweepCacheRoot(cacheRoot)).toEqual({ removed: 1, failed: 0 });
    expect(existsSync(cacheRoot)).toBe(false);
    expect(await sweepCacheRoot(join(root, 'missing'))).toEqual({ removed: 0, failed: 0 });
  });
});
