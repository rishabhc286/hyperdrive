import { readFileSync, promises as fsPromises } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Batch 20: "Check for updates automatically" (default on). Not personal data.
 * File: %APPDATA%\HyperDrive\update-settings.json = {"v":1,"enabled":true|false}.
 */
type FsLike = Pick<typeof fsPromises, 'writeFile' | 'rename' | 'mkdir'>;

export class UpdateSettings {
  constructor(
    private readonly file: string,
    private readonly readSync: (file: string) => string = (f) => readFileSync(f, 'utf8'),
    private readonly fs: FsLike = fsPromises
  ) {}

  /** Off only when the file clearly says so. */
  loadSync(): boolean {
    try {
      const parsed = JSON.parse(this.readSync(this.file)) as { v?: unknown; enabled?: unknown } | null;
      return !(parsed?.v === 1 && parsed.enabled === false);
    } catch {
      return true;
    }
  }

  async save(enabled: boolean): Promise<void> {
    await this.fs.mkdir(dirname(this.file), { recursive: true });
    await this.fs.writeFile(`${this.file}.tmp`, JSON.stringify({ v: 1, enabled }), 'utf8');
    await this.fs.rename(`${this.file}.tmp`, this.file);
  }
}
