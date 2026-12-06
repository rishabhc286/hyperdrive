import { randomUUID } from 'node:crypto';
import { promises as fsPromises } from 'node:fs';
import { dirname } from 'node:path';
import { UUID } from '../../shared/storage';

type FsLike = Pick<typeof fsPromises, 'readFile' | 'writeFile' | 'rename' | 'mkdir'>;

/**
 * Batch 14 (model C, ADR 0011): a random local profile id per Windows user. It replaces the old
 * HyperDrive account id as the cache key owner and the drive's user id. Not secret, not derived from
 * anything; stored in `%APPDATA%\HyperDrive\profile.json`.
 */
export async function loadOrCreateProfileId(
  filePath: string,
  fs: FsLike = fsPromises,
  newId: () => string = randomUUID
): Promise<string> {
  return (await readProfileId(filePath, fs)) ?? replaceProfileId(filePath, fs, newId);
}

/** The stored profile id, or null when missing or unreadable (never creates one; Batch 18 uninstall). */
export async function readProfileId(filePath: string, fs: Pick<FsLike, 'readFile'> = fsPromises): Promise<string | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(filePath, 'utf8')) as { v?: unknown; id?: unknown };
    if (parsed.v === 1 && typeof parsed.id === 'string' && UUID.test(parsed.id)) return parsed.id;
  } catch {
    // missing or unreadable
  }
  return null;
}

/** Batch 15, "Remove all accounts": a new random profile id, so nothing of the old one is reused. */
export async function replaceProfileId(
  filePath: string,
  fs: FsLike = fsPromises,
  newId: () => string = randomUUID
): Promise<string> {
  const id = newId();
  await fs.mkdir(dirname(filePath), { recursive: true });
  const temp = `${filePath}.tmp`;
  await fs.writeFile(temp, JSON.stringify({ v: 1, id }), { encoding: 'utf8', mode: 0o600 });
  await fs.rename(temp, filePath);
  return id;
}
