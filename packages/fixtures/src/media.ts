// Generates every fixture's media with ffmpeg once, cached under packages/fixtures/.media
// (gitignored). Bump RECIPE when any recipe below changes — the cache is rebuilt on mismatch.
import { execFile } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
// The one piece of product code the fixtures reuse: the TS rewriter + SAMPLE-AES pattern.
// Its decryptor is checked against these segments, and the AES itself against node:crypto.
import { encryptSampleAesTs } from '../../core/src/segments/sampleaes.ts';

const run = promisify(execFile);

export const RECIPE = 10;
export const MEDIA_DIR = join(import.meta.dirname, '../.media');

/** Every generated asset is 20 s; live/ads/MSE fixtures reuse these. */
export const DURATION = 20;
export const SEGMENT = 2;
const FPS = 30;
const GOP = FPS * SEGMENT;

/** `codec` is the RFC 6381 string libx264 produces for that size (High profile). */
export const RENDITIONS = [
  { name: '1080p', width: 1920, height: 1080, bitrate: 2500, codec: 'avc1.640028' },
  { name: '720p', width: 1280, height: 720, bitrate: 1200, codec: 'avc1.64001f' },
  { name: '360p', width: 640, height: 360, bitrate: 400, codec: 'avc1.64001e' },
] as const;
export const AUDIO_CODEC = 'mp4a.40.2';

export const AUDIO_LANGS = [
  { lang: 'en', name: 'English', freq: 440 },
  { lang: 'fa', name: 'Persian', freq: 660 },
] as const;

/** AES-128 key for D5, fixed so tests can assert decryption output. */
export const AES_KEY_HEX = '00112233445566778899aabbccddeeff';
export const AES_IV_HEX = '0f0e0d0c0b0a09080706050403020100';

/** A real 1×1 PNG: the fake image header D7 prepends to every TS segment. */
export const PNG_PREFIX = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010806000000' +
    '1f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4b30000000049454e44ae426082',
  'hex',
);

const X264 = [
  '-c:v',
  'libx264',
  '-preset',
  'veryfast',
  '-profile:v',
  'high',
  '-pix_fmt',
  'yuv420p',
  '-g',
  String(GOP),
  '-keyint_min',
  String(GOP),
  '-sc_threshold',
  '0',
];

async function ff(args: string[], cwd: string): Promise<void> {
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
    cwd,
    maxBuffer: 1 << 24,
  });
}

function video(width: number, height: number, seconds = DURATION, source = 'testsrc2'): string[] {
  return ['-f', 'lavfi', '-i', `${source}=size=${width}x${height}:rate=${FPS}:duration=${seconds}`];
}

function tone(freq: number, seconds = DURATION): string[] {
  return ['-f', 'lavfi', '-i', `sine=frequency=${freq}:sample_rate=48000:duration=${seconds}`];
}

function vtt(lang: string): string {
  const cues = Array.from({ length: DURATION / 4 }, (_, i) => {
    const t = (s: number) => `00:00:${String(s).padStart(2, '0')}.000`;
    return `${i + 1}\n${t(i * 4)} --> ${t(i * 4 + 3)}\n[${lang}] cue ${i + 1}\n`;
  });
  return `WEBVTT\n\n${cues.join('\n')}`;
}

function hls(dir: string, extra: string[] = []): string[] {
  return [
    '-f',
    'hls',
    '-hls_time',
    String(SEGMENT),
    '-hls_playlist_type',
    'vod',
    '-hls_segment_filename',
    join(dir, 'seg-%03d.ts'),
    ...extra,
    join(dir, 'index.m3u8'),
  ];
}

function dir(...parts: string[]): string {
  const d = join(MEDIA_DIR, ...parts);
  mkdirSync(d, { recursive: true });
  return d;
}

/** Plan 059: pictures for the image page — a srcset pair, a share image, a GIF, an icon. */
export const IMAGES = {
  'photo-1600.jpg': [1600, 1000],
  'photo-800.jpg': [800, 500],
  'share.jpg': [1200, 630],
  'anim.gif': [320, 240],
  'icon.png': [64, 64],
} as const;

