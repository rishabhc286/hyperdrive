// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Batch UI-1: checks the real stylesheet. The two dark blocks (explicit Dark and "System" while Windows is
 * dark) must be identical, and every text colour must reach WCAG AA contrast (4.5:1) on the backgrounds
 * it is used on, in both themes. (Kept with the Node-typed tests because it reads the file from disk.)
 */
const css = readFileSync(join(__dirname, '..', 'renderer', 'src', 'styles.css'), 'utf8');

function blocks(name: string): Record<string, string>[] {
  const found: Record<string, string>[] = [];
  const re = new RegExp(String.raw`/\* theme:${name} \*/([\s\S]*?)/\* end \*/`, 'g');
  for (const match of css.matchAll(re)) {
    const vars: Record<string, string> = {};
    for (const v of match[1]!.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6})/gi)) vars[v[1]!] = v[2]!.toLowerCase();
    found.push(vars);
  }
  return found;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** [foreground, background] pairs as used in styles.css. */
const PAIRS: [string, string][] = [
  ['text', 'bg'],
  ['text', 'surface'],
  ['text', 'surface-raised'],
  ['text-muted', 'bg'],
  ['text-muted', 'surface'],
  ['text-muted', 'surface-raised'],
  ['accent', 'surface'],
  ['accent', 'bg'],
  ['on-accent', 'accent'],
  ['on-primary', 'primary'],
  ['on-primary', 'primary-strong'],
  ['on-primary', 'danger'],
  ['on-primary', 'danger-strong'],
  ['hero-text', 'hero'],
  ['hero-muted', 'hero'],
  ['hero', 'hero-muted'],
  ['text', 'accent-soft'],
  ['bad', 'surface-raised'],
  ['ok', 'ok-bg'],
  ['warn', 'warn-bg'],
  ['warn', 'surface'],
  ['bad', 'surface'],
  ['text', 'ok-bg'],
  ['text', 'warn-bg'],
  ['text', 'info-bg'],
  ['text-muted', 'info-bg']
];

describe('styles.css themes', () => {
  it('has one light block and two identical dark blocks', () => {
    expect(blocks('light')).toHaveLength(1);
    const dark = blocks('dark');
    expect(dark).toHaveLength(2);
    expect(dark[0]).toEqual(dark[1]);
    expect(Object.keys(dark[0]!).sort()).toEqual(Object.keys(blocks('light')[0]!).sort());
  });

  it.each(['light', 'dark'])('%s: every text colour pair reaches 4.5:1', (name) => {
    const vars = blocks(name)[0]!;
    const failures = PAIRS.map(([fg, bg]) => ({ fg, bg, ratio: contrast(vars[fg]!, vars[bg]!) })).filter((p) => !(p.ratio >= 4.5));
    expect(failures).toEqual([]);
  });

  it('the focus ring is visible on the page and card backgrounds (3:1, non-text)', () => {
    for (const name of ['light', 'dark']) {
      const vars = blocks(name)[0]!;
      expect(contrast(vars.focus!, vars.bg!)).toBeGreaterThanOrEqual(3);
      expect(contrast(vars.focus!, vars.surface!)).toBeGreaterThanOrEqual(3);
      // Inside the lit drive panel the ring uses the panel's text colour.
      expect(contrast(vars['hero-text']!, vars.hero!)).toBeGreaterThanOrEqual(3);
    }
  });

  it('uses rem for type sizes so Windows display scaling applies', () => {
    const pxFonts = [...css.matchAll(/font-size:\s*(\d+)px/g)];
    expect(pxFonts).toEqual([]);
  });
});
