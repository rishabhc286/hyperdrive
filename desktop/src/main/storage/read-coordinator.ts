import { createHash } from 'node:crypto';
import type {
  FilePage,
  ReadDiagnostic,
  ReadError,
  StorageError,
  StorageFile,
  StorageProvider,
  VerifyReadRequest
} from '../../shared/storage';
import { MAX_READ_BYTES, PROVIDER_FILE_ID, UUID, isValidContinuation, isValidDirectory } from '../../shared/storage';
import { BYPASS_REASONS, NOT_ADMITTED_REASONS, type CacheOutcome } from '../../shared/cache';
import { AgentUnavailableError, type AgentPostPath, type AgentPostResponse } from '../agent/agent-manager';
import { AccountError, type ReadCredential } from '../accounts/account-manager';
import { parseFile, parseFilePage } from './parse';

/** The parts of AgentManager the coordinator needs (a double in tests). */
export interface AgentPort {
  instanceId(): string | null;
  post(path: AgentPostPath, body: unknown, timeoutMs?: number, signal?: AbortSignal): Promise<AgentPostResponse & { instanceId: string }>;
  restart(): Promise<unknown>;
}

export interface ReadCoordinatorDeps {
  /**
   * Batch 14: a provider access token from the account manager (refreshed on this PC; may throw
   * AccountError). `forceRefresh` after the provider rejected the previous one.
   */
  readonly issueCredential: (accountId: string, options?: { forceRefresh?: boolean }) => Promise<ReadCredential>;
  readonly agent: AgentPort;
  /** Batch 7 cache policy: key hand-off before reads, account purge on disconnect, purge on logout. */
  readonly cache?: {
    ensureSession(): Promise<boolean>;
    forgetAccount(accountId: string): Promise<void>;
    endSession(): Promise<unknown>;
  };
  readonly now?: () => number;
}

interface Handle {
  readonly handle: string;
  readonly provider: StorageProvider;
  readonly instanceId: string;
  readonly retentionExpiresAt: number;
}

/** A file-browser call failed; `code` is what the renderer gets. */
export class FilesError extends Error {
  /** The precise read error behind it (for "Verify file read"), when known. */
  readonly readCode: ReadError;
  constructor(
    readonly code: StorageError,
    readCode?: ReadError
  ) {
    super(code);
    this.name = 'FilesError';
    this.readCode = readCode ?? filesToReadError(code);
  }
}

/** Re-delegate when a handle has less than this left. */
const RENEW_MARGIN_MS = 60_000;
const READ_TIMEOUT_MS = 60_000;
const DECODER = new TextDecoder();

/**
 * Main-process read coordinator (Batch 6). Delegation flow:
 * backend issues a provider access token for an owned account → this class hands it to the agent
 * immediately → only the agent's opaque handle is kept here. Renewals are single-flight per
 * account; one controlled re-delegation follows a rejected/expired credential. File bytes from the
 * agent are hashed and zeroed here; they never reach the renderer, disk or logs.
 */
export class ReadCoordinator {
  private readonly handles = new Map<string, Handle>();
  private readonly renewals = new Map<string, Promise<Handle>>();
  /**
   * Bumped by forgetAccount (per account) and reset (all accounts). A delegation or read that
   * started before a disconnect/logout and finishes after it is discarded, and a credential it
   * installed in the agent is cleared again, so in-flight work can't restore access.
   */
  private readonly accountEpochs = new Map<string, number>();
  private globalEpoch = 0;
  private readonly now: () => number;

  constructor(private readonly deps: ReadCoordinatorDeps) {
    this.now = deps.now ?? Date.now;
  }

