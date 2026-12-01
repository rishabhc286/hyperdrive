import type {
  ConnectedAccount,
  ConnectionStarted,
  ConnectionStatus,
  FilePage,
  ListFilesRequest,
  ProviderAvailability,
  RevokeResult,
  StorageFile,
  StorageProvider,
  StorageResult
} from '../../shared/storage';
import type { AccountManager } from '../accounts/account-manager';
import { StorageResponseError } from './parse';
import { FilesError } from './read-coordinator';

/** The account manager calls the renderer's storage API needs. */
export type AccountsPort = Pick<
  AccountManager,
  'listAccounts' | 'listProviders' | 'beginConnection' | 'getConnectionStatus' | 'cancelConnection' | 'disconnect' | 'revokeAndDisconnect'
>;

/** Folder listings and file metadata through the agent (ReadCoordinator in the app). */
export interface FilesPort {
  listFiles(accountId: string, directory: string | null, continuation: string | null, signal?: AbortSignal): Promise<FilePage>;
  fileMetadata(accountId: string, fileId: string, signal?: AbortSignal): Promise<StorageFile>;
}

export interface StorageManagerDeps {
  readonly accounts: AccountsPort;
  readonly files: FilesPort;
  /** After a disconnect: unmount, drop the agent's credentials and that account's cached chunks. */
  readonly onAccountDisconnected?: (accountId: string) => Promise<void>;
}

/**
 * Cloud-storage operations for the renderer (Batch 14, model C). Everything runs on this PC: accounts
 * and their tokens live in the main process (AccountManager), listings come from the providers
 * through the local agent. Only parsed, known fields cross the bridge; tokens never do.
 */
export class StorageManager {
  private readonly inFlight = new Map<string, Set<AbortController>>();

  constructor(private readonly deps: StorageManagerDeps) {}

  listAccounts(): Promise<StorageResult<readonly ConnectedAccount[]>> {
    return Promise.resolve(this.deps.accounts.listAccounts());
  }

  listProviders(): Promise<StorageResult<readonly ProviderAvailability[]>> {
    return Promise.resolve(this.deps.accounts.listProviders());
  }

  beginConnection(provider: StorageProvider): Promise<StorageResult<ConnectionStarted>> {
    return this.deps.accounts.beginConnection(provider);
  }

  getConnectionStatus(transactionId: string): Promise<StorageResult<ConnectionStatus>> {
    return Promise.resolve(this.deps.accounts.getConnectionStatus(transactionId));
  }

  cancelConnection(transactionId: string): Promise<StorageResult<ConnectionStatus>> {
    return Promise.resolve(this.deps.accounts.cancelConnection(transactionId));
  }

  listFiles(request: ListFilesRequest): Promise<StorageResult<FilePage>> {
    return this.tracked(request.accountId, (signal) =>
      this.deps.files.listFiles(request.accountId, request.directory ?? null, request.continuation ?? null, signal)
    );
  }

  getFileMetadata(accountId: string, fileId: string): Promise<StorageResult<StorageFile>> {
    return this.tracked(accountId, (signal) => this.deps.files.fileMetadata(accountId, fileId, signal));
  }

  /** Local unlinking only (no provider revocation): stop browsing, forget the grant, then clean up. */
  async disconnectAccount(accountId: string): Promise<StorageResult<null>> {
    this.abort(accountId);
    const result = await this.deps.accounts.disconnect(accountId);
    // Drop the agent's credential and the account's cached chunks whatever happened above.
    await this.deps.onAccountDisconnected?.(accountId).catch(() => undefined);
    return result;
  }

  /** Dropbox: revoke at Dropbox, then the same local cleanup; Google: unsupported (manual revoke). */
  async revokeAndDisconnect(accountId: string): Promise<StorageResult<RevokeResult>> {
    this.abort(accountId);
    const result = await this.deps.accounts.revokeAndDisconnect(accountId);
    if (!result.ok && result.error === 'revocation-unsupported') return result;
    await this.deps.onAccountDisconnected?.(accountId).catch(() => undefined);
    return result;
  }

  private abort(accountId: string): void {
    for (const controller of this.inFlight.get(accountId) ?? []) controller.abort();
    this.inFlight.delete(accountId);
  }

  private async tracked<T>(accountId: string, call: (signal: AbortSignal) => Promise<T>): Promise<StorageResult<T>> {
    const controller = new AbortController();
    let set = this.inFlight.get(accountId);
    if (!set) {
      set = new Set();
      this.inFlight.set(accountId, set);
    }
    set.add(controller);
    try {
      return { ok: true, value: await call(controller.signal) };
    } catch (error) {
      if (controller.signal.aborted) return { ok: false, error: 'cancelled' };
      if (error instanceof FilesError) return { ok: false, error: error.code };
      if (error instanceof StorageResponseError) return { ok: false, error: 'unknown' };
      return { ok: false, error: 'unknown' };
    } finally {
      set.delete(controller);
      if (set.size === 0 && this.inFlight.get(accountId) === set) this.inFlight.delete(accountId);
    }
  }
}