async function images(): Promise<void> {
  const d = dir('img');
  await Promise.all(
    Object.entries(IMAGES).map(([name, [w, h]]) =>
      ff(
        name.endsWith('.gif')
          ? ['-f', 'lavfi', '-i', `testsrc2=size=${w}x${h}:rate=10:duration=1`, join(d, name)]
          : ['-f', 'lavfi', '-i', `testsrc2=size=${w}x${h}`, '-frames:v', '1', join(d, name)],
        d,
      ),
    ),
  );
}

async function build(): Promise<void> {
  const src = dir('src');
  await images();

  // Sources: three video-only renditions, two audio languages, subtitles, and a 4 s "ad".
  await Promise.all([
    ...RENDITIONS.map((r) =>
      ff(
        [
          ...video(r.width, r.height),
          ...X264,
          '-b:v',
          `${r.bitrate}k`,
          '-maxrate',
          `${r.bitrate}k`,
          '-bufsize',
          `${r.bitrate * 2}k`,
          `v${r.name}.mp4`,
        ],
        src,
      ),
    ),
    ...AUDIO_LANGS.map((a) =>
      ff([...tone(a.freq), '-c:a', 'aac', '-b:a', '96k', `a-${a.lang}.m4a`], src),
    ),
    ff(
      [...video(640, 360, 4, 'smptebars'), ...tone(1000, 4), ...X264, '-c:a', 'aac', 'ad.mp4'],
      src,
    ),
  ]);
  for (const a of AUDIO_LANGS) writeFileSync(join(src, `subs-${a.lang}.vtt`), vtt(a.lang));
  const s = (f: string) => join(src, f);

  // Muxed 720p + English: the base of every single-rendition fixture.
  await ff(
    [
      '-i',
      s('v720p.mp4'),
      '-i',
      s('a-en.m4a'),
      '-c',
      'copy',
      '-movflags',
      '+faststart',
      'av720.mp4',
    ],
    src,
  );
  const av = s('av720.mp4');

  // D1 progressive, every container family.
  const d1 = dir('d1');
  await Promise.all([
    ff(['-i', av, '-c', 'copy', '-movflags', '+faststart', 'video.mp4'], d1),
    ff(['-i', av, '-c', 'copy', 'video.mkv'], d1),
    ff(['-i', av, '-c', 'copy', 'video.mov'], d1),
    ff(['-i', av, '-c', 'copy', 'video.flv'], d1),
    ff(
      [
        '-i',
        s('v360p.mp4'),
        '-i',
        s('a-en.m4a'),
        '-c:v',
        'libvpx-vp9',
        '-deadline',
        'realtime',
        '-cpu-used',
        '8',
        '-b:v',
        '400k',
        '-c:a',
        'libopus',
        'video.webm',
      ],
      d1,
    ),
    ff(['-i', s('a-en.m4a'), '-c:a', 'libmp3lame', '-b:a', '128k', 'audio.mp3'], d1),
    ff(['-i', s('a-en.m4a'), '-c', 'copy', 'audio.m4a'], d1),
    ff(['-i', s('a-en.m4a'), '-c:a', 'libopus', 'audio.ogg'], d1),
  ]);

  // D3 HLS VOD, TS and fMP4 (CMAF) segments.
  const d3ts = dir('d3-ts');
  const d3fmp4 = dir('d3-fmp4');
  await Promise.all([
    ff(['-i', av, '-c', 'copy', ...hls(d3ts)], d3ts),
    ff(
      [
        '-i',
        av,
        '-c',
        'copy',
        '-f',
        'hls',
        '-hls_time',
        String(SEGMENT),
        '-hls_playlist_type',
        'vod',
        '-hls_segment_type',
        'fmp4',
        '-hls_fmp4_init_filename',
        'init.mp4',
        '-hls_segment_filename',
        join(d3fmp4, 'seg-%03d.m4s'),
        join(d3fmp4, 'index.m3u8'),
      ],
      d3fmp4,
    ),
  ]);

  // Plan 140: an HLS stream the test Chromium can DECODE (VP9 in fMP4), 30 s in 2 s segments, so the
  // player's loading behaviour (jumps, outages, kept buffer) can be watched through its requests.
  const vp9hls = dir('vp9hls');
  await ff(
    [
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x360:rate=30:duration=30',
      '-c:v',
      'libvpx-vp9',
      '-deadline',
      'realtime',
      '-cpu-used',
      '8',
      '-b:v',
      '300k',
      '-g',
      '60',
      '-keyint_min',
      '60',
      '-f',
      'hls',
      '-hls_time',
      '2',
      '-hls_playlist_type',
      'vod',
      '-hls_segment_type',
      'fmp4',
      '-hls_fmp4_init_filename',
      'init.mp4',
      '-hls_segment_filename',
      join(vp9hls, 'seg-%03d.m4s'),
      join(vp9hls, 'index.m3u8'),
    ],
    vp9hls,
  );

  // D4 multi-rendition: video-only renditions + alternate audio + subtitles; master written by
  // the server (catalog knows bandwidth/resolution/codecs).
  await Promise.all([
    ...RENDITIONS.map((r) => {
      const d = dir('d4', r.name);
      return ff(['-i', s(`v${r.name}.mp4`), '-c', 'copy', ...hls(d)], d);
    }),
    ...AUDIO_LANGS.map((a) => {
      const d = dir('d4', `audio-${a.lang}`);
      return ff(['-i', s(`a-${a.lang}.m4a`), '-c', 'copy', ...hls(d)], d);
    }),
  ]);
  for (const a of AUDIO_LANGS) {
    const d = dir('d4', `subs-${a.lang}`);
    copyFileSync(s(`subs-${a.lang}.vtt`), join(d, 'subs.vtt'));
    writeFileSync(
      join(d, 'index.m3u8'),
      `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:${DURATION}\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:${DURATION}.0,\nsubs.vtt\n#EXT-X-ENDLIST\n`,
    );
  }

  // D5 AES-128. The key URI is rewritten by the server so protections apply to it too.
  const d5 = dir('d5');
  writeFileSync(join(d5, 'key.bin'), Buffer.from(AES_KEY_HEX, 'hex'));
  writeFileSync(join(d5, 'keyinfo'), `key.bin\n${join(d5, 'key.bin')}\n${AES_IV_HEX}\n`);
  await ff(['-i', av, '-c', 'copy', ...hls(d5, ['-hls_key_info_file', join(d5, 'keyinfo')])], d5);
  rmSync(join(d5, 'keyinfo'));

  // D6 SAMPLE-AES with a clear identity key: the D3 TS segments sample-encrypted (H.264 slice
  // NAL pattern + ADTS frames), stream types 0xdb/0xcf, key and IV as D5.
  const d6 = dir('d6');
  const d3list = readFileSync(join(d3ts, 'index.m3u8'), 'utf8');
  for (const name of d3list.split('\n').filter((l) => l.endsWith('.ts')))
    writeFileSync(
      join(d6, name),
      encryptSampleAesTs(
        new Uint8Array(readFileSync(join(d3ts, name))),
        Buffer.from(AES_KEY_HEX, 'hex'),
        Buffer.from(AES_IV_HEX, 'hex'),
      ),
    );
  writeFileSync(join(d6, 'index.m3u8'), d3list);

  // D7 disguised segments: each TS segment renamed .png and prefixed with a real PNG.
  const d7 = dir('d7');
  const playlist = readFileSync(join(d3ts, 'index.m3u8'), 'utf8');
  for (const name of playlist.split('\n').filter((l) => l.endsWith('.ts'))) {
    const png = name.replace(/\.ts$/, '.png');
    writeFileSync(join(d7, png), Buffer.concat([PNG_PREFIX, readFileSync(join(d3ts, name))]));
  }
  writeFileSync(join(d7, 'index.m3u8'), playlist.replaceAll('.ts', '.png'));

  // D8 byte-range: one TS file, EXT-X-BYTERANGE per segment.
  const d8 = dir('d8');
  await ff(
    [
      '-i',
      av,
      '-c',
      'copy',
      '-f',
      'hls',
      '-hls_time',
      String(SEGMENT),
      '-hls_playlist_type',
      'vod',
      '-hls_flags',
      'single_file',
      join(d8, 'index.m3u8'),
    ],
    d8,
  );

  // D10 discontinuity: the 4 s ad, cut to TS segments, spliced in by the server.
  const d10 = dir('d10-ad');
  await ff(['-i', s('ad.mp4'), '-c', 'copy', ...hls(d10)], d10);

  // D11 DASH: SegmentTemplate $Number$, SegmentTemplate $Time$ + SegmentTimeline, and
  // SegmentBase + sidx (one file per representation). SegmentList and multi-period are
  // written by the server over the $Number$ segments.
  const dashInputs = [
    ...RENDITIONS.flatMap((r) => ['-i', s(`v${r.name}.mp4`)]),
    '-i',
    s('a-en.m4a'),
    '-i',
    s('a-fa.m4a'),
  ];
  const dashMaps = [
    ...RENDITIONS.flatMap((_, i) => ['-map', `${i}:v`]),
    '-map',
    `${RENDITIONS.length}:a`,
    '-map',
    `${RENDITIONS.length + 1}:a`,
    '-c',
    'copy',
    ...AUDIO_LANGS.flatMap((a, i) => [`-metadata:s:a:${i}`, `language=${a.lang}`]),
    // One AdaptationSet per audio language, as players expect for language switching.
    '-adaptation_sets',
    [
      'id=0,streams=v',
      ...AUDIO_LANGS.map((_, i) => `id=${i + 1},streams=${RENDITIONS.length + i}`),
    ].join(' '),
    '-seg_duration',
    String(SEGMENT),
    '-f',
    'dash',
  ];
  const number = dir('d11', 'number');
  const time = dir('d11', 'time');
  const ranges = dir('d11', 'ranges');
  const base = dir('d11', 'base');
  await Promise.all([
    ff(
      [...dashInputs, ...dashMaps, '-use_timeline', '0', '-use_template', '1', 'manifest.mpd'],
      number,
    ),
    ff(
      [...dashInputs, ...dashMaps, '-use_timeline', '1', '-use_template', '1', 'manifest.mpd'],
      time,
    ),
    ff(
      [...dashInputs, ...dashMaps, '-single_file', '1', '-use_template', '0', 'manifest.mpd'],
      ranges,
    ),
    ff(
      [...dashInputs, ...dashMaps, '-single_file', '1', '-global_sidx', '1', 'manifest.mpd'],
      base,
    ),
  ]);
  segmentBase(base);

  // D13 Smooth Streaming (ISM): QualityLevels(...)/Fragments(...) directory layout.
  const d13 = dir('d13');
  await ff(
    [
      '-i',
      s('v720p.mp4'),
      '-i',
      s('v360p.mp4'),
      '-i',
      s('a-en.m4a'),
      '-map',
      '0:v',
      '-map',
      '1:v',
      '-map',
      '2:a',
      '-c',
      'copy',
      '-f',
      'smoothstreaming',
      'stream.ism',
    ],
    d13,
  );
  smoothStartTimes(join(d13, 'stream.ism'));

  // D15 MSE: fragmented MP4 (init + 2 s fragments) the page fetches through custom transport.
  const d15 = dir('d15');
  await ff(
    [
      '-i',
      av,
      '-c',
      'copy',
      '-f',
      'hls',
      '-hls_time',
      String(SEGMENT),
      '-hls_playlist_type',
      'vod',
      '-hls_segment_type',
      'fmp4',
      '-hls_fmp4_init_filename',
      'init.mp4',
      '-hls_segment_filename',
      join(d15, 'frag-%03d.m4s'),
      join(d15, 'index.m3u8'),
    ],
    d15,
  );
}

