// HLS SAMPLE-AES with a clear (identity) key over MPEG-TS — Apple's "MPEG-2 Stream Encryption
// Format for HTTP Live Streaming", as hls.js implements it:
// - H.264 (stream type 0xdb): NAL units of type 1 and 5 longer than 48 bytes, emulation
//   prevention removed, keep 32 bytes clear, then 1 encrypted 16-byte block per 160 bytes while
//   more than 16 bytes remain; CBC chains across a NAL's encrypted blocks, IV reset per NAL.
// - AAC in ADTS (0xcf): per frame, after the ADTS header the first 16 bytes stay clear, then
//   every whole 16-byte block is encrypted (CBC, IV reset per frame).
// FairPlay keys never reach here (DRM, learnings/003). Decrypting restores types 0x1b/0x0f.
import { Aes128 } from './aes.ts';
import { rewriteTs } from './ts.ts';

export const ENCRYPTED_AVC = 0xdb;
export const ENCRYPTED_AAC = 0xcf;
const AVC = 0x1b;
const AAC = 0x0f;

/** Bytes without emulation-prevention 0x03s (00 00 03 → 00 00). */
export function removeEpb(nal: Uint8Array): Uint8Array {
  const out = new Uint8Array(nal.length);
  let n = 0;
  let zeros = 0;
  for (const b of nal) {
    if (zeros >= 2 && b === 3) {
      zeros = 0;
      continue;
    }
    out[n++] = b;
    zeros = b === 0 ? zeros + 1 : 0;
  }
  return out.subarray(0, n);
}

/** Inserts the 0x03s a NAL unit needs so no start code appears inside it. */
export function addEpb(rbsp: Uint8Array): Uint8Array {
  const out: number[] = [];
  let zeros = 0;
  for (const b of rbsp) {
    if (zeros >= 2 && b <= 3) {
      out.push(3);
      zeros = 0;
    }
    out.push(b);
    zeros = b === 0 ? zeros + 1 : 0;
  }
  if (zeros > 0) out.push(3);
  return Uint8Array.from(out);
}

/** Offsets of the 16-byte encrypted blocks inside an (EPB-free) NAL unit. */
function avcBlocks(length: number): number[] {
  const at: number[] = [];
  for (let o = 32; o < length - 16; o += 160) at.push(o);
  return at;
}

type Cipher = (data: Uint8Array) => void;

/** Applies `cipher` to the pattern-encrypted part of every eligible NAL unit of an Annex B stream. */
function avcPayload(es: Uint8Array, cipher: Cipher): Uint8Array {
  // Split at start codes (00 00 01, optionally preceded by 00), keeping them.
  const starts: { code: number; nal: number }[] = [];
  for (let i = 0; i + 2 < es.length; i++) {
    if (es[i] === 0 && es[i + 1] === 0 && es[i + 2] === 1) {
      const code = i > 0 && es[i - 1] === 0 ? i - 1 : i;
      starts.push({ code, nal: i + 3 });
      i += 2;
    }
  }
  if (!starts.length) return es;
  const parts: Uint8Array[] = [es.subarray(0, starts[0]?.code ?? 0)];
  starts.forEach((s, k) => {
    const end = starts[k + 1]?.code ?? es.length;
    parts.push(es.subarray(s.code, s.nal));
    const nal = es.subarray(s.nal, end);
    const type = (nal[0] ?? 0) & 0x1f;
    if ((type === 1 || type === 5) && nal.length > 48) {
      const rbsp = removeEpb(nal);
      const blocks = avcBlocks(rbsp.length);
      const run = new Uint8Array(blocks.length * 16);
      blocks.forEach((o, b) => {
        run.set(rbsp.subarray(o, o + 16), b * 16);
      });
      cipher(run);
      blocks.forEach((o, b) => {
        rbsp.set(run.subarray(b * 16, b * 16 + 16), o);
      });
      parts.push(addEpb(rbsp));
    } else parts.push(nal);
  });
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Applies `cipher` to each ADTS frame's encrypted span (length never changes). */
function aacPayload(es: Uint8Array, cipher: Cipher): Uint8Array {
  const out = es.slice();
  for (let i = 0; i + 7 <= out.length; ) {
    if (out[i] !== 0xff || ((out[i + 1] as number) & 0xf0) !== 0xf0) {
      i++;
      continue;
    }
    const header = (out[i + 1] as number) & 1 ? 7 : 9;
    const frame =
      (((out[i + 3] as number) & 3) << 11) |
      ((out[i + 4] as number) << 3) |
      ((out[i + 5] as number) >> 5);
    if (frame < header) break;
    const raw = frame - header;
    if (raw > 16) {
      const from = i + header + 16;
      const len = Math.floor((raw - 16) / 16) * 16;
      if (len) cipher(out.subarray(from, from + len));
    }
    i += frame;
  }
  return out;
}

/** 16-byte IV from the key tag's hex, or the media sequence number (big-endian). */
export function hlsIv(ivHex: string | undefined, sequence: number): Uint8Array {
  const iv = new Uint8Array(16);
  if (ivHex) {
    const hex = ivHex.replace(/^0x/i, '').padStart(32, '0');
    for (let i = 0; i < 16; i++) iv[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  } else new DataView(iv.buffer).setUint32(12, sequence >>> 0);
  return iv;
}

/** Decrypts one SAMPLE-AES TS segment into a clear one the demuxer reads. */
export function decryptSampleAesTs(
  segment: Uint8Array,
  key: Uint8Array,
  iv: Uint8Array,
): Uint8Array {
  const aes = new Aes128(key);
  const cipher: Cipher = (d) => aes.decryptCbc(d, iv);
  return rewriteTs(segment, {
    streamType: (t) => (t === ENCRYPTED_AVC ? AVC : t === ENCRYPTED_AAC ? AAC : t),
    payload: (t, d) =>
      t === ENCRYPTED_AVC ? avcPayload(d, cipher) : t === ENCRYPTED_AAC ? aacPayload(d, cipher) : d,
  });
}

/** The inverse, for fixtures: a clear H.264/AAC TS segment → SAMPLE-AES. */
export function encryptSampleAesTs(
  segment: Uint8Array,
  key: Uint8Array,
  iv: Uint8Array,
): Uint8Array {
  const aes = new Aes128(key);
  const cipher: Cipher = (d) => aes.encryptCbc(d, iv);
  return rewriteTs(segment, {
    streamType: (t) => (t === AVC ? ENCRYPTED_AVC : t === AAC ? ENCRYPTED_AAC : t),
    payload: (t, d) => (t === AVC ? avcPayload(d, cipher) : t === AAC ? aacPayload(d, cipher) : d),
  });
}
