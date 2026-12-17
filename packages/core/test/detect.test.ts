import { describe, expect, test } from 'vitest';
import {
  classify,
  defaultReferer,
  type Evidence,
  isHlsLive,
  isHlsMaster,
  MediaRegistry,
  manifestRefs,
  normalizeUrl,
  type Observation,
  sniff,
  streamsInJson,
} from '../src/index.ts';

const BASE = 'http://a.dlext.test:1/m/open/';
const res = (
  path: string,
  mime: string | undefined,
  requestType = 'xmlhttprequest',
  size?: number,
) => {
  const r: Parameters<typeof classify>[0] = { url: BASE + path, status: 200, requestType };
  if (mime) r.mime = mime;
  if (size !== undefined) r.size = size;
  return r;
};

describe('classify', () => {
  test.each([
    ['d1/video.mp4', 'video/mp4', 'media', { kind: 'file', container: 'mp4' }],
    ['d1/video.webm', 'video/webm', 'media', { kind: 'file', container: 'webm' }],
    ['d1/video.mkv', 'video/x-matroska', 'other', { kind: 'file', container: 'mkv' }],
    ['d1/video.flv', 'video/x-flv', 'other', { kind: 'file', container: 'flv' }],
    ['d1/audio.mp3', 'audio/mpeg', 'media', { kind: 'file', container: 'mp3' }],
    ['d1/audio.m4a', 'audio/mp4', 'media', { kind: 'file', container: 'm4a' }],
    ['d1/audio.ogg', 'audio/ogg', 'media', { kind: 'file', container: 'ogg' }],
    [
      'x/file.mp4',
      'application/octet-stream',
      'xmlhttprequest',
      { kind: 'file', container: 'mp4' },
    ],
    [
      'd3-ts/index.m3u8',
      'application/vnd.apple.mpegurl',
      'media',
      { kind: 'manifest', format: 'hls' },
    ],
    [
      'x/playlist',
      'application/x-mpegURL'.toLowerCase(),
      'xmlhttprequest',
      { kind: 'manifest', format: 'hls' },
    ],
    [
      'd11/number/manifest.mpd',
      'application/dash+xml',
      'xmlhttprequest',
      { kind: 'manifest', format: 'dash' },
    ],
    [
      'd13/stream.ism/Manifest',
      'text/xml',
      'xmlhttprequest',
      { kind: 'manifest', format: 'smooth' },
    ],
    ['d3-ts/seg-000.ts', 'video/mp2t', 'media', { kind: 'segment' }],
    ['d3-fmp4/seg-000.m4s', 'video/iso.segment', 'media', { kind: 'segment' }],
    [
      'd13/stream.ism/QualityLevels(1)/Fragments(video=0)',
      'video/mp4',
      'xmlhttprequest',
      { kind: 'segment' },
    ],
    ['d2/thumb.jpg', 'image/jpeg', 'media', { kind: 'sniff' }],
    ['d2/watch.php?id=7', 'application/octet-stream', 'media', { kind: 'sniff' }],
    ['d2/blob', undefined, 'media', { kind: 'sniff' }],
    ['d7/seg-000.png', 'image/png', 'xmlhttprequest', { kind: 'ignore', reason: 'image/png' }],
    ['index.html', 'text/html', 'main_frame', { kind: 'ignore', reason: 'main_frame' }],
  ] as const)('%s (%s, %s)', (path, mime, type, want) => {
    expect(classify(res(path, mime, type))).toEqual(want);
  });

  test('small files are noise, big octet-streams are sniffed', () => {
    // Plan 063: Dailymotion's ad schedule at a .m3u8 address is XML, not a playlist.
    expect(
      classify(res('cdn/manifest/video/x1.m3u8', 'application/xml', 'xmlhttprequest')).kind,
    ).toBe('ignore');
    expect(classify(res('v.m3u8', 'text/plain', 'xmlhttprequest'))).toEqual({
      kind: 'manifest',
      format: 'hls',
    });
    expect(classify(res('beep.mp3', 'audio/mpeg', 'media', 2000))).toEqual({
      kind: 'ignore',
      reason: 'small',
    });
    expect(classify(res('x.bin', 'application/octet-stream', 'xmlhttprequest', 5_000_000))).toEqual(
      { kind: 'sniff' },
    );
    expect(
      classify(res('x.bin', 'application/octet-stream', 'xmlhttprequest', 5_000)),
    ).toMatchObject({ kind: 'ignore' });
  });

  test('failed responses are ignored', () => {
    expect(classify({ ...res('d1/video.mp4', 'video/mp4', 'media'), status: 403 })).toMatchObject({
      kind: 'ignore',
    });
  });
});