/** Top-level ISO-BMFF boxes of a file: type → [offset, size] of the first of each type. */
function boxes(file: string): Map<string, [number, number]> {
  const buf = readFileSync(file);
  const out = new Map<string, [number, number]>();
  for (let o = 0; o + 8 <= buf.length; ) {
    const size = buf.readUInt32BE(o);
    const type = buf.toString('latin1', o + 4, o + 8);
    if (!out.has(type)) out.set(type, [o, size]);
    if (size < 8) break;
    o += size;
  }
  return out;
}

/**
 * ffmpeg writes single-file DASH as SegmentList + mediaRange even with a global sidx; rewrite
 * each Representation to the SegmentBase + indexRange form real on-demand profiles use.
 */
function segmentBase(d: string): void {
  const mpd = readFileSync(join(d, 'manifest.mpd'), 'utf8').replace(
    /<BaseURL>(.+?)<\/BaseURL>\s*<SegmentList[\s\S]*?<\/SegmentList>/g,
    (_, file: string) => {
      const b = boxes(join(d, file));
      const moov = b.get('moov');
      const sidx = b.get('sidx');
      if (!moov || !sidx) throw new Error(`fixtures: ${file} has no moov/sidx`);
      const init = `0-${moov[0] + moov[1] - 1}`;
      const index = `${sidx[0]}-${sidx[0] + sidx[1] - 1}`;
      return `<BaseURL>${file}</BaseURL>\n\t\t\t\t<SegmentBase indexRange="${index}"><Initialization range="${init}" /></SegmentBase>`;
    },
  );
  if (!mpd.includes('<SegmentBase'))
    throw new Error('fixtures: SegmentBase rewrite matched nothing');
  writeFileSync(join(d, 'manifest.mpd'), mpd);
}

