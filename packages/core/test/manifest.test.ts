// Parsers against (a) every fixture manifest, served by the real fixture server, and (b) public
// test-vector manifests stored in test/manifests (Apple, Akamai, Shaka, DASH-IF, PlayReady).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AES_IV_HEX, type FixtureServer, startFixtureServer } from '@downloader-extension/fixtures';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { type ParsedManifest, parseManifest, withDuration } from '../src/index.ts';

let s: FixtureServer;
beforeAll(async () => {
  s = await startFixtureServer();
}, 300_000);
afterAll(() => s?.close());

async function fixture(format: 'hls' | 'dash' | 'smooth', path: string): Promise<ParsedManifest> {
  const url = s.media(path);
  return parseManifest(format, await (await fetch(url)).text(), url);
}
const heights = (p: ParsedManifest) => p.renditions.map((r) => r.height);
const langs = (t: { lang?: string }[]) => t.map((x) => x.lang);

describe('fixture manifests', () => {
  test('D4 master: ladder best-first, groups, codecs, fps', async () => {
    const p = await fixture('hls', 'd4/master.m3u8');
    expect(p.type).toBe('master');
    expect(heights(p)).toEqual([1080, 720, 360]);
    expect(p.renditions[0]).toMatchObject({
      width: 1920,
      codecs: 'avc1.640028',
      fps: 30,
      audioGroup: 'aud',
    });
    expect(p.renditions[0]?.uri).toBe(s.media('d4/1080p/index.m3u8'));
    expect(langs(p.audio)).toEqual(['en', 'fa']);
    expect(p.audio[0]?.isDefault).toBe(true);
    expect(langs(p.subtitles)).toEqual(['en', 'fa']);
    expect(p.drm).toBe(false);
    const media = await fixture('hls', 'd4/360p/index.m3u8');
    const full = withDuration(p, media);
    expect(full.duration).toBeCloseTo(20, 0);
    expect(full.renditions[0]?.estimatedSize).toBeGreaterThan(6_000_000);
  });

  test('D3/D5 media playlists: segments, AES key + IV, duration', async () => {
    const ts = await fixture('hls', 'd3-ts/index.m3u8');
    expect(ts).toMatchObject({ type: 'media', live: false, targetDuration: 2 });
    expect(ts.duration).toBeCloseTo(20, 1);
    expect(ts.segments).toHaveLength(10);
    const fmp4 = await fixture('hls', 'd3-fmp4/index.m3u8');
    expect(fmp4.segments?.[0]?.map?.uri).toBe(s.media('d3-fmp4/init.mp4'));
    const aes = await fixture('hls', 'd5/index.m3u8');
    expect(aes.segments?.[0]?.key).toEqual({
      method: 'AES-128',
      uri: s.media('d5/key.bin'),
      iv: AES_IV_HEX,
    });
    expect(aes.drm).toBe(false);
  });

  test('D6: FairPlay skd:// is DRM, SAMPLE-AES identity is not', async () => {
    const skd = await fixture('hls', 'd6/skd.m3u8');
    expect(skd).toMatchObject({ drm: true, drmSystems: ['fairplay'] });
    const clear = await fixture('hls', 'd6/sample-aes.m3u8');
    expect(clear).toMatchObject({ drm: false, drmSystems: [] });
    expect(clear.segments?.[0]?.key?.method).toBe('SAMPLE-AES');
  });

  test('D8 byte ranges, D10 discontinuities, D9 live', async () => {
    const br = await fixture('hls', 'd8/index.m3u8');
    expect(br.segments?.[1]?.byterange?.offset).toBe(br.segments?.[0]?.byterange?.length);
    const disc = await fixture('hls', 'd10/index.m3u8');
    expect(disc.segments?.map((x, i) => (x.discontinuity ? i : -1)).filter((i) => i >= 0)).toEqual([
      3, 5,
    ]);
    expect(disc.duration).toBeCloseTo(24, 0);
    const live = await fixture('hls', 'd9/live.m3u8');
    expect(live).toMatchObject({ live: true });
    expect(live.duration).toBeUndefined();
  });

  test.each(['number', 'time', 'list', 'ranges', 'base', 'multiperiod'])('D11 %s', async (v) => {
    const p = await fixture('dash', `d11/${v}/manifest.mpd`);
    expect(p).toMatchObject({ type: 'presentation', live: false, drm: false });
    expect(p.duration).toBeCloseTo(20, 1);
    expect(heights(p)).toEqual([1080, 720, 360]);
    expect(langs(p.audio).sort()).toEqual(['en', 'fa']);
    expect(p.audio[0]?.codecs).toBe('mp4a.40.2');
    expect(p.renditions[0]?.estimatedSize).toBeGreaterThan(6_000_000);
  });

  test('D12 Widevine is DRM', async () => {
    const p = await fixture('dash', 'd12/manifest.mpd');
    expect(p).toMatchObject({ drm: true, drmSystems: ['widevine'] });
  });

  test('D13 Smooth: video ladder, audio, duration', async () => {
    const p = await fixture('smooth', 'd13/stream.ism/Manifest');
    expect(heights(p)).toEqual([720, 360]);
    expect(p.renditions[0]?.codecs).toBe('h264');
    expect(p.audio).toHaveLength(1);
    expect(p.duration).toBeCloseTo(20, 0);
  });
});

