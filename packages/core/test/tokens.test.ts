// Plan 049: the theme's colour pairs are measured, not eyeballed — every ink on the ground it
// is drawn on, in both themes (WCAG 2.2: 4.5:1 for text, 3:1 for a control's boundary).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';

const css = readFileSync(join(import.meta.dirname, '../../ui/src/styles.css'), 'utf8');

function tokens(block: string): Record<string, [number, number, number]> {
  const out: Record<string, [number, number, number]> = {};
  for (const m of block.matchAll(/--([a-z0-9-]+):\s*([\d.]+)\s+([\d.]+)%\s+([\d.]+)%;/g))
    out[m[1] as string] = [Number(m[2]), Number(m[3]), Number(m[4])];
  return out;
}
const light = tokens(
  css.slice(css.indexOf(':root {'), css.indexOf('@media (prefers-color-scheme')),
);
const dark = tokens(
  css.slice(css.indexOf(':root[data-theme="dark"] {'), css.indexOf('@theme inline')),
);

function luminance([h, s, l]: [number, number, number]): number {
  const S = s / 100;
  const L = l / 100;
  const a = S * Math.min(L, 1 - L);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = L - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(0) + 0.7152 * f(8) + 0.0722 * f(4);
}
function contrast(t: Record<string, [number, number, number]>, ink: string, ground: string) {
  const a = luminance(t[ink] as [number, number, number]);
  const b = luminance(t[ground] as [number, number, number]);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const TEXT: [string, string][] = [
  ['foreground', 'background'],
  ['foreground', 'card'],
  ['foreground', 'pill'],
  ['muted-foreground', 'background'],
  ['muted-foreground', 'card'],
  ['muted-foreground', 'input'],
  ['muted-foreground', 'surface-2'],
  ['muted-foreground', 'surface-3'],
  ['primary-foreground', 'primary'],
  ['primary-soft-foreground', 'primary-soft'],
  ['success-soft-foreground', 'success-soft'],
  ['warning-soft-foreground', 'warning-soft'],
  ['info-soft-foreground', 'info-soft'],
  ['destructive-soft-foreground', 'destructive-soft'],
  ['destructive-soft-foreground', 'surface-2'],
];
const EDGES: [string, string][] = [
  ['edge', 'card'],
  ['edge', 'input'],
  ['primary', 'card'],
];

for (const [name, t] of [
  ['light', light],
  ['dark', dark],
] as const)
  describe(`theme contrast — ${name}`, () => {
    test.each(TEXT)('%s on %s is readable (≥ 4.5:1)', (ink, ground) => {
      expect(contrast(t, ink, ground)).toBeGreaterThanOrEqual(4.5);
    });
    test.each(EDGES)('%s against %s reads as an edge (≥ 3:1)', (ink, ground) => {
      expect(contrast(t, ink, ground)).toBeGreaterThanOrEqual(3);
    });
  });

test('both themes define the same tokens', () => {
  expect(Object.keys(dark).sort()).toEqual(Object.keys(light).sort());
});
