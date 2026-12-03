import { promises as fsPromises } from 'node:fs';
import { dirname } from 'node:path';
import { DEFAULT_DRIVE_LETTER, isAllowedDriveLetter } from '../../shared/vfs';

type FsLike = Pick<typeof fsPromises, 'readFile' | 'writeFile' | 'rename' | 'mkdir'>;

interface Stored {
  readonly driveLetter: string;
  /** Batch UI-2: turn the drive on when HyperDrive starts. Missing (older files) = off. */
  readonly autoStart: boolean;
}

/** The configured drive letter and auto-start choice (not secrets), validated on load and save. */
export class DriveSettings {
  constructor(
    private readonly file: string,
    private readonly fs: FsLike = fsPromises
  ) {}

  private async read(): Promise<Stored> {
    try {
      const parsed = JSON.parse(await this.fs.readFile(this.file, 'utf8')) as { v?: unknown; driveLetter?: unknown; autoStart?: unknown };
      if (parsed.v !== 1) return { driveLetter: DEFAULT_DRIVE_LETTER, autoStart: false };
      return {
        driveLetter: isAllowedDriveLetter(parsed.driveLetter) ? parsed.driveLetter : DEFAULT_DRIVE_LETTER,
        autoStart: parsed.autoStart === true
      };
    } catch {
      return { driveLetter: DEFAULT_DRIVE_LETTER, autoStart: false };
    }
  }

  private async write(next: Stored): Promise<void> {
    await this.fs.mkdir(dirname(this.file), { recursive: true });
    await this.fs.writeFile(`${this.file}.tmp`, JSON.stringify({ v: 1, driveLetter: next.driveLetter, autoStart: next.autoStart }), 'utf8');
    await this.fs.rename(`${this.file}.tmp`, this.file);
  }

  async load(): Promise<string> {
    return (await this.read()).driveLetter;
  }

  async save(letter: string): Promise<void> {
    if (!isAllowedDriveLetter(letter)) throw new Error('invalid drive letter');
    await this.write({ ...(await this.read()), driveLetter: letter });
  }

  async loadAutoStart(): Promise<boolean> {
    return (await this.read()).autoStart;
  }

  async saveAutoStart(enabled: boolean): Promise<void> {
    if (typeof enabled !== 'boolean') throw new Error('invalid auto-start value');
    await this.write({ ...(await this.read()), autoStart: enabled });
  }
}
