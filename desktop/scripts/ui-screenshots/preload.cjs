/*
 * DEV-ONLY (Batch UI-1 screenshots). A fake `window.hyperdrive` bridge with made-up example data, so every
 * screen and state can be captured without real accounts, tokens, the agent or WinFsp. Never shipped:
 * electron-vite builds only src/, and this file is loaded only by scripts/ui-screenshots/main.mjs.
 * The scenario comes from the page's query string (?scenario=...).
 */
const { contextBridge } = require('electron');

const scenario = new URLSearchParams(window.location.search).get('scenario') || 'empty';
const GIB = 1024 * 1024 * 1024;
const MIB = 1024 * 1024;

const ok = (value) => Promise.resolve({ ok: true, value });

const GOOGLE = {
  id: '00000000-0000-4000-8000-000000000001',
  provider: 'GOOGLE_DRIVE',
  displayName: 'Alex Example',
  email: 'alex@example.com',
  status: 'CONNECTED',
  rootType: null,
  connectedAt: '2026-12-01T09:30:00Z',
  lastSuccessAt: null,
  lastErrorCode: null,
  contentReadGranted: true
};
const DROPBOX = { ...GOOGLE, id: '00000000-0000-4000-8000-000000000002', provider: 'DROPBOX', email: 'alex.box@example.com', rootType: 'USER' };

// 'connect-completes': the first status poll reports the Dropbox connection as done.
let connectionDone = false;

function accounts() {
  if (scenario === 'connect-completes') return connectionDone ? [DROPBOX] : [];
  switch (scenario) {
    case 'empty':
    case 'connecting':
      return [];
    case 'accounts':
      return [GOOGLE, { ...DROPBOX, status: 'NEEDS_RECONNECT' }, { ...GOOGLE, id: '00000000-0000-4000-8000-000000000003', email: 'sam@example.com', displayName: null, contentReadGranted: false }];
    default:
      return [GOOGLE, DROPBOX];
  }
}

function vfsStatus() {
  const base = { state: 'ready', driveLetter: 'H', phase: null, error: null, prerequisite: null, activity: null };
  switch (scenario) {
    case 'empty':
    case 'connecting':
      return { ...base, state: 'no-accounts' };
    case 'mounted':
      return { ...base, state: 'mounted', phase: 'mounted', activity: { openFiles: 1, reads: 42, bytesReturned: 18 * MIB, providerBytes: 20 * MIB, cacheBytes: 4 * MIB, lastIssue: null } };
    case 'mounting':
      return { ...base, state: 'mounting', phase: 'volume-created' };
    case 'failed':
      return { ...base, state: 'failed', error: 'drive-letter-in-use' };
    case 'prereq':
      return { ...base, state: 'prerequisite-missing', prerequisite: 'winfsp-missing' };
    default:
      return base;
  }
}

function cacheView() {
  const view = {
    enabled: true,
    disabledReason: null,
    keyProtection: 'available',
    budgetBytes: 5 * GIB,
    encryptedBytesOnDisk: Math.round(1.2 * GIB),
    tempBytes: 0,
    entryCount: 307,
    overBudgetBytes: 0,
    counters: { hits: 120, misses: 40, notAdmitted: 3, evictions: 0, corruptions: 0, bytesRequested: 600 * MIB, providerBytesFetched: 160 * MIB, bytesServedFromCache: 480 * MIB },
    bypasses: { provider_not_version_bound: 12 },
    lastCleanup: null,
    folder: { path: 'C:\\Users\\you\\AppData\\Local\\HyperDrive\\cache', isDefault: true },
    disk: { freeBytes: 180 * GIB, totalBytes: 475 * GIB, reserveBytes: 10 * GIB },
    lowDisk: false
  };
  if (scenario === 'lowdisk') return { ...view, enabled: false, disabledReason: 'low-disk', lowDisk: true, disk: { freeBytes: 6 * GIB, totalBytes: 475 * GIB, reserveBytes: 10 * GIB } };
  return view;
}

const file = (id, name, extra) => ({
  providerFileId: id, name, kind: 'FILE', mimeType: 'application/pdf', sizeBytes: 245760, modifiedAt: '2026-11-28T10:00:00Z',
  canDownload: true, directoryLocator: null, providerRevision: null, contentHash: null, contentHashAlgorithm: null,
  shortcutTargetId: null, shortcutTargetMimeType: null, ...extra
});

let status = vfsStatus();
/** Made-up example files of every kind, with today / yesterday / older dates. */
function exampleFiles() {
  const day = 86400000;
  const at = (daysAgo) => new Date(Date.now() - daysAgo * day).toISOString();
  const folder = (id, name) => file(id, name, { kind: 'FOLDER', mimeType: null, sizeBytes: null, canDownload: false, directoryLocator: '/' + id, modifiedAt: null });
  return [
    file('f2', 'Example report.pdf', { modifiedAt: at(0), sizeBytes: 1.2 * MIB }),
    folder('f1', 'Holiday photos'),
    file('f3', 'Notes.txt', { mimeType: 'text/plain', sizeBytes: 2048, modifiedAt: at(1) }),
    file('f4', 'Beach day.mp4', { mimeType: null, sizeBytes: 812 * MIB, modifiedAt: at(12) }),
    folder('f5', 'Work'),
    file('f6', 'Budget 2026.xlsx', { mimeType: null, sizeBytes: 48 * 1024, modifiedAt: at(40) }),
    file('f7', 'Sunset.jpg', { mimeType: null, sizeBytes: 3.4 * MIB, modifiedAt: at(400) }),
    file('f8', 'Old backups.zip', { mimeType: null, sizeBytes: 1.9 * GIB, modifiedAt: at(700) }),
    file('f9', 'Podcast episode.mp3', { mimeType: null, sizeBytes: 54 * MIB, modifiedAt: at(3) }),
    file('f10', 'Team plan.paper', { kind: 'PROVIDER_DOCUMENT', mimeType: null, sizeBytes: null, canDownload: false, modifiedAt: at(2) })
  ];
}

