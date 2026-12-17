// Plan 010: MSE recording assembly from simulated SourceBuffer appends (D15 fMP4 fragments).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { decodedHash, FIXTURES, mismatches, probe } from '../../fixtures/src/index.ts';
import { MEDIA_DIR } from '../../fixtures/src/media.ts';
import {
  type AppendRecord,
  isInitSegment,
  mergedRuns,
  type RecordedBuffer,
  recordedLanes,
  remux,
  runsOf,
} from '../src/segments/index.ts';

const out = mkdtempSync(join(tmpdir(), 'downloader-extension-mse-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));
const d15 = (name: string) => new Uint8Array(readFileSync(join(MEDIA_DIR, 'd15', name)));
const frags = Array.from({ length: 10 }, (_, i) => `frag-${String(i).padStart(3, '0')}.m4s`);

function buffer(parts: Uint8Array[]): RecordedBuffer {
  const appends: AppendRecord[] = [];
  let offset = 0;
  for (const p of parts) {
    appends.push({ offset, length: p.length });
    offset += p.length;
  }
  return {
    blob: new Blob(parts as BlobPart[]),
    appends,
    mime: 'video/mp4; codecs="avc1.64001f, mp4a.40.2"',
  };
}

async function assemble(b: RecordedBuffer, name: string) {
  const { lanes, inputs } = await recordedLanes([b]);
  try {
    const res = await remux(lanes);
    const file = join(out, `${name}.${res.ext}`);
    writeFileSync(file, new Uint8Array(res.data as ArrayBuffer));
    return file;
  } finally {
    for (const i of inputs) i.dispose();
  }
}

const expected = FIXTURES.find((f) => f.id === 'd15-fetch')?.media[0]?.expect;
if (!expected) throw new Error('catalog changed');

test('init detection', () => {
  expect(isInitSegment(d15('init.mp4').subarray(0, 16))).toBe(true);
  expect(isInitSegment(d15('frag-000.m4s').subarray(0, 16))).toBe(false);
  expect(isInitSegment(Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0))).toBe(true);
});

test('a straight recording becomes the source', async () => {
  const file = await assemble(buffer([d15('init.mp4'), ...frags.map(d15)]), 'straight');
  expect(mismatches(await probe(file), expected)).toEqual([]);
});

test('re-appends after a seek are dropped; output decodes like the straight one', async () => {
  const straight = await assemble(buffer([d15('init.mp4'), ...frags.map(d15)]), 'a');
  const seeky = buffer([
    d15('init.mp4'),
    ...frags.slice(0, 6).map(d15),
    // the user seeked back: fragments 3–5 arrive again, then playback continues
    ...frags.slice(3, 10).map(d15),
  ]);
  const file = await assemble(seeky, 'seeky');
  expect(mismatches(await probe(file), expected)).toEqual([]);
  expect((await decodedHash(file, 'v')).hash).toBe((await decodedHash(straight, 'v')).hash);
}, 60_000);

test('a repeated init (same rendition) merges into one continuous recording', async () => {
  const b = buffer([
    d15('init.mp4'),
    ...frags.slice(0, 2).map(d15),
    d15('init.mp4'),
    ...frags.slice(2).map(d15),
  ]);
  expect(await runsOf(b)).toHaveLength(2);
  expect(await mergedRuns(b)).toHaveLength(1);
  expect(mismatches(await probe(await assemble(b, 'same-init')), expected)).toEqual([]);
});

test('a real quality switch (different init) keeps the longest rendition and reports the rest', async () => {
  const d11 = (n: string) => new Uint8Array(readFileSync(join(MEDIA_DIR, 'd11/number', n)));
  const chunks360 = Array.from(
    { length: 10 },
    (_, i) => `chunk-stream2-${String(i + 1).padStart(5, '0')}.m4s`,
  );
  // 4 s of 720p (with audio) first, then the whole 360p video-only rendition.
  const b = buffer([
    d15('init.mp4'),
    ...frags.slice(0, 2).map(d15),
    d11('init-stream2.m4s'),
    ...chunks360.map(d11),
  ]);
  expect(await mergedRuns(b)).toHaveLength(2);
  const { lanes, inputs, dropped } = await recordedLanes([b]);
  try {
    expect(dropped).toBeGreaterThan(3);
    const res = await remux(lanes);
    const file = join(out, 'switch.mp4');
    writeFileSync(file, new Uint8Array(res.data as ArrayBuffer));
    const info = await probe(file);
    expect(info.streams.find((x) => x.type === 'video')?.height).toBe(360);
    expect(info.duration).toBeGreaterThan(19);
  } finally {
    for (const i of inputs) i.dispose();
  }
});
