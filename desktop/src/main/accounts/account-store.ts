import { createHash } from 'node:crypto';
import { promises as fsPromises } from 'node:fs';
import { join } from 'node:path';
import type { AccountStatus, StorageProvider } from '../../shared/storage';
import { UUID, isStorageProvider } from '../../shared/storage';

/** Subset of Electron's safeStorage (Windows: DPAPI, current user). Injected so tests don't need Electron. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
  getSelectedStorageBackend?(): string;
}

/**
 * Whether OS-level encryption is usable. There is deliberately no plaintext fallback: on Linux,
 * Electron's "basic_text" backend is a hard-coded key and counts as unavailable.
 */
export function osEncryptionUsable(safeStorage: SafeStorageLike, platform: NodeJS.Platform = process.platform): boolean {
  const backend = platform === 'linux' ? safeStorage.getSelectedStorageBackend?.() : undefined;
  return safeStorage.isEncryptionAvailable() && backend !== 'basic_text' && backend !== 'unknown';
}

/** One connected account as stored on this PC. The refresh token is only ever held encrypted here. */
export interface StoredAccount {
  /** Local id (UUID): the agent, cache and drive use it; never derived from provider data. */
  readonly id: string;
  readonly provider: StorageProvider;
  /** Stable provider id (Google `sub`, Dropbox `account_id`). Never shown, never logged. */
  readonly providerAccountId: string;
  readonly displayName: string | null;
  readonly email: string | null;
  readonly rootType: 'USER' | 'TEAM' | null;
  readonly rootNamespaceId: string | null;
  readonly scopes: readonly string[];
  readonly connectedAt: string;
  readonly status: AccountStatus;
  readonly lastErrorCode: string | null;
  /** DPAPI-wrapped refresh token (base64), or null after the provider rejected it (reconnect needed). */
  readonly sealedRefreshToken: string | null;
}

type FsLike = Pick<typeof fsPromises, 'readFile' | 'writeFile' | 'rename' | 'rm' | 'mkdir' | 'readdir'>;

const FILE = /^[0-9a-f]{32}\.json$/;
const MAX_ACCOUNTS = 64;

/**
 * `%APPDATA%\HyperDrive\accounts\<sha256(provider:providerAccountId), 32 hex>.json` (ADR 0010 §2).
 * Writes are temp file + rename. A file that can't be parsed is deleted (it holds nothing usable);
 * a refresh token that won't decrypt (another Windows user, corrupted) makes the account "needs
 * reconnect" instead.
 */
export class AccountStore {
  readonly available: boolean;

  constructor(
    private readonly safeStorage: SafeStorageLike,
    private readonly dir: string,
    private readonly fs: FsLike = fsPromises,
    platform: NodeJS.Platform = process.platform
  ) {
    this.available = osEncryptionUsable(safeStorage, platform);
  }

  static fileName(provider: StorageProvider, providerAccountId: string): string {
    return `${createHash('sha256').update(`${provider}:${providerAccountId}`, 'utf8').digest('hex').slice(0, 32)}.json`;
  }

  async loadAll(): Promise<StoredAccount[]> {
    let names: string[];
    try {
      names = await this.fs.readdir(this.dir);
    } catch {
      return [];
    }
    const out: StoredAccount[] = [];
    for (const name of names.filter((n) => FILE.test(n)).slice(0, MAX_ACCOUNTS)) {
      const path = join(this.dir, name);
      try {
        const account = parseStored(JSON.parse(await this.fs.readFile(path, 'utf8')));
        if (!account || AccountStore.fileName(account.provider, account.providerAccountId) !== name) throw new Error('bad');
        out.push(account);
      } catch {
        await this.fs.rm(path, { force: true }).catch(() => undefined);
      }
    }
    return out;
  }

