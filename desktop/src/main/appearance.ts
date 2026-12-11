import { readFileSync, promises as fsPromises } from 'node:fs';
import { dirname } from 'node:path';
import { isThemeSource, type ThemeSource } from '../shared/appearance';

/**
 * Batch UI-2: the theme the user chose, kept by the main process too, so the window starts with the
 * right title bar and background colour (no dark flash in light mode). Not personal data.
 * File: %APPDATA%\HyperDrive\appearance.json = {"v":1,"theme":"system"|"light"|"dark"}.
 */

/** The page background (styles.css --bg) of each theme: what the window shows before it paints. */
export const WINDOW_BACKGROUND = { light: '#f3f5f9', dark: '#0e1117' } as const;

export function windowBackground(dark: boolean): string {
  return dark ? WINDOW_BACKGROUND.dark : WINDOW_BACKGROUND.light;
}

type FsLike = Pick<typeof fsPromises, 'writeFile' | 'rename' | 'mkdir'>;

export class AppearanceSettings {
  constructor(
    private readonly file: string,
    private readonly readSync: (file: string) => string = (f) => readFileSync(f, 'utf8'),
    private readonly fs: FsLike = fsPromises
  ) {}

  /** Synchronous: it is needed before the first window is created. Anything unexpected = "system". */
  loadSync(): ThemeSource {
    try {
      const parsed = JSON.parse(this.readSync(this.file)) as { v?: unknown; theme?: unknown };
      return parsed.v === 1 && isThemeSource(parsed.theme) ? parsed.theme : 'system';
    } catch {
      return 'system';
    }
  }

  async save(theme: ThemeSource): Promise<void> {
    if (!isThemeSource(theme)) throw new Error('invalid theme');
    await this.fs.mkdir(dirname(this.file), { recursive: true });
    await this.fs.writeFile(`${this.file}.tmp`, JSON.stringify({ v: 1, theme }), 'utf8');
    await this.fs.rename(`${this.file}.tmp`, this.file);
  }
}
