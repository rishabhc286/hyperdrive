/**
 * Appearance (Batch UI-2): the renderer tells the main process which theme the user chose, so the
 * Windows title bar and the window's background (shown before the page paints) match it. The
 * choice itself still lives in the renderer (localStorage); main keeps a copy only to start with the
 * right colours. Nothing else crosses this bridge.
 */
export type ThemeSource = 'system' | 'light' | 'dark';

export const THEME_SOURCES: readonly ThemeSource[] = ['system', 'light', 'dark'];

export function isThemeSource(value: unknown): value is ThemeSource {
  return typeof value === 'string' && (THEME_SOURCES as readonly string[]).includes(value);
}

export interface AppearanceApi {
  setTheme(input: { theme: ThemeSource }): Promise<null>;
}

export const AppearanceIpcChannel = {
  setTheme: 'hyperdrive:appearance:set-theme'
} as const;
