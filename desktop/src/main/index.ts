import { randomUUID } from 'node:crypto';
import { release as osRelease, version as osVersion } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  safeStorage,
  screen,
  session,
  shell,
  type IpcMainInvokeEvent
} from 'electron';
import { AppearanceIpcChannel } from '../shared/appearance';
import { AppearanceSettings, windowBackground } from './appearance';
import { MIN_WINDOW_SIZE, placeOnScreen, trackWindowState, WindowStateStore } from './window-state';
import { DriveAutoStart } from './vfs/auto-start';
import { AgentIpcChannel } from '../shared/agent';
import { StorageIpcChannel, type RemoveAllResult, type StorageResult } from '../shared/storage';
import { AgentManager } from './agent/agent-manager';
import { resolveLaunchConfig } from './agent/launch-config';
import { agentHttpGet, agentHttpPost, checkJava, isFile, randomSecret, spawnAgent } from './agent/node-runtime';
import { ReadCoordinator } from './storage/read-coordinator';
import { CacheCoordinator } from './storage/cache-coordinator';
import { CacheKeyStore } from './storage/cache-key-store';
import { CacheSettings } from './storage/cache-settings';
import { cacheRootFor, checkCacheFolder, defaultCacheRoot, sweepCacheRoot, windowsDriveInfo } from './storage/cache-folder';
import { cleanupLegacyFiles, describeLegacyCleanup } from './storage/legacy-cleanup';
import { parseUninstallArgs, runUninstallCleanup } from './uninstall/uninstall-cleanup';
import { removeAllLocalData } from './local-data-reset';
import { CacheIpcChannel } from '../shared/cache';
import { AccountManager } from './accounts/account-manager';
import { AccountStore } from './accounts/account-store';
import { OAuthClient } from './accounts/oauth-client';
import { resolveOAuthConfig, type OAuthConfig } from './accounts/oauth-config';
import { startOAuthListener } from './accounts/oauth-loopback';
import { loadOrCreateProfileId, replaceProfileId } from './accounts/profile';
import {
  expectNoArgs,
  parseAccountPayload,
  parseBeginConnectionPayload,
  parseFileMetadataPayload,
  parseListFilesPayload,
  parseCacheBudgetPayload,
  parseCacheFolderPayload,
  parseStreamingSettingsPayload,
  parseTransactionPayload,
  parseVerifyReadPayload,
  parseDriveLetterPayload,
  parseAutoStartPayload,
  parseThemePayload
} from './ipc-validation';
import { StorageManager } from './storage/storage-manager';
import { isTrustedRendererUrl, type RendererOrigin } from './security';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { VirtualDriveIpcChannel } from '../shared/vfs';
import { resolveVfsConfig } from './vfs/vfs-config';
import { VfsManager } from './vfs/vfs-manager';
import { VirtualDriveCoordinator } from './vfs/virtual-drive';
import { VfsCredentialPump } from './vfs/credential-pump';
import { DriveSettings } from './vfs/drive-settings';
import { StreamingSettingsStore } from './vfs/streaming-settings';
import { StreamingIpcChannel } from '../shared/streaming';
import { AgentUnavailableError } from './agent/agent-manager';
import { DiagnosticsIpcChannel, type DiagnosticsStatus } from '../shared/diagnostics';
import { DiagnosticsSettings } from './diagnostics/diagnostics-settings';
import { LogFile, type LogLevel, type LogSource } from './diagnostics/log-file';
import { UpdatesIpcChannel } from '../shared/updates';
import { UpdateChecker } from './updates/update-checker';
import { UpdateSettings } from './updates/update-settings';
import { trustedReleaseUrl } from './updates/version-file';

/**
 * Batch 17 (ADR 0013): the local log file. Lines written before it exists (module start-up) wait in
 * `earlyLines`. Development builds also print to the console as before.
 */
let logFile: LogFile | null = null;
const earlyLines: [LogLevel, LogSource, string][] = [];

function logLine(level: LogLevel, source: LogSource, message: string): void {
  if (logFile) logFile.write(level, source, message);
  else if (earlyLines.length < 200) earlyLines.push([level, source, message]);
}

/** App messages: the console (as before Batch 17) and the log file. */
function appWarn(message: string): void {
  console.warn(`[hyperdrive] ${message}`);
  logLine('WARN', 'app', message);
}

// Set by electron-vite only while running `npm run dev`.
const devServerUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL'];
const rendererPath = join(__dirname, '../renderer/index.html');
const rendererOrigin: RendererOrigin = {
  devServerUrl,
  rendererFileUrl: pathToFileURL(rendererPath).href
};

