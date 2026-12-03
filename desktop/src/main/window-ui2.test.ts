// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { AppearanceSettings, windowBackground, WINDOW_BACKGROUND } from './appearance';
import { InvalidIpcPayloadError, parseAutoStartPayload, parseThemePayload } from './ipc-validation';
import { DriveSettings } from './vfs/drive-settings';
import { AUTO_START_WINDOW_MS, DriveAutoStart } from './vfs/auto-start';
import { MIN_WINDOW_SIZE, parseWindowState, placeOnScreen, trackWindowState, WindowStateStore, type Rect } from './window-state';
import type { VirtualDriveState } from '../shared/vfs';

/** Batch UI-2: window memory, theme for the title bar and background, drive auto-start. */

function memoryFs(files = new Map<string, string>()) {
  return {
    files,
    readFile: vi.fn(async (p: string) => {
      const v = files.get(p);
      if (v === undefined) throw new Error('ENOENT');
      return v;
    }),
    readSync: (p: string) => {
      const v = files.get(p);
      if (v === undefined) throw new Error('ENOENT');
      return v;
    },
    writeFile: vi.fn(async (p: string, d: string) => void files.set(p, d)),
    rename: vi.fn(async (a: string, b: string) => {
      files.set(b, files.get(a) ?? '');
      files.delete(a);
    }),
    mkdir: vi.fn(async () => undefined)
  };
}

/** The in-memory fake only implements what these classes call. */
const asFs = (fake: ReturnType<typeof memoryFs>) => fake as unknown as never;

const PRIMARY: Rect = { x: 0, y: 0, width: 1920, height: 1040 };
const SECOND: Rect = { x: 1920, y: 0, width: 1280, height: 984 };

describe('window size and position', () => {
  it('reads only well-formed state; anything else is the default window', () => {
    expect(parseWindowState({ v: 1, x: 10, y: 20, width: 900, height: 700, maximized: true })).toEqual({ x: 10, y: 20, width: 900, height: 700, maximized: true });
    expect(parseWindowState({ v: 1, width: 900, height: 700 })).toEqual({ width: 900, height: 700, maximized: false });
    for (const bad of [null, 'x', { v: 2, width: 900, height: 700 }, { v: 1, width: '900', height: 700 }, { v: 1, width: 1.5, height: 700 }, { v: 1, width: -1, height: 700 }]) {
      expect(parseWindowState(bad)).toEqual({ width: 1200, height: 780, maximized: false });
    }
    expect(parseWindowState({ v: 1, x: 'a', y: 3, width: 900, height: 700 })).not.toHaveProperty('x');
  });

  it('keeps a position on a display that exists, also a second monitor', () => {
    expect(placeOnScreen({ x: 100, y: 80, width: 1000, height: 700, maximized: false }, [PRIMARY])).toEqual({ x: 100, y: 80, width: 1000, height: 700, maximized: false });
    expect(placeOnScreen({ x: 2000, y: 50, width: 1000, height: 700, maximized: false }, [PRIMARY, SECOND])).toMatchObject({ x: 2000, y: 50 });
  });

  it('drops a position that is off screen (monitor unplugged) or with the title bar above the screen', () => {
    expect(placeOnScreen({ x: 2000, y: 50, width: 1000, height: 700, maximized: false }, [PRIMARY])).not.toHaveProperty('x');
    expect(placeOnScreen({ x: 100, y: -300, width: 1000, height: 700, maximized: false }, [PRIMARY])).not.toHaveProperty('x');
    expect(placeOnScreen({ x: 1900, y: 50, width: 1000, height: 700, maximized: false }, [PRIMARY])).not.toHaveProperty('x'); // only 20 px visible
  });

  it('clamps the size to the minimum and to the largest display', () => {
    expect(placeOnScreen({ width: 100, height: 100, maximized: false }, [PRIMARY])).toMatchObject(MIN_WINDOW_SIZE);
    expect(placeOnScreen({ width: 5000, height: 4000, maximized: true }, [PRIMARY, SECOND])).toEqual({ width: 1920, height: 1040, maximized: true });
    expect(placeOnScreen({ width: 900, height: 700, maximized: false }, [])).toEqual({ width: 900, height: 700, maximized: false });
  });

  it('saves the normal bounds shortly after changes and at close, never while minimized', async () => {
    const fs = memoryFs();
    const store = new WindowStateStore('/w.json', fs.readSync, asFs(fs));
    const listeners = new Map<string, () => void>();
    let minimized = false;
    const win = {
      getNormalBounds: () => ({ x: 10.4, y: 20, width: 900, height: 700 }),
      isMaximized: () => true,
      isMinimized: () => minimized,
      on: (event: string, l: () => void) => listeners.set(event, l)
    };
    const timers: (() => void)[] = [];
    trackWindowState(win, store, { set: (fn) => timers.push(fn), clear: () => undefined });
    listeners.get('resize')?.();
    expect(fs.writeFile).not.toHaveBeenCalled(); // waits
    timers.at(-1)?.();
    await vi.waitFor(() => expect(store.loadSync()).toEqual({ x: 10, y: 20, width: 900, height: 700, maximized: true }));

    fs.writeFile.mockClear();
    minimized = true;
    listeners.get('close')?.();
    expect(fs.writeFile).not.toHaveBeenCalled();
  });
});