describe('sniff', () => {
  const bytes = (...parts: (string | number[])[]) =>
    Uint8Array.from(
      parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)),
    );
  test.each([
    [bytes([0, 0, 0, 32], 'ftypisom'), { kind: 'file', container: 'mp4' }],
    [bytes([0, 0, 0, 32], 'ftypM4A '), { kind: 'file', container: 'm4a' }],
    [bytes([0, 0, 0, 20], 'ftypqt  '), { kind: 'file', container: 'mov' }],
    [
      bytes([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84], 'webm'),
      { kind: 'file', container: 'webm' },
    ],
    [
      bytes([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x88], 'matroska'),
      { kind: 'file', container: 'mkv' },
    ],
    [bytes('FLV', [1, 5]), { kind: 'file', container: 'flv' }],
    [bytes('OggS', [0]), { kind: 'file', container: 'ogg' }],
    [bytes('ID3', [4, 0]), { kind: 'file', container: 'mp3' }],
    [bytes('#EXTM3U\n#EXT-X-VERSION:3'), { kind: 'manifest', format: 'hls' }],
    [bytes('<?xml version="1.0"?>\n<MPD xmlns='), { kind: 'manifest', format: 'dash' }],
    [bytes([0x89], 'PNG\r\n'), null],
  ] as const)('%#', (b, want) => {
    expect(sniff(b)).toEqual(want);
  });
});

test('normalizeUrl drops hash and range params, sorts the rest', () => {
  expect(normalizeUrl('https://x.test/v.mp4?b=2&range=0-99&a=1#t=5')).toBe(
    'https://x.test/v.mp4?a=1&b=2',
  );
  expect(normalizeUrl('https://x.test/v.mp4?_=123')).toBe('https://x.test/v.mp4');
});

