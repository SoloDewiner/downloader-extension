// Disguised segments (research/04 D7): sites prepend a fake image header (PNG/JPEG/GIF) to each
// MPEG-TS or fMP4 segment so CDNs and filters treat it as an image. Players strip it before
// MSE; so do we. Clear segments only — ciphertext is never scanned.

const BOXES = new Set(['ftyp', 'styp', 'moof', 'moov', 'sidx', 'emsg', 'free', 'prft', 'mdat']);
const SCAN = 64 * 1024;

const isTsAt = (b: Uint8Array, i: number) =>
  b[i] === 0x47 &&
  (i + 188 >= b.length || b[i + 188] === 0x47) &&
  (i + 376 >= b.length || b[i + 376] === 0x47);

const boxAt = (b: Uint8Array, i: number) =>
  i + 8 <= b.length &&
  BOXES.has(String.fromCharCode(b[i + 4] ?? 0, b[i + 5] ?? 0, b[i + 6] ?? 0, b[i + 7] ?? 0));

/** ADTS (0xFFF sync) or an ID3 tag: audio-only segments, used as they are. */
const isAudioStart = (b: Uint8Array) =>
  (b[0] === 0xff && ((b[1] ?? 0) & 0xf0) === 0xf0) ||
  (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33);

/** True when the bytes already start as TS, an ISO box or ADTS/ID3 (1 KiB is enough to tell). */
export const startsClean = (b: Uint8Array) =>
  b.length < 8 || isTsAt(b, 0) || boxAt(b, 0) || isAudioStart(b);

/** Returns the segment without any leading disguise; unchanged when it already starts clean. */
export function unwrapSegment(b: Uint8Array): Uint8Array {
  if (b.length < 8 || isTsAt(b, 0) || boxAt(b, 0) || isAudioStart(b)) return b;
  const end = Math.min(b.length - 8, SCAN);
  for (let i = 1; i < end; i++) {
    if (b[i] === 0x47 && b.length - i >= 376 && isTsAt(b, i)) return b.subarray(i);
    // A box whose size field fits the rest of the buffer.
    if (boxAt(b, i)) {
      const size =
        (((b[i] ?? 0) << 24) |
          ((b[i + 1] ?? 0) << 16) |
          ((b[i + 2] ?? 0) << 8) |
          (b[i + 3] ?? 0)) >>>
        0;
      if (size >= 8 && i + size <= b.length) return b.subarray(i);
    }
  }
  return b;
}
