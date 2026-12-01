import { execFile } from 'node:child_process';
import { promises as fsPromises } from 'node:fs';
import { isAbsolute, join } from 'node:path';

/**
 * Batch 15 (ADR 0011): where the encrypted chunk cache lives, which folders may hold it, and how
 * HyperDrive's own cache files are removed from a folder it no longer uses.
 */

/** A folder the user picks gets its own subfolder, so clearing never touches anything else there. */
export const CACHE_SUBFOLDER = 'HyperDrive cache';

/** Default: %LOCALAPPDATA%\HyperDrive\cache (not Roaming: a roaming profile must not copy the cache). */
export function defaultCacheRoot(localAppData: string | undefined, userData: string): string {
  return localAppData && isAbsolute(localAppData) ? join(localAppData, 'HyperDrive', 'cache') : join(userData, 'cache');
}

/** The cache root for a chosen folder (null = the default). */
export function cacheRootFor(chosenFolder: string | null, defaultRoot: string): string {
  return chosenFolder === null ? defaultRoot : join(chosenFolder, CACHE_SUBFOLDER);
}

/** A local drive path like `D:\Data` (no UNC or device paths, bounded length, no odd characters). */
export function isPlainDrivePath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    path.length >= 3 &&
    path.length <= 200 &&
    /^[A-Za-z]:\\/.test(path) &&
    !/[\0<>"|?*]/.test(path.slice(2)) &&
    !path.split('\\').some((part) => part === '..')
  );
}

export interface DriveInfo {
  /** Win32_LogicalDisk.DriveType: 2 removable, 3 local fixed, 4 network, 5 optical, 6 RAM disk. */
  readonly driveType: number;
  readonly fileSystem: string;
}

export type CacheFolderProblem = 'folder-not-allowed' | 'folder-not-writable';

export interface CacheFolderCheckDeps {
  /** The HyperDrive drive letter (never a cache location). */
  readonly vfsLetter: string | null;
  readonly driveInfo: (letter: string) => Promise<DriveInfo | null>;
  readonly fs?: Pick<typeof fsPromises, 'mkdir' | 'writeFile' | 'rm'>;
}

/**
 * The folder must be on a local fixed NTFS or ReFS drive, not the HyperDrive drive, not a network,
 * removable or optical drive, and writable (checked by creating the cache subfolder and a probe file).
 */
export async function checkCacheFolder(folder: string, deps: CacheFolderCheckDeps): Promise<CacheFolderProblem | null> {
  if (!isPlainDrivePath(folder)) return 'folder-not-allowed';
  const letter = folder.charAt(0).toUpperCase();
  if (deps.vfsLetter && letter === deps.vfsLetter.toUpperCase()) return 'folder-not-allowed';
  const info = await deps.driveInfo(letter).catch(() => null);
  if (!info || info.driveType !== 3 || !['NTFS', 'REFS'].includes(info.fileSystem.toUpperCase())) return 'folder-not-allowed';
  const fs = deps.fs ?? fsPromises;
  const root = join(folder, CACHE_SUBFOLDER);
  const probe = join(root, `.write-test-${process.pid}`);
  try {
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(probe, '');
    await fs.rm(probe, { force: true });
    return null;
  } catch {
    return 'folder-not-writable';
  }
}

/** Asks Windows for the drive type and file system of one drive letter (PowerShell CIM, no shell). */
export function windowsDriveInfo(letter: string): Promise<DriveInfo | null> {
  if (!/^[A-Z]$/.test(letter)) return Promise.resolve(null);
  const command = `Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${letter}:'" | Select-Object DriveType,FileSystem | ConvertTo-Json -Compress`;
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', command],
      { windowsHide: true, timeout: 15_000, maxBuffer: 64 * 1024 },
      (error, stdout) => {
        if (error) return resolve(null);
        try {
          const parsed = JSON.parse(String(stdout).trim()) as { DriveType?: unknown; FileSystem?: unknown };
          resolve(
            typeof parsed.DriveType === 'number' && typeof parsed.FileSystem === 'string'
              ? { driveType: parsed.DriveType, fileSystem: parsed.FileSystem }
              : null
          );
        } catch {
          resolve(null);
        }
      }
    );
  });
}

type SweepFs = Pick<typeof fsPromises, 'readdir' | 'rm' | 'rmdir' | 'lstat'>;

const USER_DIR = /^[0-9a-f]{32}$/;
const ENTRY = /^[0-9a-f]{32}-[0-9a-f]{64}\.hdc$/;
const TEMP = /^[0-9a-f]{32}-[0-9a-f]{64}\.hdc\.[0-9a-f]{16}\.tmp$/;

/**
 * Removes HyperDrive's own cache files from a cache root the agent no longer uses (an old folder after
 * a change, the pre-Batch-15 Roaming cache). Only `v1\<32 hex>\<chunk>.hdc|.tmp` regular files are
 * deleted; anything else is left alone, and directories are removed only when empty. Never follows
 * links. The agent must not be using this root.
 */
export async function sweepCacheRoot(root: string, fs: SweepFs = fsPromises): Promise<{ removed: number; failed: number }> {
  const result = { removed: 0, failed: 0 };
  const v1 = join(root, 'v1');
  let users: string[];
  try {
    users = await fs.readdir(v1);
  } catch {
    return result;
  }
  for (const user of users.filter((name) => USER_DIR.test(name))) {
    const dir = join(v1, user);
    let names: string[];
    try {
      if (!(await fs.lstat(dir)).isDirectory()) continue;
      names = await fs.readdir(dir);
    } catch {
      continue;
    }
    for (const name of names.filter((n) => ENTRY.test(n) || TEMP.test(n))) {
      const file = join(dir, name);
      try {
        if (!(await fs.lstat(file)).isFile()) continue;
        await fs.rm(file, { force: true });
        result.removed += 1;
      } catch {
        result.failed += 1;
      }
    }
    await fs.rmdir(dir).catch(() => undefined); // only when empty
  }
  await fs.rmdir(v1).catch(() => undefined);
  await fs.rmdir(root).catch(() => undefined);
  return result;
}
