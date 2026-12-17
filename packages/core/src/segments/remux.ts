// Packet-copy remux (no re-encoding): picks the wanted tracks out of one or more inputs,
// interleaves their packets by time from zero, and writes one file. MP4 when the codecs fit,
// else WebM/MKV; audio-only becomes M4A/MP3/Ogg/MKA as the codec allows.
import {
  AudioSample,
  AudioSampleSource,
  BufferTarget,
  canEncodeAudio,
  EncodedAudioPacketSource,
  type EncodedPacket,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  type Input,
  type InputAudioTrack,
  type InputVideoTrack,
  MkvOutputFormat,
  Mp3OutputFormat,
  Mp4OutputFormat,
  OggOutputFormat,
  Output,
  type OutputFormat,
  StreamTarget,
  type Target,
  WebMOutputFormat,
} from 'mediabunny';
import type { OutputChoice } from './plan.ts';

export interface RemuxInput {
  input: Input;
  take: ('video' | 'audio')[];
  /** ISO 639 code from the manifest; Mediabunny wants 639-2/T (3 letters). */
  lang?: string;
  name?: string;
}

/** Packets someone else parsed (Smooth fragments, MSE recordings) with their decoder setup. */
export interface PacketLane {
  type: 'video' | 'audio';
  /** Mediabunny codec name: 'avc', 'aac', … */
  codec: string;
  config: VideoDecoderConfig | AudioDecoderConfig;
  packets: AsyncIterable<EncodedPacket>;
  lang?: string;
  name?: string;
}

export interface RemuxResult {
  /** The file, when no target was given (in memory). */
  data?: ArrayBuffer;
  ext: string;
  mime: string;
  /** seconds */
  duration: number;
  /** The video's height as written (what a filename's [720p] should say). */
  height?: number;
  /** Why the file type differs from the one asked for (plan 042). */
  note?: string;
}

/** ISO 639-1 → 639-2/T for the languages manifests carry most; already-3-letter codes pass. */
const ISO2: Record<string, string> = {
  en: 'eng',
  fa: 'fas',
  ar: 'ara',
  de: 'deu',
  fr: 'fra',
  es: 'spa',
  it: 'ita',
  pt: 'por',
  ru: 'rus',
  tr: 'tur',
  zh: 'zho',
  ja: 'jpn',
  ko: 'kor',
  hi: 'hin',
  ur: 'urd',
  nl: 'nld',
  pl: 'pol',
  sv: 'swe',
  uk: 'ukr',
  he: 'heb',
  id: 'ind',
  vi: 'vie',
  th: 'tha',
  el: 'ell',
  cs: 'ces',
  ro: 'ron',
  hu: 'hun',
};
export function lang3(lang?: string): string | undefined {
  if (!lang) return undefined;
  const base = lang.toLowerCase().split(/[-_]/)[0] ?? '';
  if (/^[a-z]{3}$/.test(base)) return base;
  return ISO2[base];
}

/**
 * Where the file goes once its container is known. Streaming targets write the MP4 index at
 * the end (no fast start) so nothing has to be held back in memory.
 */
export type TargetFactory = (ext: string) => Promise<Target>;

/**
 * A target writing into a positional writable (a FileSystemWritableFileStream accepts the
 * `{ type: 'write', position, data }` chunks as they are), in 16 MiB batches.
 */
export function streamTarget(writable: WritableStream): Target {
  return new StreamTarget(writable, { chunked: true });
}

/**
 * Outputs longer than this (seconds) are written as fragmented MP4: a regular MP4 keeps every
 * sample's index entry in memory until the end (~500 MB of heap for 3 h), fragments don't.
 */
export const FRAGMENT_AFTER = 3600;

const CODEC_WORDS: Record<string, string> = {
  avc: 'H.264',
  hevc: 'HEVC',
  vp8: 'VP8',
  vp9: 'VP9',
  av1: 'AV1',
  aac: 'AAC',
  opus: 'Opus',
  mp3: 'MP3',
  vorbis: 'Vorbis',
  flac: 'FLAC',
  ac3: 'AC-3',
  eac3: 'E-AC-3',
};
const words = (codecs: string[]) =>
  [...new Set(codecs)].map((c) => CODEC_WORDS[c] ?? c.toUpperCase()).join(' + ');

