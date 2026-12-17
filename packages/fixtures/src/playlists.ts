// Manifests the server writes on request, from the generated media: the HLS master (D4), the
// FairPlay/SAMPLE-AES stubs (D6), live (D9), discontinuity (D10), DASH variants ffmpeg can't
// emit (D11 list/multiperiod) and the Widevine stub (D12). Paths are relative to the request.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AES_IV_HEX, AUDIO_CODEC, AUDIO_LANGS, MEDIA_DIR, RENDITIONS, SEGMENT } from './media.ts';

interface Entry {
  duration: number;
  uri: string;
}

/** EXTINF entries of a generated VOD media playlist. */
function entries(dir: string): Entry[] {
  const lines = readFileSync(join(MEDIA_DIR, dir, 'index.m3u8'), 'utf8').split('\n');
  const out: Entry[] = [];
  lines.forEach((line, i) => {
    const m = /^#EXTINF:([\d.]+),/.exec(line);
    const uri = lines[i + 1];
    if (m?.[1] && uri) out.push({ duration: Number(m[1]), uri });
  });
  return out;
}

function vod(head: string[], body: string[]): string {
  return [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    `#EXT-X-TARGETDURATION:${SEGMENT}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    ...head,
    ...body,
    '#EXT-X-ENDLIST',
    '',
  ].join('\n');
}

const inf = (e: Entry, prefix = '') => [`#EXTINF:${e.duration.toFixed(6)},`, prefix + e.uri];

function master(): string {
  const peak = (kbps: number) => Math.round((kbps + 96) * 1000 * 1.1);
  return [
    '#EXTM3U',
    '#EXT-X-VERSION:6',
    '#EXT-X-INDEPENDENT-SEGMENTS',
    ...AUDIO_LANGS.map(
      (a, i) =>
        `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="${a.lang}",NAME="${a.name}",DEFAULT=${i === 0 ? 'YES' : 'NO'},AUTOSELECT=YES,CHANNELS="1",URI="audio-${a.lang}/index.m3u8"`,
    ),
    ...AUDIO_LANGS.map(
      (a) =>
        `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",LANGUAGE="${a.lang}",NAME="${a.name}",DEFAULT=NO,AUTOSELECT=YES,URI="subs-${a.lang}/index.m3u8"`,
    ),
    ...RENDITIONS.flatMap((r) => [
      `#EXT-X-STREAM-INF:BANDWIDTH=${peak(r.bitrate)},AVERAGE-BANDWIDTH=${(r.bitrate + 96) * 1000},RESOLUTION=${r.width}x${r.height},FRAME-RATE=30.000,CODECS="${r.codec},${AUDIO_CODEC}",AUDIO="aud",SUBTITLES="subs"`,
      `${r.name}/index.m3u8`,
    ]),
    '',
  ].join('\n');
}

/** D6: a FairPlay-keyed playlist (DRM) or real SAMPLE-AES segments with an identity key. */
function sampleAes(kind: 'skd' | 'identity'): string {
  const key =
    kind === 'skd'
      ? '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://downloader-extension-fixture-asset",KEYFORMAT="com.apple.streamingkeydelivery",KEYFORMATVERSIONS="1"'
      : `#EXT-X-KEY:METHOD=SAMPLE-AES,URI="../d5/key.bin",KEYFORMAT="identity",IV=0x${AES_IV_HEX}`;
  // FairPlay: clear D3 segments behind a DRM key (only the label matters). Identity: the
  // really sample-encrypted copies in d6/.
  return kind === 'skd'
    ? vod(
        [key],
        entries('d3-ts').flatMap((e) => inf(e, '../d3-ts/')),
      )
    : vod(
        [key],
        entries('d6').flatMap((e) => inf(e)),
      );
}

/**
 * D9: a 5-segment window over the D3 segments advancing every SEGMENT seconds since `since`,
 * looping with a discontinuity at each wrap. `endAfter` (segments) ends the event with ENDLIST.
 */
function live(since: number, now: number, endAfter?: number): string {
  const segs = entries('d3-ts');
  const window = 5;
  let seq = Math.floor((now - since) / (SEGMENT * 1000));
  if (endAfter !== undefined) seq = Math.min(seq, Math.max(0, endAfter - window));
  const last = endAfter === undefined ? seq + window : Math.min(seq + window, endAfter);
  const body: string[] = [];
  for (let i = seq; i < last; i++) {
    if (i > 0 && i % segs.length === 0) body.push('#EXT-X-DISCONTINUITY');
    const e = segs[i % segs.length];
    if (e) body.push(...inf(e, '../d3-ts/'));
  }
  const ended = endAfter !== undefined && last >= endAfter;
  return [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    `#EXT-X-TARGETDURATION:${SEGMENT}`,
    `#EXT-X-MEDIA-SEQUENCE:${seq}`,
    `#EXT-X-DISCONTINUITY-SEQUENCE:${seq > 0 ? Math.floor((seq - 1) / segs.length) : 0}`,
    ...body,
    ...(ended ? ['#EXT-X-ENDLIST'] : []),
    '',
  ].join('\n');
}

/** D10: 6 s of the D3 stream, the 4 s ad (SCTE-35 DATERANGE), then the rest. */
function discontinuity(): string {
  const main = entries('d3-ts');
  const ad = entries('d10-ad');
  const adLength = ad.reduce((t, e) => t + e.duration, 0);
  return vod(
    [],
    [
      ...main.slice(0, 3).flatMap((e) => inf(e, '../d3-ts/')),
      `#EXT-X-DATERANGE:ID="ad-1",CLASS="com.apple.hls.interstitial",START-DATE="2026-01-01T00:00:06.000Z",DURATION=${adLength.toFixed(3)},SCTE35-OUT=0xFC302000000000000000FFF00F05000000017FEFFE0005265C000000000000`,
      '#EXT-X-DISCONTINUITY',
      ...ad.flatMap((e) => inf(e, '../d10-ad/')),
      '#EXT-X-DISCONTINUITY',
      ...main.slice(3).flatMap((e) => inf(e, '../d3-ts/')),
    ],
  );
}

/**
 * Plan 024: a long VOD for memory/stream-to-disk proofs — the D3 stream looped `loops` times
 * (20 s, ~3.3 MB each), each loop after the first behind a discontinuity.
 */
function big(loops: number): string {
  const segs = entries('d3-ts');
  const body: string[] = [];
  for (let l = 0; l < loops; l++) {
    if (l > 0) body.push('#EXT-X-DISCONTINUITY');
    // A distinct URL per loop (the server ignores the query): every piece is a real fetch.
    body.push(...segs.flatMap((e) => inf({ ...e, uri: `${e.uri}?loop=${l}` }, '../d3-ts/')));
  }
  return vod([], body);
}

const numberMpd = () => readFileSync(join(MEDIA_DIR, 'd11/number/manifest.mpd'), 'utf8');

function withBase(mpd: string, base: string): string {
  return mpd.replace(/(<MPD[\s\S]*?>)/, `$1\n\t<BaseURL>${base}</BaseURL>`);
}

/** D11 SegmentList: every $Number$ template expanded to SegmentURLs. */
function segmentList(): string {
  const files = readdirSync(join(MEDIA_DIR, 'd11/number'));
  const mpd = numberMpd().replace(
    /<Representation id="(\d+)"([^>]*)>\s*<SegmentTemplate timescale="(\d+)" duration="(\d+)"[^>]*>\s*<\/SegmentTemplate>/g,
    (_, id: string, attrs: string, timescale: string, duration: string) => {
      const chunks = files.filter((f) => f.startsWith(`chunk-stream${id}-`)).sort();
      return [
        `<Representation id="${id}"${attrs}>`,
        `\t\t\t\t<SegmentList timescale="${timescale}" duration="${duration}">`,
        `\t\t\t\t\t<Initialization sourceURL="init-stream${id}.m4s" />`,
        ...chunks.map((c) => `\t\t\t\t\t<SegmentURL media="${c}" />`),
        '\t\t\t\t</SegmentList>',
      ].join('\n');
    },
  );
  return withBase(mpd, '../number/');
}

/** D11 multi-period: the $Number$ presentation split into two 10 s periods. */
function multiPeriod(): string {
  const mpd = numberMpd();
  const period = /<Period[\s\S]*?<\/Period>/.exec(mpd)?.[0];
  if (!period) throw new Error('fixtures: number MPD has no Period');
  const half = 10;
  const per = half / SEGMENT;
  const second = period
    .replace(
      /<Period id="0" start="PT0.0S">/,
      `<Period id="1" start="PT${half}.0S" duration="PT${half}.0S">`,
    )
    .replace(
      /startNumber="1"/g,
      `startNumber="${per + 1}" presentationTimeOffset="${half * 1_000_000}"`,
    );
  const first = period.replace(
    /<Period id="0" start="PT0.0S">/,
    `<Period id="0" start="PT0.0S" duration="PT${half}.0S">`,
  );
  return withBase(mpd.replace(period, `${first}\n\t${second}`), '../number/');
}

/** D12: the $Number$ presentation declared as CENC + Widevine (segments are clear; a stub). */
function widevine(): string {
  const kid = '10000000-1000-1000-1000-100000000001';
  const protection = [
    `<ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011" value="cenc" cenc:default_KID="${kid}" />`,
    '<ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed" value="Widevine"><cenc:pssh>AAAAQXBzc2gAAAAA7e+LqXnWSs6jyCfc1R0h7QAAACEiGXZpZGdyYWItZml4dHVyZS1jb250ZW50SOPclZsG</cenc:pssh></ContentProtection>',
  ].join('\n\t\t\t');
  const mpd = numberMpd()
    .replace('<MPD ', '<MPD xmlns:cenc="urn:mpeg:cenc:2013" ')
    .replace(/(<AdaptationSet[^>]*>)/g, `$1\n\t\t\t${protection}`);
  return withBase(mpd, '../d11/number/');
}

const MPD = 'application/dash+xml';
const M3U8 = 'application/vnd.apple.mpegurl';

/** Generated manifests by media path (under /m/<protections>/). */
export function dynamic(
  path: string,
  query: URLSearchParams,
  since: number,
  now = Date.now(),
): { type: string; body: string } | null {
  switch (path) {
    case 'api/playlist': {
      // D3-api: the D3 playlist as plain text from an extensionless endpoint.
      const body = vod(
        [],
        entries('d3-ts').flatMap((e) => inf(e, '../d3-ts/')),
      );
      return { type: 'text/plain; charset=utf-8', body };
    }
    case 'd4/master.m3u8':
      return { type: M3U8, body: master() };
    case 'd6/skd.m3u8':
      return { type: M3U8, body: sampleAes('skd') };
    case 'd6/sample-aes.m3u8':
      return { type: M3U8, body: sampleAes('identity') };
    case 'd9/live.m3u8': {
      // endAfter: segments since the server started; endAt: an epoch ms (what tests know).
      const at = query.get('endAt');
      const end = at
        ? Math.max(1, Math.floor((Number(at) - since) / (SEGMENT * 1000)))
        : query.get('endAfter');
      return { type: M3U8, body: live(since, now, end ? Number(end) : undefined) };
    }
    case 'big/index.m3u8':
      return {
        type: M3U8,
        body: big(Math.max(1, Math.min(2000, Number(query.get('loops') ?? 1)))),
      };
    case 'd10/index.m3u8':
      return { type: M3U8, body: discontinuity() };
    case 'd11/list/manifest.mpd':
      return { type: MPD, body: segmentList() };
    case 'd11/multiperiod/manifest.mpd':
      return { type: MPD, body: multiPeriod() };
    case 'd12/manifest.mpd':
      return { type: MPD, body: widevine() };
    default:
      return null;
  }
}
