import { promises as fsPromises } from 'node:fs';
import { join } from 'node:path';
import { sweepCacheRoot } from './cache-folder';

type CleanupFs = Pick<typeof fsPromises, 'open' | 'readdir' | 'rm' | 'rmdir' | 'lstat'>;

export interface LegacyCleanupOptions {
  /** Electron userData (%APPDATA%\HyperDrive). */
  readonly userData: string;
  /** File name of the current profile's cache key (kept), or null when there is no profile yet. */
  readonly currentKeyFile: string | null;
  /** The cache root in use now; the pre-Batch-15 root is swept only when it differs. */
  readonly currentCacheRoot: string;
  readonly fs?: CleanupFs;
}

export interface LegacyCleanupReport {
  readonly oldSignInFile: 'removed' | 'absent' | 'kept-unrecognized' | 'failed';
  readonly oldCacheKeys: number;
  readonly oldCacheFiles: number;
  readonly failed: number;
}

/** `{"v":1,"data":"<base64>"}` and nothing else: the shape of both old DPAPI-wrapped files. */
export function isWrappedV1(text: string): boolean {
  if (text.length > 8192) return false;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return false;
    const keys = Object.keys(parsed);
    const v = (parsed as Record<string, unknown>)['v'];
    const data = (parsed as Record<string, unknown>)['data'];
    return keys.length === 2 && v === 1 && typeof data === 'string' && data.length >= 16 && /^[A-Za-z0-9+/]+={0,2}$/.test(data);
  } catch {
    return false;
  }
}

async function removeIfWrapped(file: string, fs: CleanupFs): Promise<'removed' | 'absent' | 'kept-unrecognized' | 'failed'> {
  // One open handle for the type check, the size check and the read, so the file can't be swapped
  // between checking and reading (CodeQL js/file-system-race).
  let handle: Awaited<ReturnType<CleanupFs['open']>>;
  try {
    handle = await fs.open(file, 'r');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EISDIR' ? 'kept-unrecognized' : 'absent';
  }
  let text: string;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 8192) return 'kept-unrecognized';
    text = await handle.readFile({ encoding: 'utf8' });
  } catch {
    return 'kept-unrecognized';
  } finally {
    await handle.close().catch(() => undefined);
  }
  if (!isWrappedV1(text)) return 'kept-unrecognized';
  try {
    await fs.rm(file, { force: true });
    return 'removed';
  } catch {
    return 'failed';
  }
}

/**
 * Batch 15 (ADR 0010/0011): removes what the pre-model-C app left in %APPDATA%\HyperDrive, only
 * when it matches the old formats exactly; anything unexpected is left in place.
 * - `session\refresh-token.json`: the old HyperDrive sign-in (DPAPI-wrapped; that server is gone).
 * - `cache-keys\<32 hex>.json` other than the current profile's key: keys of the old HyperDrive user
 *   id. The chunks they encrypted are unreadable without them.
 * - The old cache under `agent\cache` (Roaming), now that the cache lives elsewhere.
 * File contents are never logged or returned.
 */
export async function cleanupLegacyFiles(options: LegacyCleanupOptions): Promise<LegacyCleanupReport> {
  const fs = options.fs ?? fsPromises;
  let failed = 0;

  const sessionDir = join(options.userData, 'session');
  const oldSignInFile = await removeIfWrapped(join(sessionDir, 'refresh-token.json'), fs);
  if (oldSignInFile === 'failed') failed += 1;
  await fs.rmdir(sessionDir).catch(() => undefined); // only when empty

  let oldCacheKeys = 0;
  const keysDir = join(options.userData, 'cache-keys');
  // Without a known current profile, no key file is touched (it could be the one in use).
  const names = options.currentKeyFile === null ? [] : await fs.readdir(keysDir).catch(() => [] as string[]);
  for (const name of names) {
    if (!/^[0-9a-f]{32}\.json$/.test(name) || name === options.currentKeyFile) continue;
    const outcome = await removeIfWrapped(join(keysDir, name), fs);
    if (outcome === 'removed') oldCacheKeys += 1;
    if (outcome === 'failed') failed += 1;
  }

  let oldCacheFiles = 0;
  const oldCacheRoot = join(options.userData, 'agent', 'cache');
  if (oldCacheRoot.toLowerCase() !== options.currentCacheRoot.toLowerCase()) {
    const swept = await sweepCacheRoot(oldCacheRoot, fs);
    oldCacheFiles = swept.removed;
    failed += swept.failed;
  }
  return { oldSignInFile, oldCacheKeys, oldCacheFiles, failed };
}

/** For a log line: counts only, never names or contents. */
export function describeLegacyCleanup(report: LegacyCleanupReport): string | null {
  const parts: string[] = [];
  if (report.oldSignInFile === 'removed') parts.push('old sign-in file');
  if (report.oldCacheKeys > 0) parts.push(`${report.oldCacheKeys} old cache key file(s)`);
  if (report.oldCacheFiles > 0) parts.push(`${report.oldCacheFiles} old cache file(s)`);
  if (parts.length === 0 && report.failed === 0) return null;
  return `removed ${parts.length ? parts.join(', ') : 'nothing'}${report.failed ? `; ${report.failed} could not be removed` : ''}`;
}

