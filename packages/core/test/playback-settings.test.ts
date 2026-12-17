import { describe, expect, it } from 'vitest';
import { mergeSettings, playbackFor, siteOverrideFor } from '../src/settings.ts';

const s = (sites: Record<string, object>) => mergeSettings({ sites } as never);

describe('playbackFor (plan 139)', () => {
  it('defaults to 60 s ahead (a minute) with the buffer kept', () => {
    expect(playbackFor(s({}), 'example.com')).toMatchObject({
      prefetchUnit: 'seconds',
      prefetch: 60,
      keepBuffered: true,
    });
  });
  it('says "Reconnecting…" while a dead link is retried, unless turned off (plan 180)', () => {
    expect(playbackFor(s({}), 'example.com').reconnectHint).toBe('hint');
    const off = mergeSettings({ playback: { reconnectHint: 'none' } } as never);
    expect(playbackFor(off, 'example.com').reconnectHint).toBe('none');
  });
  it('an exact site rule beats the default, with or without www', () => {
    const st = s({ 'example.com': { prefetch: 90 } });
    expect(playbackFor(st, 'www.example.com').prefetch).toBe(90);
    expect(playbackFor(st, 'other.org').prefetch).toBe(60);
  });
  it('wildcards match, the most specific wins, exact beats wildcard', () => {
    const st = s({
      '*.example.com': { prefetch: 15 },
      '*cdn*': { prefetch: 5 },
      'video.example.com': { prefetch: 90 },
    });
    expect(playbackFor(st, 'a.example.com').prefetch).toBe(15);
    expect(playbackFor(st, 'video.example.com').prefetch).toBe(90);
    expect(playbackFor(st, 'static.cdn.net').prefetch).toBe(5);
    expect(siteOverrideFor(st, 'plain.org')).toBeUndefined();
  });
  it('a site can switch to percent, and the value is held to its range', () => {
    const st = s({ 'x.com': { prefetchUnit: 'percent', prefetch: 500 } });
    expect(playbackFor(st, 'x.com')).toMatchObject({ prefetchUnit: 'percent', prefetch: 100 });
  });
  it('wildcard characters in a pattern are not regex syntax', () => {
    const st = s({ 'a+b.*': { prefetch: 7 } });
    expect(playbackFor(st, 'a+b.com').prefetch).toBe(7);
    expect(playbackFor(st, 'aab.com').prefetch).toBe(60);
  });
});