interface Chosen {
  format: OutputFormat;
  ext: string;
  /** Audio-only: the sound is decoded and encoded again as this codec. */
  transcode?: 'mp3' | 'opus';
  note?: string;
}

function chooseFormat(
  codecs: string[],
  audioOnly: boolean,
  streaming: boolean,
  long: boolean,
  want: OutputChoice = {},
  /** Codecs this browser can convert the sound to (checked by the caller). */
  canMake: ('mp3' | 'opus')[] = [],
): Chosen {
  const fastStart = !streaming ? ('in-memory' as const) : long ? ('fragmented' as const) : false;
  const fits = (f: OutputFormat) =>
    codecs.every((c) => (f.getSupportedCodecs() as string[]).includes(c));
  if (audioOnly) {
    const m4a = new Mp4OutputFormat({ fastStart, minimumFragmentDuration: 10 });
    const m4aFits =
      codecs.every(
        (c) => c === 'aac' || c === 'ac3' || c === 'eac3' || c === 'flac' || c === 'opus',
      ) && fits(m4a);
    let note: string | undefined;
    if (want.audio === 'mp3') {
      if (codecs.every((c) => c === 'mp3')) return { format: new Mp3OutputFormat(), ext: 'mp3' };
      if (canMake.includes('mp3') && codecs.length === 1)
        return { format: new Mp3OutputFormat(), ext: 'mp3', transcode: 'mp3' };
      note = `MP3 could not be made from this ${words(codecs)} sound here — saved as it was sent`;
    } else if (want.audio === 'opus') {
      if (codecs.every((c) => c === 'opus')) return { format: new OggOutputFormat(), ext: 'opus' };
      if (canMake.includes('opus') && codecs.length === 1)
        return { format: new OggOutputFormat(), ext: 'opus', transcode: 'opus' };
      note = `Opus could not be made from this ${words(codecs)} sound here — saved as it was sent`;
    } else if (want.audio === 'm4a' && !(m4aFits && codecs.every((c) => c !== 'opus'))) {
      // Chrome has no AAC encoder: M4A is only for sound that is already AAC (or AC-3/FLAC).
      note = `${words(codecs)} sound can't become M4A without an AAC encoder, which Chrome lacks — saved as it was sent`;
    }
    const done = (c: Chosen): Chosen => (note ? { ...c, note } : c);
    if (codecs.every((c) => c === 'mp3'))
      return done({ format: new Mp3OutputFormat(), ext: 'mp3' });
    // Opus plays everywhere as .opus (Ogg); in an .m4a only some players read it.
    if (codecs.every((c) => c === 'opus'))
      return done({ format: new OggOutputFormat(), ext: 'opus' });
    if (m4aFits) return done({ format: m4a, ext: 'm4a' });
    const ogg = new OggOutputFormat();
    if (fits(ogg)) return done({ format: ogg, ext: 'ogg' });
    return done({ format: new MkvOutputFormat(), ext: 'mka' });
  }
  const mp4 = new Mp4OutputFormat({ fastStart, minimumFragmentDuration: 10 });
  const webm = new WebMOutputFormat();
  const mkv = new MkvOutputFormat();
  let note: string | undefined;
  if (want.container === 'mkv' && fits(mkv)) return { format: mkv, ext: 'mkv' };
  if (want.container === 'mp4') {
    if (fits(mp4)) return { format: mp4, ext: 'mp4' };
    note = `${words(codecs)} can't be stored in MP4`;
  }
  if (want.container === 'webm') {
    if (fits(webm)) return { format: webm, ext: 'webm' };
    note = `${words(codecs)} can't be stored in WebM without converting the picture`;
  }
  const auto = ((): Chosen => {
    // VP8/VP9/AV1 + Opus/Vorbis is what WebM is for; players handle it better than VP9-in-MP4.
    if (codecs.some((c) => c === 'vp8' || c === 'vp9' || c === 'vorbis') && fits(webm))
      return { format: webm, ext: 'webm' };
    if (fits(mp4)) return { format: mp4, ext: 'mp4' };
    return { format: mkv, ext: 'mkv' };
  })();
  return note ? { ...auto, note: `${note} — saved as ${auto.ext.toUpperCase()}` } : auto;
}