  /** Wraps a refresh token with DPAPI. Throws when OS encryption is unavailable (never plaintext). */
  seal(refreshToken: string): string {
    if (!this.available) throw new Error('OS encryption unavailable');
    return this.safeStorage.encryptString(refreshToken).toString('base64');
  }

  /** The refresh token, or null when it can't be unwrapped. */
  open(account: StoredAccount): string | null {
    if (!account.sealedRefreshToken || !this.available) return null;
    try {
      const token = this.safeStorage.decryptString(Buffer.from(account.sealedRefreshToken, 'base64'));
      return /^[\x21-\x7e]{16,4096}$/.test(token) ? token : null;
    } catch {
      return null;
    }
  }

  async save(account: StoredAccount): Promise<void> {
    const path = join(this.dir, AccountStore.fileName(account.provider, account.providerAccountId));
    await this.fs.mkdir(this.dir, { recursive: true });
    const temp = `${path}.tmp`;
    await this.fs.writeFile(temp, JSON.stringify({ v: 1, ...account }), { encoding: 'utf8', mode: 0o600 });
    await this.fs.rename(temp, path);
  }

  async remove(account: StoredAccount): Promise<void> {
    const path = join(this.dir, AccountStore.fileName(account.provider, account.providerAccountId));
    await this.fs.rm(path, { force: true });
    await this.fs.rm(`${path}.tmp`, { force: true });
  }

  /**
   * Batch 15, "Remove all accounts from this PC": every account file of ours in the folder, also ones
   * that never loaded. Returns how many couldn't be deleted. Other files are left alone.
   */
  async removeAll(): Promise<number> {
    let names: string[];
    try {
      names = await this.fs.readdir(this.dir);
    } catch {
      return 0;
    }
    let failed = 0;
    for (const name of names) {
      if (!FILE.test(name) && !/^[0-9a-f]{32}\.json\.tmp$/.test(name)) continue;
      try {
        await this.fs.rm(join(this.dir, name), { force: true });
      } catch {
        failed += 1;
      }
    }
    return failed;
  }
}

function str(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.length <= max ? value : null;
}

export function parseStored(value: unknown): StoredAccount | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  const scopes = v['scopes'];
  if (
    v['v'] !== 1 ||
    typeof v['id'] !== 'string' ||
    !UUID.test(v['id']) ||
    !isStorageProvider(v['provider']) ||
    typeof v['providerAccountId'] !== 'string' ||
    !/^[A-Za-z0-9_:-]{1,255}$/.test(v['providerAccountId']) ||
    !Array.isArray(scopes) ||
    scopes.length > 32 ||
    !scopes.every((s) => typeof s === 'string' && s.length <= 200) ||
    typeof v['connectedAt'] !== 'string' ||
    Number.isNaN(Date.parse(v['connectedAt'])) ||
    !(v['status'] === 'CONNECTED' || v['status'] === 'NEEDS_RECONNECT') ||
    !(v['rootType'] === null || v['rootType'] === 'USER' || v['rootType'] === 'TEAM') ||
    !(v['rootNamespaceId'] === null || (typeof v['rootNamespaceId'] === 'string' && /^[0-9]{1,64}$/.test(v['rootNamespaceId']))) ||
    !(v['sealedRefreshToken'] === null || (typeof v['sealedRefreshToken'] === 'string' && v['sealedRefreshToken'].length <= 16384)) ||
    (v['provider'] === 'DROPBOX') !== (v['rootNamespaceId'] !== null)
  ) {
    return null;
  }
  return {
    id: v['id'],
    provider: v['provider'],
    providerAccountId: v['providerAccountId'],
    displayName: str(v['displayName'], 200),
    email: str(v['email'], 320),
    rootType: v['rootType'],
    rootNamespaceId: v['rootNamespaceId'],
    scopes: scopes as string[],
    connectedAt: v['connectedAt'],
    status: v['status'],
    lastErrorCode: str(v['lastErrorCode'], 64),
    sealedRefreshToken: v['sealedRefreshToken']
  };
}
