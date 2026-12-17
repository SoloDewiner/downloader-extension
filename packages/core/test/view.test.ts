// Plan 012: the popup's view model.
import { describe, expect, test } from 'vitest';
import {
  cardFor,
  cardsFor,
  formatBytes,
  formatDuration,
  type Job,
  type Media,
  progressOf,
  siteless,
  videoChoice,
} from '../src/index.ts';

const base = (over: Partial<Media>): Media => ({
  id: 'm1',
  key: 'k',
  kind: 'file',
  drm: false,
  sources: [
    {
      id: 's',
      kind: 'file',
      url: 'https://cdn.site.me/v.mp4',
      key: 'k',
      role: 'primary',
      headers: {},
      evidence: [],
      container: 'mp4',
      size: 169_000_000,
    },
  ],
  renditions: [],
  tracks: [],
  frames: [0],
  firstSeen: 1,
  lastSeen: 1,
  ...over,
});

describe('formatting', () => {
  test('bytes and durations read like a person wrote them', () => {
    expect(formatBytes(169_433_806)).toBe('169 MB');
    expect(formatBytes(2_100_000)).toBe('2.1 MB');
    expect(formatBytes(0)).toBeUndefined();
    expect(formatDuration(1420.08)).toBe('23:40');
    expect(formatDuration(3725)).toBe('1:02:05');
  });
});

describe('cards', () => {
  test('a direct file: one-click best is the file, size known, one mode', () => {
    const c = cardFor(base({ title: 'Episode 12', duration: 1420 }));
    expect(c.title).toBe('Episode 12');
    expect(c.source).toBe('cdn.site.me');
    expect(c.action).toBe('download');
    expect(c.chips.map((x) => x.label)).toEqual(['MP4']);
    expect(c.best).toEqual({ label: 'MP4', size: 169_000_000 });
    // A readable file can also be saved as its sound or picture only, or as another type.
    expect(c.modes).toEqual(['both', 'video', 'audio']);
    expect([c.outputs, c.plain, c.fileType]).toEqual([true, true, 'mp4']);
  });

  test('YouTube: qualities with codec detail, audio choices, three modes, best = top', () => {
    const c = cardFor(
      base({
        kind: 'mse',
        site: { name: 'youtube', id: 'x' },
        title: 'Me at the zoo',
        renditions: [
          {
            id: 'r1',
            height: 1080,
            width: 1920,
            fps: 60,
            codecs: 'vp9',
            bandwidth: 4_000_000,
            estimatedSize: 50_000_000,
          },
          { id: 'r2', height: 720, width: 1280, codecs: 'avc1.64001f' },
        ],
        tracks: [
          { id: 'a1', type: 'audio', name: 'AAC 130 kbps', codecs: 'mp4a.40.2', isDefault: true },
          { id: 'c1', type: 'subtitle', lang: 'en', name: 'English' },
        ],
      }),
    );
    expect(c.action).toBe('download');
    expect(c.chips.map((x) => x.label)).toEqual(['YouTube', 'HD', 'CC']);
    expect(c.videos[0]).toEqual({
      id: 'r1',
      label: '1080p60',
      detail: 'VP9 · 1920×1080 · 4000 kbps',
      size: 50_000_000,
      estimated: true,
    });
    expect(c.videos[1]?.detail).toBe('H.264 · 1280×720');
    expect(c.audios[0]?.label).toBe('AAC 130 kbps');
    expect(c.subtitles[0]?.label).toBe('English');
    expect(c.modes).toEqual(['both', 'video', 'audio']);
    expect(c.best).toMatchObject({ videoId: 'r1', audioId: 'a1', label: '1080p' });
  });

  test('DRM is listed last and blocked; MSE records; live is live', () => {
    const cards = cardsFor([
      base({ id: 'drm', kind: 'dash', drm: true, duration: 9999 }),
      base({ id: 'mse', kind: 'mse', duration: 10 }),
      base({ id: 'live', kind: 'hls', live: true }),
    ]);
    expect(cards.map((c) => c.id)).toEqual(['mse', 'live', 'drm']);
    expect(cards[0]?.action).toBe('record');
    expect(cards[1]?.action).toBe('live');
    expect(cards[2]?.action).toBe('none');
    expect(cards[2]?.blocked).toMatch(/DRM/);
  });

  test('the newest job of the media is attached', () => {
    const job = (id: string, createdAt: number) =>
      ({ id, createdAt, mediaId: 'm1', state: 'running', bytes: { done: 1 } }) as unknown as Job;
    expect(cardFor(base({}), [job('old', 1), job('new', 5)]).job?.id).toBe('new');
  });
});