const MASTER = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="en",URI="audio-en/index.m3u8"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",LANGUAGE="en",URI="subs-en/index.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=2850000,RESOLUTION=1920x1080
1080p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=1280x720
720p/index.m3u8
`;
const MEDIA_PL = `#EXTM3U
#EXT-X-TARGETDURATION:2
#EXT-X-KEY:METHOD=AES-128,URI="key.bin"
#EXTINF:2.0,
seg-000.ts
#EXT-X-ENDLIST
`;
const MPD = `<?xml version="1.0"?><MPD type="static">
  <Period><AdaptationSet><Representation id="0">
    <SegmentTemplate initialization="init-stream$RepresentationID$.m4s" media="chunk-stream$RepresentationID$-$Number%05d$.m4s"/>
  </Representation></AdaptationSet>
  <AdaptationSet><Representation id="3"><BaseURL>audio-en.mp4</BaseURL><SegmentBase indexRange="1-2"/></Representation></AdaptationSet></Period></MPD>`;

describe('manifestRefs', () => {
  test('HLS master: variants, audio and subtitle playlists', () => {
    const r = manifestRefs('hls', MASTER, `${BASE}d4/master.m3u8`);
    expect(r.urls).toEqual(
      ['audio-en/index.m3u8', 'subs-en/index.m3u8', '1080p/index.m3u8', '720p/index.m3u8'].map(
        (p) => `${BASE}d4/${p}`,
      ),
    );
    expect(isHlsMaster(MASTER)).toBe(true);
  });
  test('HLS media playlist: segments and key', () => {
    const r = manifestRefs('hls', MEDIA_PL, `${BASE}d5/index.m3u8`);
    expect(r.urls).toEqual([`${BASE}d5/key.bin`, `${BASE}d5/seg-000.ts`]);
    expect(isHlsLive(MEDIA_PL)).toBe(false);
    expect(isHlsLive(MEDIA_PL.replace('#EXT-X-ENDLIST\n', ''))).toBe(true);
  });
  test('DASH: BaseURL files and templates as patterns', () => {
    const r = manifestRefs('dash', MPD, `${BASE}d11/x/manifest.mpd`);
    expect(r.urls).toContain(`${BASE}d11/x/audio-en.mp4`);
    const hit = (u: string) => r.patterns.some((p) => new RegExp(p).test(u));
    expect(hit(`${BASE}d11/x/chunk-stream0-00003.m4s`)).toBe(true);
    expect(hit(`${BASE}d11/x/init-stream0.m4s`)).toBe(true);
    expect(hit(`${BASE}d11/y/chunk-stream0-00003.m4s`)).toBe(false);
  });
});

describe('MediaRegistry', () => {
  let t = 0;
  const ev = (frameId = 0): Evidence => ({ via: 'network', at: ++t, frameId });
  const obs = (path: string, kind: Observation['kind'], frameId = 0): Observation => ({
    url: BASE + path,
    kind,
    evidence: ev(frameId),
  });

  test('plan 090: preload names title files by path; an empty own list hides everything', () => {
    const r = new MediaRegistry();
    r.add(obs('d90/a.mp4?efg=1', 'file'));
    r.add(obs('d90/b.mp4', 'file'));
    r.page = {
      names: [
        {
          path: new URL(`${BASE}d90/a.mp4`).pathname,
          title: 'Moon (1)',
          thumbnail: 'https://t/c.jpg',
        },
      ],
    };
    expect(r.list().map((m) => [m.title, m.thumbnail, !!m.offPage])).toEqual([
      ['Moon (1)', 'https://t/c.jpg', false],
      [undefined, undefined, false],
    ]);
    r.page = { own: [] };
    expect(r.list().every((m) => m.offPage)).toBe(true);
  });

  test('plan 107: an Imgur low-quality copy is listed as the original upload', () => {
    const r = new MediaRegistry();
    r.add({
      url: 'https://i.imgur.com/pte5JeF_lq.mp4',
      kind: 'file',
      size: 2_551_000,
      evidence: ev(),
    });
    r.add({ url: 'https://i.imgur.com/pte5JeF.mp4', kind: 'file', evidence: ev() });
    const list = r.list();
    expect(list.map((m) => m.sources[0]?.url)).toEqual(['https://i.imgur.com/pte5JeF.mp4']);
    expect(list[0]?.sources[0]?.size).toBeUndefined();
  });

  test("plan 111: one video's quality files seen on the network are one card with qualities", () => {
    const r = new MediaRegistry();
    const dl = (q: string) => `https://www.namasha.com/videos/dl/7598506662-${q}/clip-${q}.mp4`;
    r.add({ url: dl('360p'), kind: 'file', size: 21_000_000, evidence: ev() });
    r.add({ url: dl('1080p'), kind: 'file', size: 83_000_000, evidence: ev() });
    r.add({ url: dl('144p'), kind: 'file', size: 8_000_000, evidence: ev() });
    r.add({ url: 'https://s52.namasha.com/videos/7598767632.mp4', kind: 'file', evidence: ev() });
    const list = r.list();
    expect(list).toHaveLength(2);
    expect(list[0]?.renditions.map((x) => [x.height, x.uri])).toEqual([
      [1080, dl('1080p')],
      [360, dl('360p')],
      [144, dl('144p')],
    ]);
  });

  test('plan 105: a manifest marked empty is never listed, even seen again', () => {
    const r = new MediaRegistry();
    const m = r.add(obs('d105/thumbs.mpd', 'dash'));
    r.add(obs('d105/film.m3u8', 'hls'));
    r.update(m.id, { empty: true });
    r.add(obs('d105/thumbs.mpd', 'dash'));
    expect(r.list().map((x) => x.kind)).toEqual(['hls']);
  });

  test('plan 098: one file under two addresses (same stated size) is one Media', () => {
    const r = new MediaRegistry();
    const cfg = (o: Observation): Observation => ({
      ...o,
      evidence: { ...o.evidence, via: 'config' },
    });
    const a = r.add(cfg(obs('d98/cdn/clip.mp4', 'file')));
    const b = r.add(cfg(obs('d98/api/videos/clip/mp4', 'file')));
    const c = r.add(cfg(obs('d98/other.mp4', 'file')));
    r.add({ ...cfg(obs('d98/cdn/clip.mp4', 'file')), size: 3_000_000 });
    expect(r.foldSameFile(a.id)).toBeUndefined();
    r.add({ ...cfg(obs('d98/api/videos/clip/mp4', 'file')), size: 3_000_000 });
    r.add({ ...cfg(obs('d98/other.mp4', 'file')), size: 3_000_001 });
    expect(r.foldSameFile(b.id)).toBe(b.id);
    expect(r.foldSameFile(c.id)).toBeUndefined();
    expect(r.list().map((m) => m.sources.length)).toEqual([2, 1]);
    // Small files are left alone: a shared size proves little there.
    const s1 = r.add({ ...cfg(obs('d98/beep1.mp3', 'file')), size: 4000 });
    r.add({ ...cfg(obs('d98/beep2.mp3', 'file')), size: 4000 });
    expect(r.foldSameFile(s1.id)).toBeUndefined();
    // Two players of one file on the page (elements, links) stay two cards.
    const e1 = r.add({ ...obs('d98/e/one.mp4', 'file'), size: 5_000_000 });
    r.add({ ...obs('d98/e/two.bin', 'file'), size: 5_000_000 });
    expect(r.foldSameFile(e1.id)).toBeUndefined();
  });

  test('plan 098: one stream at two addresses of the same playlist is one Media', () => {
    const r = new MediaRegistry();
    const rends = [
      { id: 'a', width: 854, height: 480, bandwidth: 1_000_000 },
      { id: 'b', width: 640, height: 360, bandwidth: 600_000 },
    ];
    const a = r.add(obs('d98/manifest.m3u8?intro=9', 'hls'));
    const b = r.add(obs('d98/manifest.m3u8?intro=9&preview', 'hls'));
    const c = r.add(obs('d98/manifest.m3u8?other=1', 'hls'));
    r.update(a.id, { renditions: rends, duration: 1152 });
    r.update(c.id, { renditions: rends.slice(1), duration: 1152 });
    expect(r.foldSameStream(a.id)).toBeUndefined();
    r.update(b.id, { renditions: rends, duration: 1152.4 });
    expect(r.foldSameStream(b.id)).toBe(b.id);
    expect(r.list().map((m) => m.sources.length)).toEqual([2, 1]);
  });

  test('the same file seen twice (range params differ) is one Media', () => {
    const r = new MediaRegistry();
    r.add(obs('d1/video.mp4?range=0-1', 'file'));
    r.add(obs('d1/video.mp4?range=2-99', 'file'));
    r.add(obs('d1/video.webm', 'file'));
    expect(r.list().map((m) => m.sources.length)).toEqual([1, 1]);
    expect(r.list()[0]?.sources[0]?.evidence).toHaveLength(2);
  });

  test('master seen first: later variant playlists join it', () => {
    const r = new MediaRegistry();
    r.add(obs('d4/master.m3u8', 'hls'));
    r.setRefs(`${BASE}d4/master.m3u8`, manifestRefs('hls', MASTER, `${BASE}d4/master.m3u8`));
    r.add(obs('d4/720p/index.m3u8', 'hls'));
    r.add(obs('d4/audio-en/index.m3u8', 'hls'));
    expect(r.size).toBe(1);
    expect(r.list()[0]?.sources.map((s) => s.role)).toEqual(['primary', 'variant', 'variant']);
  });

  test('variants seen before the master refs: folded in when refs arrive', () => {
    const r = new MediaRegistry();
    r.add(obs('d4/master.m3u8', 'hls'));
    r.add(obs('d4/1080p/index.m3u8', 'hls'));
    r.add(obs('d4/subs-en/index.m3u8', 'hls'));
    expect(r.size).toBe(3);
    const gone = r.setRefs(
      `${BASE}d4/master.m3u8`,
      manifestRefs('hls', MASTER, `${BASE}d4/master.m3u8`),
    );
    expect(gone).toHaveLength(2);
    expect(r.size).toBe(1);
    expect(r.list()[0]?.key).toBe(`${BASE}d4/master.m3u8`);
  });

  test('a DASH BaseURL file is not a second video', () => {
    const r = new MediaRegistry();
    r.add(obs('d11/x/audio-en.mp4', 'file'));
    r.add(obs('d11/x/manifest.mpd', 'dash'));
    r.setRefs(`${BASE}d11/x/manifest.mpd`, manifestRefs('dash', MPD, `${BASE}d11/x/manifest.mpd`));
    expect(r.list().map((m) => m.kind)).toEqual(['dash']);
  });

  test('a signed CDN file read with its own query folds into the manifest listing it (plan 028)', () => {
    const r = new MediaRegistry();
    const cdn = 'https://cdn.example.net/o1/v/f2/m367/AQO4fV.mp4';
    r.add({
      url: `${cdn}?_nc_cat=1&oh=sig&bytestart=0&byteend=899`,
      kind: 'file',
      evidence: ev(0),
    });
    const mpd = `<MPD><Period><AdaptationSet><Representation id="1"><BaseURL>${cdn}?_nc_cat=1&amp;oh=sig2</BaseURL></Representation></AdaptationSet></Period></MPD>`;
    const url = `data:application/dash+xml,${encodeURIComponent(mpd)}`;
    r.add({ url, kind: 'dash', evidence: ev(0) });
    expect(r.size).toBe(2);
    r.setRefs(url, manifestRefs('dash', mpd, url));
    expect(r.list().map((m) => m.kind)).toEqual(['dash']);
    // And a read that arrives after the manifest joins it straight away.
    r.add({ url: `${cdn}?oh=other&bytestart=900&byteend=1799`, kind: 'file', evidence: ev(0) });
    expect(r.size).toBe(1);
  });

  test('frames: navigating a subframe drops only what it alone showed', () => {
    const r = new MediaRegistry();
    r.add(obs('a.mp4', 'file', 0));
    r.add(obs('b.mp4', 'file', 3));
    r.add(obs('a.mp4', 'file', 3));
    expect(r.removeFrame(3)).toHaveLength(1);
    expect(r.list().map((m) => m.frames)).toEqual([[0]]);
  });

  test('survives a round trip through JSON (service worker restart)', () => {
    const r = new MediaRegistry();
    r.add(obs('d4/master.m3u8', 'hls'));
    r.setRefs(`${BASE}d4/master.m3u8`, manifestRefs('hls', MASTER, `${BASE}d4/master.m3u8`));
    const back = new MediaRegistry(JSON.parse(JSON.stringify(r.toJSON())));
    back.add(obs('d4/720p/index.m3u8', 'hls'));
    expect(back.size).toBe(1);
    expect(back.hasRefs(`${BASE}d4/master.m3u8`)).toBe(true);
  });

  test('an MSE session joins the manifest its frame played, in either order', () => {
    const a = new MediaRegistry();
    a.add(obs('d11/x/manifest.mpd', 'dash'));
    a.add({ url: 'blob:http://a.dlext.test/1', kind: 'mse', size: 10, evidence: ev() });
    expect(a.list().map((m) => [m.kind, m.sources.length])).toEqual([['dash', 2]]);

    const b = new MediaRegistry();
    b.add({ url: 'blob:http://a.dlext.test/2', kind: 'mse', size: 10, evidence: ev() });
    b.add(obs('d4/master.m3u8', 'hls'));
    expect(b.list().map((m) => m.kind)).toEqual(['hls']);
  });

  test('an MSE session with no manifest in its frame is its own Media and tracks bytes', () => {
    const r = new MediaRegistry();
    r.add(obs('d11/x/manifest.mpd', 'dash', 0));
    r.add({ url: 'blob:http://a.dlext.test/3', kind: 'mse', size: 10, evidence: ev(7) });
    r.add({ url: 'blob:http://a.dlext.test/3', kind: 'mse', size: 99, evidence: ev(7) });
    const mse = r.list().find((m) => m.kind === 'mse');
    expect(mse?.sources[0]?.size).toBe(99);
    expect(r.size).toBe(2);
  });

  test('EME marks the frame protected, now and later; Clear Key does not', () => {
    const r = new MediaRegistry();
    r.add(obs('d1/video.mp4', 'file', 0));
    r.add(obs('d11/x/manifest.mpd', 'dash', 0));
    expect(r.markDrm(0, 'org.w3.clearkey')).toEqual([]);
    expect(r.markDrm(0, 'com.widevine.alpha')).toHaveLength(1);
    r.add(obs('d4/master.m3u8', 'hls', 0));
    r.add(obs('d3/index.m3u8', 'hls', 2));
    expect(r.list().map((m) => [m.kind, m.drm])).toEqual([
      ['file', false],
      ['dash', true],
      ['hls', true],
      ['hls', false],
    ]);
    const back = new MediaRegistry(JSON.parse(JSON.stringify(r.toJSON())));
    back.add(obs('x/new.m3u8', 'hls', 0));
    expect(back.list().at(-1)?.drm).toBe(true);
  });

  test('WebRTC ids are kept verbatim (no URL normalisation)', () => {
    const r = new MediaRegistry();
    r.add({ url: 'http://a.test/p#pc0', kind: 'webrtc', evidence: ev() });
    r.add({ url: 'http://a.test/p#pc1', kind: 'webrtc', evidence: ev() });
    expect(r.size).toBe(2);
  });
});