  async verifyRead(request: VerifyReadRequest): Promise<ReadDiagnostic> {
    const { accountId, fileId, offset, length } = request;
    if (
      !UUID.test(accountId) ||
      !PROVIDER_FILE_ID.test(fileId) ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(length) ||
      length < 1 ||
      length > MAX_READ_BYTES
    ) {
      return fail('invalid-request');
    }
    let file: StorageFile;
    try {
      file = await this.fileMetadata(accountId, fileId);
    } catch (error) {
      return fail(error instanceof FilesError ? error.readCode : 'unknown');
    }
    // Only real, ordinary, downloadable files with a known size (needed for EOF semantics).
    if (file.kind !== 'FILE' || !file.canDownload || file.sizeBytes === null || file.providerFileId !== fileId) {
      return fail('unsupported-file');
    }
    const body = {
      fileId,
      offset,
      length,
      expectedSize: file.sizeBytes,
      expectedRevision: file.providerRevision
    };

    const epoch = this.epochOf(accountId);
    // Best effort: without a cache session the agent simply serves the read uncached (and says so).
    await this.deps.cache?.ensureSession().catch(() => false);

    let refresh = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      let handle: Handle;
      try {
        handle = await this.ensureHandle(accountId, attempt > 0, refresh);
      } catch (error) {
        return fail(error instanceof DelegationError ? error.code : accountError(error));
      }
      const started = this.now();
      let response: AgentPostResponse & { instanceId: string };
      try {
        response = await this.deps.agent.post('/local/v1/reads', { handle: handle.handle, ...body }, READ_TIMEOUT_MS);
      } catch {
        return fail('agent-unavailable');
      }
      const elapsedMs = Math.max(0, this.now() - started);
      if (this.epochOf(accountId) !== epoch) {
        response.body.fill(0);
        return fail('cancelled'); // disconnected or signed out meanwhile
      }
      if (response.status === 200 && (response.headers['content-type'] ?? '').startsWith('application/octet-stream')) {
        return this.digest(response, handle.provider, file, offset, length, elapsedMs);
      }
      const code = errorCode(response);
      if (attempt === 0 && (code === 'credential_rejected' || code === 'credential_expired' || code === 'unknown_credential')) {
        this.handles.delete(accountId); // one controlled re-delegation, then give up
        refresh = code === 'credential_rejected'; // the provider refused the token itself: refresh it
        continue;
      }
      return fail(readError(code));
    }
    return fail('credential-rejected');
  }

  /** Batch 14: one page of a folder, straight from the provider through the agent (model C). */
  async listFiles(accountId: string, directory: string | null, continuation: string | null, signal?: AbortSignal): Promise<FilePage> {
    if (!UUID.test(accountId) || (directory !== null && !isValidDirectory(directory)) || (continuation !== null && !isValidContinuation(continuation))) {
      throw new FilesError('invalid-request');
    }
    const body = { directory, continuation, pageSize: 100 };
    return parseFilePage(await this.withHandle(accountId, '/local/v1/files/list', body, signal));
  }

  /** Batch 14: one file's current metadata from the provider (model C). */
  async fileMetadata(accountId: string, fileId: string, signal?: AbortSignal): Promise<StorageFile> {
    if (!UUID.test(accountId) || !PROVIDER_FILE_ID.test(fileId)) throw new FilesError('invalid-request');
    const file = parseFile(await this.withHandle(accountId, '/local/v1/files/get', { fileId }, signal));
    if (file.providerFileId !== fileId) throw new FilesError('unknown');
    return file;
  }

  /** Runs one agent metadata call with the account's handle; one controlled re-delegation. */
  private async withHandle(
    accountId: string,
    path: '/local/v1/files/list' | '/local/v1/files/get',
    body: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<unknown> {
    const epoch = this.epochOf(accountId);
    let refresh = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      let handle: Handle;
      try {
        handle = await this.ensureHandle(accountId, attempt > 0, refresh);
      } catch (error) {
        const readCode = error instanceof DelegationError ? error.code : accountError(error);
        throw new FilesError(error instanceof DelegationError ? readToFilesError(error.code) : accountStorageError(error), readCode);
      }
      let response: AgentPostResponse & { instanceId: string };
      try {
        response = await this.deps.agent.post(path, { handle: handle.handle, ...body }, 30_000, signal);
      } catch {
        throw new FilesError(signal?.aborted ? 'cancelled' : 'provider-unavailable');
      }
      if (this.epochOf(accountId) !== epoch) throw new FilesError('cancelled');
      if (response.status === 200) {
        try {
          return JSON.parse(DECODER.decode(response.body)) as unknown;
        } catch {
          throw new FilesError('unknown');
        }
      }
      const code = errorCode(response);
      if (attempt === 0 && (code === 'credential_rejected' || code === 'credential_expired' || code === 'unknown_credential')) {
        this.handles.delete(accountId);
        refresh = code === 'credential_rejected';
        continue;
      }
      throw new FilesError(filesError(code), readError(code));
    }
    throw new FilesError('needs-reconnect', 'credential-rejected');
  }

  /** Forget one account (disconnect): drop the handle here and its credential in the agent. */
  async forgetAccount(accountId: string): Promise<void> {
    this.accountEpochs.set(accountId, (this.accountEpochs.get(accountId) ?? 0) + 1);
    this.handles.delete(accountId);
    this.renewals.delete(accountId);
    await this.clearInAgent({ accountId }); // cancels that account's reads (and shared chunk fetches)
    await this.deps.cache?.forgetAccount(accountId).catch(() => undefined);
  }

  /** Forget everything (sign-out, session expiry). */
  /**
   * Drop every handle and delegated credential. With `endCache` (a real sign-out or session expiry,
   * not a transient "checking"/"unavailable" phase) the user's cached chunks and key are purged too.
   */
  async reset(options: { endCache?: boolean } = {}): Promise<void> {
    this.globalEpoch += 1;
    this.handles.clear();
    this.renewals.clear();
    await this.clearInAgent({});
    if (options.endCache) await this.deps.cache?.endSession().catch(() => undefined);
  }

  private epochOf(accountId: string): string {
    return `${this.globalEpoch}:${this.accountEpochs.get(accountId) ?? 0}`;
  }

  private async clearInAgent(body: { accountId?: string }): Promise<void> {
    if (this.deps.agent.instanceId() === null) return; // not running: nothing is held
    try {
      const response = await this.deps.agent.post('/local/v1/credentials/clear', body, 10_000);
      if (response.status === 200) return;
    } catch (error) {
      if (error instanceof AgentUnavailableError) return;
    }
    // Couldn't confirm the clear: restart the owned agent so no delegated credential survives.
    await this.deps.agent.restart().catch(() => undefined);
  }

  private ensureHandle(accountId: string, force: boolean, refresh = false): Promise<Handle> {
    const existing = this.handles.get(accountId);
    const instance = this.deps.agent.instanceId();
    if (
      !force &&
      existing &&
      instance !== null &&
      existing.instanceId === instance &&
      existing.retentionExpiresAt - this.now() > RENEW_MARGIN_MS
    ) {
      return Promise.resolve(existing);
    }
    const pending = this.renewals.get(accountId);
    if (pending) return pending;
    const renewal = this.delegate(accountId, refresh).finally(() => {
      if (this.renewals.get(accountId) === renewal) this.renewals.delete(accountId);
    });
    this.renewals.set(accountId, renewal);
    return renewal;
  }

  private async delegate(accountId: string, refresh: boolean): Promise<Handle> {
    if (this.deps.agent.instanceId() === null) throw new DelegationError('agent-unavailable');
    const epoch = this.epochOf(accountId);
    const credential = await this.deps.issueCredential(accountId, refresh ? { forceRefresh: true } : {});
    if (this.epochOf(accountId) !== epoch) throw new DelegationError('cancelled'); // never handed to the agent
    let response: AgentPostResponse & { instanceId: string };
    try {
      response = await this.deps.agent.post(
        '/local/v1/credentials',
        {
          provider: credential.provider,
          accountId,
          accessToken: credential.accessToken,
          providerExpiresAt: credential.accessTokenExpiresAt,
          ...(credential.rootNamespaceId ? { rootNamespaceId: credential.rootNamespaceId } : {})
        },
        10_000
      );
    } catch {
      throw new DelegationError('agent-unavailable');
    }
    if (response.status !== 201) throw new DelegationError(readError(errorCode(response)));
    const parsed = safeJson(response.body);
    const handle = parsed['handle'];
    const retention = Date.parse(String(parsed['retentionExpiresAt']));
    if (typeof handle !== 'string' || !/^hdh_[A-Za-z0-9_-]{20,64}$/.test(handle) || Number.isNaN(retention)) {
      throw new DelegationError('unknown');
    }
    if (this.epochOf(accountId) !== epoch) {
      // Disconnected or signed out while the agent was installing it: take it out again.
      await this.clearInAgent({ accountId });
      throw new DelegationError('cancelled');
    }
    const record: Handle = { handle, provider: credential.provider, instanceId: response.instanceId, retentionExpiresAt: retention };
    this.handles.set(accountId, record);
    return record;
  }

  private digest(
    response: AgentPostResponse,
    provider: StorageProvider,
    file: StorageFile,
    offset: number,
    length: number,
    elapsedMs: number
  ): ReadDiagnostic {
    const bytes = response.body;
    try {
      const declared = Number(response.headers['x-hyperdrive-read-length']);
      const size = file.sizeBytes ?? 0;
      const expected = offset >= size ? 0 : Math.min(length, size - offset);
      if (bytes.byteLength > MAX_READ_BYTES || bytes.byteLength !== declared || bytes.byteLength !== expected) {
        return fail('unknown');
      }
      return {
        ok: true,
        provider,
        offset,
        bytesRequested: length,
        bytesReceived: bytes.byteLength,
        eof: response.headers['x-hyperdrive-eof'] === 'true',
        elapsedMs,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        revisionPinned: response.headers['x-hyperdrive-revision-pinned'] === 'true',
        ...cacheFacts(response.headers, bytes.byteLength)
      };
    } finally {
      bytes.fill(0); // diagnostic bytes are not kept anywhere
    }
  }
}

