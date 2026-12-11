import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { AgentIpcChannel, type AgentApi, type AgentStatus } from '../shared/agent';
import { CacheIpcChannel, type CacheApi } from '../shared/cache';
import { StreamingIpcChannel, type StreamingApi } from '../shared/streaming';
import { VirtualDriveIpcChannel, type VirtualDriveApi, type VirtualDriveStatus } from '../shared/vfs';
import type { HyperdriveApi } from '../shared/api';
import { AppearanceIpcChannel, type AppearanceApi } from '../shared/appearance';
import { DiagnosticsIpcChannel, type DiagnosticsApi } from '../shared/diagnostics';
import { StorageIpcChannel, type StorageApi } from '../shared/storage';
import { UpdatesIpcChannel, type UpdatesApi, type UpdateStatus } from '../shared/updates';

// Narrow, purpose-built API. Raw ipcRenderer is never exposed, no method accepts a URL, and no
// method returns a token.

// Payloads are rebuilt with only the expected keys; the main process validates them again.
const storage: StorageApi = {
  listAccounts: () => ipcRenderer.invoke(StorageIpcChannel.listAccounts),
  listProviders: () => ipcRenderer.invoke(StorageIpcChannel.listProviders),
  beginConnection: (input) => ipcRenderer.invoke(StorageIpcChannel.beginConnection, { provider: String(input.provider) }),
  getConnectionStatus: (input) =>
    ipcRenderer.invoke(StorageIpcChannel.getConnectionStatus, { transactionId: String(input.transactionId) }),
  cancelConnection: (input) =>
    ipcRenderer.invoke(StorageIpcChannel.cancelConnection, { transactionId: String(input.transactionId) }),
  listFiles: (input) =>
    ipcRenderer.invoke(StorageIpcChannel.listFiles, {
      accountId: String(input.accountId),
      directory: input.directory == null ? null : String(input.directory),
      continuation: input.continuation == null ? null : String(input.continuation)
    }),
  getFileMetadata: (input) =>
    ipcRenderer.invoke(StorageIpcChannel.getFileMetadata, {
      accountId: String(input.accountId),
      fileId: String(input.fileId)
    }),
  disconnectAccount: (input) =>
    ipcRenderer.invoke(StorageIpcChannel.disconnectAccount, { accountId: String(input.accountId) }),
  revokeAndDisconnect: (input) =>
    ipcRenderer.invoke(StorageIpcChannel.revokeAndDisconnect, { accountId: String(input.accountId) }),
  // Returns only digest/timing facts; the bytes never cross the bridge.
  verifyFileRead: (input) =>
    ipcRenderer.invoke(StorageIpcChannel.verifyFileRead, {
      accountId: String(input.accountId),
      fileId: String(input.fileId),
      offset: Number(input.offset),
      length: Number(input.length)
    }),
  removeAllAccounts: () => ipcRenderer.invoke(StorageIpcChannel.removeAllAccounts)
};

// Status and restart only; the renderer never learns the agent's port or secret.
const agent: AgentApi = {
  getStatus: () => ipcRenderer.invoke(AgentIpcChannel.getStatus),
  restart: () => ipcRenderer.invoke(AgentIpcChannel.restart),
  onStatusChange: (listener) => {
    const wrapped = (_event: IpcRendererEvent, status: AgentStatus): void => listener(status);
    ipcRenderer.on(AgentIpcChannel.statusChanged, wrapped);
    return () => {
      ipcRenderer.removeListener(AgentIpcChannel.statusChanged, wrapped);
    };
  }
};

// Cache status and controls only: never paths, keys or tokens.
const cache: CacheApi = {
  getStatus: () => ipcRenderer.invoke(CacheIpcChannel.getStatus),
  setBudget: (input) => ipcRenderer.invoke(CacheIpcChannel.setBudget, { budgetBytes: Number(input.budgetBytes) }),
  clear: () => ipcRenderer.invoke(CacheIpcChannel.clear),
  changeFolder: (input) => ipcRenderer.invoke(CacheIpcChannel.changeFolder, { useDefault: input.useDefault === true })
};

