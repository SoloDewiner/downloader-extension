// Plan 057: detection filters — type, extension, size, host, ad hosts; and their settings.
import { describe, expect, test } from 'vitest';
import {
  cardFor,
  cleanSettings,
  contentTypeOf,
  DEFAULT_SETTINGS,
  diffSettings,
  extensionOfMedia,
  type FilterRules,
  filterMedia,
  hostMatches,
  type Media,
  MediaRegistry,
  mergeSettings,
  rulesFrom,
} from '../src/index.ts';

let n = 0;
const media = (url: string, over: Partial<Media> = {}, size?: number, mime?: string): Media => ({
  id: `m${++n}`,
  key: url,
  kind: 'file',
  drm: false,
  sources: [
    {
      id: `s${n}`,
      kind: over.kind ?? 'file',
      url,
      key: url,
      role: 'primary',
      headers: {},
      evidence: [],
      ...(size !== undefined ? { size } : {}),
      ...(mime ? { mime } : {}),
    },
  ],
  renditions: [],
  tracks: [],
  frames: [0],
  firstSeen: 0,
  lastSeen: 0,
  ...over,
});

const rules = (over: Partial<FilterRules> = {}): FilterRules => ({
  ...(rulesFrom(DEFAULT_SETTINGS) as FilterRules),
  ...over,
});

describe('content type', () => {
  test('from MIME, extension, container and label', () => {
    expect(contentTypeOf(media('https://a.test/v.mp4', {}, 0, 'video/mp4'))).toBe('video');
    expect(contentTypeOf(media('https://a.test/s.mp3'))).toBe('audio');
    // Plan 099: "audio/mpegurl" is how many servers type a playlist; the stream has a picture.
    expect(
      contentTypeOf(
        media(
          'https://a.test/master.m3u8',
          {
            kind: 'hls',
            renditions: [{ id: 'r', width: 1920, height: 1080, codecs: 'avc1.640028' }],
          },
          undefined,
          'audio/mpegurl',
        ),
      ),
    ).toBe('video');
    expect(contentTypeOf(media('https://a.test/x', {}, 0, 'audio/mpeg'))).toBe('audio');
    expect(contentTypeOf(media('https://a.test/p.webp'))).toBe('image');
    expect(contentTypeOf(media('https://a.test/c.vtt'))).toBe('subtitle');
    expect(contentTypeOf(media('https://a.test/x', { content: 'image' }))).toBe('image');
    expect(contentTypeOf(media('https://a.test/v.m3u8', { kind: 'hls' }))).toBe('video');
  });
  test('an HLS stream with audio-only renditions is audio', () => {
    const radio = media('https://a.test/r.m3u8', {
      kind: 'hls',
      renditions: [{ id: 'a', codecs: 'mp4a.40.2', bandwidth: 64000 }],
    });
    expect(contentTypeOf(radio)).toBe('audio');
  });
  test('extensions of streams', () => {
    expect(extensionOfMedia(media('https://a.test/v.m3u8?x=1', { kind: 'hls' }))).toBe('m3u8');
    expect(extensionOfMedia(media('https://a.test/v.mpd', { kind: 'dash' }))).toBe('mpd');
    expect(extensionOfMedia(media('https://a.test/v.WEBM'))).toBe('webm');
  });
});

describe('hosts', () => {
  test('suffix match, never a substring', () => {
    expect(hostMatches('pubads.g.doubleclick.net', 'doubleclick.net')).toBe(true);
    expect(hostMatches('doubleclick.net', 'doubleclick.net')).toBe(true);
    expect(hostMatches('notdoubleclick.net', 'doubleclick.net')).toBe(false);
    expect(hostMatches('x.example.com', '*.example.com')).toBe(true);
  });
  test('a rule with a path matches that path only', () => {
    expect(hostMatches('yandex.ru', 'yandex.ru/ads', 'https://yandex.ru/ads/v.mp4')).toBe(true);
    expect(hostMatches('yandex.ru', 'yandex.ru/ads', 'https://yandex.ru/video/v.mp4')).toBe(false);
  });
});