let vfsListener = null;

contextBridge.exposeInMainWorld('hyperdrive', {
  storage: {
    listAccounts: () => ok(accounts()),
    listProviders: () => ok([{ provider: 'GOOGLE_DRIVE', available: true }, { provider: 'DROPBOX', available: true }]),
    beginConnection: () => ok({ transactionId: 'tx-example', expiresAt: new Date(Date.now() + 600000).toISOString() }),
    getConnectionStatus: () => {
      if (scenario === 'connect-completes') connectionDone = true;
      return ok({
        transactionId: 'tx-example', provider: 'DROPBOX',
        status: scenario === 'connect-fails' ? 'FAILED' : scenario === 'connect-completes' ? 'COMPLETED' : 'PENDING', browserOpened: true,
        expiresAt: new Date(Date.now() + 600000).toISOString(), accountId: connectionDone ? DROPBOX.id : null, reconnected: connectionDone ? false : null,
        errorCode: scenario === 'connect-fails' ? 'access_denied' : null
      });
    },
    cancelConnection: () => ok(null),
    listFiles: () => ok({ items: exampleFiles(), continuation: null }),
    getFileMetadata: () => Promise.resolve({ ok: false, error: 'not-found' }),
    disconnectAccount: () => ok(null),
    revokeAndDisconnect: () => ok({ disconnected: true, revocation: 'confirmed' }),
    verifyFileRead: () => Promise.resolve({ ok: false, error: 'agent-unavailable' }),
    removeAllAccounts: () => ok({ accountsRemoved: 2, accountFilesFailed: 0, cacheFilesRemoved: 307, cacheFilesFailed: 0, agentReached: true, keysRemoved: true, profileReset: true })
  },
  agent: {
    getStatus: () =>
      Promise.resolve({
        state: 'ready', agentVersion: '0.1.0-SNAPSHOT', uptimeMillis: 125000,
        capabilities: { providerReads: true, rangeReads: true, chunkCache: true, virtualDrive: true, virtualDriveContent: true },
        error: null, autoRestartsRemaining: 2
      }),
    restart: () => Promise.reject(new Error('not in screenshots')),
    onStatusChange: () => () => undefined
  },
  cache: {
    getStatus: () => ok(cacheView()),
    setBudget: (input) => ok({ status: cacheView(), requestedBytes: input.budgetBytes, appliedBytes: input.budgetBytes, clamped: null }),
    clear: () => ok({ removed: 307, failed: 0 }),
    changeFolder: () => ok({ changed: false, path: '', removed: 0, failed: 0, driveUnmounted: false })
  },
  updates: (() => {
    const status = {
      currentVersion: '0.1.1', enabled: true, state: scenario === 'update' ? 'available' : 'up-to-date', latestVersion: scenario === 'update' ? '0.2.0' : '0.1.1',
      hasReleaseNotes: true, checking: false, lastCheckFailed: false
    };
    const answer = () => Promise.resolve(status);
    return { getStatus: answer, checkNow: answer, setEnabled: answer, openDownloadPage: () => Promise.resolve(true), openReleaseNotes: () => Promise.resolve(true), onChange: () => () => undefined };
  })(),
  appearance: { setTheme: () => Promise.resolve(null) },
  streaming: {
    getStatus: () =>
      ok({
        settings: { enabled: true, bufferBytesPerHandle: 64 * MIB, bufferBytesTotal: 256 * MIB, readAheadBytes: 16 * MIB, tailPrefetch: true },
        counters: { bytesRequested: 0, bytesFromBuffer: 0, readAheadBytesFetched: 0, readAheadBytesWasted: 0, bytesHeld: 0, readAheadBackoffs: 0, tailPrefetchBytes: 0, tailPrefetchBytesWasted: 0 }
      }),
    setSettings: (s) => ok({ settings: s, counters: {} })
  },
  vfs: {
    getStatus: () => Promise.resolve(status),
    mount: () => Promise.resolve((status = { ...status, state: 'mounted', phase: 'mounted' })),
    unmount: () => Promise.resolve((status = { ...status, state: 'ready', phase: null, activity: null })),
    openInExplorer: () => ok(null),
    setDriveLetter: (input) => ok((status = { ...status, driveLetter: input.letter })),
    getAutoStart: () => Promise.resolve(false),
    setAutoStart: (input) => Promise.resolve(input.enabled === true),
    onChange: (listener) => {
      vfsListener = listener;
      return () => {
        vfsListener = null;
      };
    }
  }
});

void vfsListener;
