import type { UpdateState, UpdateStatus } from '../../shared/updates';
import type { UpdateSettings } from './update-settings';
import { compareVersions, DOWNLOAD_PAGE_URL, parseVersion, parseVersionFile, VERSION_FILE_URL, type VersionFile } from './version-file';

export const FIRST_CHECK_MS = 30_000;
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 15_000;
const MAX_BYTES = 16 * 1024;

export interface UpdateCheckerDeps {
  readonly currentVersion: string;
  readonly settings: Pick<UpdateSettings, 'loadSync' | 'save'>;
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** Automatic checks; false in development builds ("Check now" still works). */
  readonly automatic: boolean;
  readonly onChange: (status: UpdateStatus) => void;
  readonly log: (message: string) => void;
}

/** GitHub serves release files from its own storage hosts, so only those may answer. */
function isGitHubHost(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'https:' && (hostname === 'github.com' || hostname.endsWith('.githubusercontent.com'));
  } catch {
    return false;
  }
}

async function readLimited(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('empty answer');
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new Error('answer too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Batch 20 (ADR 0012): asks GitHub for the release's version.json, 30 s after the start and then once a
 * day. The request carries no identifier, cookie or token. Failures only show after "Check now".
 */
export class UpdateChecker {
  private enabled: boolean;
  private file: VersionFile | null = null;
  private lastCheckFailed = false;
  private running: Promise<UpdateStatus> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: UpdateCheckerDeps) {
    this.enabled = deps.settings.loadSync();
  }

  start(): void {
    this.schedule(FIRST_CHECK_MS);
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  status(): UpdateStatus {
    return {
      currentVersion: this.deps.currentVersion,
      enabled: this.enabled,
      state: this.state(),
      latestVersion: this.file?.latest ?? null,
      hasReleaseNotes: this.file?.releaseNotes != null,
      checking: this.running !== null,
      lastCheckFailed: this.lastCheckFailed
    };
  }

  downloadPage(): string {
    return this.file?.downloadPage ?? DOWNLOAD_PAGE_URL;
  }

  releaseNotes(): string | null {
    return this.file?.releaseNotes ?? null;
  }

  async setEnabled(enabled: boolean): Promise<UpdateStatus> {
    await this.deps.settings.save(enabled);
    const changed = this.enabled !== enabled;
    this.enabled = enabled;
    if (!enabled) this.stop();
    else if (changed) this.schedule(FIRST_CHECK_MS);
    this.deps.onChange(this.status());
    return this.status();
  }

  /** Checks at once; calls made during a check share it. */
  check(): Promise<UpdateStatus> {
    this.running ??= this.run();
    return this.running;
  }

  private schedule(delayMs: number): void {
    this.stop();
    if (!this.deps.automatic || !this.enabled) return;
    this.timer = setTimeout(() => {
      void this.check().finally(() => this.schedule(CHECK_INTERVAL_MS));
    }, delayMs);
  }

  private async run(): Promise<UpdateStatus> {
    // After the caller has stored this promise, so the status says "checking".
    await Promise.resolve();
    this.deps.onChange(this.status());
    try {
      this.file = await this.load();
      this.lastCheckFailed = false;
    } catch (error) {
      this.lastCheckFailed = true;
      this.deps.log(`update check failed: ${error instanceof Error ? error.message : 'unknown'}`);
    }
    this.running = null;
    const status = this.status();
    this.deps.onChange(status);
    return status;
  }

  private async load(): Promise<VersionFile> {
    const response = await this.deps.fetch(VERSION_FILE_URL, {
      headers: { Accept: 'application/json', 'User-Agent': `HyperDrive/${this.deps.currentVersion}` },
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (!isGitHubHost(response.url)) throw new Error('unexpected address');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const file = parseVersionFile(await readLimited(response));
    if (!file) throw new Error('invalid version file');
    return file;
  }

  private state(): UpdateState {
    const current = this.deps.currentVersion;
    if (!this.file || !parseVersion(current)) return 'unknown';
    if (compareVersions(current, this.file.minimumSupported) < 0) return 'unsupported';
    return compareVersions(current, this.file.latest) < 0 ? 'available' : 'up-to-date';
  }
}