// Batch 14 (model C): OAuth client ids from build-time configuration; no backend. Google's Desktop
// client secret is also built in (Google requires it; installed-app secrets aren't confidential).
const oauthConfig = resolveOAuthConfig({
  MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_ID: import.meta.env.MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_ID,
  // Google requires the Desktop client's secret (not confidential for installed apps; owner decision A).
  MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_SECRET: import.meta.env.MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_SECRET,
  MAIN_VITE_HYPERDRIVE_DROPBOX_APP_KEY: import.meta.env.MAIN_VITE_HYPERDRIVE_DROPBOX_APP_KEY,
  MAIN_VITE_HYPERDRIVE_DROPBOX_REDIRECT_PORTS: import.meta.env.MAIN_VITE_HYPERDRIVE_DROPBOX_REDIRECT_PORTS,
  MAIN_VITE_HYPERDRIVE_DROPBOX_REDIRECT_HOST: import.meta.env.MAIN_VITE_HYPERDRIVE_DROPBOX_REDIRECT_HOST
});
for (const provider of ['GOOGLE_DRIVE', 'DROPBOX'] as const) {
  if (!oauthConfig[provider]) appWarn(`${provider} is not configured in this build (no client id).`);
}

/** The local profile id (cache and drive owner); known shortly after start. */
let profileId: string | null = null;

/** Batch 15: cache settings are shared by the cache coordinator and the agent launch (cache folder). */
let cacheSettings: CacheSettings | null = null;
let cacheDefaultRoot = '';
/** Set once the app's parts exist (whenReady); the IPC handler calls it. */
let removeAll: () => Promise<StorageResult<RemoveAllResult>> = () => Promise.resolve({ ok: false, error: 'unknown' });

function currentCacheRoot(): string {
  return cacheRootFor(cacheSettings?.cacheFolderSync() ?? null, cacheDefaultRoot);
}

/** Old sign-in file, old cache keys, the old Roaming cache: removed only in their known formats. */
async function runLegacyCleanup(): Promise<void> {
  const report = await cleanupLegacyFiles({
    userData: app.getPath('userData'),
    currentKeyFile: profileId ? CacheKeyStore.fileNameFor(profileId) : null,
    currentCacheRoot: currentCacheRoot()
  });
  const line = describeLegacyCleanup(report);
  if (line) appWarn(`cleanup of files from earlier versions: ${line}`);
}

let mainWindow: BrowserWindow | null = null;

/** Batch UI-2: theme for the title bar and the window background; window size and position. */
let appearanceSettings: AppearanceSettings | null = null;
let windowStateStore: WindowStateStore | null = null;

function createMainWindow(): BrowserWindow {
  const placed = placeOnScreen(
    windowStateStore?.loadSync() ?? { width: 1200, height: 780, maximized: false },
    screen.getAllDisplays().map((d) => d.workArea)
  );
  const window = new BrowserWindow({
    width: placed.width,
    height: placed.height,
    ...(placed.x !== undefined && placed.y !== undefined ? { x: placed.x, y: placed.y } : {}),
    minWidth: MIN_WINDOW_SIZE.width,
    minHeight: MIN_WINDOW_SIZE.height,
    show: false,
    title: 'HyperDrive',
    // The installed app's icon comes from HyperDrive.exe (build/icon.ico).
    ...(app.isPackaged ? {} : { icon: join(__dirname, '../../build/icon.ico') }),
    // Matches the theme the user chose (main applied it to nativeTheme before this): no dark flash in light mode.
    backgroundColor: windowBackground(nativeTheme.shouldUseDarkColors),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      spellcheck: false
    }
  });

  if (placed.maximized) window.maximize();
  if (windowStateStore) trackWindowState(window, windowStateStore);
  window.once('ready-to-show', () => window.show());
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null;
  });

  if (devServerUrl) {
    void window.loadURL(devServerUrl);
  } else {
    void window.loadFile(rendererPath);
  }
  return window;
}

function hardenWebContents(): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event, url) => {
      if (!isTrustedRendererUrl(url, rendererOrigin)) {
        event.preventDefault();
      }
    });
    contents.on('will-redirect', (event, url) => {
      if (!isTrustedRendererUrl(url, rendererOrigin)) {
        event.preventDefault();
      }
    });
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });

  // The UI needs no camera, microphone, notifications, geolocation, etc.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
}

/**
 * Registers an IPC handler that only answers the app's own window, main frame, at the trusted
 * renderer URL. Handlers receive the raw argument list and must validate it themselves.
 */
