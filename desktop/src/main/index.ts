import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  ipcMain,
  safeStorage,
  session,
  shell,
  type IpcMainInvokeEvent
} from 'electron';
import { AgentIpcChannel } from '../shared/agent';
import { StorageIpcChannel } from '../shared/storage';
import { AgentManager } from './agent/agent-manager';
import { resolveLaunchConfig } from './agent/launch-config';
import { agentHttpGet, agentHttpPost, checkJava, isFile, randomSecret, spawnAgent } from './agent/node-runtime';
import { ReadCoordinator } from './storage/read-coordinator';
import { CacheCoordinator } from './storage/cache-coordinator';
import { CacheKeyStore } from './storage/cache-key-store';
import { CacheSettings } from './storage/cache-settings';
import { CacheIpcChannel } from '../shared/cache';
import { AccountManager } from './accounts/account-manager';
import { AccountStore } from './accounts/account-store';
import { OAuthClient } from './accounts/oauth-client';
import { resolveOAuthConfig, type OAuthConfig } from './accounts/oauth-config';
import { startOAuthListener } from './accounts/oauth-loopback';
import { loadOrCreateProfileId } from './accounts/profile';
import {
  expectNoArgs,
  parseAccountPayload,
  parseBeginConnectionPayload,
  parseFileMetadataPayload,
  parseListFilesPayload,
  parseCacheBudgetPayload,
  parseStreamingSettingsPayload,
  parseTransactionPayload,
  parseVerifyReadPayload,
  parseDriveLetterPayload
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
  if (!oauthConfig[provider]) console.warn(`[hyperdrive] ${provider} is not configured in this build (no client id).`);
}

/** The local profile id (cache and drive owner); known shortly after start. */
let profileId: string | null = null;

let mainWindow: BrowserWindow | null = null;

function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1200,
    height: 780,
    minWidth: 360,
    minHeight: 480,
    show: false,
    title: 'HyperDrive',
    backgroundColor: '#0f1217',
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
  streaming: StreamingSettingsStore
): void {
  // Virtual drive (Batch 8): status, mount/unmount, open the confirmed mount, drive letter only.
  handleTrusted(VirtualDriveIpcChannel.getStatus, (args) => {
    expectNoArgs(VirtualDriveIpcChannel.getStatus, args);
    return drive.status();
  });
  handleTrusted(VirtualDriveIpcChannel.mount, (args) => {
    expectNoArgs(VirtualDriveIpcChannel.mount, args);
    return drive.mount();
  });
  handleTrusted(VirtualDriveIpcChannel.unmount, (args) => {
    expectNoArgs(VirtualDriveIpcChannel.unmount, args);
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
    return drive.setDriveLetter(parseDriveLetterPayload(VirtualDriveIpcChannel.setDriveLetter, args).letter);
  });
  drive.onChange((status) => mainWindow?.webContents.send(VirtualDriveIpcChannel.changed, status));
  agent.onChange((status) => {
    // A restarted or failed agent has forgotten the mount capability: tear the drive down.
    const instance = status.state === 'ready' ? agent.instanceId() : null;
    if (mountedAgentInstance !== null && instance !== mountedAgentInstance) void drive.teardown();
    mountedAgentInstance = instance;
    drive.refresh(); // the drive's availability depends on the agent (e.g. ready shortly after start)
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

function createCacheCoordinator(agent: AgentManager): CacheCoordinator {
  const userData = app.getPath('userData');
  const keys = new CacheKeyStore(safeStorage, join(userData, 'cache-keys'));
  if (!keys.available) {
    console.warn('[hyperdrive] OS-level encryption is unavailable; the local file cache is disabled (reads stay uncached).');
  }
  return new CacheCoordinator({
    agent,
    keys,
    settings: new CacheSettings(join(userData, 'cache-settings.json')),
    currentUserId: () => profileId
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
    console.warn('[hyperdrive] OS-level encryption is unavailable; cloud accounts can\'t be connected (tokens are never stored unencrypted).');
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
  streaming: StreamingSettingsStore
): VirtualDriveCoordinator {
  const config = resolveVfsConfig({
    env: process.env,
    platform: process.platform,
    arch: process.arch,
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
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
  // Development builds only: mirror the drive's diagnostics (status numbers and fixed codes; it never
  // prints secrets) to the main-process console. Packaged builds keep them in memory only.
  if (vfs && !app.isPackaged) vfs.log.onLine((line) => console.warn(`[hyperdrive-vfs] ${line}`));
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
    settings: new DriveSettings(join(app.getPath('userData'), 'virtual-drive.json')),
    classifyError: (error) => (error instanceof AgentUnavailableError ? 'agent-unavailable' : 'unknown')
  });
}

function createAgentManager(): AgentManager {
  const manager = new AgentManager({
    launch: resolveLaunchConfig({
      env: process.env,
      platform: process.platform,
      isPackaged: app.isPackaged,
      appPath: app.getAppPath(),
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
  // Development builds only: mirror the agent's stderr (launch secret already redacted by BoundedLog;
  // the agent never logs tokens, handles or file names) to the main-process console.
  if (!app.isPackaged) manager.log.onLine((line) => console.warn(`[hyperdrive-agent] ${line}`));
  manager.onChange((status) => {
    if (status.state === 'failed') {
      // Main-process console only (never the renderer): the reason code plus redacted agent stderr.
      console.warn(`[hyperdrive] local agent failed: ${status.error ?? 'unknown'}`);
      for (const line of manager.log.snapshot().slice(-10)) console.warn(`[hyperdrive-agent] ${line}`);
    }
  });
  return manager;
}

if (!app.requestSingleInstanceLock()) {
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

  void app.whenReady().then(() => {
    hardenWebContents();
    agent = createAgentManager();
    const cache = createCacheCoordinator(agent);
    // Accounts changed (connected, reconnected, needs reconnect, removed): update the mounted drive.
    const accounts = createAccountManager(() => {
      void drive?.accountsChanged();
      drive?.refresh();
    });
    const reads = createReadCoordinator(accounts, agent, cache);
    const agentForStreaming = agent;
    const streaming = new StreamingSettingsStore(join(app.getPath('userData'), 'streaming-settings.json'), {
      ready: () => agentForStreaming.snapshot().state === 'ready',
      post: (path, body, timeoutMs) => agentForStreaming.post(path, body, timeoutMs),
      status: async () => (await agentForStreaming.get('/local/v1/vfs/status', 2_000)).body
    });
    const virtualDrive = createVirtualDrive(accounts, agent, cache, streaming);
    drive = virtualDrive;
    void virtualDrive.init();
    const storage = createStorageManager(accounts, reads, () => virtualDrive.teardown());
    registerIpc(storage, agent, reads, cache, virtualDrive, streaming);
    mainWindow = createMainWindow();
    // Local profile and stored accounts (no sign-in, no backend), then the agent.
    void (async () => {
      profileId = await loadOrCreateProfileId(join(app.getPath('userData'), 'profile.json')).catch(() => null);
      cache.noteUser(profileId);
      await accounts.init().catch(() => undefined);
      virtualDrive.refresh();
    })();
    void agent.start();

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
    const owned = agent;
    void (drive?.close() ?? Promise.resolve())
      .catch(() => undefined)
      .finally(() => void owned.stop().finally(() => app.quit()));
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
