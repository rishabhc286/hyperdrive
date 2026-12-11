import type { CacheApi, CacheStatusView } from '../src/shared/cache';
import type { VirtualDriveApi, VirtualDriveStatus } from '../src/shared/vfs';
import { DEFAULT_STREAMING_SETTINGS, type StreamingApi, type StreamingSettingsView } from '../src/shared/streaming';
import { act } from '@testing-library/react';
import { vi } from 'vitest';
import type { HyperdriveApi } from '../src/shared/api';
import type { StorageApi } from '../src/shared/storage';
import type { AgentApi, AgentStatus } from '../src/shared/agent';
import type { AppearanceApi } from '../src/shared/appearance';
import type { DiagnosticsApi } from '../src/shared/diagnostics';
import type { UpdatesApi, UpdateStatus } from '../src/shared/updates';

/** A fake preload bridge (Batch 14: no HyperDrive sign-in and no backend health). */
export function createMockApi() {
  const storage = createMockStorage();
  const agent = createMockAgent();
  const cache = createMockCache();
  const vfs = createMockVfs();
  const streaming = createMockStreaming();
  const appearance = { setTheme: vi.fn<AppearanceApi['setTheme']>(() => Promise.resolve(null)) };
  const diagnostics = createMockDiagnostics();
  const updates = createMockUpdates();

  const api: HyperdriveApi = {
    storage,
    agent: agent.api,
    cache,
    vfs: vfs.api,
    streaming,
    appearance,
    diagnostics,
    updates: updates.api
  };

  return { api, storage, agent, cache, vfs, streaming, appearance, diagnostics, updates };
}

/** Batch 17: fake diagnostics bridge (no log text ever reaches the renderer). */
export function createMockDiagnostics() {
  let debugLogging = false;
  return {
    getStatus: vi.fn<DiagnosticsApi['getStatus']>(() => Promise.resolve({ debugLogging, debugActive: false })),
    setDebugLogging: vi.fn<DiagnosticsApi['setDebugLogging']>((input) =>
      Promise.resolve({ debugLogging: (debugLogging = input.enabled), debugActive: false })
    ),
    copyLogForSupport: vi.fn<DiagnosticsApi['copyLogForSupport']>(() => Promise.resolve({ ok: true, value: { lines: 42 } })),
    openLogsFolder: vi.fn<DiagnosticsApi['openLogsFolder']>(() => Promise.resolve({ ok: true, value: null }))
  };
}

/** Batch 20: fake update check; `emit` simulates a main-process push. */
export function createMockUpdates(initial: Partial<UpdateStatus> = {}) {
  let listener: ((s: UpdateStatus) => void) | null = null;
  let current: UpdateStatus = {
    currentVersion: '0.1.1', enabled: true, state: 'unknown', latestVersion: null, hasReleaseNotes: false, checking: false, lastCheckFailed: false, ...initial
  };
  const emit = (next: Partial<UpdateStatus>): UpdateStatus => {
    current = { ...current, ...next };
    listener?.(current);
    return current;
  };
  const api = {
    getStatus: vi.fn<UpdatesApi['getStatus']>(() => Promise.resolve(current)),
    checkNow: vi.fn<UpdatesApi['checkNow']>(() => Promise.resolve(emit({ state: 'up-to-date', latestVersion: '0.1.1' }))),
    setEnabled: vi.fn<UpdatesApi['setEnabled']>((input) => Promise.resolve(emit({ enabled: input.enabled }))),
    openDownloadPage: vi.fn<UpdatesApi['openDownloadPage']>(() => Promise.resolve(true)),
    openReleaseNotes: vi.fn<UpdatesApi['openReleaseNotes']>(() => Promise.resolve(true)),
    onChange: vi.fn<UpdatesApi['onChange']>((l) => {
      listener = l;
      return () => {
        listener = null;
      };
    })
  };
  return { api, emit };
}

