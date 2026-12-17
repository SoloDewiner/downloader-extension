// Microsoft Smooth Streaming (plan 026): the Manifest lists, per stream, quality levels with
// their codec setup (CodecPrivateData) and a chunk timeline; each fragment is a bare
// moof+mdat with no init segment. We read the samples straight out of the fragments and hand
// them to the remuxer as packets with a decoder config built from the Manifest.
import { EncodedPacket } from 'mediabunny';
import type { Piece } from './plan.ts';

export interface SmoothLevel {
  bitrate: number;
  fourcc: string;
  codecPrivateData: string;
  width?: number;
  height?: number;
  sampleRate?: number;
  channels?: number;
}

export interface SmoothStream {
  type: 'video' | 'audio' | 'text';
  name: string;
  lang?: string;
  timescale: number;
  urlTemplate: string;
  levels: SmoothLevel[];
  /** Chunk start times and durations, timescale units, `r` repeats expanded. */
  chunks: { t: number; d: number }[];
}

const attr = (s: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`, 'i').exec(s)?.[1];

export function parseSmoothManifest(text: string): SmoothStream[] {
  const root = /<SmoothStreamingMedia[^>]*>/.exec(text)?.[0] ?? '';
  const rootScale = Number(attr(root, 'TimeScale') ?? 10_000_000);
  const out: SmoothStream[] = [];
  for (const m of text.matchAll(/<StreamIndex([^>]*)>([\s\S]*?)<\/StreamIndex>/g)) {
    const head = m[1] ?? '';
    const body = m[2] ?? '';
    const type = (attr(head, 'Type') ?? '').toLowerCase();
    if (type !== 'video' && type !== 'audio' && type !== 'text') continue;
    const levels: SmoothLevel[] = [];
    for (const q of body.matchAll(/<QualityLevel([^>]*?)\/?>/g)) {
      const a = q[1] ?? '';
      const l: SmoothLevel = {
        bitrate: Number(attr(a, 'Bitrate')),
        fourcc: (attr(a, 'FourCC') ?? attr(head, 'FourCC') ?? '').toUpperCase(),
        codecPrivateData: attr(a, 'CodecPrivateData') ?? '',
      };
      const w = Number(attr(a, 'MaxWidth') ?? attr(head, 'MaxWidth'));
      const h = Number(attr(a, 'MaxHeight') ?? attr(head, 'MaxHeight'));
      if (w && h) Object.assign(l, { width: w, height: h });
      const rate = Number(attr(a, 'SamplingRate'));
      if (rate) l.sampleRate = rate;
      const ch = Number(attr(a, 'Channels'));
      if (ch) l.channels = ch;
      levels.push(l);
    }
    const chunks: { t: number; d: number }[] = [];
    let next = 0;
    for (const c of body.matchAll(/<c\b([^>]*?)\/?>/g)) {
      const a = c[1] ?? '';
      const t = attr(a, 't');
      const d = Number(attr(a, 'd') ?? 0);
      const r = Number(attr(a, 'r') ?? 1);
      let start = t !== undefined ? Number(t) : next;
      for (let k = 0; k < Math.max(1, r); k++) {
        chunks.push({ t: start, d });
        start += d;
      }
      next = start;
    }
    const s: SmoothStream = {
      type,
      name: attr(head, 'Name') ?? type,
      timescale: Number(attr(head, 'TimeScale') ?? rootScale),
      urlTemplate: attr(head, 'Url') ?? '',
      levels,
      chunks,
    };
    const lang = attr(head, 'Language');
    if (lang) s.lang = lang;
    out.push(s);
  }
  return out;
}

/** Fragment URLs of one stream at one quality level. */
export function smoothPieces(s: SmoothStream, level: SmoothLevel, manifestUrl: string): Piece[] {
  const base = manifestUrl.replace(/\/Manifest(\?.*)?$/i, '/');
  return s.chunks.map((c) => ({
    url: new URL(
      s.urlTemplate
        .replace(/\{bitrate\}/gi, String(level.bitrate))
        .replace(/\{start[ _]time\}/gi, String(c.t)),
      base,
    ).href,
  }));
}

const hex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (b) => Number.parseInt(b, 16));

/** NAL units of an Annex B blob (CodecPrivateData is "00000001 SPS 00000001 PPS"). */
function nals(b: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  let start = -1;
  for (let i = 0; i + 3 <= b.length; i++) {
    if (b[i] === 0 && b[i + 1] === 0 && b[i + 2] === 1) {
      if (start >= 0) out.push(b.subarray(start, i > 0 && b[i - 1] === 0 ? i - 1 : i));
      start = i + 3;
      i += 2;
    }
  }
  if (start >= 0) out.push(b.subarray(start));
  return out.filter((n) => n.length);
}

/** Decoder config for a quality level, as WebCodecs/Mediabunny describe it. */
export function smoothConfig(
  s: SmoothStream,
  l: SmoothLevel,
):
  | { type: 'video'; codec: 'avc'; config: VideoDecoderConfig }
  | { type: 'audio'; codec: 'aac'; config: AudioDecoderConfig } {
  const cpd = hex(l.codecPrivateData);
  if (s.type === 'video') {
    if (!/^(H264|AVC1|DAVC)$/.test(l.fourcc))
      throw new Error(`Smooth: unsupported video ${l.fourcc}`);
    const units = nals(cpd);
    const sps = units.find((n) => ((n[0] ?? 0) & 0x1f) === 7);
    const pps = units.filter((n) => ((n[0] ?? 0) & 0x1f) === 8);
    if (!sps || !pps.length) throw new Error('Smooth: CodecPrivateData has no SPS/PPS');
    const avcc = [
      1,
      sps[1] ?? 0,
      sps[2] ?? 0,
      sps[3] ?? 0,
      0xff,
      0xe1,
      sps.length >> 8,
      sps.length & 0xff,
      ...sps,
      pps.length,
    ];
    for (const p of pps) avcc.push(p.length >> 8, p.length & 0xff, ...p);
    const codec = `avc1.${[sps[1], sps[2], sps[3]].map((b) => (b ?? 0).toString(16).padStart(2, '0')).join('')}`;
    const config: VideoDecoderConfig = { codec, description: Uint8Array.from(avcc) };
    if (l.width && l.height) Object.assign(config, { codedWidth: l.width, codedHeight: l.height });
    return { type: 'video', codec: 'avc', config };
  }
  if (s.type === 'audio') {
    if (!/^(AACL|AACH|MP4A)$/.test(l.fourcc))
      throw new Error(`Smooth: unsupported audio ${l.fourcc}`);
    const rate = l.sampleRate ?? 48_000;
    const channels = l.channels ?? 2;
    let asc = cpd;
    if (!asc.length) {
      // No AudioSpecificConfig: AAC-LC from rate and channels.
      const rates = [
        96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
      ];
      const idx = Math.max(0, rates.indexOf(rate));
      asc = Uint8Array.of((2 << 3) | (idx >> 1), ((idx & 1) << 7) | (channels << 3));
    }
    const objectType = (asc[0] ?? 0x10) >> 3;
    return {
      type: 'audio',
      codec: 'aac',
      config: {
        codec: `mp4a.40.${objectType}`,
        sampleRate: rate,
        numberOfChannels: channels,
        description: asc,
      },
    };
  }
  throw new Error('Smooth: text streams are not muxed');
}

const u32 = (b: Uint8Array, o: number) =>
  (((b[o] ?? 0) << 24) | ((b[o + 1] ?? 0) << 16) | ((b[o + 2] ?? 0) << 8) | (b[o + 3] ?? 0)) >>> 0;
const type4 = (b: Uint8Array, o: number) =>
  String.fromCharCode(b[o] ?? 0, b[o + 1] ?? 0, b[o + 2] ?? 0, b[o + 3] ?? 0);

/** Child boxes of [start, end): type → [offset, size]. */
function children(b: Uint8Array, start: number, end: number): [string, number, number][] {
  const out: [string, number, number][] = [];
  for (let o = start; o + 8 <= end; ) {
    const size = u32(b, o);
    if (size < 8) break;
    out.push([type4(b, o + 4), o, size]);
    o += size;
  }
  return out;
}

/**
 * Samples of one fragment as packets, timed from `t` (the chunk start from the Manifest, in
 * `timescale` units). Composition offsets and sync flags come from the trun.
 */
export function fragmentPackets(b: Uint8Array, t: number, timescale: number): EncodedPacket[] {
  const out: EncodedPacket[] = [];
  let dts = t;
  for (const [type, moof, moofSize] of children(b, 0, b.length)) {
    if (type !== 'moof') continue;
    for (const [tt, traf, trafSize] of children(b, moof + 8, moof + moofSize)) {
      if (tt !== 'traf') continue;
      let defDur = 0;
      let defSize = 0;
      let defFlags = 0;
      let base = moof;
      for (const [bt, o] of children(b, traf + 8, traf + trafSize)) {
        if (bt === 'tfhd') {
          const flags = u32(b, o + 8) & 0xffffff;
          let p = o + 16;
          if (flags & 0x1) {
            base = Number((BigInt(u32(b, p)) << 32n) | BigInt(u32(b, p + 4)));
            p += 8;
          }
          if (flags & 0x2) p += 4;
          const next = () => {
            const v = u32(b, p);
            p += 4;
            return v;
          };
          if (flags & 0x8) defDur = next();
          if (flags & 0x10) defSize = next();
          if (flags & 0x20) defFlags = u32(b, p);
        } else if (bt === 'tfdt') {
          // A real decode time beats the Manifest's.
          const v = b[o + 8] ?? 0;
          dts =
            v === 1
              ? Number((BigInt(u32(b, o + 12)) << 32n) | BigInt(u32(b, o + 16)))
              : u32(b, o + 12);
        } else if (bt === 'trun') {
          const version = b[o + 8] ?? 0;
          const flags = u32(b, o + 8) & 0xffffff;
          const count = u32(b, o + 12);
          let p = o + 16;
          let data = base;
          if (flags & 0x1) {
            data = base + (u32(b, p) | 0);
            p += 4;
          }
          let firstFlags: number | undefined;
          const next = () => {
            const v = u32(b, p);
            p += 4;
            return v;
          };
          if (flags & 0x4) firstFlags = next();
          for (let i = 0; i < count; i++) {
            let dur = defDur;
            let size = defSize;
            let sflags = i === 0 && firstFlags !== undefined ? firstFlags : defFlags;
            let cto = 0;
            if (flags & 0x100) dur = next();
            if (flags & 0x200) size = next();
            if (flags & 0x400) sflags = next();
            if (flags & 0x800) {
              cto = version === 1 ? u32(b, p) | 0 : u32(b, p);
              p += 4;
            }
            const key = (sflags & 0x10000) === 0;
            out.push(
              new EncodedPacket(
                b.slice(data, data + size),
                key ? 'key' : 'delta',
                (dts + cto) / timescale,
                dur / timescale,
              ),
            );
            data += size;
            dts += dur;
          }
        }
      }
    }
  }
  return out;
}
