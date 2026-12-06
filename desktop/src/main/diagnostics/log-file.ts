import { promises as fsPromises } from 'node:fs';
import { join } from 'node:path';
import { redactLine } from './redact';

/**
 * Batch 17 (ADR 0013): one local log file, %APPDATA%\HyperDrive\logs\hyperdrive.log, written only by the
 * main process. The agent's and the drive's lines arrive through it, so there is one file to send.
 * Rotation: when the file would pass `maxBytes` it becomes hyperdrive.1.log (older ones shift up to
 * `keep`), so the logs never use more than about (keep + 1) × maxBytes. Every line is redacted first.
 * Writes are queued and never throw: logging must not break the app.
 */

export type LogLevel = 'ERROR' | 'WARN' | 'INFO' | 'DEBUG';
export type LogSource = 'app' | 'agent' | 'drive';

type FsLike = Pick<typeof fsPromises, 'mkdir' | 'appendFile' | 'rename' | 'stat' | 'readFile' | 'unlink'>;

export interface LogFileOptions {
  readonly dir: string;
  /** Fixed facts for the top of each file and of the support copy (versions, no personal data). */
  readonly header: () => readonly string[];
  readonly debug: boolean;
  readonly fs?: FsLike;
  readonly now?: () => Date;
  readonly maxBytes?: number;
  readonly keep?: number;
}

export const LOG_FILE_NAME = 'hyperdrive.log';
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_KEEP = 3;
/** The support copy holds at most this much of the newest log text. */
export const SUPPORT_COPY_MAX_BYTES = 2 * 1024 * 1024;

export class LogFile {
  readonly file: string;
  private readonly fs: FsLike;
  private readonly now: () => Date;
  private readonly maxBytes: number;
  private readonly keep: number;
  private size = -1; // unknown until the first write
  private queue: Promise<void> = Promise.resolve();
  private failed = false;

  constructor(private readonly options: LogFileOptions) {
    this.file = join(options.dir, LOG_FILE_NAME);
    this.fs = options.fs ?? fsPromises;
    this.now = options.now ?? (() => new Date());
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    this.keep = options.keep ?? DEFAULT_KEEP;
  }

  get debug(): boolean {
    return this.options.debug;
  }

  /** Queues one redacted line. DEBUG lines are dropped unless debug logging is on. */
  write(level: LogLevel, source: LogSource, message: string): void {
    if (level === 'DEBUG' && !this.options.debug) return;
    const line = `${this.now().toISOString()} ${level.padEnd(5)} [${source}] ${redactLine(message)}\n`;
    this.queue = this.queue.then(() => this.append(line)).catch(() => {
      this.failed = true;
    });
  }

  /** Resolves when everything queued so far is on disk (or failed). */
  flush(): Promise<void> {
    return this.queue;
  }

  /** True once a write failed (for example the folder can't be created); the app carries on. */
  get unavailable(): boolean {
    return this.failed;
  }

  private rotated(index: number): string {
    return join(this.options.dir, `hyperdrive.${index}.log`);
  }

  private async append(line: string): Promise<void> {
    const bytes = Buffer.byteLength(line, 'utf8');
    if (this.size < 0) {
      await this.fs.mkdir(this.options.dir, { recursive: true });
      this.size = await this.fs.stat(this.file).then((s) => s.size, () => 0);
    }
    if (this.size > 0 && this.size + bytes > this.maxBytes) await this.rotate();
    if (this.size === 0) {
      const head = this.headerBlock('HyperDrive log');
      await this.fs.appendFile(this.file, head, 'utf8');
      this.size += Buffer.byteLength(head, 'utf8');
    }
    await this.fs.appendFile(this.file, line, 'utf8');
    this.size += bytes;
  }

  private async rotate(): Promise<void> {
    await this.fs.unlink(this.rotated(this.keep)).catch(() => undefined);
    for (let i = this.keep - 1; i >= 1; i--) {
      await this.fs.rename(this.rotated(i), this.rotated(i + 1)).catch(() => undefined);
    }
    await this.fs.rename(this.file, this.rotated(1)).catch(() => undefined);
    this.size = 0;
  }

  private headerBlock(title: string): string {
    const lines = [`# ${title}`, ...this.options.header().map((l) => `# ${redactLine(l)}`)];
    return `${lines.join('\n')}\n`;
  }

  /**
   * The newest log text (oldest file first, at most SUPPORT_COPY_MAX_BYTES), every line redacted again,
   * under a fresh header. Throws only if there is no log at all.
   */
  async supportCopy(): Promise<{ text: string; lines: number }> {
    await this.flush();
    const parts: string[] = [];
    for (let i = this.keep; i >= 1; i--) {
      const text = await this.fs.readFile(this.rotated(i), 'utf8').catch(() => null);
      if (text) parts.push(text);
    }
    const current = await this.fs.readFile(this.file, 'utf8').catch(() => null);
    if (current) parts.push(current);
    if (parts.length === 0) throw new Error('no log');
    let all = parts.join('');
    if (Buffer.byteLength(all, 'utf8') > SUPPORT_COPY_MAX_BYTES) {
      all = all.slice(-SUPPORT_COPY_MAX_BYTES);
      all = all.slice(all.indexOf('\n') + 1); // start at a whole line
    }
    const body = all
      .split(/\r?\n/)
      .filter((l) => l.length > 0)
      .map((l) => (l.startsWith('#') ? l : redactLine(l)));
    const head = this.headerBlock(`HyperDrive support log (redacted), copied ${this.now().toISOString()}`);
    return { text: `${head}${body.join('\n')}\n`, lines: body.length };
  }
}