/**
 * ffmpeg's ISM fragments start at the edit-list offset (e.g. video=666667), but its Manifest
 * omits `t`, so a client would ask for Fragments(video=0). Add the real first start per stream.
 */
function smoothStartTimes(ism: string): void {
  const firsts = new Map<string, number>();
  for (const level of readdirSync(ism).filter((f) => f.startsWith('QualityLevels('))) {
    for (const frag of readdirSync(join(ism, level))) {
      const m = /^Fragments\((\w+)=(\d+)\)$/.exec(frag);
      if (!m?.[1] || !m[2]) continue;
      const t = Number(m[2]);
      firsts.set(m[1], Math.min(firsts.get(m[1]) ?? t, t));
    }
  }
  const file = join(ism, 'Manifest');
  const xml = readFileSync(file, 'utf8').replace(
    /(<StreamIndex Type="(\w+)"[\s\S]*?)<c n="0"/g,
    (_, head: string, type: string) => `${head}<c n="0" t="${firsts.get(type) ?? 0}"`,
  );
  writeFileSync(file, xml);
}

/** Builds the media cache if missing or from an older recipe. Returns the media dir. */
export async function ensureMedia(log: (msg: string) => void = () => {}): Promise<string> {
  const stamp = join(MEDIA_DIR, 'RECIPE');
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === String(RECIPE)) return MEDIA_DIR;
  log(`fixtures: generating media (recipe ${RECIPE}) into ${MEDIA_DIR}`);
  const t = Date.now();
  // Empty it rather than delete it: on the test server it is a mounted volume.
  mkdirSync(MEDIA_DIR, { recursive: true });
  for (const entry of readdirSync(MEDIA_DIR))
    rmSync(join(MEDIA_DIR, entry), { recursive: true, force: true });
  await build();
  writeFileSync(stamp, String(RECIPE));
  log(`fixtures: media ready in ${((Date.now() - t) / 1000).toFixed(1)} s`);
  return MEDIA_DIR;
}
