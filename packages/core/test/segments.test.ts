// Plan 008: segmented downloads end to end in Node — the fixture media read from disk through a
// fake loader, remuxed, then probed (learnings/004). The browser path is e2e/segments.spec.ts.
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StreamTarget } from 'mediabunny';
import { afterAll, describe, expect, test } from 'vitest';
import { decodedHash, FIXTURES, mismatches, PNG_PREFIX, probe } from '../../fixtures/src/index.ts';
import { MEDIA_DIR } from '../../fixtures/src/media.ts';
import { dynamic } from '../../fixtures/src/playlists.ts';
import {
  downloadSegmented,
  mergeVtt,
  type Piece,
  parseSmoothManifest,
  type StreamSelection,
  unwrapSegment,
} from '../src/segments/index.ts';

const BASE = 'http://fx.test/m/';
const out = mkdtempSync(join(tmpdir(), 'downloader-extension-seg-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));

const requests: string[] = [];
async function load(p: Piece): Promise<Blob> {
  requests.push(p.url);
  const rel = new URL(p.url).pathname.replace(/^\/m\//, '');
  const d = dynamic(rel, new URLSearchParams(), Date.now());
  const bytes = d
    ? new TextEncoder().encode(d.body)
    : new Uint8Array(readFileSync(join(MEDIA_DIR, rel)));
  return new Blob([
    (p.range ? bytes.subarray(p.range.offset, p.range.offset + p.range.length) : bytes) as BlobPart,
  ]);
}

async function run(path: string, sel: StreamSelection, name: string) {
  const res = await downloadSegmented(sel, BASE + path, {
    load,
    concurrency: 4,
    signal: new AbortController().signal,
  });
  const file = join(out, `${name}.${res.ext}`);
  writeFileSync(file, new Uint8Array(res.data as ArrayBuffer));
  return { res, file, info: await probe(file) };
}

const expectOf = (id: string) => {
  const e = FIXTURES.find((f) => f.id === id)?.media[0]?.expect;
  if (!e) throw new Error(id);
  return e;
};

describe('HLS', () => {
  for (const id of ['d3-ts', 'd3-fmp4', 'd5', 'd6-sample-aes', 'd7', 'd8', 'd10']) {
    test(`${id} remuxes to a file that probes as its source`, async () => {
      const path = FIXTURES.find((f) => f.id === id)?.media[0]?.path as string;
      const { res, info } = await run(path, { format: 'hls' }, id);
      expect(res.ext).toBe('mp4');
      expect(mismatches(info, expectOf(id))).toEqual([]);
    });
  }

  test('d4: chosen rendition + chosen audio language + subtitle sidecar', async () => {
    const sel: StreamSelection = {
      format: 'hls',
      video: `${BASE}d4/720p/index.m3u8`,
      audio: { uri: `${BASE}d4/audio-fa/index.m3u8`, lang: 'fa', name: 'Persian' },
      subtitles: [{ url: `${BASE}d4/subs-en/index.m3u8`, lang: 'en' }],
    };
    const { res, info } = await run('d4/master.m3u8', sel, 'd4');
    expect(
      mismatches(info, {
        kind: 'file',
        duration: 20,
        streams: [
          { type: 'video', codec: 'h264', width: 1280, height: 720 },
          { type: 'audio', codec: 'aac', lang: 'fas' },
        ],
      }),
    ).toEqual([]);
    expect(res.subtitles).toHaveLength(1);
    expect(res.subtitles[0]?.ext).toBe('vtt');
    expect(res.subtitles[0]?.text).toMatch(/^WEBVTT/);
    expect(res.subtitles[0]?.text).toContain('-->');
    // Only the chosen rendition's segments were fetched.
    expect(requests.some((u) => u.includes('d4/1080p/seg'))).toBe(false);
  });

  test('audio-only HLS becomes an .m4a', async () => {
    const { res, info } = await run('d4/audio-en/index.m3u8', { format: 'hls' }, 'audio');
    expect(res.ext).toBe('m4a');
    expect(info.streams.map((s) => s.type)).toEqual(['audio']);
  });
});

test('d6 SAMPLE-AES decrypts to exactly the clear stream (decoded hashes match D3)', async () => {
  const clear = await run('d3-ts/index.m3u8', { format: 'hls' }, 'clear');
  const dec = await run('d6/sample-aes.m3u8', { format: 'hls' }, 'sample-aes');
  for (const s of ['v', 'a'] as const) {
    const a = await decodedHash(clear.file, s);
    const b = await decodedHash(dec.file, s);
    expect(b.errors).toEqual([]);
    expect(b.hash).toBe(a.hash);
  }
}, 120_000);

test('streams to a file target (positional writes, index at the end) and probes the same', async () => {
  const file = join(out, 'streamed.mp4');
  const fd = openSync(file, 'w');
  let peak = 0;
  const res = await downloadSegmented({ format: 'hls' }, `${BASE}d3-ts/index.m3u8`, {
    load,
    concurrency: 4,
    signal: new AbortController().signal,
    target: async () =>
      new StreamTarget(
        new WritableStream({
          write(chunk) {
            peak = Math.max(peak, chunk.data.byteLength);
            writeSync(fd, chunk.data, 0, chunk.data.byteLength, chunk.position);
          },
          close() {
            closeSync(fd);
          },
        }),
        { chunked: true, chunkSize: 1 << 20 },
      ),
  });
  expect(res.data).toBeUndefined();
  expect(peak).toBeLessThanOrEqual(1 << 20);
  expect(mismatches(await probe(file), expectOf('d3-ts'))).toEqual([]);
});

describe('Smooth', () => {
  test('d13: best video + audio remux from bare fragments', async () => {
    const { res, info } = await run('d13/stream.ism/Manifest', { format: 'smooth' }, 'd13');
    expect(res.ext).toBe('mp4');
    expect(mismatches(info, expectOf('d13'))).toEqual([]);
  });

  test('d13: a chosen quality level decodes to the same frames as its source', async () => {
    const manifest = readFileSync(join(MEDIA_DIR, 'd13/stream.ism/Manifest'), 'utf8');
    const level = parseSmoothManifest(manifest)
      .find((x) => x.type === 'video')
      ?.levels.find((l) => l.height === 360);
    const { info, file } = await run(
      'd13/stream.ism/Manifest',
      { format: 'smooth', video: String(level?.bitrate) },
      'd13-360',
    );
    expect(info.streams.find((s) => s.type === 'video')?.height).toBe(360);
    const got = await decodedHash(file, 'v');
    expect(got.errors).toEqual([]);
    expect(got.hash).toBe((await decodedHash(join(MEDIA_DIR, 'src/v360p.mp4'), 'v')).hash);
  }, 60_000);
});

describe('DASH', () => {
  for (const v of ['number', 'time', 'list', 'ranges', 'base', 'multiperiod']) {
    test(`d11-${v}: best video + English audio`, async () => {
      const sel: StreamSelection = { format: 'dash', audio: { uri: '3', lang: 'en' } };
      const { info } = await run(`d11/${v}/manifest.mpd`, sel, `d11-${v}`);
      expect(mismatches(info, expectOf(`d11-${v}`))).toEqual([]);
    });
  }

  test('d11: a chosen Representation', async () => {
    const sel: StreamSelection = { format: 'dash', video: '2', audio: { uri: '4', lang: 'fa' } };
    const { info } = await run('d11/number/manifest.mpd', sel, 'd11-360');
    expect(info.streams.find((s) => s.type === 'video')?.height).toBe(360);
    expect(info.streams.find((s) => s.type === 'audio')?.lang).toBe('fas');
  });
});

describe('helpers', () => {
  test('unwrapSegment strips an image header before TS and leaves clean data alone', () => {
    const ts = new Uint8Array(188 * 4).fill(0);
    for (let i = 0; i < 4; i++) ts[i * 188] = 0x47;
    const wrapped = new Uint8Array([...PNG_PREFIX, ...ts]);
    expect(unwrapSegment(wrapped)).toEqual(ts);
    expect(unwrapSegment(ts)).toBe(ts);
  });

  test('mergeVtt keeps one header and every cue', () => {
    const a =
      'WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000\n\n00:00.000 --> 00:01.000\nhi';
    const b = 'WEBVTT\n\n00:01.000 --> 00:02.000\nthere';
    const m = mergeVtt([a, b]);
    expect(m.match(/WEBVTT/g)).toHaveLength(1);
    expect(m).not.toContain('X-TIMESTAMP-MAP');
    expect(m).toContain('hi');
    expect(m).toContain('there');
  });
});