describe('theme for the title bar and window background', () => {
  it('starts with the saved choice, "system" when missing or odd, and saves only valid choices', async () => {
    const fs = memoryFs();
    const settings = new AppearanceSettings('/a.json', fs.readSync, asFs(fs));
    expect(settings.loadSync()).toBe('system');
    await settings.save('light');
    expect(settings.loadSync()).toBe('light');
    fs.files.set('/a.json', JSON.stringify({ v: 1, theme: 'purple' }));
    expect(settings.loadSync()).toBe('system');
    await expect(settings.save('purple' as never)).rejects.toThrow();
  });

  it('uses the page background of each theme (styles.css --bg)', () => {
    expect(windowBackground(true)).toBe(WINDOW_BACKGROUND.dark);
    expect(windowBackground(false)).toBe(WINDOW_BACKGROUND.light);
  });

  it('IPC accepts exactly one known theme, and exactly one boolean for auto-start', () => {
    expect(parseThemePayload('c', [{ theme: 'dark' }])).toEqual({ theme: 'dark' });
    for (const bad of [[], [{ theme: 'x' }], [{ theme: 'dark', extra: 1 }], [{ theme: 'dark' }, {}], ['dark']]) {
      expect(() => parseThemePayload('c', bad)).toThrow(InvalidIpcPayloadError);
    }
    expect(parseAutoStartPayload('c', [{ enabled: true }])).toEqual({ enabled: true });
    for (const bad of [[], [{ enabled: 'true' }], [{ enabled: 1 }], [{ enabled: true, x: 1 }]]) {
      expect(() => parseAutoStartPayload('c', bad)).toThrow(InvalidIpcPayloadError);
    }
  });
});

describe('drive settings file', () => {
  it('keeps the drive letter and the auto-start choice independent; older files mean off', async () => {
    const fs = memoryFs(new Map([['/d.json', JSON.stringify({ v: 1, driveLetter: 'K' })]]));
    const settings = new DriveSettings('/d.json', asFs(fs));
    expect(await settings.loadAutoStart()).toBe(false);
    await settings.saveAutoStart(true);
    expect(await settings.load()).toBe('K');
    await settings.save('M');
    expect(await settings.loadAutoStart()).toBe(true);
    expect(JSON.parse(fs.files.get('/d.json') ?? '')).toEqual({ v: 1, driveLetter: 'M', autoStart: true });
    fs.files.set('/d.json', JSON.stringify({ v: 1, driveLetter: 'M', autoStart: 'yes' }));
    expect(await settings.loadAutoStart()).toBe(false);
  });
});

describe('turn the drive on when HyperDrive starts', () => {
  function setup(enabled: boolean, states: VirtualDriveState[]) {
    let now = 0;
    const mount = vi.fn(async () => undefined);
    const auto = new DriveAutoStart({
      enabled: async () => enabled,
      state: async () => states.shift() ?? 'ready',
      mount,
      now: () => now
    });
    return { auto, mount, advance: (ms: number) => (now += ms) };
  }

  it('does nothing when the setting is off', async () => {
    const { auto, mount } = setup(false, ['ready']);
    await auto.check();
    expect(mount).not.toHaveBeenCalled();
    expect(auto.done).toBe(true);
  });

  it('waits while the agent or the accounts are still loading, then turns the drive on once', async () => {
    const { auto, mount } = setup(true, ['prerequisite-missing', 'no-accounts', 'ready']);
    await auto.check();
    await auto.check();
    expect(mount).not.toHaveBeenCalled();
    await auto.check();
    await auto.check();
    expect(mount).toHaveBeenCalledTimes(1);
  });

  it('never acts after the user turned the drive on or off themselves', async () => {
    const { auto, mount } = setup(true, ['ready']);
    auto.cancel();
    await auto.check();
    expect(mount).not.toHaveBeenCalled();
  });

  it('gives up after a failure, when already on, or after the time limit', async () => {
    for (const state of ['failed', 'mounted', 'mounting'] as const) {
      const { auto, mount } = setup(true, [state, 'ready']);
      await auto.check();
      await auto.check();
      expect(mount).not.toHaveBeenCalled();
    }
    const late = setup(true, ['no-accounts', 'ready']);
    await late.auto.check();
    late.advance(AUTO_START_WINDOW_MS + 1);
    await late.auto.check();
    expect(late.mount).not.toHaveBeenCalled();
  });

  it('two checks at the same time mount at most once', async () => {
    const { auto, mount } = setup(true, ['ready', 'ready']);
    await Promise.all([auto.check(), auto.check()]);
    expect(mount).toHaveBeenCalledTimes(1);
  });
});