function handleTrusted(channel: string, handler: (args: unknown[]) => unknown): void {
  ipcMain.handle(channel, async (event: IpcMainInvokeEvent, ...args: unknown[]) => {
    const frame = event.senderFrame;
    if (
      !mainWindow ||
      event.sender !== mainWindow.webContents ||
      !frame ||
      frame !== event.sender.mainFrame ||
      !isTrustedRendererUrl(frame.url, rendererOrigin)
    ) {
      throw new Error('Rejected IPC call from untrusted frame');
    }
    return handler(args);
  });
}

function registerIpc(
  storage: StorageManager,
  agent: AgentManager,
  reads: ReadCoordinator,
  cache: CacheCoordinator,
  drive: VirtualDriveCoordinator,
  streaming: StreamingSettingsStore,
  driveSettings: DriveSettings,
  autoStart: DriveAutoStart
): void {
  // Batch UI-2: the theme choice (title bar + window background) and "turn on the drive at start".
  handleTrusted(AppearanceIpcChannel.setTheme, async (args) => {
    const { theme } = parseThemePayload(AppearanceIpcChannel.setTheme, args);
    nativeTheme.themeSource = theme;
    mainWindow?.setBackgroundColor(windowBackground(nativeTheme.shouldUseDarkColors));
    await appearanceSettings?.save(theme).catch(() => undefined);
    return null;
  });
  handleTrusted(VirtualDriveIpcChannel.getAutoStart, (args) => {
    expectNoArgs(VirtualDriveIpcChannel.getAutoStart, args);
    return driveSettings.loadAutoStart();
  });
  handleTrusted(VirtualDriveIpcChannel.setAutoStart, async (args) => {
    const { enabled } = parseAutoStartPayload(VirtualDriveIpcChannel.setAutoStart, args);
    await driveSettings.saveAutoStart(enabled);
    return driveSettings.loadAutoStart();
  });
  // Virtual drive (Batch 8): status, mount/unmount, open the confirmed mount, drive letter only.
  handleTrusted(VirtualDriveIpcChannel.getStatus, (args) => {
    expectNoArgs(VirtualDriveIpcChannel.getStatus, args);
    return drive.status();
  });
  handleTrusted(VirtualDriveIpcChannel.mount, (args) => {
    expectNoArgs(VirtualDriveIpcChannel.mount, args);
    autoStart.cancel(); // the user acted: no automatic turn-on after this
    return drive.mount();
  });
  handleTrusted(VirtualDriveIpcChannel.unmount, (args) => {
    expectNoArgs(VirtualDriveIpcChannel.unmount, args);
    autoStart.cancel();
    return drive.unmount();
  });
  handleTrusted(VirtualDriveIpcChannel.openInExplorer, async (args) => {
    expectNoArgs(VirtualDriveIpcChannel.openInExplorer, args);
    // The target is computed here from the confirmed mount; the renderer supplies nothing.
    const root = drive.mountedRoot();
    if (!root || !/^[D-Z]:\\$/.test(root)) return { ok: false, error: 'unknown' };
    const error = await shell.openPath(root);
    return error ? { ok: false, error: 'unknown' } : { ok: true, value: null };
  });
  handleTrusted(VirtualDriveIpcChannel.setDriveLetter, (args) => {
    autoStart.cancel();
    return drive.setDriveLetter(parseDriveLetterPayload(VirtualDriveIpcChannel.setDriveLetter, args).letter);
  });
  drive.onChange((status) => mainWindow?.webContents.send(VirtualDriveIpcChannel.changed, status));
  agent.onChange((status) => {
    // A restarted or failed agent has forgotten the mount capability: tear the drive down.
    const instance = status.state === 'ready' ? agent.instanceId() : null;
    if (mountedAgentInstance !== null && instance !== mountedAgentInstance) void drive.teardown();
    mountedAgentInstance = instance;
    drive.refresh(); // the drive's availability depends on the agent (e.g. ready shortly after start)
    if (status.state === 'ready') void autoStart.check();
  });

  handleTrusted(StreamingIpcChannel.getStatus, (args) => {
    expectNoArgs(StreamingIpcChannel.getStatus, args);
    return streaming.getStatus();
  });
  handleTrusted(StreamingIpcChannel.setSettings, (args) => {
    return streaming.set(parseStreamingSettingsPayload(StreamingIpcChannel.setSettings, args));
  });

  handleTrusted(CacheIpcChannel.getStatus, (args) => {
    expectNoArgs(CacheIpcChannel.getStatus, args);
    return cache.status();
  });
  handleTrusted(CacheIpcChannel.setBudget, (args) => {
    return cache.setBudget(parseCacheBudgetPayload(CacheIpcChannel.setBudget, args).budgetBytes);
  });
  handleTrusted(CacheIpcChannel.clear, (args) => {
    expectNoArgs(CacheIpcChannel.clear, args);
    return cache.clear();
  });
  handleTrusted(CacheIpcChannel.changeFolder, (args) => {
    return cache.changeFolder(parseCacheFolderPayload(CacheIpcChannel.changeFolder, args).useDefault);
  });
  handleTrusted(StorageIpcChannel.removeAllAccounts, (args) => {
    expectNoArgs(StorageIpcChannel.removeAllAccounts, args);
    return removeAll();
  });
  handleTrusted(StorageIpcChannel.verifyFileRead, (args) => {
    return reads.verifyRead(parseVerifyReadPayload(StorageIpcChannel.verifyFileRead, args));
  });
  // Agent: status and a bounded restart only. No port, secret, path or spawn parameter crosses IPC.
  handleTrusted(AgentIpcChannel.getStatus, (args) => {
    expectNoArgs(AgentIpcChannel.getStatus, args);
    return agent.getStatus();
  });
  handleTrusted(AgentIpcChannel.restart, (args) => {
    expectNoArgs(AgentIpcChannel.restart, args);
    return agent.restart();
  });
  agent.onChange((status) => {
    mainWindow?.webContents.send(AgentIpcChannel.statusChanged, status);
  });

  handleTrusted(StorageIpcChannel.listAccounts, (args) => {
    expectNoArgs(StorageIpcChannel.listAccounts, args);
    return storage.listAccounts();
  });
  handleTrusted(StorageIpcChannel.listProviders, (args) => {
    expectNoArgs(StorageIpcChannel.listProviders, args);
    return storage.listProviders();
  });
  handleTrusted(StorageIpcChannel.beginConnection, (args) => {
    return storage.beginConnection(parseBeginConnectionPayload(StorageIpcChannel.beginConnection, args).provider);
  });
  handleTrusted(StorageIpcChannel.getConnectionStatus, (args) => {
    return storage.getConnectionStatus(parseTransactionPayload(StorageIpcChannel.getConnectionStatus, args).transactionId);
  });
  handleTrusted(StorageIpcChannel.cancelConnection, (args) => {
    return storage.cancelConnection(parseTransactionPayload(StorageIpcChannel.cancelConnection, args).transactionId);
  });
  handleTrusted(StorageIpcChannel.listFiles, (args) => {
    return storage.listFiles(parseListFilesPayload(StorageIpcChannel.listFiles, args));
  });
  handleTrusted(StorageIpcChannel.getFileMetadata, (args) => {
    const { accountId, fileId } = parseFileMetadataPayload(StorageIpcChannel.getFileMetadata, args);
    return storage.getFileMetadata(accountId, fileId);
  });
  handleTrusted(StorageIpcChannel.disconnectAccount, (args) => {
    return storage.disconnectAccount(parseAccountPayload(StorageIpcChannel.disconnectAccount, args).accountId);
  });
  handleTrusted(StorageIpcChannel.revokeAndDisconnect, (args) => {
    return storage.revokeAndDisconnect(parseAccountPayload(StorageIpcChannel.revokeAndDisconnect, args).accountId);
  });

}