describe('public test vectors', () => {
  const sample = (f: string) => readFileSync(join(import.meta.dirname, 'manifests', f), 'utf8');

  test('Apple bipbop advanced: 30 STREAM-INF lines collapse to unique variants', () => {
    const p = parseManifest(
      'hls',
      sample('apple-bipbop-adv-master.m3u8'),
      'https://apple.example/m/master.m3u8',
    );
    const uris = p.renditions.map((r) => r.uri);
    expect(new Set(uris).size).toBe(uris.length);
    expect(p.renditions[0]?.height).toBe(1080);
    expect(p.renditions[0]?.fps).toBe(60);
    expect(p.audio.length).toBeGreaterThan(0);
    expect(p.subtitles.length).toBeGreaterThan(0);
    expect(p.renditions.every((r) => r.uri?.startsWith('https://apple.example/m/'))).toBe(true);
  });

  test('Akamai BBB: clear DASH ladder with duration', () => {
    const p = parseManifest(
      'dash',
      sample('akamai-bbb-30fps.mpd'),
      'https://akamai.example/bbb.mpd',
    );
    expect(p.drm).toBe(false);
    expect(p.renditions.length).toBeGreaterThan(5);
    expect(p.renditions[0]?.height).toBeGreaterThanOrEqual(1080);
    expect(p.duration).toBeGreaterThan(60);
  });

  test('Shaka angel-one: Widevine DRM, several audio languages', () => {
    const p = parseManifest(
      'dash',
      sample('shaka-angel-one-widevine.mpd'),
      'https://shaka.example/dash.mpd',
    );
    expect(p.drm).toBe(true);
    expect(p.drmSystems).toContain('widevine');
    expect(new Set(langs(p.audio)).size).toBeGreaterThan(1);
  });

  test('DASH-IF livesim: dynamic manifest is live, no duration', () => {
    const p = parseManifest(
      'dash',
      sample('dashif-livesim-testpic-2s.mpd'),
      'https://dashif.example/Manifest.mpd',
    );
    expect(p.live).toBe(true);
    expect(p.duration).toBeUndefined();
  });

  test('PlayReady SuperSpeedway (clear Smooth): 8 video levels best-first', () => {
    const p = parseManifest(
      'smooth',
      sample('playready-superspeedway.ism.xml'),
      'https://ms.example/x.ism/Manifest',
    );
    expect(p.renditions).toHaveLength(8);
    expect(p.renditions[0]).toMatchObject({ width: 1280, height: 720 });
    expect(p.drm).toBe(false);
    expect(p.duration).toBeCloseTo(120.95, 1);
  });
});

describe('phantom qualities (plan 071)', () => {
  const master = (body: string) =>
    parseManifest('hls', `#EXTM3U\n${body}`, 'https://cdn.example/v/master.m3u8');

  test('redundant streams (same variant, two addresses) are one choice with a backup', () => {
    const p = master(
      [
        '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"',
        'a/720.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"',
        'https://backup.example/v/720.m3u8',
      ].join('\n'),
    );
    expect(p.renditions).toHaveLength(1);
    expect(p.renditions[0]?.backups).toEqual(['https://backup.example/v/720.m3u8']);
  });

  test('an audio-only variant is not a picture quality', () => {
    const p = master(
      [
        '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=854x480,CODECS="avc1.4d401e,mp4a.40.2"',
        '480.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=64000,CODECS="mp4a.40.2"',
        'audio.m3u8',
      ].join('\n'),
    );
    expect(heights(p)).toEqual([480]);
  });

  test('a stream that is only audio keeps its variants', () => {
    const p = master(
      ['#EXT-X-STREAM-INF:BANDWIDTH=64000,CODECS="mp4a.40.2"', 'audio.m3u8'].join('\n'),
    );
    expect(p.renditions).toHaveLength(1);
  });

  test('different bitrates at one size stay separate choices', () => {
    const p = master(
      [
        '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,CODECS="avc1.64001f"',
        'hi.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720,CODECS="avc1.64001f"',
        'lo.m3u8',
      ].join('\n'),
    );
    expect(p.renditions).toHaveLength(2);
  });
});

// Plan 105: BBC's player asks a DASH manifest that only carries thumbnail tiles.
test('a DASH manifest with only an image track has nothing to play', () => {
  const mpd = `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT60S" profiles="urn:mpeg:dash:profile:isoff-live:2011"><Period><AdaptationSet contentType="image" mimeType="image/jpeg"><SegmentTemplate media="tile_$Number$.jpg" duration="10" startNumber="1"/><Representation id="thumb" bandwidth="1000" width="320" height="180"><EssentialProperty schemeIdUri="http://dashif.org/thumbnail_tile" value="5x5"/></Representation></AdaptationSet></Period></MPD>`;
  const p = parseManifest('dash', mpd, 'https://vod-thumb.example/thumbnail_manifest.mpd');
  expect(p.renditions.length + p.audio.length + p.subtitles.length).toBe(0);
});
