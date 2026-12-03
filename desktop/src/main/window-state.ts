import { readFileSync, promises as fsPromises } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Batch UI-2: the main window opens where the user left it (size, position, maximized), never off
 * screen: a position is kept only when enough of the window lands on a display that exists now
 * (a monitor may have been unplugged). File: %APPDATA%\HyperDrive\window-state.json. Not personal data.
 */

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface WindowState {
  readonly x?: number | undefined;
  readonly y?: number | undefined;
  readonly width: number;
  readonly height: number;
  readonly maximized: boolean;
}

export const DEFAULT_WINDOW_SIZE = { width: 1200, height: 780 } as const;
/** Smallest window: the narrow layout (menu on top) still fits. */
export const MIN_WINDOW_SIZE = { width: 560, height: 480 } as const;
const MAX_SIDE = 100_000;
/** How much of the title bar must be on a display for a saved position to be reused. */
const VISIBLE = { width: 120, height: 40 } as const;

const DEFAULT_STATE: WindowState = { ...DEFAULT_WINDOW_SIZE, maximized: false };

const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** Validates what was read from disk; anything odd gives the default window. */
export function parseWindowState(raw: unknown): WindowState {
  if (typeof raw !== 'object' || raw === null) return DEFAULT_STATE;
  const r = raw as Record<string, unknown>;
  if (r['v'] !== 1 || !isInt(r['width'], 1, MAX_SIDE) || !isInt(r['height'], 1, MAX_SIDE)) return DEFAULT_STATE;
  const hasPosition = isInt(r['x'], -MAX_SIDE, MAX_SIDE) && isInt(r['y'], -MAX_SIDE, MAX_SIDE);
  return {
    width: r['width'],
    height: r['height'],
    maximized: r['maximized'] === true,
    ...(hasPosition ? { x: r['x'] as number, y: r['y'] as number } : {})
  };
}

function overlap(a: Rect, b: Rect): { width: number; height: number } {
  return {
    width: Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
    height: Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  };
}

/**
 * Fits a saved state to today's displays (their work areas). The size is clamped to the minimum and
 * to the largest work area; the position is dropped (Windows centres the window) unless the top of
 * the window would be visible on some display.
 */
export function placeOnScreen(state: WindowState, workAreas: readonly Rect[]): WindowState {
  const largest = workAreas.reduce((m, a) => ({ width: Math.max(m.width, a.width), height: Math.max(m.height, a.height) }), {
    width: 0,
    height: 0
  });
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max > 0 ? Math.max(max, min) : value));
  const width = clamp(state.width, MIN_WINDOW_SIZE.width, largest.width);
  const height = clamp(state.height, MIN_WINDOW_SIZE.height, largest.height);
  const base = { width, height, maximized: state.maximized };
  const { x, y } = state;
  if (x === undefined || y === undefined) return base;
  const titleBar: Rect = { x, y, width, height: VISIBLE.height };
  const visible = workAreas.some((area) => {
    const o = overlap(titleBar, area);
    return o.width >= VISIBLE.width && o.height >= VISIBLE.height && y >= area.y;
  });
  return visible ? { ...base, x, y } : base;
}

type FsLike = Pick<typeof fsPromises, 'writeFile' | 'rename' | 'mkdir'>;

export class WindowStateStore {
  constructor(
    private readonly file: string,
    private readonly readSync: (file: string) => string = (f) => readFileSync(f, 'utf8'),
    private readonly fs: FsLike = fsPromises
  ) {}

  /** Synchronous: needed before the window is created. */
  loadSync(): WindowState {
    try {
      return parseWindowState(JSON.parse(this.readSync(this.file)));
    } catch {
      return DEFAULT_STATE;
    }
  }

  async save(bounds: Rect, maximized: boolean): Promise<void> {
    const state = parseWindowState({ v: 1, ...roundRect(bounds), maximized });
    await this.fs.mkdir(dirname(this.file), { recursive: true });
    await this.fs.writeFile(`${this.file}.tmp`, JSON.stringify({ v: 1, ...state }), 'utf8');
    await this.fs.rename(`${this.file}.tmp`, this.file);
  }
}

function roundRect(r: Rect): Rect {
  return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
}

/** The parts of a BrowserWindow this needs (so it can be tested without Electron). */
export interface TrackedWindow {
  getNormalBounds(): Rect;
  isMaximized(): boolean;
  isMinimized(): boolean;
  on(event: 'resize' | 'move' | 'maximize' | 'unmaximize' | 'close', listener: () => void): unknown;
}

/** Saves the window's normal bounds and maximized state shortly after it changes, and when it closes. */
export function trackWindowState(
  window: TrackedWindow,
  store: Pick<WindowStateStore, 'save'>,
  timers: { set: (fn: () => void, ms: number) => unknown; clear: (handle: unknown) => void } = {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
  },
  delayMs = 500
): void {
  let pending: unknown = null;
  const save = () => {
    pending = null;
    if (window.isMinimized()) return; // a minimized window's position isn't where the user wants it
    void store.save(window.getNormalBounds(), window.isMaximized()).catch(() => undefined);
  };
  const later = () => {
    if (pending !== null) timers.clear(pending);
    pending = timers.set(save, delayMs);
  };
  for (const event of ['resize', 'move', 'maximize', 'unmaximize'] as const) window.on(event, later);
  window.on('close', () => {
    if (pending !== null) timers.clear(pending);
    save();
  });
}