// Streaming settings and byte counters only (Batch 10.5); never file bytes.
const streaming: StreamingApi = {
  getStatus: () => ipcRenderer.invoke(StreamingIpcChannel.getStatus),
  setSettings: (input) =>
    ipcRenderer.invoke(StreamingIpcChannel.setSettings, {
      enabled: Boolean(input.enabled),
      bufferBytesPerHandle: Number(input.bufferBytesPerHandle),
      bufferBytesTotal: Number(input.bufferBytesTotal),
      readAheadBytes: Number(input.readAheadBytes),
      tailPrefetch: Boolean(input.tailPrefetch)
    })
};

// Virtual drive (Batch 8): states and actions only; no port, capability, grant or path crosses.
const vfs: VirtualDriveApi = {
  getStatus: () => ipcRenderer.invoke(VirtualDriveIpcChannel.getStatus),
  mount: () => ipcRenderer.invoke(VirtualDriveIpcChannel.mount),
  unmount: () => ipcRenderer.invoke(VirtualDriveIpcChannel.unmount),
  openInExplorer: () => ipcRenderer.invoke(VirtualDriveIpcChannel.openInExplorer),
  setDriveLetter: (input) => ipcRenderer.invoke(VirtualDriveIpcChannel.setDriveLetter, { letter: String(input.letter) }),
  onChange: (listener) => {
    const wrapped = (_event: unknown, status: VirtualDriveStatus) => listener(status);
    ipcRenderer.on(VirtualDriveIpcChannel.changed, wrapped);
    return () => {
      ipcRenderer.removeListener(VirtualDriveIpcChannel.changed, wrapped);
    };
  },
  getAutoStart: () => ipcRenderer.invoke(VirtualDriveIpcChannel.getAutoStart),
  setAutoStart: (input) => ipcRenderer.invoke(VirtualDriveIpcChannel.setAutoStart, { enabled: input.enabled === true })
};

// Batch UI-2: the theme choice only, so the title bar and window background match it.
const appearance: AppearanceApi = {
  setTheme: (input) => ipcRenderer.invoke(AppearanceIpcChannel.setTheme, { theme: String(input.theme) })
};

// Batch 17: no log text or path crosses the bridge; main copies to the clipboard and opens the folder.
const diagnostics: DiagnosticsApi = {
  getStatus: () => ipcRenderer.invoke(DiagnosticsIpcChannel.getStatus),
  setDebugLogging: (input) => ipcRenderer.invoke(DiagnosticsIpcChannel.setDebugLogging, { enabled: input.enabled === true }),
  copyLogForSupport: () => ipcRenderer.invoke(DiagnosticsIpcChannel.copyLog),
  openLogsFolder: () => ipcRenderer.invoke(DiagnosticsIpcChannel.openLogsFolder)
};

// Batch 20: version numbers and states only; no address crosses the bridge in either direction.
const updates: UpdatesApi = {
  getStatus: () => ipcRenderer.invoke(UpdatesIpcChannel.getStatus),
  checkNow: () => ipcRenderer.invoke(UpdatesIpcChannel.checkNow),
  setEnabled: (input) => ipcRenderer.invoke(UpdatesIpcChannel.setEnabled, { enabled: input.enabled === true }),
  openDownloadPage: () => ipcRenderer.invoke(UpdatesIpcChannel.openDownloadPage),
  openReleaseNotes: () => ipcRenderer.invoke(UpdatesIpcChannel.openReleaseNotes),
  onChange: (listener) => {
    const wrapped = (_event: IpcRendererEvent, status: UpdateStatus): void => listener(status);
    ipcRenderer.on(UpdatesIpcChannel.changed, wrapped);
    return () => {
      ipcRenderer.removeListener(UpdatesIpcChannel.changed, wrapped);
    };
  }
};

const api: HyperdriveApi = {
  storage,
  agent,
  cache,
  vfs,
  streaming,
  appearance,
  diagnostics,
  updates
};

contextBridge.exposeInMainWorld('hyperdrive', api);
