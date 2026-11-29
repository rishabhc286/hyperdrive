import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_STREAMING_SETTINGS, isValidStreamingSettings } from '../../shared/streaming';
import { StreamingSettingsStore, type FsLike, type StreamingAgentPort } from './streaming-settings';

const MIB = 1024 * 1024;

function memoryFs(initial?: string) {
  const files = new Map<string, string>();
  if (initial !== undefined) files.set('/s.json', initial);
  const mocks = {
    readFile: vi.fn(async (p: string) => {
      const v = files.get(p);
      if (v === undefined) throw new Error('ENOENT');
      return v;
    }),
    writeFile: vi.fn(async (p: string, d: string) => void files.set(p, d)),
    rename: vi.fn(async (a: string, b: string) => {
      files.set(b, files.get(a) ?? '');
      files.delete(a);
    }),
    mkdir: vi.fn(async () => undefined)
  };
  return { files, mocks, fs: mocks as unknown as FsLike };
}

function agentPort(ready = true): StreamingAgentPort & { post: ReturnType<typeof vi.fn> } {
  return {
    ready: () => ready,
    post: vi.fn(async () => ({ status: 200, body: new Uint8Array() })),
    status: async () => ({
      reads: { streaming: { enabled: true, bytesRequested: 10, bytesFromBuffer: 4, readAheadBytesFetched: 8, readAheadBytesWasted: 1, bytesHeld: 2, readAheadBackoffs: 0, token: 'x' } }
    })
  };
}

describe('streaming settings (Batch 10.5)', () => {
  it('validates the ADR 0006 bounds like the agent does', () => {
    expect(isValidStreamingSettings(DEFAULT_STREAMING_SETTINGS)).toBe(true);
    const ok = { enabled: false, bufferBytesPerHandle: 8 * MIB, bufferBytesTotal: 32 * MIB, readAheadBytes: 0, tailPrefetch: true };
    expect(isValidStreamingSettings(ok)).toBe(true);
    for (const bad of [
      { ...ok, bufferBytesPerHandle: 4 * MIB },
      { ...ok, bufferBytesPerHandle: 512 * MIB, bufferBytesTotal: 1024 * MIB },
      { ...ok, bufferBytesTotal: 2048 * MIB },
      { ...ok, bufferBytesPerHandle: 64 * MIB, bufferBytesTotal: 32 * MIB },
      { ...ok, readAheadBytes: 5 * MIB },
      { ...ok, readAheadBytes: -1 },
      { ...ok, readAheadBytes: 1.5 },
      { ...ok, enabled: 'yes' },
      { ...ok, tailPrefetch: 1 },
      { ...ok, path: 'C:\\' },
      { enabled: true }
    ]) {
      expect(isValidStreamingSettings(bad)).toBe(false);
    }
  });

  it('defaults on, persists a change and pushes it to the agent right away', async () => {
    const m = memoryFs();
    const agent = agentPort();
    const store = new StreamingSettingsStore('/s.json', agent, m.fs);
    expect(await store.settings()).toEqual(DEFAULT_STREAMING_SETTINGS);
    const off = { ...DEFAULT_STREAMING_SETTINGS, enabled: false };
    const result = await store.set(off);
    expect(result.ok && result.value.settings.enabled).toBe(false);
    expect(agent.post).toHaveBeenCalledWith('/local/v1/vfs/streaming', off, 5_000);
    expect(JSON.parse(m.files.get('/s.json') ?? '{}')).toEqual({ v: 1, settings: off });
    const reloaded = new StreamingSettingsStore('/s.json', agentPort(), m.fs);
    expect((await reloaded.settings()).enabled).toBe(false);
  });

  it('keeps settings saved before Batch 10.7 and adds tail prefetch (on); can switch it off', async () => {
    const legacy = { enabled: true, bufferBytesPerHandle: 32 * MIB, bufferBytesTotal: 128 * MIB, readAheadBytes: 8 * MIB };
    const m = memoryFs(JSON.stringify({ v: 1, settings: legacy }));
    const agent = agentPort();
    const store = new StreamingSettingsStore('/s.json', agent, m.fs);
    expect(await store.settings()).toEqual({ ...legacy, tailPrefetch: true });
    const off = { ...legacy, tailPrefetch: false };
    await store.set(off);
    expect(agent.post).toHaveBeenCalledWith('/local/v1/vfs/streaming', off, 5_000);
    expect(JSON.parse(m.files.get('/s.json') ?? '{}')).toEqual({ v: 1, settings: off });
  });

  it('refuses invalid values without saving or pushing, and ignores a tampered file', async () => {
    const m = memoryFs(JSON.stringify({ v: 1, settings: { ...DEFAULT_STREAMING_SETTINGS, bufferBytesTotal: 64 * 1024 * MIB } }));
    const agent = agentPort();
    const store = new StreamingSettingsStore('/s.json', agent, m.fs);
    expect(await store.settings()).toEqual(DEFAULT_STREAMING_SETTINGS);
    expect(await store.set({ ...DEFAULT_STREAMING_SETTINGS, readAheadBytes: 100 * MIB })).toEqual({ ok: false, error: 'invalid-request' });
    expect(agent.post).not.toHaveBeenCalled();
    expect(m.mocks.writeFile).not.toHaveBeenCalled();
  });

  it('reports only the byte counters, and none while the agent is down', async () => {
    const store = new StreamingSettingsStore('/s.json', agentPort(), memoryFs().fs);
    const status = await store.getStatus();
    expect(status.ok && status.value.counters).toEqual({
      bytesRequested: 10,
      bytesFromBuffer: 4,
      readAheadBytesFetched: 8,
      readAheadBytesWasted: 1,
      bytesHeld: 2,
      readAheadBackoffs: 0,
      tailPrefetchBytes: 0,
      tailPrefetchBytesWasted: 0
    });
    const down = new StreamingSettingsStore('/s.json', agentPort(false), memoryFs().fs);
    const s = await down.getStatus();
    expect(s.ok && s.value.counters).toBeNull();
    expect(await down.apply()).toBe(false);
  });
});