describe('page-reported headers', () => {
  test('defaultReferer mirrors strict-origin-when-cross-origin', () => {
    expect(defaultReferer('https://a.test/watch?v=1#t', 'https://a.test/v.m3u8')).toBe(
      'https://a.test/watch?v=1',
    );
    expect(defaultReferer('https://a.test/watch', 'https://cdn.test/v.m3u8')).toBe(
      'https://a.test/',
    );
    expect(defaultReferer('https://a.test/watch', 'http://cdn.test/v.m3u8')).toBeUndefined();
    expect(defaultReferer('about:blank', 'https://cdn.test/v.m3u8')).toBeUndefined();
  });

  test('a network-seen Referer wins over the page default; the default only fills gaps', () => {
    const r = new MediaRegistry();
    const at = 1;
    r.add({
      url: 'https://cdn.test/v.mp4',
      kind: 'file',
      headers: { referer: 'https://a.test/' },
      evidence: { via: 'element', at, frameId: 0 },
    });
    r.add({
      url: 'https://cdn.test/v.mp4',
      kind: 'file',
      headers: { referer: 'https://a.test/page' },
      evidence: { via: 'network', at, frameId: 0 },
    });
    r.add({
      url: 'https://cdn.test/v.mp4',
      kind: 'file',
      headers: { referer: 'https://a.test/' },
      evidence: { via: 'dom', at, frameId: 0 },
    });
    expect(r.list()[0]?.sources[0]?.headers.referer).toBe('https://a.test/page');
  });
});

