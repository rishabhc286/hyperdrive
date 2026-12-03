import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Batch UI-1: colour theme. "system" follows Windows (prefers-color-scheme); "light" and "dark" override it.
 * The choice is a display preference only, kept in this window's own localStorage (owner decision A,
 * 2026-12-03). Nothing else is stored there, and it never holds account data.
 */
export type ThemeChoice = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'hyperdrive.theme';

export function loadThemeChoice(): ThemeChoice {
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY);
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch {
    return 'system';
  }
}

function saveThemeChoice(choice: ThemeChoice): void {
  try {
    if (choice === 'system') window.localStorage.removeItem(THEME_STORAGE_KEY);
    else window.localStorage.setItem(THEME_STORAGE_KEY, choice);
  } catch {
    // Storage unavailable: the choice still applies until the window closes.
  }
}

function mediaMatches(query: string): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
}

export function systemTheme(): ResolvedTheme {
  return mediaMatches('(prefers-color-scheme: dark)') ? 'dark' : 'light';
}

export function resolveTheme(choice: ThemeChoice): ResolvedTheme {
  return choice === 'system' ? systemTheme() : choice;
}

/** Sets the theme on <html>: no attribute = follow Windows. */
export function applyThemeChoice(choice: ThemeChoice): void {
  const root = document.documentElement;
  if (choice === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', choice);
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => void) => { ready: Promise<void> };
};

/** Respects Windows "Animation effects" off (prefers-reduced-motion): the theme then changes at once. */
export function prefersReducedMotion(): boolean {
  return mediaMatches('(prefers-reduced-motion: reduce)');
}

/** Duration of the ink reveal. */
export const INK_DURATION_MS = 650;

/**
 * Changes the theme. With a click point, the new theme spreads from it like ink (View Transitions API,
 * built into Electron's Chromium: no dependency). Without support, a point, or with reduced motion, or
 * when the visible theme doesn't change, it switches instantly.
 */
export function changeTheme(choice: ThemeChoice, origin?: Point): void {
  const before = resolveTheme(loadThemeChoice());
  saveThemeChoice(choice);
  const doc = document as ViewTransitionDocument;
  if (!origin || typeof doc.startViewTransition !== 'function' || prefersReducedMotion() || resolveTheme(choice) === before) {
    applyThemeChoice(choice);
    return;
  }
  const transition = doc.startViewTransition(() => applyThemeChoice(choice));
  const radius = Math.hypot(Math.max(origin.x, window.innerWidth - origin.x), Math.max(origin.y, window.innerHeight - origin.y));
  void transition.ready
    .then(() => {
      document.documentElement.animate(
        {
          clipPath: [`circle(0px at ${origin.x}px ${origin.y}px)`, `circle(${Math.ceil(radius)}px at ${origin.x}px ${origin.y}px)`]
        },
        { duration: INK_DURATION_MS, easing: 'cubic-bezier(0.65, 0, 0.35, 1)', pseudoElement: '::view-transition-new(root)' }
      );
    })
    .catch(() => {
      // The transition was skipped; the theme is already applied.
    });
}

/** Where a click happened; for keyboard activation (no pointer position), the button's centre. */
export function clickOrigin(event: { clientX: number; clientY: number; detail: number; currentTarget: Element }): Point {
  if (event.detail > 0) return { x: event.clientX, y: event.clientY };
  const rect = event.currentTarget.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

/** The current choice plus the theme actually shown (follows Windows changes while on "system"). */
/**
 * `onChoice` (Batch UI-2): told the choice at start and on every change, so the main process can
 * match the Windows title bar and the window background to it.
 */
export function useTheme(onChoice?: (choice: ThemeChoice) => void) {
  const [choice, setChoice] = useState<ThemeChoice>(loadThemeChoice);
  const onChoiceRef = useRef(onChoice);
  useEffect(() => {
    onChoiceRef.current = onChoice;
  }, [onChoice]);
  useEffect(() => {
    onChoiceRef.current?.(choice);
  }, [choice]);
  const [system, setSystem] = useState<ResolvedTheme>(systemTheme);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setSystem(query.matches ? 'dark' : 'light');
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  const select = useCallback((next: ThemeChoice, origin?: Point) => {
    changeTheme(next, origin);
    setChoice(next);
  }, []);

  return { choice, resolved: choice === 'system' ? system : choice, select };
}
