import { promises as fsPromises } from 'node:fs';
import { dirname } from 'node:path';
import {
  DEFAULT_STREAMING_SETTINGS,
  isValidStreamingSettings,
  normalizeStoredStreamingSettings,
  type StreamingCounters,
  type StreamingResult,
  type StreamingSettingsView,
  type StreamingStatusView
} from '../../shared/streaming';

export type FsLike = Pick<typeof fsPromises, 'readFile' | 'writeFile' | 'rename' | 'mkdir'>;

export interface StreamingAgentPort {
  /** Whether the agent is running (settings are pushed again before every mount anyway). */
  ready(): boolean;
  post(path: '/local/v1/vfs/streaming', body: unknown, timeoutMs?: number): Promise<{ status: number; body: Uint8Array }>;
  /** GET /local/v1/vfs/status body, or throws. */
  status(): Promise<unknown>;
}

/**
 * Batch 10.5: persisted streaming settings (not secrets) and their delivery to the agent. The agent
 * starts with its own safe defaults; the desktop pushes the user's settings before every mount and
 * whenever they change. Invalid or unreadable files fall back to the defaults.
 */
export class StreamingSettingsStore {
  private current: StreamingSettingsView | null = null;

  constructor(
    private readonly file: string,
    private readonly agent: StreamingAgentPort,
    private readonly fs: FsLike = fsPromises
  ) {}

  async settings(): Promise<StreamingSettingsView> {
    if (this.current) return this.current;
    let loaded: StreamingSettingsView = DEFAULT_STREAMING_SETTINGS;
    try {
      const parsed = JSON.parse(await this.fs.readFile(this.file, 'utf8')) as { v?: unknown; settings?: unknown };
      const normalized = parsed.v === 1 ? normalizeStoredStreamingSettings(parsed.settings) : null;
      if (normalized) loaded = normalized;
    } catch {
      // missing or unreadable: defaults
    }
    this.current = loaded;
    return loaded;
  }

  /** Sends the saved settings to the agent; true when it accepted them. */
  async apply(): Promise<boolean> {
    if (!this.agent.ready()) return false;
    try {
      const response = await this.agent.post('/local/v1/vfs/streaming', await this.settings(), 5_000);
      return response.status === 200;
    } catch {
      return false;
    }
  }

  async getStatus(): Promise<StreamingResult<StreamingStatusView>> {
    return { ok: true, value: { settings: await this.settings(), counters: await this.counters() } };
  }

  async set(next: StreamingSettingsView): Promise<StreamingResult<StreamingStatusView>> {
    if (!isValidStreamingSettings(next)) return { ok: false, error: 'invalid-request' };
    const value: StreamingSettingsView = {
      enabled: next.enabled,
      bufferBytesPerHandle: next.bufferBytesPerHandle,
      bufferBytesTotal: next.bufferBytesTotal,
      readAheadBytes: next.readAheadBytes,
      tailPrefetch: next.tailPrefetch
    };
    await this.fs.mkdir(dirname(this.file), { recursive: true });
    await this.fs.writeFile(`${this.file}.tmp`, JSON.stringify({ v: 1, settings: value }), 'utf8');
    await this.fs.rename(`${this.file}.tmp`, this.file);
    this.current = value;
    await this.apply();
    return this.getStatus();
  }

  private async counters(): Promise<StreamingCounters | null> {
    if (!this.agent.ready()) return null;
    try {
      return parseCounters(await this.agent.status());
    } catch {
      return null;
    }
  }
}

function parseCounters(body: unknown): StreamingCounters | null {
  const streaming = (body as { reads?: { streaming?: Record<string, unknown> } } | null)?.reads?.streaming;
  if (!streaming) return null;
  const n = (key: string): number => {
    const value = streaming[key];
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
  };
  return {
    bytesRequested: n('bytesRequested'),
    bytesFromBuffer: n('bytesFromBuffer'),
    readAheadBytesFetched: n('readAheadBytesFetched'),
    readAheadBytesWasted: n('readAheadBytesWasted'),
    bytesHeld: n('bytesHeld'),
    readAheadBackoffs: n('readAheadBackoffs'),
    tailPrefetchBytes: n('tailPrefetchBytes'),
    tailPrefetchBytesWasted: n('tailPrefetchBytesWasted')
  };
}