describe('media element groups (plan 031)', () => {
  const ev = (via: 'element' | 'network' = 'element') => ({ via, at: 1, frameId: 0 });
  test("a <video>'s <source> mirrors are one Media, first listed first", () => {
    const r = new MediaRegistry();
    for (const host of ['a', 'b', 'c'])
      r.add({
        url: `https://${host}.cdn.test/v.mp4?k=1`,
        kind: 'file',
        evidence: ev(),
        group: '0:v1',
      });
    r.add({ url: 'https://d.cdn.test/other.mp4', kind: 'file', evidence: ev(), group: '0:v2' });
    expect(r.list()).toHaveLength(2);
    expect(r.list()[0]?.sources.map((s) => new URL(s.url).host)).toEqual([
      'a.cdn.test',
      'b.cdn.test',
      'c.cdn.test',
    ]);
  });

  test('a mirror the network saw first joins the group when the page lists it', () => {
    const r = new MediaRegistry();
    r.add({ url: 'https://x.cdn.test/v.mp4', kind: 'file', evidence: ev('network') });
    r.add({ url: 'https://y.cdn.test/v.mp4', kind: 'file', evidence: ev(), group: '0:v' });
    r.add({ url: 'https://x.cdn.test/v.mp4', kind: 'file', evidence: ev(), group: '0:v' });
    expect(r.list()).toHaveLength(1);
    expect(r.list()[0]?.sources).toHaveLength(2);
    // …and survives the worker restart (storage.session round trip).
    const again = new MediaRegistry(JSON.parse(JSON.stringify(r.toJSON())));
    again.add({ url: 'https://z.cdn.test/v.mp4', kind: 'file', evidence: ev(), group: '0:v' });
    expect(again.list()).toHaveLength(1);
  });
});