class DelegationError extends Error {
  constructor(readonly code: ReadError) {
    super(code);
  }
}

const OUTCOMES: readonly CacheOutcome[] = ['hit', 'miss', 'partial', 'bypass', 'none'];

/** Cache facts from the agent's headers; unknown values are dropped, numbers bounded. */
function cacheFacts(headers: Readonly<Record<string, string>>, received: number) {
  const outcome = headers['x-hyperdrive-cache'] as CacheOutcome | undefined;
  const bypass = headers['x-hyperdrive-cache-bypass'];
  const notAdmitted = headers['x-hyperdrive-cache-not-admitted'];
  const count = (v: string | undefined, max: number): number => {
    const n = Number(v);
    return Number.isSafeInteger(n) && n >= 0 && n <= max ? n : 0;
  };
  return {
    cache: outcome && OUTCOMES.includes(outcome) ? outcome : ('bypass' as CacheOutcome),
    cacheBypassReason: (BYPASS_REASONS as readonly string[]).includes(bypass ?? '') ? (bypass as (typeof BYPASS_REASONS)[number]) : null,
    cacheNotAdmittedReason: (NOT_ADMITTED_REASONS as readonly string[]).includes(notAdmitted ?? '')
      ? (notAdmitted as (typeof NOT_ADMITTED_REASONS)[number])
      : null,
    providerBytesFetched: count(headers['x-hyperdrive-provider-bytes'], 2 * MAX_READ_BYTES),
    bytesFromCache: count(headers['x-hyperdrive-cache-bytes'], received)
  };
}

