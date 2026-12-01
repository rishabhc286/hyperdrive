/**
 * Local chunk cache (Batch 7; settings and cleanup Batch 15): what the renderer may see. Never keys or
 * tokens. The only path shown is the cache folder itself, which the user chose (or the default).
 */

export const CACHE_CHUNK_BYTES = 4 * 1024 * 1024;
/** Default disk budget: 5 GiB = 5,368,709,120 bytes. */
export const DEFAULT_CACHE_BUDGET = 5 * 1024 * 1024 * 1024;
export const MIN_CACHE_BUDGET = 256 * 1024 * 1024;
export const MAX_CACHE_BUDGET = 1024 * 1024 * 1024 * 1024;
const MIB = 1024 * 1024;

/** 0 turns the disk cache off; otherwise 256 MiB – 1 TiB, whole bytes. */
export function isValidCacheBudget(bytes: unknown): bytes is number {
  return (
    typeof bytes === 'number' &&
    Number.isSafeInteger(bytes) &&
    (bytes === 0 || (bytes >= MIN_CACHE_BUDGET && bytes <= MAX_CACHE_BUDGET))
  );
}

/** Why a requested limit was changed before it was applied. */
export type CacheBudgetClamp = 'min' | 'max' | 'disk';

export interface CacheBudgetDecision {
  readonly bytes: number;
  readonly clamped: CacheBudgetClamp | null;
}

/**
 * Batch 15: the limit actually applied for a requested one. 0 stays Off. Anything else is kept within
 * 256 MiB – 1 TiB and within what the cache drive can hold (`diskCapBytes` = the cache's current size
 * plus the drive's free space, null when unknown), rounded down to whole MiB. Returns null when the
 * drive can't hold even the 256 MiB minimum.
 */
export function clampCacheBudget(requested: number, diskCapBytes: number | null): CacheBudgetDecision | null {
  if (!Number.isFinite(requested) || requested < 0) return null;
  if (requested === 0) return { bytes: 0, clamped: null };
  let bytes = Math.floor(requested / MIB) * MIB;
  let clamped: CacheBudgetClamp | null = null;
  if (bytes < MIN_CACHE_BUDGET) {
    bytes = MIN_CACHE_BUDGET;
    clamped = 'min';
  } else if (bytes > MAX_CACHE_BUDGET) {
    bytes = MAX_CACHE_BUDGET;
    clamped = 'max';
  }
  if (diskCapBytes !== null) {
    const cap = Math.floor(Math.min(diskCapBytes, MAX_CACHE_BUDGET) / MIB) * MIB;
    if (cap < MIN_CACHE_BUDGET) return null;
    if (bytes > cap) {
      bytes = cap;
      clamped = 'disk';
    }
  }
  return { bytes, clamped };
}

/** Why a read did not use the cache at all. */
export const BYPASS_REASONS = [
  'provider_not_version_bound',
  'version_unknown',
  'cache_key_unavailable',
  'cache_disabled',
  'cache_folder_unavailable'
] as const;
export type CacheBypassReason = (typeof BYPASS_REASONS)[number];

/** Why fetched (and served) bytes were not stored. */
export const NOT_ADMITTED_REASONS = [
  'revision_unconfirmed',
  'cache_full',
  'cache_invalidated',
  'cache_error',
  'cache_disabled',
  'low_disk',
  'cache_folder_unavailable'
] as const;
export type CacheNotAdmittedReason = (typeof NOT_ADMITTED_REASONS)[number];

export type CacheOutcome = 'hit' | 'miss' | 'partial' | 'bypass' | 'none';

export interface CacheCounters {
  readonly hits: number;
  readonly misses: number;
  readonly notAdmitted: number;
  readonly evictions: number;
  readonly corruptions: number;
  readonly bytesRequested: number;
  readonly providerBytesFetched: number;
  readonly bytesServedFromCache: number;
}

export type CacheDisabledReason =
  | 'key-unavailable'
  | 'key-protection-unavailable'
  | 'disabled-by-budget'
  | 'low-disk'
  | 'folder-unavailable'
  | 'agent-unavailable'
  | 'signed-out';

export interface CacheDiskView {
  readonly freeBytes: number;
  readonly totalBytes: number;
  /** Space the cache always leaves free on this drive: 5 % of the drive, at least 2 GiB and at most 10 GiB. */
  readonly reserveBytes: number;
}

export interface CacheStatusView {
  /** Whether new eligible reads are cached right now. */
  readonly enabled: boolean;
  readonly disabledReason: CacheDisabledReason | null;
  /** Whether Windows-protected key storage exists on this PC (no protection → no disk cache). */
  readonly keyProtection: 'available' | 'unavailable';
  readonly budgetBytes: number;
  /** Actual encrypted .hdc bytes (ciphertext + 32 B per chunk), not logical file bytes. */
  readonly encryptedBytesOnDisk: number;
  readonly tempBytes: number;
  readonly entryCount: number;
  readonly overBudgetBytes: number;
  /** Agent process lifetime: reset when the agent restarts. */
  readonly counters: CacheCounters;
  readonly bypasses: Readonly<Partial<Record<CacheBypassReason, number>>>;
  readonly lastCleanup: { readonly scope: string; readonly removed: number; readonly failed: number } | null;
  /** Batch 15: where the cache lives. */
  readonly folder: { readonly path: string; readonly isDefault: boolean };
  /** Free space on the cache drive; null when the drive can't be reached. */
  readonly disk: CacheDiskView | null;
  /** Caching is paused because the cache drive is nearly full (reads still work). */
  readonly lowDisk: boolean;
}

export interface CacheBudgetResult {
  readonly status: CacheStatusView;
  readonly requestedBytes: number;
  readonly appliedBytes: number;
  readonly clamped: CacheBudgetClamp | null;
}

/** What changing the cache folder did (the old cache is cleared, never moved; ADR 0011). */
export interface CacheFolderResult {
  readonly changed: boolean;
  readonly path: string;
  readonly isDefault: boolean;
  /** Chunk files deleted from the old folder, and those that couldn't be (retried later). */
  readonly removed: number;
  readonly failed: number;
  /** The drive was unmounted to switch folders; mount it again when ready. */
  readonly driveUnmounted: boolean;
}

export type CacheResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: CacheError };
export type CacheError =
  | 'agent-unavailable'
  | 'signed-out'
  | 'invalid-request'
  | 'not-enough-disk'
  | 'folder-not-allowed'
  | 'folder-not-writable'
  | 'unknown';

export interface CacheApi {
  getStatus(): Promise<CacheResult<CacheStatusView>>;
  /** Out-of-range values are clamped (min 256 MiB, max 1 TiB, free disk) and the result says so. */
  setBudget(input: { budgetBytes: number }): Promise<CacheResult<CacheBudgetResult>>;
  /** Deletes the cached chunks. The renderer must confirm with the user first. */
  clear(): Promise<CacheResult<{ removed: number; failed: number }>>;
  /**
   * Opens the folder picker in the main process (or, with `useDefault`, goes back to the default
   * folder). The renderer confirms first: the current cache is deleted and the drive unmounted.
   */
  changeFolder(input: { useDefault: boolean }): Promise<CacheResult<CacheFolderResult>>;
}

export const CacheIpcChannel = {
  getStatus: 'hyperdrive:cache:get-status',
  setBudget: 'hyperdrive:cache:set-budget',
  clear: 'hyperdrive:cache:clear',
  changeFolder: 'hyperdrive:cache:change-folder'
} as const;