describe('filterMedia', () => {
  const MB = 1024 * 1024;
  test('defaults: files under 1 MB and ad servers hidden, with the reason', () => {
    const big = media('https://cdn.test/movie.mp4', {}, 5 * MB);
    const small = media('https://cdn.test/beep.mp4', {}, 300 * 1024);
    const ad = media('https://pubads.g.doubleclick.net/ad.mp4', {}, 5 * MB);
    const unknown = media('https://cdn.test/nosize.mp4');
    const stream = media('https://cdn.test/v.m3u8', { kind: 'hls' });
    const r = filterMedia([big, small, ad, unknown, stream], rules());
    expect(r.shown.map((m) => m.id)).toEqual([big.id, unknown.id, stream.id]);
    expect(r.hidden.map((h) => [h.media.id, h.reason])).toEqual([
      [small.id, 'size'],
      [ad.id, 'ad'],
    ]);
  });
  test('each axis', () => {
    const webm = media('https://cdn.test/a.webm', {}, 5 * MB);
    const mp3 = media('https://music.test/a.mp3', {}, 5 * MB);
    const own = media('https://tracker.example.com/x.mp4', {}, 5 * MB);
    const list = [webm, mp3, own];
    expect(filterMedia(list, rules({ hideExts: ['.WEBM'] })).hidden[0]?.reason).toBe('extension');
    expect(filterMedia(list, rules({ hideTypes: ['audio'] })).hidden[0]?.media.id).toBe(mp3.id);
    expect(filterMedia(list, rules({ hideHosts: ['example.com'] })).hidden[0]?.reason).toBe('host');
    expect(filterMedia(list, rules({ minSizeKb: 0 })).hidden).toEqual([]);
  });
  test('a file the site names as the page content is never too small (plan 102)', () => {
    const clip = {
      ...media('https://v1.pinimg.com/videos/a_720w.mp4', {}, 900 * 1024),
      claimed: true,
    };
    expect(filterMedia([clip], rules()).shown.map((m) => m.id)).toEqual([clip.id]);
  });
  test('ad list off shows ads; an edited list is what counts', () => {
    const ad = media('https://pubads.g.doubleclick.net/ad.mp4', {}, 5 * 1024 * 1024);
    expect(filterMedia([ad], rules({ adHosts: false })).shown).toHaveLength(1);
    expect(filterMedia([ad], rules({ adHostList: ['teads.tv'] })).shown).toHaveLength(1);
  });
  test('no rules (a site turned filters off) shows everything', () => {
    const s = mergeSettings({ sites: { 'a.test': { filters: 'off' } } });
    expect(rulesFrom(s, 'www.a.test')).toBeUndefined();
    expect(rulesFrom(s, 'b.test')).toBeDefined();
    const small = media('https://a.test/beep.mp4', {}, 10);
    expect(filterMedia([small], undefined).shown).toHaveLength(1);
  });
});

describe('filter settings', () => {
  test('defaults: 1 MB, ad hosts on with the built-in list', () => {
    expect(DEFAULT_SETTINGS.detection.minSizeKb).toBe(1024);
    expect(DEFAULT_SETTINGS.detection.adHosts).toBe(true);
    expect(DEFAULT_SETTINGS.detection.adHostList).toContain('doubleclick.net');
  });
  test('lists are cleaned: trimmed, lowercased, no blanks or repeats, strings only', () => {
    const c = cleanSettings({
      detection: { hideHosts: [' CDN.Example.com ', '', 'cdn.example.com', 3], minSizeKb: -5 },
    });
    expect(c.detection?.hideHosts).toEqual(['cdn.example.com']);
    expect(c.detection?.minSizeKb).toBe(0);
    expect(cleanSettings({ detection: { hideHosts: 'x' } }).detection).toBeUndefined();
  });
  test('an unchanged list is not stored; a changed one is', () => {
    expect(diffSettings(mergeSettings(undefined))).toEqual({});
    const s = mergeSettings({ detection: { adHostList: ['teads.tv'] } });
    expect(diffSettings(s)).toEqual({ detection: { adHostList: ['teads.tv'] } });
    // Merging never shares the default list with a stored one.
    s.detection.adHostList.push('x.test');
    expect(DEFAULT_SETTINGS.detection.adHostList).not.toContain('x.test');
  });
});

