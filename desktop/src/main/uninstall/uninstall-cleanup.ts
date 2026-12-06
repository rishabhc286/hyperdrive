import { promises as fsPromises } from 'node:fs';
import { dirname, join } from 'node:path';
import { readProfileId } from '../accounts/profile';
import { CacheKeyStore } from '../storage/cache-key-store';
import { cacheRootFor, defaultCacheRoot, sweepCacheRoot } from '../storage/cache-folder';
import { CacheSettings } from '../storage/cache-settings';
import { cleanupLegacyFiles, type LegacyCleanupReport } from '../storage/legacy-cleanup';

/**
 * Batch 18: what the uninstaller asks the installed app to clean up before its files are removed.
 * The uninstaller starts `HyperDrive.exe --hyperdrive-uninstall-cleanup [--delete-cache]` and waits.
 * This mode opens no window, starts no agent or drive, and contacts nothing; it only removes files
 * through the same tested code the app uses (Batch 15 legacy cleanup and cache sweep), so the format
 * checks live in one place. Deleting sign-ins, settings and logs (the whole %APPDATA%\HyperDrive) is
 * done by the uninstaller afterwards, once this process has exited.
 */
export const UNINSTALL_CLEANUP_FLAG = '--hyperdrive-uninstall-cleanup';
export const DELETE_CACHE_FLAG = '--delete-cache';

type CleanupFs = Pick<typeof fsPromises, 'open' | 'readdir' | 'rm' | 'rmdir' | 'lstat' | 'readFile' | 'writeFile' | 'rename' | 'mkdir'>;

export interface UninstallCleanupOptions {
  /** Electron userData (%APPDATA%\HyperDrive). */
  readonly userData: string;
  /** %LOCALAPPDATA% (the default cache lives in %LOCALAPPDATA%\HyperDrive\cache). */
  readonly localAppData: string | undefined;
  readonly deleteCache: boolean;
  readonly fs?: CleanupFs;
}

export interface UninstallCleanupReport {
  readonly legacy: LegacyCleanupReport;
  /** Cache files removed (0 when the cache is kept). */
  readonly cacheFiles: number;
  readonly failed: number;
}

export function parseUninstallArgs(argv: readonly string[]): { readonly deleteCache: boolean } | null {
  if (!argv.includes(UNINSTALL_CLEANUP_FLAG)) return null;
  return { deleteCache: argv.includes(DELETE_CACHE_FLAG) };
}

/** Removes a folder only when it is empty (never recursive). */
async function removeIfEmpty(dir: string, fs: CleanupFs): Promise<void> {
  await fs.rmdir(dir).catch(() => undefined);
}

export async function runUninstallCleanup(options: UninstallCleanupOptions): Promise<UninstallCleanupReport> {
  const fs = options.fs ?? fsPromises;
  const defaultRoot = defaultCacheRoot(options.localAppData, options.userData);
  const settings = new CacheSettings(join(options.userData, 'cache-settings.json'), fs);
  const chosenFolder = await settings.cacheFolder().catch(() => null);
  const currentRoot = cacheRootFor(chosenFolder, defaultRoot);
  const profileId = await readProfileId(join(options.userData, 'profile.json'), fs);

  // Old-format files from earlier versions are always removed (Batch 15 list, exact formats only).
  const legacy = await cleanupLegacyFiles({
    userData: options.userData,
    currentKeyFile: profileId ? CacheKeyStore.fileNameFor(profileId) : null,
    currentCacheRoot: currentRoot,
    fs
  });

  let cacheFiles = 0;
  let failed = legacy.failed;
  if (options.deleteCache) {
    const roots = [currentRoot, ...(currentRoot.toLowerCase() === defaultRoot.toLowerCase() ? [] : [defaultRoot])];
    for (const root of roots) {
      const swept = await sweepCacheRoot(root, fs);
      cacheFiles += swept.removed; // the sweep also removes its folders when they are empty
      failed += swept.failed;
    }
    // %LOCALAPPDATA%\HyperDrive, when nothing else is left in it.
    if (options.localAppData) await removeIfEmpty(dirname(defaultRoot), fs);
  }
  return { legacy, cacheFiles, failed };
}
