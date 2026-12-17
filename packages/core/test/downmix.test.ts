// Plan 102: surround folded to stereo before an MP3 is made (MP3 holds two channels).
import { describe, expect, test } from 'vitest';
import { downmix } from '../src/segments/remux.ts';

const f = (...v: number[]) => Float32Array.from(v);

describe('downmix', () => {
  test('5.1: centre to both sides, each rear to its own, LFE dropped, never past full scale', () => {
    const g = Math.SQRT1_2;
    const k = 1 / (1 + 2 * g);
    const [l, r] = downmix([f(1, 0), f(0, 0), f(0, 1), f(1, 1), f(0, 0), f(0, 1)]);
    expect(l[0]).toBeCloseTo(k);
    expect(r[0]).toBeCloseTo(0);
    expect(l[1]).toBeCloseTo(g * k);
    expect(r[1]).toBeCloseTo(2 * g * k);
    const [fl] = downmix([f(1), f(1), f(1), f(1), f(1), f(1)]);
    expect(fl[0]).toBeLessThanOrEqual(1);
  });
  test('other layouts: extras shared by both sides', () => {
    const [l, r] = downmix([f(0.5), f(0), f(1)]);
    expect(l[0]).toBeGreaterThan(r[0] ?? 0);
    expect(r[0]).toBeGreaterThan(0);
  });
});
