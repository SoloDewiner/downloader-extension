// One entry per fixture page: which delivery row it exercises (docs/research/04 §A), what the
// extension must find on it, and what a correct download probes as (learnings/004).
import { DURATION } from './media.ts';

/** `slow` is not a protection but a bandwidth cap (SLOW_BYTES_PER_SECOND) for mid-transfer tests. */
export type Protection =
  | 'referer'
  | 'origin'
  | 'cookie'
  | 'signed'
  | 'ratelimit'
  | 'mobile'
  | 'slow'
  /** 16 KB/s: hours-long jobs that cost no CPU or disk (offscreen lifetime, plan 024). */
  | 'trickle';
export const PROTECTIONS: readonly Protection[] = [
  'referer',
  'origin',
  'cookie',
  'signed',
  'ratelimit',
  'mobile',
  'slow',
  'trickle',
];

export interface StreamExpect {
  type: 'video' | 'audio' | 'subtitle';
  codec: string;
  width?: number;
  height?: number;
  lang?: string;
}

/** What a correct download of the item probes as (ffprobe, duration ±0.5 s). */
export type Expect =
  | { kind: 'file'; duration: number; streams: StreamExpect[] }
  /** Live/real-time: no fixed duration; a recording must be at least this long. */
  | { kind: 'recording'; minDuration: number; streams: Pick<StreamExpect, 'type'>[] }
  /** DRM: detected and labelled "Protected (DRM)", never downloadable (learnings/003). */
  | { kind: 'drm' };

export interface MediaItem {
  /** Path under /m/<protections>/ — the URL the page loads (manifest, file or entry point). */
  path: string;
  /** How the page exposes it — what a detector has to see. */
  /** `hook`: only a fetch/XHR body sniff can tell it is media (no extension, no media MIME). */
  via: 'element' | 'network' | 'link' | 'config' | 'mse' | 'hook' | 'capture';
  expect: Expect;
  /** Renditions the card must list, best first (manifests only). */
  renditions?: string[];
  /** Audio/subtitle languages the card must offer (manifests only). */
  tracks?: { audio?: string[]; subtitles?: string[] };
}

export interface Fixture {
  id: string;
  row: string;
  title: string;
  /** What the page does, in one line, shown on the page itself. */
  about: string;
  media: MediaItem[];
  /** Plan whose detector/engine turns this fixture's placeholder spec into a real one. */
  plan: number;
  /** Fixture limitation recorded honestly, owned by `plan`. */
  gap?: string;
}

const H264 = 'h264';
const V = (width: number, height: number, codec = H264): StreamExpect => ({
  type: 'video',
  codec,
  width,
  height,
});
const A = (codec = 'aac', lang?: string): StreamExpect =>
  lang ? { type: 'audio', codec, lang } : { type: 'audio', codec };
const av720: Expect = { kind: 'file', duration: DURATION, streams: [V(1280, 720), A()] };
const webm360: Expect = {
  kind: 'file',
  duration: DURATION,
  streams: [V(640, 360, 'vp9'), A('opus')],
};
const best1080: Expect = { kind: 'file', duration: DURATION, streams: [V(1920, 1080), A()] };
const LADDER = ['1080p', '720p', '360p'];
const LANGS = { audio: ['en', 'fa'], subtitles: ['en', 'fa'] };

