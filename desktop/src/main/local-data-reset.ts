import type { RemoveAllResult } from '../shared/storage';

export interface LocalDataResetDeps {
  /** Unmounts the drive (revoking its capability) if it is mounted. */
  readonly unmountDrive: () => Promise<unknown>;
  /** Forgets every account: stored refresh tokens, access tokens, connection attempts. */
  readonly removeAccounts: () => Promise<{ removedIds: string[]; failedFiles: number }>;
  /** Drops every delegated credential in the agent (cancels reads in flight). */
  readonly dropAgentCredentials: () => Promise<void>;
  /** Ends the cache session: the agent deletes the profile's chunks; the wrapped key is deleted. */
  readonly endCache: () => Promise<{ agentReached: boolean; removed: number; failed: number }>;
  /** Deletes every cache key file (also old ones). */
  readonly removeCacheKeys: () => Promise<void>;
  /** Replaces the local profile id with a new random one; returns it. */
  readonly newProfile: () => Promise<string>;
  /** Removes files left by the old (pre-model-C) app, only in their known formats. */
  readonly cleanupLegacy: () => Promise<unknown>;
}

/**
 * Batch 15 (ADR 0010/0011): "Remove all accounts from this PC", the replacement for the old logout.
 * Local only: nothing is revoked at Google or Dropbox (the UI says how to revoke there). Settings that
 * hold no personal data (drive letter, cache size and folder, streaming) are kept.
 *
 * Order matters: the drive goes first so nothing reads while accounts disappear; the cache key is
 * deleted after the agent purged the chunks, so leftover copies (if any) can't be decrypted; a new
 * profile id makes the next cache and drive session start fresh.
 */
export async function removeAllLocalData(deps: LocalDataResetDeps): Promise<RemoveAllResult> {
  await deps.unmountDrive().catch(() => undefined);
  const accounts = await deps.removeAccounts().catch(() => ({ removedIds: [] as string[], failedFiles: 1 }));
  await deps.dropAgentCredentials().catch(() => undefined);
  const cache = await deps.endCache().catch(() => ({ agentReached: false, removed: 0, failed: 0 }));
  let keysRemoved = true;
  await deps.removeCacheKeys().catch(() => {
    keysRemoved = false;
  });
  let profileReset = true;
  await deps.newProfile().catch(() => {
    profileReset = false;
  });
  await deps.cleanupLegacy().catch(() => undefined);
  return {
    accountsRemoved: accounts.removedIds.length,
    accountFilesFailed: accounts.failedFiles,
    cacheFilesRemoved: cache.removed,
    cacheFilesFailed: cache.failed,
    agentReached: cache.agentReached,
    keysRemoved,
    profileReset
  };
}