/**
 * Surround folded to stereo (plan 102), ITU-style: front left/right at full level, centre and
 * the rear pair at -3 dB, LFE dropped (order L R C LFE Ls Rs), scaled so a full mix can't clip.
 * Other layouts past two channels add their extra channels to both sides equally.
 */
export function downmix(planes: Float32Array[]): [Float32Array, Float32Array] {
  const n = planes[0]?.length ?? 0;
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  const [l, r, ...rest] = planes;
  const g = Math.SQRT1_2;
  const six = planes.length === 6;
  const scale = six ? 1 / (1 + 2 * g) : 1 / (1 + (rest.length * g) / 2);
  for (let i = 0; i < n; i++) {
    let a = l?.[i] ?? 0;
    let b = r?.[i] ?? 0;
    if (six) {
      const c = (planes[2]?.[i] ?? 0) * g;
      a += c + (planes[4]?.[i] ?? 0) * g;
      b += c + (planes[5]?.[i] ?? 0) * g;
    } else
      for (const p of rest) {
        const x = ((p[i] ?? 0) * g) / 2;
        a += x;
        b += x;
      }
    left[i] = a * scale;
    right[i] = b * scale;
  }
  return [left, right];
}

function toStereo(d: AudioData): AudioSample {
  const planes = Array.from({ length: d.numberOfChannels }, (_, i) => {
    const p = new Float32Array(d.numberOfFrames);
    d.copyTo(p, { planeIndex: i, format: 'f32-planar' });
    return p;
  });
  const [left, right] = downmix(planes);
  const data = new Float32Array(left.length * 2);
  data.set(left, 0);
  data.set(right, left.length);
  const sample = new AudioSample({
    data,
    format: 'f32-planar',
    numberOfChannels: 2,
    sampleRate: d.sampleRate,
    timestamp: d.timestamp / 1e6,
  });
  d.close();
  return sample;
}

/** Decodes a lane's packets (WebCodecs) and hands the sound to an encoding source. */
function transcoder(config: AudioDecoderConfig, source: AudioSampleSource) {
  const ready: AudioData[] = [];
  let failed: unknown;
  const decoder = new AudioDecoder({
    output: (d) => ready.push(d),
    error: (e) => {
      failed = e;
    },
  });
  decoder.configure(config);
  const drain = async () => {
    if (failed) throw failed;
    for (let d = ready.shift(); d; d = ready.shift()) {
      const sample = d.numberOfChannels > 2 ? toStereo(d) : new AudioSample(d);
      try {
        await source.add(sample);
      } finally {
        sample.close();
      }
    }
  };
  return {
    add: async (packet: EncodedPacket) => {
      decoder.decode(packet.toEncodedAudioChunk());
      // Don't let compressed packets pile up faster than they decode.
      while (decoder.decodeQueueSize > 16)
        await new Promise<void>((r) =>
          decoder.addEventListener('dequeue', () => r(), { once: true }),
        );
      await drain();
    },
    end: async () => {
      await decoder.flush();
      await drain();
      decoder.close();
    },
    abort: () => {
      for (const d of ready.splice(0)) d.close();
      if (decoder.state !== 'closed') decoder.close();
    },
  };
}