function fail(error: ReadError): ReadDiagnostic {
  return { ok: false, error };
}

function safeJson(bytes: Uint8Array): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(DECODER.decode(bytes));
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function errorCode(response: AgentPostResponse): string {
  const code = safeJson(response.body)['code'];
  return typeof code === 'string' && /^[a-z_]{1,64}$/.test(code) ? code : 'unknown';
}

function readError(code: string): ReadError {
  switch (code) {
    case 'not_found':
      return 'not-found';
    case 'needs_reconnect':
      return 'needs-reconnect';
    case 'forbidden':
      return 'forbidden';
    case 'unsupported_file':
      return 'unsupported-file';
    case 'file_changed':
      return 'file-changed';
    case 'rate_limited':
      return 'rate-limited';
    case 'unavailable':
    case 'timeout':
    case 'redirect_refused':
    case 'invalid_provider_response':
    case 'truncated_response':
    case 'provider_error':
      return 'provider-unavailable';
    case 'range_not_supported':
      return 'range-not-supported';
    case 'credential_rejected':
    case 'credential_expired':
    case 'unknown_credential':
      return 'credential-rejected';
    case 'permission_missing':
      return 'content-permission-missing';
    case 'too_busy':
    case 'too_many_credentials':
      return 'rate-limited';
    case 'cancelled':
      return 'cancelled';
    case 'invalid_request':
    case 'invalid_range':
      return 'invalid-request';
    default:
      return 'unknown';
  }
}