describe('file mirrors by URL (plan 031)', () => {
  const ev = { via: 'dom' as const, at: 1, frameId: 0 };
  test('same site, path and token on another host or with a flag is the same file', () => {
    const r = new MediaRegistry();
    r.add({
      url: 'https://sr.site.me/video.mp4?abcdef0123&x9',
      kind: 'file',
      evidence: ev,
      group: '0:v',
    });
    r.add({ url: 'https://sr.site.me/video.mp4?abcdef0123&d', kind: 'file', evidence: ev });
    r.add({ url: 'https://ck.site.me/video.mp4?abcdef0123&error2', kind: 'file', evidence: ev });
    expect(r.list()).toHaveLength(1);
    expect(r.list()[0]?.sources).toHaveLength(3);
  });
  test('different token, other site, or no token: separate', () => {
    const r = new MediaRegistry();
    r.add({ url: 'https://a.site.me/video.mp4?abcdef0123', kind: 'file', evidence: ev });
    r.add({ url: 'https://a.site.me/video.mp4?zzzzzz9999', kind: 'file', evidence: ev });
    r.add({ url: 'https://a.other.me/video.mp4?abcdef0123', kind: 'file', evidence: ev });
    r.add({ url: 'https://a.site.me/clip.mp4', kind: 'file', evidence: ev });
    r.add({ url: 'https://b.site.me/clip.mp4', kind: 'file', evidence: ev });
    expect(r.list()).toHaveLength(5);
  });
});