/** Fake storage bridge; every method resolves with an empty success unless a test overrides it. */
export const CACHE_READY: CacheStatusView = {
  enabled: true,
  disabledReason: null,
  keyProtection: 'available',
  budgetBytes: 5 * 1024 * 1024 * 1024,
  encryptedBytesOnDisk: 8 * 1024 * 1024 + 64,
  tempBytes: 0,
  entryCount: 2,
  overBudgetBytes: 0,
  counters: {
    hits: 3,
    misses: 2,
    notAdmitted: 0,
    evictions: 1,
    corruptions: 0,
    bytesRequested: 5000,
    providerBytesFetched: 8388608,
    bytesServedFromCache: 3000
  },
  bypasses: { provider_not_version_bound: 4 },
  lastCleanup: null,
  folder: { path: 'C:\\Users\\me\\AppData\\Local\\HyperDrive\\cache', isDefault: true },
  disk: { freeBytes: 200 * 1024 * 1024 * 1024, totalBytes: 1000 * 1024 * 1024 * 1024, reserveBytes: 10 * 1024 * 1024 * 1024 },
  lowDisk: false
};

export const VFS_READY: VirtualDriveStatus = {
  state: 'ready',
  driveLetter: 'H',
  phase: null,
  error: null,
  prerequisite: null,
  activity: null
};

/** Fake virtual-drive bridge; `emit` simulates a main-process status push. */
export function createMockVfs(initial: VirtualDriveStatus = VFS_READY) {
  let listener: ((s: VirtualDriveStatus) => void) | null = null;
  let current = initial;
  let autoStart = false;
  const api = {
    getStatus: vi.fn<VirtualDriveApi['getStatus']>(() => Promise.resolve(current)),
    mount: vi.fn<VirtualDriveApi['mount']>(() =>
      Promise.resolve(
        (current = {
          ...current,
          state: 'mounted',
          phase: 'mounted',
          activity: { openFiles: 0, reads: 0, bytesReturned: 0, providerBytes: 0, cacheBytes: 0, lastIssue: null }
        })
      )
    ),
    unmount: vi.fn<VirtualDriveApi['unmount']>(() => Promise.resolve((current = { ...current, state: 'ready', phase: null, activity: null }))),
    openInExplorer: vi.fn<VirtualDriveApi['openInExplorer']>(() => Promise.resolve({ ok: true, value: null })),
    setDriveLetter: vi.fn<VirtualDriveApi['setDriveLetter']>((input) =>
      Promise.resolve({ ok: true, value: (current = { ...current, driveLetter: input.letter }) })
    ),
    onChange: vi.fn<VirtualDriveApi['onChange']>((l) => {
      listener = l;
      return () => {
        listener = null;
      };
    }),
    getAutoStart: vi.fn<VirtualDriveApi['getAutoStart']>(() => Promise.resolve(autoStart)),
    setAutoStart: vi.fn<VirtualDriveApi['setAutoStart']>((input) => Promise.resolve((autoStart = input.enabled)))
  };
  return {
    api,
    set(next: VirtualDriveStatus) {
      current = next;
    },
    emit(next: VirtualDriveStatus) {
      current = next;
      listener?.(next);
    }
  };
}

export function createMockCache() {
  return {
    getStatus: vi.fn<CacheApi['getStatus']>(() => Promise.resolve({ ok: true, value: CACHE_READY })),
    setBudget: vi.fn<CacheApi['setBudget']>((input) =>
      Promise.resolve({
        ok: true,
        value: {
          status: { ...CACHE_READY, budgetBytes: input.budgetBytes },
          requestedBytes: input.budgetBytes,
          appliedBytes: input.budgetBytes,
          clamped: null
        }
      })
    ),
    clear: vi.fn<CacheApi['clear']>(() => Promise.resolve({ ok: true, value: { removed: 2, failed: 0 } })),
    changeFolder: vi.fn<CacheApi['changeFolder']>(() =>
      Promise.resolve({
        ok: true,
        value: { changed: true, path: 'D:\\Data\\HyperDrive cache', isDefault: false, removed: 3, failed: 0, driveUnmounted: true }
      })
    )
  };
}