/** A credential the account manager couldn't provide → read error. */
function accountError(error: unknown): ReadError {
  if (error instanceof AccountError) {
    switch (error.code) {
      case 'not-found':
        return 'not-found';
      case 'needs-reconnect':
        return 'needs-reconnect';
      case 'content-permission-missing':
        return 'content-permission-missing';
      case 'rate-limited':
        return 'rate-limited';
      case 'provider-unavailable':
        return 'provider-unavailable';
    }
  }
  return 'unknown';
}

/** The same, for the file browser. */
function accountStorageError(error: unknown): StorageError {
  if (error instanceof AccountError) {
    switch (error.code) {
      case 'not-found':
        return 'not-found';
      case 'needs-reconnect':
        return 'needs-reconnect';
      case 'content-permission-missing':
        return 'permission-denied';
      case 'rate-limited':
        return 'rate-limited';
      case 'provider-unavailable':
        return 'provider-unavailable';
    }
  }
  return 'unknown';
}

/** Agent listing/metadata codes → renderer storage errors. */
function filesError(code: string): StorageError {
  switch (code) {
    case 'not_found':
      return 'not-found';
    case 'forbidden':
    case 'permission_missing':
      return 'permission-denied';
    case 'needs_reconnect':
      return 'needs-reconnect';
    case 'continuation_expired':
      return 'continuation-expired';
    case 'rate_limited':
    case 'too_busy':
    case 'too_many_credentials':
      return 'rate-limited';
    case 'unavailable':
    case 'timeout':
    case 'invalid_provider_response':
    case 'response_too_large':
    case 'provider_error':
      return 'provider-unavailable';
    case 'invalid_request':
      return 'invalid-request';
    case 'cancelled':
      return 'cancelled';
    default:
      return 'unknown';
  }
}

function readToFilesError(code: ReadError): StorageError {
  switch (code) {
    case 'not-found':
    case 'needs-reconnect':
    case 'rate-limited':
    case 'provider-unavailable':
    case 'cancelled':
    case 'invalid-request':
      return code;
    case 'content-permission-missing':
      return 'permission-denied';
    case 'agent-unavailable':
      return 'provider-unavailable';
    default:
      return 'unknown';
  }
}

function filesToReadError(code: StorageError): ReadError {
  switch (code) {
    case 'not-found':
    case 'needs-reconnect':
    case 'rate-limited':
    case 'provider-unavailable':
    case 'cancelled':
    case 'invalid-request':
      return code;
    case 'permission-denied':
      return 'forbidden';
    default:
      return 'unknown';
  }
}
