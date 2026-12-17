// Plan 023: the software AES against node:crypto, the TS rewriter, and SAMPLE-AES round trips
// over a real fixture segment (ffmpeg-made H.264 + AAC).
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { AES_IV_HEX, AES_KEY_HEX, decodedHash } from '../../fixtures/src/index.ts';
import { MEDIA_DIR } from '../../fixtures/src/media.ts';
import {
  Aes128,
  addEpb,
  decryptSampleAesTs,
  ENCRYPTED_AAC,
  ENCRYPTED_AVC,
  encryptSampleAesTs,
  hlsIv,
  removeEpb,
  rewriteTs,
} from '../src/segments/index.ts';

const KEY = Buffer.from(AES_KEY_HEX, 'hex');
const IV = Buffer.from(AES_IV_HEX, 'hex');
const segment = () => new Uint8Array(readFileSync(join(MEDIA_DIR, 'd3-ts/seg-003.ts')));

/** Elementary-stream payloads of a TS segment, per stream type, in order. */
function streams(ts: Uint8Array): Map<number, Uint8Array[]> {
  const out = new Map<number, Uint8Array[]>();
  rewriteTs(ts, {
    payload: (t, d) => {
      out.set(t, [...(out.get(t) ?? []), d.slice()]);
      return d;
    },
  });
  return out;
}

describe('AES-128-CBC', () => {
  test('matches node:crypto both ways on random data', () => {
    for (let n = 0; n < 20; n++) {
      const key = randomBytes(16);
      const iv = randomBytes(16);
      const plain = randomBytes(16 * (1 + n * 3));
      const c = createCipheriv('aes-128-cbc', key, iv).setAutoPadding(false);
      const expected = Buffer.concat([c.update(plain), c.final()]);
      const mine = new Uint8Array(plain);
      new Aes128(key).encryptCbc(mine, iv);
      expect(Buffer.from(mine).equals(expected)).toBe(true);
      const d = createDecipheriv('aes-128-cbc', key, iv).setAutoPadding(false);
      const back = new Uint8Array(expected);
      new Aes128(key).decryptCbc(back, iv);
      expect(Buffer.from(back).equals(Buffer.concat([d.update(expected), d.final()]))).toBe(true);
      expect(Buffer.from(back).equals(plain)).toBe(true);
    }
  });
});

describe('emulation prevention', () => {
  test('addEpb/removeEpb round-trip and never leave a start code', () => {
    const rbsp = Uint8Array.from([0x65, 0, 0, 0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 7, 0, 0]);
    const nal = addEpb(rbsp);
    for (let i = 0; i + 2 < nal.length; i++)
      expect(nal[i] === 0 && nal[i + 1] === 0 && (nal[i + 2] ?? 9) <= 2).toBe(false);
    expect(removeEpb(nal)).toEqual(rbsp);
  });
});

describe('TS rewriter', () => {
  test('an identity rewrite keeps every elementary stream byte for byte', () => {
    const ts = segment();
    const same = rewriteTs(ts, { payload: (_, d) => d });
    expect(streams(same)).toEqual(streams(ts));
  });
});

describe('SAMPLE-AES', () => {
  test('encrypting changes video slices and audio frames and marks the stream types', () => {
    const ts = segment();
    const enc = encryptSampleAesTs(ts, KEY, IV);
    const clear = streams(ts);
    const crypt = streams(enc);
    expect([...crypt.keys()].sort()).toEqual([ENCRYPTED_AAC, ENCRYPTED_AVC].sort());
    expect(crypt.get(ENCRYPTED_AVC)).not.toEqual(clear.get(0x1b));
    expect(crypt.get(ENCRYPTED_AAC)).not.toEqual(clear.get(0x0f));
    // Audio keeps its length (whole blocks only); headers and the clear leader survive.
    const a = clear.get(0x0f)?.[0] as Uint8Array;
    const b = crypt.get(ENCRYPTED_AAC)?.[0] as Uint8Array;
    expect(b.length).toBe(a.length);
    expect(b.subarray(0, 7 + 16)).toEqual(a.subarray(0, 7 + 16));
  });

  test('decrypting restores the clear segment exactly', () => {
    const ts = segment();
    const back = decryptSampleAesTs(encryptSampleAesTs(ts, KEY, IV), KEY, IV);
    expect(streams(back)).toEqual(streams(ts));
  });

  test('a wrong key does not restore it', () => {
    const ts = segment();
    const back = decryptSampleAesTs(encryptSampleAesTs(ts, KEY, IV), randomBytes(16), IV);
    expect(streams(back)).not.toEqual(streams(ts));
  });

  test('the fixture segment really is encrypted: as-is it does not decode to the clear picture', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'downloader-extension-saes-'));
    try {
      const clear = join(dir, 'clear.ts');
      const enc = join(dir, 'enc.ts');
      writeFileSync(clear, segment());
      writeFileSync(enc, readFileSync(join(MEDIA_DIR, 'd6/seg-003.ts')));
      const a = await decodedHash(clear, 'v');
      const b = await decodedHash(enc, 'v').catch((e: Error) => ({
        hash: 'none',
        errors: [String(e)],
      }));
      expect(b.hash).not.toBe(a.hash);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test('IV from the tag, else the media sequence number', () => {
    expect(Buffer.from(hlsIv(`0x${AES_IV_HEX}`, 5)).equals(IV)).toBe(true);
    expect([...hlsIv(undefined, 258)]).toEqual([...new Uint8Array(14), 1, 2]);
  });
});