function createCacheCoordinator(
  agent: AgentManager,
  keys: CacheKeyStore,
  settings: CacheSettings,
  drive: () => VirtualDriveCoordinator | null
): CacheCoordinator {
  if (!keys.available) {
    appWarn('OS-level encryption is unavailable; the local file cache is disabled (reads stay uncached).');
  }
  return new CacheCoordinator({
    agent,
    keys,
    settings,
    currentUserId: () => profileId,
    folder: {
      defaultRoot: cacheDefaultRoot,
      pick: async () => {
        const options = {
          title: 'Choose a folder for the HyperDrive cache',
          buttonLabel: 'Use this folder',
          properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'] as ('openDirectory' | 'createDirectory' | 'dontAddToRecent')[]
        };
        const picked = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
        return picked.canceled ? null : (picked.filePaths[0] ?? null);
      },
      check: async (folder) => {
        const current = drive();
        const letter = current ? (await current.status().catch(() => null))?.driveLetter ?? null : null;
        return checkCacheFolder(folder, { vfsLetter: letter, driveInfo: windowsDriveInfo });
      },
      unmountDrive: async () => {
        const current = drive();
        if (!current) return false;
        const wasMounted = current.mountedRoot() !== null;
        await current.teardown();
        return wasMounted;
      },
      restartAgent: async () => {
        await agent.restart();
      },
      sweep: (root) => sweepCacheRoot(root)
    }
  });
}