describe('progress', () => {
  const j = (over: Partial<Job>) =>
    ({ state: 'running', method: 'parallel', bytes: { done: 0 }, ...over }) as Job;
  test('percent, speed, time left; phases and states', () => {
    expect(progressOf(j({ bytes: { done: 45, total: 100 }, speed: 11 }))).toEqual({
      ratio: 0.45,
      text: '45% · 45 B of 100 B · 11 B/s · 0:05 left',
    });
    // No byte total (HLS): pieces drive the bar. A known total (YouTube files) hides them.
    expect(progressOf(j({ segments: { phase: 'fetching', done: 1, total: 4 } }))).toEqual({
      ratio: 0.25,
      text: '1/4 parts',
    });
    expect(
      progressOf(
        j({
          bytes: { done: 0, total: 37_000_000 },
          segments: { phase: 'fetching', done: 0, total: 5 },
        }),
      ).text,
    ).toBe('0% · 0 B of 37.0 MB');
    expect(progressOf(j({ segments: { phase: 'muxing', done: 5, total: 10 } })).text).toBe(
      'Putting the file together',
    );
    expect(progressOf(j({ method: 'record', bytes: { done: 2_000_000 } })).text).toBe(
      'Recording · 2.0 MB',
    );
    expect(progressOf(j({ state: 'done' }))).toEqual({ ratio: 1, text: 'Saved' });
    expect(progressOf(j({ state: 'failed', error: 'HTTP 403' })).text).toBe('HTTP 403');
  });
});