describe('one file at several addresses (plan 102, archive.org)', () => {
  const ev = (via: 'element' | 'network' | 'dom' = 'element') => ({ via, at: 1, frameId: 0 });
  const A = 'https://archive.org/download/BBB_124/Content%2Fbbb.mp4';
  const PLAIN = 'https://archive.org/download/BBB_124/Content/bbb.mp4';
  const END = 'https://dn7.ca.archive.org/0/items/BBB_124/Content/bbb.mp4';
  test('an encoded slash is the same path', () => {
    expect(normalizeUrl(A)).toBe(normalizeUrl(PLAIN));
  });
  test("JW Player's two hosts name one manifest", () => {
    expect(normalizeUrl('https://content.jwplatform.com/manifests/aUOUrpUA.m3u8')).toBe(
      normalizeUrl('https://cdn.jwplayer.com/manifests/aUOUrpUA.m3u8'),
    );
  });
  test("archive.org's /serve/ (player) and /download/ (link) are one file", () => {
    expect(normalizeUrl('https://archive.org/serve/BBB_124/Content%2Fbbb.mp4')).toBe(
      normalizeUrl(PLAIN),
    );
    expect(normalizeUrl('https://example.com/serve/x.mp4')).not.toBe(
      normalizeUrl('https://example.com/download/x.mp4'),
    );
  });
  test('the page lists the start, the network sees the redirect end: one card', () => {
    const r = new MediaRegistry();
    r.add({ url: A, kind: 'file', evidence: ev(), group: '0:v' });
    r.add({ url: PLAIN, kind: 'file', evidence: ev('dom') });
    r.add({ url: END, kind: 'file', evidence: ev('network'), redirectedFrom: A, size: 61878609 });
    expect(r.list()).toHaveLength(1);
  });
  test('the redirect end first, the start later — also after a worker restart', () => {
    const r = new MediaRegistry();
    r.add({ url: END, kind: 'file', evidence: ev('network'), redirectedFrom: PLAIN });
    const again = new MediaRegistry(JSON.parse(JSON.stringify(r.toJSON())));
    again.add({ url: A, kind: 'file', evidence: ev(), group: '0:v' });
    expect(again.list()).toHaveLength(1);
  });
});

describe('streams named in a JSON API answer (plan 063)', () => {
  const M = 'https://cdn.example.com/cdn/manifest/video/x1.m3u8?sec=abc';
  test('a player metadata answer: the stream with the title, duration and picture around it', () => {
    const answer = JSON.stringify({
      id: 'x1',
      title: 'A walk in the park',
      duration: 110,
      poster_url: 'https://s.example.com/p.jpg',
      owner: { name: 'someone' },
      qualities: { auto: [{ type: 'application/x-mpegURL', url: M }] },
      subtitles: { data: { fr: { urls: ['https://cdn.example.com/subtitle/x1/fr.m3u8'] } } },
    });
    expect(streamsInJson(answer)).toEqual([
      {
        url: M,
        kind: 'hls',
        title: 'A walk in the park',
        duration: 110,
        poster: 'https://s.example.com/p.jpg',
      },
    ]);
  });
  test('a nearer title wins over an outer one; DASH is found too', () => {
    const answer = JSON.stringify({
      title: 'Site',
      video: { name: 'Episode 3', sources: [{ src: 'https://v.example.com/e3/manifest.mpd' }] },
    });
    expect(streamsInJson(answer)).toEqual([
      { url: 'https://v.example.com/e3/manifest.mpd', kind: 'dash', title: 'Episode 3' },
    ]);
  });
  test("a feed naming many streams is not the page's video", () => {
    const feed = JSON.stringify({
      list: [1, 2, 3, 4].map((n) => ({ title: `v${n}`, hls: `https://v.example.com/${n}.m3u8` })),
    });
    expect(streamsInJson(feed)).toEqual([]);
  });
  test('answers with no stream, files only, or broken JSON give nothing', () => {
    expect(streamsInJson('{"url":"https://v.example.com/a.mp4"}')).toEqual([]);
    expect(streamsInJson('{"note":"see a.m3u8"}')).toEqual([]);
    expect(streamsInJson('{"url":"https://v.example.com/a.m3u8"')).toEqual([]);
  });
});

