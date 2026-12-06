import { readFileSync, promises as fsPromises } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Batch 17: "detailed logging" (debug level) for the app, agent and drive. Read once at start, so a
 * change applies the next time HyperDrive starts. Not personal data.
 * File: %APPDATA%\HyperDrive\diagnostics.json = {"v":1,"debugLogging":true|false}.
 */
type FsLike = Pick<typeof fsPromises, 'writeFile' | 'rename' | 'mkdir'>;

export class DiagnosticsSettings {
  constructor(
    private readonly file: string,
    private readonly readSync: (file: string) => string = (f) => readFileSync(f, 'utf8'),
    private readonly fs: FsLike = fsPromises
  ) {}

  /** Anything unexpected = off. */
  loadSync(): boolean {
    try {
      const parsed = JSON.parse(this.readSync(this.file)) as { v?: unknown; debugLogging?: unknown };
      return parsed.v === 1 && parsed.debugLogging === true;
    } catch {
      return false;
    }
  }

  async save(debugLogging: boolean): Promise<void> {
    if (typeof debugLogging !== 'boolean') throw new Error('invalid setting');
    await this.fs.mkdir(dirname(this.file), { recursive: true });
    await this.fs.writeFile(`${this.file}.tmp`, JSON.stringify({ v: 1, debugLogging }), 'utf8');
    await this.fs.rename(`${this.file}.tmp`, this.file);
  }
}
