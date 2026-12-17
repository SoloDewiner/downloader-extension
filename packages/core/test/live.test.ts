// Plan 009: live HLS capture against the D9 generator (a 5-segment window advancing every 2 s).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { probe } from '../../fixtures/src/index.ts';
import { MEDIA_DIR } from '../../fixtures/src/media.ts';
import { dynamic } from '../../fixtures/src/playlists.ts';
import { downloadSegmented, type Piece, vodPlaylist } from '../src/segments/index.ts';

const out = mkdtempSync(join(tmpdir(), 'downloader-extension-live-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));
const BASE = 'http://fx.test/m/';
const since = Date.now();

async function load(p: Piece): Promise<Blob> {
  const u = new URL(p.url);
  const rel = u.pathname.replace(/^\/m\//, '');
  const d = dynamic(rel, u.searchParams, since, Date.now());
  return new Blob([d ? d.body : readFileSync(join(MEDIA_DIR, rel))]);
}

async function record(path: string, from: 'now' | 'start', stopAfter?: number) {
  const finish = new AbortController();
  if (stopAfter) setTimeout(() => finish.abort(), stopAfter);
  const res = await downloadSegmented({ format: 'hls' }, BASE + path, {
    load,
    concurrency: 2,
    signal: new AbortController().signal,
    live: { from, finish: finish.signal },
  });
  const file = join(out, `${path.replace(/\W/g, '_')}-${from}.${res.ext}`);
  writeFileSync(file, new Uint8Array(res.data as ArrayBuffer));
  return probe(file);
}

test('a live stream that ends (ENDLIST) is recorded whole from the window start', async () => {
  const info = await record('d9/live.m3u8?endAfter=6', 'start');
  expect(info.streams.map((s) => s.type).sort()).toEqual(['audio', 'video']);
  expect(info.duration).toBeGreaterThan(11);
  expect(info.duration).toBeLessThan(13);
}, 30_000);

test('recording from now and stopping keeps what arrived meanwhile', async () => {
  const info = await record('d9/live.m3u8', 'now', 5000);
  // The newest segment, then whatever appeared in 5 s (2 s each): 2–4 segments.
  expect(info.duration).toBeGreaterThan(3);
  expect(info.duration).toBeLessThan(9);
}, 30_000);

test('VOD playlist: discontinuity for declared breaks and for missed segments, explicit IVs', () => {
  const seg = (seq: number, extra = {}) => ({
    uri: `s${seq}.ts`,
    duration: 2,
    discontinuity: false,
    seq,
    ...extra,
  });
  const text = vodPlaylist(
    [
      seg(10, { key: { method: 'AES-128', uri: 'k' } }),
      seg(11),
      seg(13),
      seg(14, { discontinuity: true }),
    ],
    2,
  );
  expect(text.match(/#EXT-X-DISCONTINUITY/g)).toHaveLength(2);
  expect(text).toContain('IV=0x0000000000000000000000000000000a');
  expect(text).toContain('#EXT-X-ENDLIST');
});