describe('quality row (plan 039)', () => {
  test('one pick per quality label, best first; every codec stays in the full list', () => {
    const c = cardFor(
      base({
        kind: 'mse',
        site: { name: 'youtube', id: 'x' },
        renditions: [
          { id: 'a', height: 1080, fps: 60, codecs: 'avc1.64002a', bandwidth: 7_500_000 },
          { id: 'b', height: 1080, fps: 60, codecs: 'vp9', bandwidth: 5_000_000 },
          { id: 'c', height: 1080, fps: 30, codecs: 'vp9', bandwidth: 3_000_000 },
          { id: 'd', height: 720, codecs: 'avc1.4d401f', estimatedSize: 30_000_000 },
          { id: 'e', height: 720, codecs: 'vp9' },
        ],
      }),
    );
    expect(c.videos.map((v) => v.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(c.quick.map((v) => [v.id, v.label])).toEqual([
      ['a', '1080p60'],
      ['c', '1080p'],
      ['d', '720p'],
    ]);
    expect(c.quick[2]?.size).toBe(30_000_000);
  });

  test('several encodes at one resolution and codec all stay, each named by its bitrate (plan 071)', () => {
    const c = cardFor(
      base({
        kind: 'dash',
        renditions: [
          { id: 'a', width: 1080, height: 1920, codecs: 'vp09.00.40.08', bandwidth: 3_500_000 },
          { id: 'b', width: 1080, height: 1920, codecs: 'vp09.00.40.08', bandwidth: 1_200_000 },
          { id: 'c', width: 1080, height: 1920, codecs: 'vp09.00.40.08', bandwidth: 360_000 },
          { id: 'd', width: 720, height: 1280, codecs: 'vp09.00.31.08', bandwidth: 300_000 },
          // Another codec at a height already listed: told apart by its detail line, as before.
          { id: 'e', width: 720, height: 1280, codecs: 'avc1.4d401f', bandwidth: 500_000 },
        ],
      }),
    );
    expect(c.videos.map((v) => v.label)).toEqual([
      '1080p · 3.5 Mbps',
      '1080p · 1.2 Mbps',
      '1080p · 360 kbps',
      '720p',
      '720p',
    ]);
    expect(c.quick.map((v) => [v.id, v.label])).toEqual([
      ['a', '1080p'],
      ['d', '720p'],
    ]);
  });

  test('a single file has no row to offer', () => {
    expect(cardFor(base({})).quick).toEqual([]);
  });
});

describe('about this video (plan 040)', () => {
  test('a stream says what it is, in words, with every known detail', () => {
    const c = cardFor(
      base({
        kind: 'hls',
        duration: 3125,
        sources: [
          {
            id: 's',
            kind: 'hls',
            url: 'https://media.site.me/master.m3u8',
            key: 'k',
            role: 'primary',
            headers: {},
            mime: 'application/vnd.apple.mpegurl',
            evidence: [
              { via: 'network', at: 1, frameId: 0 },
              { via: 'element', at: 1, frameId: 0 },
            ],
          },
        ],
        renditions: [
          {
            id: 'a',
            width: 1920,
            height: 1080,
            fps: 60,
            codecs: 'avc1.640028',
            bandwidth: 5_000_000,
            estimatedSize: 1_950_000_000,
          },
          { id: 'b', width: 1280, height: 720, codecs: 'avc1.64001f', bandwidth: 2_800_000 },
        ],
        tracks: [
          { id: 't1', type: 'audio', lang: 'en', codecs: 'mp4a.40.2', isDefault: true },
          { id: 't2', type: 'audio', lang: 'fa', codecs: 'mp4a.40.2' },
          { id: 't3', type: 'subtitle', lang: 'en' },
        ],
      }),
    );
    expect(c.summary).toBe('1920×1080 · 60 fps · H.264 · 5.0 Mbps');
    expect(Object.fromEntries(c.facts.map((f) => [f.label, f.value]))).toEqual({
      Type: 'HLS stream — its pieces are joined into one file',
      'Best picture': '1920×1080 · 60 fps',
      Qualities: '2 — 720p to 1080p',
      'Video format': 'H.264',
      Bitrate: '5.0 Mbps',
      'Sound format': 'AAC',
      'Sound tracks': '2 · English, Persian',
      Subtitles: 'English',
      Length: '52:05',
      Size: 'about 1.9 GB at best quality',
      'Server says': 'application/vnd.apple.mpegurl',
      'Found by': 'network request, video element',
      From: 'media.site.me',
    });
  });

  test('a plain file: type, size, where it is from; no summary line to invent', () => {
    const c = cardFor(base({ duration: 1420 }));
    expect(c.summary).toBeUndefined();
    expect(c.facts).toEqual([
      { label: 'Type', value: 'Direct file (MP4)' },
      { label: 'Length', value: '23:40' },
      { label: 'Size', value: '169 MB' },
      { label: 'From', value: 'cdn.site.me' },
    ]);
  });
});

describe('output types (plan 042)', () => {
  test('streams offer a file type; a file that cannot be read offers none', () => {
    expect(cardFor(base({ kind: 'hls', renditions: [{ id: 'r', height: 720 }] })).outputs).toBe(
      true,
    );
    const flv = base({});
    (flv.sources[0] as { container?: string }).container = 'flv';
    const c = cardFor(flv);
    expect([c.outputs, c.modes]).toEqual([false, ['both']]);
  });
});

describe('a recording that reloaded its page (plan 053)', () => {
  const job = (over: Partial<Job>): Job =>
    ({
      id: 'j',
      createdAt: 5,
      updatedAt: Date.now(),
      state: 'running',
      kind: 'mse',
      method: 'record',
      url: '',
      headers: {},
      filename: 'x.mp4',
      mediaId: 'old-blob',
      tabId: 7,
      bytes: { done: 10 },
      attempts: 1,
      ...over,
    }) as Job;
  const player = base({ id: 'new-blob', kind: 'mse' });

  test('the running recording of this tab shows on the card of the reloaded player', () => {
    const [card] = cardsFor([player], [job({})], undefined, 7);
    expect(card?.job?.id).toBe('j');
  });

  test('while the page reloads (nothing detected yet) the recording has its own card', () => {
    const cards = cardsFor(
      [],
      [
        job({
          title: 'A video',
          page: { url: 'https://www.youtube.com/watch?v=x' } as NonNullable<Job['page']>,
        }),
      ],
      undefined,
      7,
    );
    expect(cards.map((c) => [c.title, c.source, c.action, c.job?.id])).toEqual([
      ['A video', 'youtube.com', 'record', 'j'],
    ]);
    expect(cardsFor([], [job({ state: 'done' })], undefined, 7)).toEqual([]);
  });

  test("another tab's recording, or a download, is not borrowed", () => {
    expect(cardsFor([player], [job({ tabId: 8 })], undefined, 7)[0]?.job).toBeUndefined();
    expect(cardsFor([player], [job({ method: 'parallel' })], undefined, 7)[0]?.job).toBeUndefined();
    expect(cardsFor([player], [job({})])[0]?.job).toBeUndefined();
  });
});

test('a track named only by its language code reads as the language', () => {
  const c = cardFor(
    base({
      kind: 'dash',
      tracks: [
        { id: 'a', type: 'audio', lang: 'en', name: 'en', codecs: 'mp4a.40.2', bandwidth: 96_000 },
        { id: 'b', type: 'audio', lang: 'fa', name: 'fa', codecs: 'mp4a.40.2', bandwidth: 96_000 },
        { id: 'c', type: 'audio', lang: 'xx', name: 'xx' },
      ],
    }),
  );
  expect(c.audios.map((a) => [a.label, a.detail])).toEqual([
    ['English', 'AAC · 96 kbps'],
    ['Persian', 'AAC · 96 kbps'],
    ['xx', undefined],
  ]);
});

test('a portrait video is called by its short side (plan 028)', () => {
  const portrait = { id: 'r', uri: 'x', width: 720, height: 1280, bandwidth: 900_000 };
  expect(videoChoice(portrait).label).toBe('720p');
  expect(videoChoice({ id: 'l', uri: 'y', width: 1920, height: 1080 }).label).toBe('1080p');
  expect(videoChoice({ id: 'h', uri: 'z', height: 480 }).label).toBe('480p');
  const reel = cardFor(
    base({ kind: 'dash', renditions: [{ id: 'r', uri: 'v', width: 1080, height: 1920 }] }),
  );
  expect(reel.chips.map((c) => c.label)).toContain('HD');
  expect(reel.chips.map((c) => c.label)).not.toContain('2K');
});

test('a DASH stream without a sound set offers no Audio only and says so (plan 028)', () => {
  const silent = cardFor(
    base({
      kind: 'dash',
      renditions: [{ id: 'r', uri: 'v.mp4', width: 720, height: 1280 }],
      tracks: [],
    }),
  );
  expect(silent.modes).toEqual(['both']);
  expect(silent.facts.some((f) => /without sound/.test(f.value))).toBe(true);
  const voiced = cardFor(
    base({
      kind: 'dash',
      renditions: [{ id: 'r', uri: 'v.mp4', width: 720, height: 1280 }],
      tracks: [{ id: 'a', type: 'audio', uri: 'a.mp4' }],
    }),
  );
  expect(voiced.modes).toEqual(['both', 'video', 'audio']);
});

describe('page titles', () => {
  const from = (url: string) =>
    ({ sources: [{ url }] }) as unknown as Parameters<typeof siteless>[1];
  test("the site's own tail is dropped only when it names the media's site", () => {
    const vimeo = from('https://vod-adaptive-ak.vimeocdn.com/x/playlist.m3u8');
    expect(siteless('Big Buck Bunny | Videos & Movies on Vimeo', vimeo)).toBe('Big Buck Bunny');
    expect(
      siteless(
        "Deniz'in Hikayesi 19. Bölüm - video Dailymotion",
        from('https://cdn.dailymotion.com/a.m3u8'),
      ),
    ).toBe("Deniz'in Hikayesi 19. Bölüm");
    expect(siteless('Part 1 - Part 2', vimeo)).toBe('Part 1 - Part 2');
    expect(siteless('Just a title', vimeo)).toBe('Just a title');
  });
  test('archive.org: its tail and the stock phrase before it go; a plain colon stays (plan 102)', () => {
    const ia = from('https://archive.org/serve/BBB/Content%2Fbbb.mp4');
    expect(
      siteless('Big Buck Bunny : Free Download, Borrow, and Streaming : Internet Archive', ia),
    ).toBe('Big Buck Bunny');
    expect(siteless('Movie: Part 2 : Internet Archive', ia)).toBe('Movie: Part 2');
    expect(siteless('Free download : Streaming', ia)).toBe('Free download : Streaming');
  });
});