/** Which conversions of this sound the browser can do right now (MP3 loads its encoder). */
async function conversions(
  want: OutputChoice,
  config: VideoDecoderConfig | AudioDecoderConfig | null,
  codec: string,
): Promise<('mp3' | 'opus')[]> {
  const target = want.audio === 'mp3' || want.audio === 'opus' ? want.audio : undefined;
  if (!target || codec === target || !config || !('sampleRate' in config)) return [];
  if (typeof AudioDecoder === 'undefined') return [];
  try {
    if (!(await AudioDecoder.isConfigSupported(config)).supported) return [];
    if (target === 'mp3' && !(await canEncodeAudio('mp3'))) {
      // LAME, compiled to WebAssembly: loaded only when an MP3 is actually asked for.
      const { registerMp3Encoder } = await import('@mediabunny/mp3-encoder');
      registerMp3Encoder();
    }
    // Plan 102: surround (YouTube's 5.1 AAC) is folded to stereo — MP3 holds two channels.
    const ok = await canEncodeAudio(target, {
      numberOfChannels: Math.min(config.numberOfChannels, 2),
      sampleRate: config.sampleRate,
    });
    return ok ? [target] : [];
  } catch {
    return [];
  }
}

export async function remux(
  inputs: (RemuxInput | PacketLane)[],
  opts: {
    signal?: AbortSignal;
    onProgress?: (seconds: number) => void;
    target?: TargetFactory;
    /** Expected length (seconds): long streamed outputs become fragmented MP4. */
    duration?: number;
    /** The file type asked for (plan 042). */
    output?: OutputChoice;
  } = {},
): Promise<RemuxResult> {
  interface Lane {
    type: 'video' | 'audio';
    codec: string;
    config: VideoDecoderConfig | AudioDecoderConfig | null;
    iter: AsyncIterator<EncodedPacket>;
    rotation?: 0 | 90 | 180 | 270;
    lang?: string;
    name?: string;
  }
  const specs: Lane[] = [];
  const meta = (l: Lane, m: { lang?: string; name?: string }) => {
    if (m.lang) l.lang = m.lang;
    if (m.name) l.name = m.name;
    return l;
  };
  for (const item of inputs) {
    if (!('input' in item)) {
      specs.push(
        meta(
          {
            type: item.type,
            codec: item.codec,
            config: item.config,
            iter: item.packets[Symbol.asyncIterator](),
          },
          item,
        ),
      );
      continue;
    }
    const tracks: (InputVideoTrack | InputAudioTrack | null)[] = [];
    if (item.take.includes('video')) tracks.push(await item.input.getPrimaryVideoTrack());
    if (item.take.includes('audio')) tracks.push(await item.input.getPrimaryAudioTrack());
    for (const track of tracks) {
      if (!track) continue;
      const codec = await track.getCodec();
      if (!codec)
        throw new Error(
          `unsupported ${track.type} codec (${(await track.getCodecParameterString()) ?? '?'})`,
        );
      const lane: Lane = {
        type: track.isVideoTrack() ? 'video' : 'audio',
        codec,
        config: await track.getDecoderConfig(),
        iter: new EncodedPacketSink(track).packets(),
      };
      if (track.isVideoTrack()) lane.rotation = await track.getRotation();
      specs.push(meta(lane, item));
    }
  }
  if (!specs.length) throw new Error('no audio or video track found in the stream');
  // Video first in the file, as players and probes expect.
  specs.sort((a, b) => (a.type === b.type ? 0 : a.type === 'video' ? -1 : 1));

  const codecs = specs.map((l) => l.codec);
  const audioOnly = specs.every((l) => l.type === 'audio');
  const want = opts.output ?? {};
  const canMake =
    audioOnly && specs.length === 1 && specs[0]
      ? await conversions(want, specs[0].config, specs[0].codec)
      : [];
  const { format, ext, transcode, note } = chooseFormat(
    codecs,
    audioOnly,
    !!opts.target,
    (opts.duration ?? 0) > FRAGMENT_AFTER,
    want,
    canMake,
  );
  const memory = opts.target ? undefined : new BufferTarget();
  const target = memory ?? (await (opts.target as TargetFactory)(ext));
  const output = new Output({ format, target });

  const lanes = specs.map((l) => {
    const lang = lang3(l.lang);
    const metadata: { languageCode?: string; name?: string } = {};
    if (lang) metadata.languageCode = lang;
    if (l.name) metadata.name = l.name;
    if (l.type === 'video') {
      const source = new EncodedVideoPacketSource(l.codec as never);
      output.addVideoTrack(source, {
        ...metadata,
        ...(l.rotation ? { rotation: l.rotation } : {}),
      });
      return { ...l, source };
    }
    if (transcode) {
      const encoded = new AudioSampleSource({
        codec: transcode,
        bitrate: transcode === 'mp3' ? (want.mp3Bitrate ?? 192_000) : 128_000,
      });
      output.addAudioTrack(encoded, metadata);
      return { ...l, source: encoded, recode: transcoder(l.config as AudioDecoderConfig, encoded) };
    }
    const source = new EncodedAudioPacketSource(l.codec as never);
    output.addAudioTrack(source, metadata);
    return { ...l, source };
  });
  const recoders = lanes.flatMap((l) => ('recode' in l && l.recode ? [l.recode] : []));
  await output.start();

  try {
    const heads = await Promise.all(lanes.map(async (l) => (await l.iter.next()).value ?? null));
    const offset = Math.min(...heads.filter((h) => h !== null).map((h) => h.timestamp));
    const first = lanes.map(() => true);
    // Discontinuities (ads, splices) can overlap the previous stretch by a few ms; the muxer
    // needs each GOP to start after the last one. Audio: drop the overlapping packets
    // (duplicated sound). Video: shift that lane forward by the overlap.
    const state = lanes.map(() => ({ shift: 0, gopMax: -Infinity, prevMax: -Infinity }));
    let end = 0;
    let lastReport = 0;
    for (;;) {
      if (opts.signal?.aborted) throw opts.signal.reason ?? new Error('aborted');
      let i = -1;
      for (let k = 0; k < heads.length; k++) {
        const h = heads[k];
        if (h && (i < 0 || h.timestamp < (heads[i]?.timestamp ?? Infinity))) i = k;
      }
      if (i < 0) break;
      const lane = lanes[i];
      const packet = heads[i];
      if (!lane || !packet) break;
      const st = state[i] as (typeof state)[number];
      let ts = Math.max(0, packet.timestamp - offset) + st.shift;
      if (packet.type === 'key') {
        st.prevMax = Math.max(st.prevMax, st.gopMax);
        st.gopMax = -Infinity;
      }
      if (ts < st.prevMax) {
        if (lane.type === 'audio') {
          heads[i] = (await lane.iter.next()).value ?? null;
          continue;
        }
        st.shift += st.prevMax - ts;
        ts = st.prevMax;
      }
      st.gopMax = Math.max(st.gopMax, ts);
      const shifted = packet.clone({ timestamp: ts });
      const meta = first[i] && lane.config ? { decoderConfig: lane.config } : undefined;
      first[i] = false;
      if ('recode' in lane && lane.recode) await lane.recode.add(shifted);
      // biome-ignore lint/suspicious/noExplicitAny: the lane's source matches its config type
      else await (lane.source as any).add(shifted, meta);
      end = Math.max(end, shifted.timestamp + shifted.duration);
      if (end - lastReport >= 1) {
        lastReport = end;
        opts.onProgress?.(end);
      }
      heads[i] = (await lane.iter.next()).value ?? null;
    }
    for (const r of recoders) await r.end();
    await output.finalize();
    const result: RemuxResult = { ext, mime: await output.getMimeType(), duration: end };
    if (note) result.note = note;
    const video = specs.find((l) => l.type === 'video')?.config as VideoDecoderConfig | undefined;
    // The short side names it: a portrait 720×1280 file is [720p] (plan 028).
    if (video?.codedHeight)
      result.height = video.codedWidth
        ? Math.min(video.codedWidth, video.codedHeight)
        : video.codedHeight;
    if (memory) {
      if (!memory.buffer) throw new Error('muxer produced no output');
      result.data = memory.buffer;
    }
    return result;
  } catch (e) {
    for (const r of recoders) r.abort();
    await output.cancel().catch(() => {});
    throw e;
  }
}
