// ffprobe a file or URL and compare it to a catalog expectation (learnings/004).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Expect, StreamExpect } from './catalog.ts';

const run = promisify(execFile);

export interface Probe {
  /** ffprobe's format name, e.g. "mov,mp4,m4a,3gp,3g2,mj2", "matroska,webm", "mp3", "ogg". */
  format?: string;
  duration: number;
  streams: StreamExpect[];
}

export interface ProbeOptions {
  headers?: Record<string, string>;
  /** Force a demuxer (e.g. 'hls' for a playlist at an extensionless text/plain URL). */
  format?: string;
}

export async function probe(input: string, opts: ProbeOptions = {}): Promise<Probe> {
  const headers = opts.headers ?? {};
  const hls = opts.format === 'hls' || /\.m3u8(\?|$)/.test(input);
  const head = Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}\r\n`)
    .join('');
  const { stdout } = await run(
    'ffprobe',
    [
      '-v',
      'error',
      ...(head ? ['-headers', head] : []),
      // D7 hides segments behind .png names; the HLS demuxer refuses them unless told not to.
      ...(opts.format ? ['-f', opts.format] : []),
      ...(hls
        ? [
            '-allowed_extensions',
            'ALL',
            '-allowed_segment_extensions',
            'ALL',
            '-extension_picky',
            '0',
          ]
        : []),
      // Fixture manifests reference sibling hosts/keys; allow what HLS/DASH need, nothing else.
      '-protocol_whitelist',
      'file,http,https,tcp,tls,crypto,data',
      '-show_entries',
      'format=duration,format_name:stream=codec_type,codec_name,width,height:stream_tags=language',
      '-of',
      'json',
      input,
    ],
    { maxBuffer: 1 << 22 },
  );
  const out = JSON.parse(stdout) as {
    format: { duration?: string; format_name?: string };
    streams: {
      codec_type: string;
      codec_name: string;
      width?: number;
      height?: number;
      tags?: { language?: string };
    }[];
  };
  return {
    ...(out.format.format_name ? { format: out.format.format_name } : {}),
    duration: Number(out.format.duration ?? 0),
    streams: out.streams
      .filter((s) => ['video', 'audio', 'subtitle'].includes(s.codec_type))
      .map((s) => {
        const st: StreamExpect = {
          type: s.codec_type as StreamExpect['type'],
          codec: s.codec_name,
        };
        if (s.width) st.width = s.width;
        if (s.height) st.height = s.height;
        if (s.tags?.language && s.tags.language !== 'und') st.lang = s.tags.language;
        return st;
      }),
  };
}

/** Human-readable mismatches between a probe and an expectation; empty = match. */
export function mismatches(p: Probe, e: Expect, tolerance = 0.5): string[] {
  if (e.kind === 'drm') return ['a DRM item has no downloadable output'];
  const out: string[] = [];
  if (e.kind === 'file' && Math.abs(p.duration - e.duration) > tolerance)
    out.push(`duration ${p.duration.toFixed(2)} s, expected ${e.duration} ± ${tolerance}`);
  if (e.kind === 'recording' && p.duration < e.minDuration)
    out.push(`duration ${p.duration.toFixed(2)} s, expected ≥ ${e.minDuration}`);
  const want = e.streams.map((s) => JSON.stringify(s)).sort();
  const got = p.streams
    .map((s) => {
      const keys = Object.keys(e.streams.find((w) => w.type === s.type) ?? { type: 1 });
      return JSON.stringify(
        Object.fromEntries(Object.entries(s).filter(([k]) => keys.includes(k))),
      );
    })
    .sort();
  if (JSON.stringify(want) !== JSON.stringify(got))
    out.push(`streams ${got.join(' ')}, expected ${want.join(' ')}`);
  return out;
}

/**
 * Decodes one stream of a file and hashes the decoded frames/samples, plus any decoder errors.
 * Two files carrying the same encoded stream (a remux, a decrypted copy) hash the same; a wrong
 * key or a broken remux doesn't — the check a duration/stream probe can't make.
 */
export async function decodedHash(
  file: string,
  stream: 'v' | 'a',
): Promise<{ hash: string; errors: string[] }> {
  const { stdout, stderr } = await run(
    'ffmpeg',
    ['-v', 'error', '-i', file, '-map', `0:${stream}:0`, '-f', 'hash', '-hash', 'md5', '-'],
    { maxBuffer: 1 << 24 },
  );
  return {
    hash: stdout.trim(),
    errors: stderr.split('\n').filter((l) => l.trim()),
  };
}