/** The browser may only be sent to a configured provider's own authorize endpoint. */
function isTrustedProviderAuthorizeUrl(candidate: string, config: OAuthConfig): boolean {
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return false;
  }
  return Object.values(config).some(
    (c) => c !== null && url.protocol === 'https:' && `${url.origin}${url.pathname}` === c.authorizeUrl && url.username === '' && url.password === '' && url.hash === ''
  );
}

function createAccountManager(onAccountsChanged: () => void): AccountManager {
  const store = new AccountStore(safeStorage, join(app.getPath('userData'), 'accounts'));
  if (!store.available) {
    appWarn('OS-level encryption is unavailable; cloud accounts can\'t be connected (tokens are never stored unencrypted).');
  }
  return new AccountManager({
    config: oauthConfig,
    store,
    client: new OAuthClient((url, init) => fetch(url, init)),
    startListener: startOAuthListener,
    openExternal: async (url) => {
      // Defense in depth: AccountManager built this URL; re-check right before opening.
      if (!isTrustedProviderAuthorizeUrl(url, oauthConfig)) throw new Error('Refusing to open an untrusted URL');
      await shell.openExternal(url);
    },
    randomUUID,
    onAccountsChanged
  });
}

function createReadCoordinator(accounts: AccountManager, agent: AgentManager, cache: CacheCoordinator): ReadCoordinator {
  return new ReadCoordinator({
    agent,
    cache,
    issueCredential: (accountId, options) => accounts.credential(accountId, options)
  });
}

let mountedAgentInstance: string | null = null;

function createStorageManager(accounts: AccountManager, reads: ReadCoordinator, onDisconnect: () => Promise<unknown>): StorageManager {
  return new StorageManager({
    accounts,
    files: reads,
    // Disconnect unmounts the whole virtual drive (simplest safe behavior since Batch 8), then forgets
    // the account's delegated credential and always purges its cached chunks (owner decision 4a).
    onAccountDisconnected: async (accountId) => {
      await onDisconnect().catch(() => undefined);
      await reads.forgetAccount(accountId);
    }
  });
}