export const FIXTURES: readonly Fixture[] = [
  {
    id: 'd1',
    row: 'D1',
    title: 'Progressive files',
    about: 'One URL per file; playable ones in <video>/<audio>, the rest as links.',
    plan: 7,
    media: [
      { path: 'd1/video.mp4', via: 'element', expect: av720 },
      { path: 'd1/video.webm', via: 'element', expect: webm360 },
      { path: 'd1/video.mov', via: 'element', expect: av720 },
      { path: 'd1/video.mkv', via: 'link', expect: av720 },
      { path: 'd1/video.flv', via: 'link', expect: av720 },
      {
        path: 'd1/audio.mp3',
        via: 'element',
        expect: { kind: 'file', duration: DURATION, streams: [A('mp3')] },
      },
      {
        path: 'd1/audio.m4a',
        via: 'element',
        expect: { kind: 'file', duration: DURATION, streams: [A()] },
      },
      {
        path: 'd1/audio.ogg',
        via: 'element',
        expect: { kind: 'file', duration: DURATION, streams: [A('opus')] },
      },
    ],
  },
  {
    id: 'd1-mirrors',
    row: 'D1',
    title: 'Episode page with mirrors',
    about:
      'An anime-site-style episode page: the title is only the site name, an <h1> names the episode, and one <video> lists <source> mirrors — the first dead.',
    plan: 31,
    media: [{ path: 'd1/video.mp4', via: 'element', expect: av720 }],
  },
  {
    id: 'd2',
    row: 'D2',
    title: 'Disguised progressive',
    about: 'The same MP4 behind octet-stream, a .php?id URL, a .jpg name and no extension.',
    plan: 4,
    media: [
      { path: 'd2/watch.php?id=7', via: 'element', expect: av720 },
      { path: 'd2/thumb.jpg', via: 'element', expect: av720 },
      { path: 'd2/stream.bin', via: 'element', expect: av720 },
      { path: 'd2/blob', via: 'element', expect: av720 },
    ],
  },
  {
    id: 'd3-ts',
    row: 'D3',
    title: 'HLS VOD, TS segments',
    about: 'Single-rendition media playlist, 2 s MPEG-TS segments, native HLS playback.',
    plan: 8,
    media: [{ path: 'd3-ts/index.m3u8', via: 'element', expect: av720 }],
  },
  {
    id: 'd3-fmp4',
    row: 'D3',
    title: 'HLS VOD, fMP4/CMAF segments',
    about: 'EXT-X-MAP init segment + .m4s fragments.',
    plan: 8,
    media: [{ path: 'd3-fmp4/index.m3u8', via: 'element', expect: av720 }],
  },
  {
    id: 'd3-api',
    row: 'D3',
    title: 'HLS behind an API URL',
    about:
      'Playlist served as text/plain from /api/playlist?id=3 (no .m3u8); the page fetches it and feeds MSE.',
    plan: 5,
    media: [{ path: 'api/playlist?id=3', via: 'hook', expect: av720 }],
  },
  {
    id: 'd4',
    row: 'D4',
    title: 'HLS multi-rendition',
    about: '1080p/720p/360p video-only renditions, English + Persian audio groups, WebVTT subs.',
    plan: 6,
    media: [
      {
        path: 'd4/master.m3u8',
        via: 'element',
        expect: best1080,
        renditions: LADDER,
        tracks: LANGS,
      },
    ],
  },
  {
    id: 'd5',
    row: 'D5',
    title: 'HLS AES-128',
    about: 'Every segment AES-128-CBC encrypted; key URI follows the page protections.',
    plan: 8,
    media: [{ path: 'd5/index.m3u8', via: 'element', expect: av720 }],
  },
  {
    id: 'd6-skd',
    row: 'D6',
    title: 'HLS FairPlay (skd://)',
    about: 'SAMPLE-AES with a FairPlay key URI — must be labelled Protected (DRM).',
    plan: 5,
    media: [{ path: 'd6/skd.m3u8', via: 'network', expect: { kind: 'drm' } }],
  },
  {
    id: 'd6-sample-aes',
    row: 'D6',
    title: 'HLS SAMPLE-AES, clear key',
    about:
      'Real SAMPLE-AES (H.264 slice pattern + ADTS frames, types 0xdb/0xcf) with an identity key — downloadable, not DRM.',
    plan: 23,
    media: [{ path: 'd6/sample-aes.m3u8', via: 'network', expect: av720 }],
  },
  {
    id: 'd7',
    row: 'D7',
    title: 'HLS disguised segments',
    about:
      'Segments named .png with a real PNG header before the TS sync byte; the page strips it into MSE.',
    plan: 8,
    media: [{ path: 'd7/index.m3u8', via: 'mse', expect: av720 }],
  },
  {
    id: 'd8',
    row: 'D8',
    title: 'HLS byte-range',
    about: 'One TS file, EXT-X-BYTERANGE per segment.',
    plan: 8,
    media: [{ path: 'd8/index.m3u8', via: 'element', expect: av720 }],
  },
  {
    id: 'd9',
    row: 'D9',
    title: 'HLS live',
    about:
      'No ENDLIST; a 5-segment window advances every 2 s (playlist ?endAfter=N, or page ?endAt=<epoch ms>, ends it).',
    plan: 9,
    media: [
      {
        path: 'd9/live.m3u8',
        via: 'element',
        expect: {
          kind: 'recording',
          minDuration: 6,
          streams: [{ type: 'video' }, { type: 'audio' }],
        },
      },
    ],
  },
  {
    id: 'd10',
    row: 'D10',
    title: 'HLS discontinuity + ad',
    about: '4 s 360p ad spliced in after 6 s with EXT-X-DISCONTINUITY and a SCTE-35 DATERANGE.',
    plan: 8,
    media: [
      {
        path: 'd10/index.m3u8',
        via: 'element',
        expect: { kind: 'file', duration: DURATION + 4, streams: [V(1280, 720), A()] },
      },
    ],
  },
  ...(
    [
      ['number', 'SegmentTemplate $Number$'],
      ['time', 'SegmentTemplate $Time$ + SegmentTimeline'],
      ['list', 'SegmentList of segment URLs'],
      ['ranges', 'SegmentList of byte ranges in one file'],
      ['base', 'SegmentBase + sidx (on-demand profile)'],
      ['multiperiod', 'Two periods of 10 s each'],
    ] as const
  ).map(
    ([variant, about]): Fixture => ({
      id: `d11-${variant}`,
      row: 'D11',
      title: `DASH — ${variant}`,
      about: `${about}; 3 video renditions, English + Persian audio; played by a minimal MSE player.`,
      plan: 6,
      media: [
        {
          path: `d11/${variant}/manifest.mpd`,
          via: 'network',
          expect: best1080,
          renditions: LADDER,
          tracks: { audio: ['en', 'fa'] },
        },
      ],
    }),
  ),
  {
    id: 'd12',
    row: 'D12',
    title: 'DASH CENC + Widevine',
    about: 'ContentProtection in the MPD and an EME requestMediaKeySystemAccess call.',
    plan: 5,
    media: [{ path: 'd12/manifest.mpd', via: 'network', expect: { kind: 'drm' } }],
  },
  {
    id: 'd13',
    row: 'D13',
    title: 'Smooth Streaming',
    about: 'ISM /Manifest with QualityLevels(...)/Fragments(...) URLs; fetched, not played.',
    plan: 26,
    media: [
      {
        path: 'd13/stream.ism/Manifest',
        via: 'network',
        expect: av720,
        renditions: ['720p', '360p'],
      },
    ],
  },
  {
    id: 'd15-fetch',
    row: 'D15',
    title: 'MSE, obfuscated fetch',
    about: 'fMP4 fragments arrive as XOR-ed base64 inside JSON; <video src="blob:…">.',
    plan: 10,
    media: [{ path: 'd15/index.m3u8', via: 'mse', expect: av720 }],
  },
  {
    id: 'd15-ws',
    row: 'D15',
    title: 'MSE over WebSocket',
    about: 'fMP4 fragments arrive as binary WebSocket frames; <video src="blob:…">.',
    plan: 10,
    media: [{ path: 'd15/index.m3u8', via: 'mse', expect: av720 }],
  },
  {
    id: 'd15-switch',
    row: 'D15',
    title: 'MSE, quality switch',
    about:
      'fMP4 over fetch; the init segment is appended again after 2 fragments (a player re-initialising) — a recording is still one continuous file.',
    plan: 10,
    media: [
      {
        path: 'd15/index.m3u8',
        via: 'mse',
        // Same rendition re-initialised: the recording merges both runs.
        expect: av720,
      },
    ],
  },

  {
    id: 'd17',
    row: 'D17',
    title: 'Canvas-rendered video',
    about: 'Frames drawn to <canvas> + WebAudio tone; no <video> element at all.',
    plan: 11,
    media: [
      {
        path: 'canvas',
        via: 'capture',
        expect: {
          kind: 'recording',
          minDuration: 3,
          streams: [{ type: 'video' }, { type: 'audio' }],
        },
      },
    ],
  },
  {
    id: 'd18',
    row: 'D18',
    title: 'WebRTC loopback',
    about: 'Two RTCPeerConnections in one page; the remote track plays in a <video>.',
    plan: 11,
    media: [
      {
        path: 'webrtc',
        via: 'capture',
        expect: {
          kind: 'recording',
          minDuration: 3,
          streams: [{ type: 'video' }, { type: 'audio' }],
        },
      },
    ],
  },
  {
    id: 'd20',
    row: 'D20',
    title: 'Embeds, shadow DOM, lazy players',
    about: 'Cross-origin iframe, about:blank iframe, open + closed shadow roots, player on click.',
    plan: 5,
    media: [
      { path: 'd1/video.mp4', via: 'element', expect: av720 },
      { path: 'd3-ts/index.m3u8', via: 'element', expect: av720 },
      { path: 'd2/stream.bin', via: 'element', expect: av720 },
      { path: 'd1/video.webm', via: 'element', expect: webm360 },
      { path: 'd3-fmp4/index.m3u8', via: 'element', expect: av720 },
    ],
  },
  {
    id: 'd21',
    row: 'D21',
    title: 'Player-config sources',
    about: 'og:video, ld+json, JW-style setup, video.js data-setup, __NEXT_DATA__; nothing plays.',
    plan: 5,
    media: [
      { path: 'd1/video.mp4', via: 'config', expect: av720 },
      { path: 'd4/master.m3u8', via: 'config', expect: best1080, renditions: LADDER },
      { path: 'd11/number/manifest.mpd', via: 'config', expect: best1080, renditions: LADDER },
      { path: 'd1/video.webm', via: 'config', expect: webm360 },
    ],
  },
];

export function fixture(id: string): Fixture {
  const f = FIXTURES.find((x) => x.id === id);
  if (!f) throw new Error(`fixtures: unknown fixture ${id}`);
  return f;
}