describe('playlists signed in their path (plan 063)', () => {
  const sig = (c: string) => `sec2(${c.repeat(120)})`;
  const master = (c: string) =>
    `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=480x848\nhttps://vod.example.net/${sig(c)}/cloud/fmp4/693/hq/2/manifest.m3u8#cell=cf2\n`;
  const M = 'https://director.example.com/cdn/manifest/video/x1.m3u8?sec=abc';
  const ev: Evidence = { via: 'network', at: 1, frameId: 0 };

  test('the variant the player loads folds into the stream though our copy was signed differently', () => {
    const reg = new MediaRegistry();
    reg.add({ url: M, kind: 'hls', evidence: ev });
    reg.setRefs(M, manifestRefs('hls', master('a'), M));
    reg.add({
      url: `https://vod.example.net/${sig('b')}/cloud/fmp4/693/hq/2/manifest.m3u8`,
      kind: 'hls',
      evidence: ev,
    });
    expect(reg.list().map((m) => m.sources.length)).toEqual([2]);
    // Another video's playlist on the same host stays its own.
    reg.add({
      url: `https://vod.example.net/${sig('c')}/cloud/fmp4/700/hq/2/manifest.m3u8`,
      kind: 'hls',
      evidence: ev,
    });
    expect(reg.list().length).toBe(2);
  });

  test('a variant signed in its query folds in when its path names the video', () => {
    const reg = new MediaRegistry();
    const master = 'https://www.example.ir/external/manifest.m3u8';
    const variant =
      'https://cdn.example.ir/video/bfeb7b02080f4886601061ba1bc09765-720p.apt/chunk.m3u8';
    reg.add({ url: master, kind: 'hls', evidence: ev });
    reg.setRefs(
      master,
      manifestRefs(
        'hls',
        `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n${variant}?wmsAuthSign=ours\n`,
        master,
      ),
    );
    reg.add({ url: `${variant}?wmsAuthSign=players`, kind: 'hls', evidence: ev });
    expect(reg.list().map((m) => m.sources.length)).toEqual([2]);
    // A short path told apart only by its query stays exact.
    const m2 = 'https://www.example.ir/api/master.m3u8';
    reg.add({ url: m2, kind: 'hls', evidence: ev });
    reg.setRefs(
      m2,
      manifestRefs('hls', '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n/api/playlist.m3u8?id=3\n', m2),
    );
    reg.add({ url: 'https://www.example.ir/api/playlist.m3u8?id=4', kind: 'hls', evidence: ev });
    expect(reg.list().length).toBe(3);
  });

  test('a variant on another host with another extension folds in by its long id (plan 028)', () => {
    const reg = new MediaRegistry();
    const master = 'https://www.example.ir/external/chelsea/manifest.m3u8';
    const id = 'bfeb7b02080f4886601061ba1bc09765a1b2c3d4';
    reg.add({ url: master, kind: 'hls', evidence: ev });
    reg.setRefs(
      master,
      manifestRefs(
        'hls',
        `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://as1.cdn.asset.example.ir/video/${id}-720p.mp4/chunk.m3u8?wmsAuthSign=ours\n`,
        master,
      ),
    );
    // The player's copy arrives after the master…
    reg.add({
      url: `https://as1.asset.example.ir/video/${id}-720p.apt/chunk.m3u8?wmsAuthSign=players`,
      kind: 'hls',
      evidence: ev,
    });
    expect(reg.list().map((m) => m.sources.length)).toEqual([2]);
    // …another quality of another video stays its own.
    reg.add({
      url: `https://as1.asset.example.ir/video/${id.replace('b', 'c')}-720p.apt/chunk.m3u8?wmsAuthSign=x`,
      kind: 'hls',
      evidence: ev,
    });
    expect(reg.list().length).toBe(2);
  });

  test('a second reading of a manifest adds to what the first named', () => {
    const reg = new MediaRegistry();
    reg.add({ url: M, kind: 'hls', evidence: ev });
    reg.setRefs(M, { urls: ['https://v.example.net/a.m3u8'], patterns: [] });
    reg.setRefs(M, { urls: ['https://v.example.net/b.m3u8'], patterns: [] });
    reg.add({ url: 'https://v.example.net/a.m3u8', kind: 'hls', evidence: ev });
    reg.add({ url: 'https://v.example.net/b.m3u8', kind: 'hls', evidence: ev });
    expect(reg.list().map((m) => m.sources.length)).toEqual([3]);
  });
});

describe('a stray file beside the page element (plan 144)', () => {
  test('a fetched file no element lists is not titled with the page', () => {
    const r = new MediaRegistry();
    const net = { via: 'network' as const, at: 1, frameId: 0 };
    r.add({ url: 'https://cu.site.test/video.mp4?aaa111', kind: 'file', evidence: net });
    r.add({
      url: 'https://rx.site.test/video.mp4?bbb222',
      kind: 'file',
      evidence: { via: 'element', at: 2, frameId: 0 },
    });
    const list = r.list();
    expect(list[0]?.title).toBe('Other video file · cu.site.test');
    expect(list[1]?.title).toBeUndefined();
  });
});