function createVirtualDrive(
  accounts: AccountManager,
  agent: AgentManager,
  cache: CacheCoordinator,
  streaming: StreamingSettingsStore,
  settings: DriveSettings
): VirtualDriveCoordinator {
  const config = resolveVfsConfig({
    env: process.env,
    platform: process.platform,
    arch: process.arch,
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
    fileExists: isFile
  });
  const vfs =
    'exePath' in config
      ? new VfsManager({
          exePath: config.exePath,
          // No shell, no arguments; secrets only on stdin.
          spawn: (command, args) => spawn(command, [...args], { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
        })
      : null;
  // The drive's diagnostics (status numbers and fixed codes; it never prints secrets) go to the log file
  // (Batch 17, redacted again there) and, in development builds, to the main-process console.
  if (vfs) {
    vfs.log.onLine((line) => {
      logLine('INFO', 'drive', line);
      if (!app.isPackaged) console.warn(`[hyperdrive-vfs] ${line}`);
    });
  }
  // Batch 9/14: provider credentials for mounted reads from the account manager, main process only.
  const pump = new VfsCredentialPump({
    post: (path, body, timeoutMs, signal) => agent.post(path, body, timeoutMs, signal),
    issueCredential: (accountId, options) => accounts.credential(accountId, options)
  });
  return new VirtualDriveCoordinator({
    vfs,
    pump,
    ensureCacheSession: () => cache.ensureSession(),
    applyStreaming: () => streaming.apply(),
    readStatus: async () => (await agent.get('/local/v1/vfs/status', 2_000)).body,
    prerequisite: () => {
      if ('missing' in config) return config.missing;
      return agent.snapshot().state === 'ready' ? null : 'agent-unavailable';
    },
    agent: {
      loopbackPort: () => agent.loopbackPort(),
      instanceId: () => agent.instanceId(),
      post: (path, body, timeoutMs) => agent.post(path, body, timeoutMs)
    },
    mountAccounts: () => accounts.mountAccounts(),
    currentUserId: () => profileId,
    hasConnectedAccounts: async () => accounts.mountAccounts().length > 0,
    driveLetterInUse: (letter) => existsSync(`${letter}:\\`),
    settings,
    classifyError: (error) => (error instanceof AgentUnavailableError ? 'agent-unavailable' : 'unknown')
  });
}

function createAgentManager(debugLogging: boolean): AgentManager {
  // Batch 17: "Detailed logging" (Settings → Advanced) starts the agent at DEBUG; an explicit
  // HYPERDRIVE_AGENT_LOG_LEVEL (developers) still wins.
  const env =
    debugLogging && !process.env['HYPERDRIVE_AGENT_LOG_LEVEL'] ? { ...process.env, HYPERDRIVE_AGENT_LOG_LEVEL: 'DEBUG' } : process.env;
  const manager = new AgentManager({
    cacheDir: () => (cacheDefaultRoot ? currentCacheRoot() : null),
    parentPid: process.pid,
    launch: resolveLaunchConfig({
      env,
      platform: process.platform,
      isPackaged: app.isPackaged,
      appPath: app.getAppPath(),
      resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
      userData: app.getPath('userData'),
      fileExists: isFile
    }),
    fileExists: isFile,
    checkJava,
    spawn: spawnAgent,
    httpGet: agentHttpGet,
    httpPost: agentHttpPost,
    randomSecret
  });
  // The agent's stderr (launch secret already redacted by BoundedLog; the agent never logs tokens,
  // handles or file names) goes to the log file (Batch 17) and, in development, to the console.
  manager.log.onLine((line) => {
    logLine('INFO', 'agent', line);
    if (!app.isPackaged) console.warn(`[hyperdrive-agent] ${line}`);
  });
  let lastAgentState = '';
  manager.onChange((status) => {
    const summary = `${status.state}${status.error ? ` (${status.error})` : ''}`;
    if (summary !== lastAgentState) logLine(status.state === 'failed' ? 'ERROR' : 'INFO', 'app', `background service: ${summary}`);
    lastAgentState = summary;
    if (status.state === 'failed') {
      // Main-process console only (never the renderer): the reason code plus redacted agent stderr.
      console.warn(`[hyperdrive] local agent failed: ${status.error ?? 'unknown'}`);
      for (const line of manager.log.snapshot().slice(-10)) console.warn(`[hyperdrive-agent] ${line}`);
    }
  });
  return manager;
}

interface Diagnostics {
  readonly settings: DiagnosticsSettings;
  readonly log: LogFile;
  /** Detailed logging in this run (the setting as it was at start). */
  readonly debugActive: boolean;
  readonly logsDir: string;
}

/** Batch 17: the log file (%APPDATA%\HyperDrive\logs), started before anything else logs. */
function startDiagnostics(userData: string): Diagnostics {
  const settings = new DiagnosticsSettings(join(userData, 'diagnostics.json'));
  const debugActive = settings.loadSync();
  const logsDir = join(userData, 'logs');
  const configured = (p: 'GOOGLE_DRIVE' | 'DROPBOX'): string => (oauthConfig[p] ? 'yes' : 'no');
  const log = new LogFile({
    dir: logsDir,
    debug: debugActive,
    // Versions and settings only: no user name, machine name, email or path.
    header: () => [
      `HyperDrive ${app.getVersion()} (${app.isPackaged ? 'installed' : 'development'} build)`,
      `Electron ${process.versions.electron}, Node ${process.versions.node}`,
      `Windows ${osRelease()} (${osVersion()}), ${process.arch}`,
      `Providers in this build: Google Drive ${configured('GOOGLE_DRIVE')}, Dropbox ${configured('DROPBOX')}`,
      `Detailed logging: ${debugActive ? 'on' : 'off'}`
    ]
  });
  logFile = log;
  for (const [level, source, message] of earlyLines.splice(0)) log.write(level, source, message);
  log.write('INFO', 'app', `HyperDrive ${app.getVersion()} started`);
  return { settings, log, debugActive, logsDir };
}

function registerDiagnosticsIpc(diagnostics: Diagnostics): void {
  const status = (debugLogging: boolean): DiagnosticsStatus => ({ debugLogging, debugActive: diagnostics.debugActive });
  handleTrusted(DiagnosticsIpcChannel.getStatus, (args) => {
    expectNoArgs(DiagnosticsIpcChannel.getStatus, args);
    return status(diagnostics.settings.loadSync());
  });
  handleTrusted(DiagnosticsIpcChannel.setDebugLogging, async (args) => {
    const { enabled } = parseAutoStartPayload(DiagnosticsIpcChannel.setDebugLogging, args); // same shape: { enabled }
    await diagnostics.settings.save(enabled);
    logLine('INFO', 'app', `detailed logging ${enabled ? 'on' : 'off'} from the next start`);
    return status(diagnostics.settings.loadSync());
  });
  // The renderer never sees log text or a path: main copies the redacted log and opens the folder.
  handleTrusted(DiagnosticsIpcChannel.copyLog, async (args) => {
    expectNoArgs(DiagnosticsIpcChannel.copyLog, args);
    try {
      const copy = await diagnostics.log.supportCopy();
      clipboard.writeText(copy.text);
      logLine('INFO', 'app', `log copied for support (${copy.lines} lines)`);
      return { ok: true, value: { lines: copy.lines } };
    } catch {
      return { ok: false, error: 'log-unavailable' };
    }
  });
  handleTrusted(DiagnosticsIpcChannel.openLogsFolder, async (args) => {
    expectNoArgs(DiagnosticsIpcChannel.openLogsFolder, args);
    await diagnostics.log.flush();
    const error = await shell.openPath(diagnostics.logsDir);
    return error ? { ok: false, error: 'log-unavailable' } : { ok: true, value: null };
  });
}

/** Batch 20 (ADR 0012): newer versions. The renderer sends no address; main opens only its own release pages. */
function createUpdateChecker(userData: string): UpdateChecker {
  const updates = new UpdateChecker({
    currentVersion: app.getVersion(),
    settings: new UpdateSettings(join(userData, 'update-settings.json')),
    fetch: (url, init) => fetch(url, init),
    automatic: app.isPackaged,
    onChange: (status) => mainWindow?.webContents.send(UpdatesIpcChannel.changed, status),
    log: (message) => logLine('INFO', 'app', message)
  });
  const openPage = async (candidate: string | null): Promise<boolean> => {
    const url = trustedReleaseUrl(candidate); // re-checked right before opening
    if (!url) return false;
    return shell.openExternal(url).then(
      () => true,
      () => false
    );
  };
  handleTrusted(UpdatesIpcChannel.getStatus, (args) => {
    expectNoArgs(UpdatesIpcChannel.getStatus, args);
    return updates.status();
  });
  handleTrusted(UpdatesIpcChannel.checkNow, (args) => {
    expectNoArgs(UpdatesIpcChannel.checkNow, args);
    return updates.check();
  });
  handleTrusted(UpdatesIpcChannel.setEnabled, (args) => {
    return updates.setEnabled(parseAutoStartPayload(UpdatesIpcChannel.setEnabled, args).enabled); // same shape: { enabled }
  });
  handleTrusted(UpdatesIpcChannel.openDownloadPage, (args) => {
    expectNoArgs(UpdatesIpcChannel.openDownloadPage, args);
    return openPage(updates.downloadPage());
  });
  handleTrusted(UpdatesIpcChannel.openReleaseNotes, (args) => {
    expectNoArgs(UpdatesIpcChannel.openReleaseNotes, args);
    return openPage(updates.releaseNotes());
  });
  return updates;
}

/** Batch 17: what changed, without names or emails (provider and status only). */
function logStatusChanges(drive: VirtualDriveCoordinator, accounts: AccountManager): void {
  let lastDrive = '';
  drive.onChange((s) => {
    const summary = [s.state, s.error, s.prerequisite].filter(Boolean).join(' / ');
    if (summary !== lastDrive) logLine(s.state === 'failed' ? 'WARN' : 'INFO', 'app', `drive: ${summary}`);
    lastDrive = summary;
  });
  let lastAccounts = '';
  const logAccounts = (): void => {
    const listed = accounts.listAccounts();
    const summary = listed.ok
      ? listed.value.map((a) => `${a.provider} ${a.status}${a.lastErrorCode ? ` (${a.lastErrorCode})` : ''}`).join(', ') || 'none'
      : 'unavailable';
    if (summary !== lastAccounts) logLine('INFO', 'app', `accounts: ${summary}`);
    lastAccounts = summary;
  };
  accountsChangedHook = logAccounts;
}

/** Set by logStatusChanges; called whenever the account manager reports a change. */
let accountsChangedHook: () => void = () => undefined;

const uninstallCleanup = parseUninstallArgs(process.argv);
if (uninstallCleanup) {
  // Batch 18: started by the uninstaller (no window, no agent, no drive, no network). Exit code 0 =
  // done, 1 = something could not be removed; the uninstaller goes on either way.
  void runUninstallCleanup({
    userData: app.getPath('userData'),
    localAppData: process.env['LOCALAPPDATA'],
    deleteCache: uninstallCleanup.deleteCache
  })
    .then((report) => app.exit(report.failed > 0 ? 1 : 0))
    .catch(() => app.exit(1));
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  let agent: AgentManager | null = null;
  let drive: VirtualDriveCoordinator | null = null;
  let agentStopped = false;
  let removeAllImpl: (() => Promise<StorageResult<RemoveAllResult>>) | null = null;
  removeAll = () => (removeAllImpl ? removeAllImpl() : Promise.resolve({ ok: false, error: 'unknown' } as const));

  void app.whenReady().then(() => {
    hardenWebContents();
    const userData = app.getPath('userData');
    const diagnostics = startDiagnostics(userData);
    // Batch UI-2: start with the theme the user chose last time, and the window where they left it.
    appearanceSettings = new AppearanceSettings(join(userData, 'appearance.json'));
    nativeTheme.themeSource = appearanceSettings.loadSync();
    nativeTheme.on('updated', () => mainWindow?.setBackgroundColor(windowBackground(nativeTheme.shouldUseDarkColors)));
    windowStateStore = new WindowStateStore(join(userData, 'window-state.json'));
    cacheDefaultRoot = defaultCacheRoot(process.env['LOCALAPPDATA'], userData);
    cacheSettings = new CacheSettings(join(userData, 'cache-settings.json'));
    const cacheKeys = new CacheKeyStore(safeStorage, join(userData, 'cache-keys'));
    agent = createAgentManager(diagnostics.debugActive);
    const cache = createCacheCoordinator(agent, cacheKeys, cacheSettings, () => drive);
    // Accounts changed (connected, reconnected, needs reconnect, removed): update the mounted drive.
    const accounts = createAccountManager(() => {
      void drive?.accountsChanged();
      drive?.refresh();
      accountsChangedHook();
    });
    const reads = createReadCoordinator(accounts, agent, cache);
    const agentForStreaming = agent;
    const streaming = new StreamingSettingsStore(join(app.getPath('userData'), 'streaming-settings.json'), {
      ready: () => agentForStreaming.snapshot().state === 'ready',
      post: (path, body, timeoutMs) => agentForStreaming.post(path, body, timeoutMs),
      status: async () => (await agentForStreaming.get('/local/v1/vfs/status', 2_000)).body
    });
    const driveSettings = new DriveSettings(join(userData, 'virtual-drive.json'));
    const virtualDrive = createVirtualDrive(accounts, agent, cache, streaming, driveSettings);
    drive = virtualDrive;
    void virtualDrive.init();
    const autoStart = new DriveAutoStart({
      enabled: () => driveSettings.loadAutoStart(),
      state: async () => (await virtualDrive.status()).state,
      mount: () => virtualDrive.mount(),
      now: () => Date.now()
    });
    const storage = createStorageManager(accounts, reads, () => virtualDrive.teardown());
    const profileFile = join(userData, 'profile.json');
    // Batch 15: "Remove all accounts from this PC" (local only; replaces the old logout).
    removeAllImpl = async () => {
      const value = await removeAllLocalData({
        unmountDrive: () => virtualDrive.teardown(),
        removeAccounts: () => accounts.removeAll(),
        dropAgentCredentials: () => reads.reset(),
        endCache: () => cache.endSession(),
        removeCacheKeys: () => cacheKeys.removeAll(),
        newProfile: async () => {
          profileId = await replaceProfileId(profileFile);
          cache.noteUser(profileId);
          return profileId;
        },
        cleanupLegacy: () => runLegacyCleanup()
      });
      virtualDrive.refresh();
      return { ok: true, value };
    };
    registerIpc(storage, agent, reads, cache, virtualDrive, streaming, driveSettings, autoStart);
    registerDiagnosticsIpc(diagnostics);
    const updates = createUpdateChecker(userData);
    logStatusChanges(virtualDrive, accounts);
    mainWindow = createMainWindow();
    updates.start();
    app.on('will-quit', () => updates.stop());
    // Local profile, cache settings and stored accounts (no sign-in, no backend), then the agent
    // (it gets the cache folder at launch), then the cleanup of files from earlier versions.
    const startingAgent = agent;
    void (async () => {
      await cacheSettings?.cacheFolder().catch(() => null);
      void startingAgent.start();
      profileId = await loadOrCreateProfileId(profileFile).catch(() => null);
      cache.noteUser(profileId);
      await accounts.init().catch(() => undefined);
      accountsChangedHook();
      virtualDrive.refresh();
      void autoStart.check(); // turns the drive on if the user chose that and everything is ready
      await runLegacyCleanup().catch(() => undefined);
    })();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createMainWindow();
    });
  });

  // On quit: stop admitting mounts and unmount the owned drive (revoking its capability and grant),
  // then stop the owned agent gracefully (bounded), then let the app exit.
  app.on('before-quit', (event) => {
    if (!agent || agentStopped) return;
    event.preventDefault();
    agentStopped = true;
    logLine('INFO', 'app', 'HyperDrive is closing');
    const owned = agent;
    void (drive?.close() ?? Promise.resolve())
      .catch(() => undefined)
      .finally(() => void owned.stop().finally(() => app.quit()));
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