describe('image cards (plan 059)', () => {
  test('type, pixel size, the picture as thumbnail, one plain download', () => {
    const m = media('https://i.test/pins/originals/a1.jpg', {
      content: 'image',
      title: 'A pin',
      renditions: [{ id: 'image', width: 1200, height: 1800 }],
    });
    const c = cardFor(m);
    expect(c).toMatchObject({
      title: 'A pin',
      action: 'download',
      plain: true,
      modes: ['both'],
      fileType: 'jpg',
      summary: '1200×1800 · JPG',
      thumbnail: 'https://i.test/pins/originals/a1.jpg',
      best: { label: '1200×1800' },
    });
    expect(c.chips.map((x) => x.label)).toEqual(['JPG']);
    expect(cardFor(media('https://i.test/a.gif', { content: 'image' })).chips[0]?.label).toBe(
      'GIF',
    );
  });
});

describe('elsewhere on the page (plan 078)', () => {
  test("a site naming the page's own video hides the rest, with the reason", () => {
    const r = new MediaRegistry();
    const evidence = { via: 'network' as const, at: 1, frameId: 0 };
    r.add({ url: 'https://v16.example/own.mp4', kind: 'file', size: 15_000_000, evidence });
    r.add({ url: 'https://v16.example/feed-next.mp4', kind: 'file', size: 18_000_000, evidence });
    expect(r.list().filter((m) => m.offPage)).toHaveLength(0);
    r.page = { ...r.page, own: ['https://v16.example/own.mp4'] };
    const list = r.list();
    const res = filterMedia(list, {
      minSizeKb: 1024,
      hideTypes: [],
      hideExts: [],
      hideHosts: [],
      adHosts: true,
      adHostList: [],
    });
    expect(res.shown.map((m) => m.sources[0]?.url)).toEqual(['https://v16.example/own.mp4']);
    expect(res.hidden.map((h) => h.reason)).toEqual(['elsewhere']);
  });
});

describe('from the page before (plan 063)', () => {
  const ev = (at: number) => ({ via: 'network' as const, at, frameId: 0 });
  test('after an in-app move, an old find steps back once a new one appears', () => {
    const reg = new MediaRegistry();
    reg.add({ url: 'https://v.example.com/one.m3u8', kind: 'hls', evidence: ev(1000) });
    reg.page = { movedAt: 5000 };
    // Nothing new yet: the old video may still be the page's.
    expect(reg.list().map((m) => !!m.earlier)).toEqual([false]);
    reg.add({ url: 'https://v.example.com/two.m3u8', kind: 'hls', evidence: ev(9000) });
    expect(reg.list().map((m) => !!m.earlier)).toEqual([true, false]);
    const res = filterMedia(reg.list(), {
      minSizeKb: 1024,
      hideTypes: [],
      hideExts: [],
      hideHosts: [],
      adHosts: true,
      adHostList: [],
    });
    expect(res.hidden.map((h) => h.reason)).toEqual(['earlier']);
    expect(res.shown.map((m) => m.sources[0]?.url)).toEqual(['https://v.example.com/two.m3u8']);
  });
  test('a player that keeps playing across the move stays', () => {
    const reg = new MediaRegistry();
    reg.add({ url: 'https://v.example.com/one.m3u8', kind: 'hls', evidence: ev(1000) });
    reg.page = { movedAt: 5000 };
    reg.add({ url: 'https://v.example.com/one.m3u8', kind: 'hls', evidence: ev(12000) });
    reg.add({ url: 'https://v.example.com/two.m3u8', kind: 'hls', evidence: ev(9000) });
    expect(reg.list().map((m) => !!m.earlier)).toEqual([false, false]);
  });
});