export function createMockStorage() {
  return {
    listAccounts: vi.fn<StorageApi['listAccounts']>(() => Promise.resolve({ ok: true, value: [] })),
    listProviders: vi.fn<StorageApi['listProviders']>(() =>
      Promise.resolve({
        ok: true,
        value: [
          { provider: 'GOOGLE_DRIVE', available: true },
          { provider: 'DROPBOX', available: true }
        ]
      })
    ),
    beginConnection: vi.fn<StorageApi['beginConnection']>(() => Promise.resolve({ ok: false, error: 'unknown' })),
    getConnectionStatus: vi.fn<StorageApi['getConnectionStatus']>(() => Promise.resolve({ ok: false, error: 'not-found' })),
    cancelConnection: vi.fn<StorageApi['cancelConnection']>(() => Promise.resolve({ ok: false, error: 'not-found' })),
    listFiles: vi.fn<StorageApi['listFiles']>(() => Promise.resolve({ ok: true, value: { items: [], continuation: null } })),
    getFileMetadata: vi.fn<StorageApi['getFileMetadata']>(() => Promise.resolve({ ok: false, error: 'not-found' })),
    disconnectAccount: vi.fn<StorageApi['disconnectAccount']>(() => Promise.resolve({ ok: true, value: null })),
    revokeAndDisconnect: vi.fn<StorageApi['revokeAndDisconnect']>(() =>
      Promise.resolve({ ok: true, value: { revocation: 'confirmed' as const, reason: 'provider_confirmed', disconnected: true } })
    ),
    verifyFileRead: vi.fn<StorageApi['verifyFileRead']>(() => Promise.resolve({ ok: false, error: 'agent-unavailable' })),
    removeAllAccounts: vi.fn<StorageApi['removeAllAccounts']>(() =>
      Promise.resolve({
        ok: true,
        value: { accountsRemoved: 2, accountFilesFailed: 0, cacheFilesRemoved: 5, cacheFilesFailed: 0, agentReached: true, keysRemoved: true, profileReset: true }
      })
    )
  };
}

export const AGENT_READY: AgentStatus = {
  state: 'ready',
  agentVersion: '0.1.0-SNAPSHOT',
  uptimeMillis: 125_000,
  capabilities: { providerReads: true, rangeReads: true, chunkCache: true, virtualDrive: false, virtualDriveContent: false },
  error: null,
  autoRestartsRemaining: 2
};

/** Fake agent bridge; `push` simulates a status event from the main process. */
export function createMockAgent(initial: AgentStatus = AGENT_READY) {
  let current = initial;
  const listeners = new Set<(s: AgentStatus) => void>();
  const api = {
    getStatus: vi.fn<AgentApi['getStatus']>(() => Promise.resolve(current)),
    restart: vi.fn<AgentApi['restart']>(() => Promise.resolve(current)),
    onStatusChange: vi.fn<AgentApi['onStatusChange']>((l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    })
  };
  return {
    api,
    listeners,
    set(next: AgentStatus) {
      current = next;
    },
    push(next: AgentStatus) {
      current = next;
      act(() => listeners.forEach((l) => l(next)));
    }
  };
}

export function createMockStreaming() {
  let settings: StreamingSettingsView = DEFAULT_STREAMING_SETTINGS;
  const counters = {
    bytesRequested: 0,
    bytesFromBuffer: 0,
    readAheadBytesFetched: 0,
    readAheadBytesWasted: 0,
    bytesHeld: 0,
    readAheadBackoffs: 0,
    tailPrefetchBytes: 0,
    tailPrefetchBytesWasted: 0
  };
  const api = {
    getStatus: vi.fn(async () => ({ ok: true as const, value: { settings, counters } })),
    setSettings: vi.fn(async (next: StreamingSettingsView) => {
      settings = next;
      return { ok: true as const, value: { settings, counters } };
    })
  } satisfies StreamingApi;
  return api;
}
