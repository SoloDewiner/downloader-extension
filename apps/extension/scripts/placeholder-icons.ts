// Placeholder toolbar icon until branding: violet rounded tile with a white "V", plus a grey
// variant shown while a tab has no detected media. Writes public/icon/{,idle-}{16,32,48,128}.png.
// Pure Node, no image library.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const ACTIVE = [109, 40, 217];
const IDLE = [161, 161, 170];
const FG = [255, 255, 255];

function crc32(buf: Uint8Array): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

// Coverage of the shapes at unit coordinates (0..1).
function sample(x: number, y: number): { tile: boolean; mark: boolean } {
  const r = 0.22;
  const cx = Math.min(Math.max(x, r), 1 - r);
  const cy = Math.min(Math.max(y, r), 1 - r);
  const tile = Math.hypot(x - cx, y - cy) <= r;
  const w = 0.075;
  const mark =
    segDist(x, y, 0.28, 0.27, 0.5, 0.75) <= w || segDist(x, y, 0.72, 0.27, 0.5, 0.75) <= w;
  return { tile, mark };
}

function png(size: number, BG: number[]): Buffer {
  const ss = 4;
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      let tile = 0;
      let mark = 0;
      for (let sy = 0; sy < ss; sy++)
        for (let sx = 0; sx < ss; sx++) {
          const s = sample((x + (sx + 0.5) / ss) / size, (y + (sy + 0.5) / ss) / size);
          if (s.tile) tile++;
          if (s.tile && s.mark) mark++;
        }
      const a = tile / (ss * ss);
      const m = tile ? mark / tile : 0;
      const o = y * (size * 4 + 1) + 1 + x * 4;
      for (let i = 0; i < 3; i++)
        raw[o + i] = Math.round((BG[i] as number) * (1 - m) + (FG[i] as number) * m);
      raw[o + 3] = Math.round(a * 255);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', new Uint8Array()),
  ]);
}

const dir = join(import.meta.dirname, '../public/icon');
for (const size of [16, 32, 48, 128]) {
  writeFileSync(join(dir, `${size}.png`), png(size, ACTIVE));
  writeFileSync(join(dir, `idle-${size}.png`), png(size, IDLE));
}
console.log('icons: wrote {,idle-}16/32/48/128');
