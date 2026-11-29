/**
 * Batch 10.5 streaming settings (ADR 0006): a memory-only read buffer per open file and bounded
 * sequential read-ahead in the local agent. What the renderer may see: settings and byte counters
 * only, never file bytes, names, paths or tokens. Bounds mirror the agent's StreamingSettings.
 */

const MIB = 1024 * 1024;

export interface StreamingSettingsView {
  readonly enabled: boolean;
  readonly bufferBytesPerHandle: number;
  readonly bufferBytesTotal: number;
  readonly readAheadBytes: number;
  /** Batch 10.7: fetch the end of an MP4-family video once per open (small fixed cap). */
  readonly tailPrefetch: boolean;
}

export const DEFAULT_STREAMING_SETTINGS: StreamingSettingsView = {
  enabled: true,
  bufferBytesPerHandle: 64 * MIB,
  bufferBytesTotal: 256 * MIB,
  readAheadBytes: 16 * MIB,
  tailPrefetch: true
};

export const STREAMING_BOUNDS = {
  perHandle: { min: 8 * MIB, max: 256 * MIB },
  total: { min: 32 * MIB, max: 1024 * MIB },
  readAhead: { min: 0, max: 64 * MIB }
} as const;

/** Whole bytes, within bounds; per-file ≤ total; read-ahead ≤ half the per-file limit. */
export function isValidStreamingSettings(value: unknown): value is StreamingSettingsView {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  const keys = Object.keys(v).sort().join(',');
  if (keys !== 'bufferBytesPerHandle,bufferBytesTotal,enabled,readAheadBytes,tailPrefetch') return false;
  const { enabled, bufferBytesPerHandle: h, bufferBytesTotal: t, readAheadBytes: r, tailPrefetch } = v;
  const int = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n);
  return (
    typeof enabled === 'boolean' &&
    typeof tailPrefetch === 'boolean' &&
    int(h) &&
    int(t) &&
    int(r) &&
    h >= STREAMING_BOUNDS.perHandle.min &&
    h <= STREAMING_BOUNDS.perHandle.max &&
    t >= STREAMING_BOUNDS.total.min &&
    t <= STREAMING_BOUNDS.total.max &&
    h <= t &&
    r >= STREAMING_BOUNDS.readAhead.min &&
    r <= STREAMING_BOUNDS.readAhead.max &&
    r <= h / 2
  );
}

/** Settings saved before Batch 10.7 have no tailPrefetch: they keep their values with the default (on). */
export function normalizeStoredStreamingSettings(value: unknown): StreamingSettingsView | null {
  if (isValidStreamingSettings(value)) return value;
  if (typeof value === 'object' && value !== null && !('tailPrefetch' in value)) {
    const upgraded = { ...(value as Record<string, unknown>), tailPrefetch: true };
    if (isValidStreamingSettings(upgraded)) return upgraded;
  }
  return null;
}

/** Agent process lifetime counters (reset when the agent restarts). */
export interface StreamingCounters {
  /** Bytes the drive asked for while streaming was on. */
  readonly bytesRequested: number;
  /** Of those, answered from the memory buffer without waiting for the provider. */
  readonly bytesFromBuffer: number;
  readonly readAheadBytesFetched: number;
  /** Read ahead but dropped unread (seek away, close, eviction). */
  readonly readAheadBytesWasted: number;
  /** Memory held right now by all buffers. */
  readonly bytesHeld: number;
  readonly readAheadBackoffs: number;
  /** Batch 10.7: fetched by tail prefetch, and of that dropped unread. */
  readonly tailPrefetchBytes: number;
  readonly tailPrefetchBytesWasted: number;
}

export interface StreamingStatusView {
  readonly settings: StreamingSettingsView;
  /** Null while the agent isn't running. */
  readonly counters: StreamingCounters | null;
}

export type StreamingResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: StreamingError };
export type StreamingError = 'invalid-request' | 'agent-unavailable' | 'unknown';

export interface StreamingApi {
  getStatus(): Promise<StreamingResult<StreamingStatusView>>;
  /** Saved, then applied to the agent right away when it runs (buffers are dropped on change). */
  setSettings(input: StreamingSettingsView): Promise<StreamingResult<StreamingStatusView>>;
}

export const StreamingIpcChannel = {
  getStatus: 'hyperdrive:streaming:get-status',
  setSettings: 'hyperdrive:streaming:set-settings'
} as const;
