// AES-128-CBC without padding, in software. SAMPLE-AES decrypts thousands of tiny runs per
// segment (one per NAL unit / audio frame, each restarting from the key IV); Web Crypto would
// need an async call and a fake padding block for each. Checked against node:crypto in tests.

const SBOX = new Uint8Array(256);
const INV_SBOX = new Uint8Array(256);
const rotl8 = (x: number, s: number) => ((x << s) | (x >>> (8 - s))) & 0xff;
const xtime = (b: number) => ((b << 1) ^ (b & 0x80 ? 0x1b : 0)) & 0xff;

function mul(a: number, b: number): number {
  let r = 0;
  for (let x = a, y = b; y; y >>>= 1, x = xtime(x)) if (y & 1) r ^= x;
  return r;
}

{
  let p = 1;
  let q = 1;
  do {
    p = (p ^ (p << 1) ^ (p & 0x80 ? 0x1b : 0)) & 0xff;
    q = (q ^ (q << 1)) & 0xff;
    q = (q ^ (q << 2)) & 0xff;
    q = (q ^ (q << 4)) & 0xff;
    if (q & 0x80) q ^= 0x09;
    const x = q ^ rotl8(q, 1) ^ rotl8(q, 2) ^ rotl8(q, 3) ^ rotl8(q, 4);
    SBOX[p] = (x ^ 0x63) & 0xff;
  } while (p !== 1);
  SBOX[0] = 0x63;
  for (let i = 0; i < 256; i++) INV_SBOX[SBOX[i] as number] = i;
}

const table = (k: number) => Uint8Array.from({ length: 256 }, (_, i) => mul(i, k));
const M2 = table(2);
const M3 = table(3);
const M9 = table(9);
const M11 = table(11);
const M13 = table(13);
const M14 = table(14);

/** 11 round keys × 16 bytes. */
function expandKey(key: Uint8Array): Uint8Array {
  if (key.length !== 16) throw new Error(`AES-128 key must be 16 bytes, got ${key.length}`);
  const w = new Uint8Array(176);
  w.set(key);
  let rcon = 1;
  for (let i = 16; i < 176; i += 4) {
    let t0 = w[i - 4] as number;
    let t1 = w[i - 3] as number;
    let t2 = w[i - 2] as number;
    let t3 = w[i - 1] as number;
    if (i % 16 === 0) {
      const r = t0;
      t0 = (SBOX[t1] as number) ^ rcon;
      t1 = SBOX[t2] as number;
      t2 = SBOX[t3] as number;
      t3 = SBOX[r] as number;
      rcon = xtime(rcon);
    }
    w[i] = (w[i - 16] as number) ^ t0;
    w[i + 1] = (w[i - 15] as number) ^ t1;
    w[i + 2] = (w[i - 14] as number) ^ t2;
    w[i + 3] = (w[i - 13] as number) ^ t3;
  }
  return w;
}

const s = new Uint8Array(16);
const t = new Uint8Array(16);

function addRoundKey(w: Uint8Array, round: number): void {
  const o = round * 16;
  for (let i = 0; i < 16; i++) s[i] = (s[i] as number) ^ (w[o + i] as number);
}

function encryptBlock(w: Uint8Array): void {
  addRoundKey(w, 0);
  for (let round = 1; round <= 10; round++) {
    // SubBytes + ShiftRows
    for (let c = 0; c < 4; c++)
      for (let r = 0; r < 4; r++) t[r + 4 * c] = SBOX[s[r + 4 * ((c + r) % 4)] as number] as number;
    if (round < 10) {
      for (let c = 0; c < 4; c++) {
        const a0 = t[4 * c] as number;
        const a1 = t[4 * c + 1] as number;
        const a2 = t[4 * c + 2] as number;
        const a3 = t[4 * c + 3] as number;
        s[4 * c] = (M2[a0] as number) ^ (M3[a1] as number) ^ a2 ^ a3;
        s[4 * c + 1] = a0 ^ (M2[a1] as number) ^ (M3[a2] as number) ^ a3;
        s[4 * c + 2] = a0 ^ a1 ^ (M2[a2] as number) ^ (M3[a3] as number);
        s[4 * c + 3] = (M3[a0] as number) ^ a1 ^ a2 ^ (M2[a3] as number);
      }
    } else s.set(t);
    addRoundKey(w, round);
  }
}

function decryptBlock(w: Uint8Array): void {
  addRoundKey(w, 10);
  for (let round = 9; round >= 0; round--) {
    // InvShiftRows + InvSubBytes
    for (let c = 0; c < 4; c++)
      for (let r = 0; r < 4; r++)
        t[r + 4 * c] = INV_SBOX[s[r + 4 * ((c - r + 4) % 4)] as number] as number;
    s.set(t);
    addRoundKey(w, round);
    if (round > 0) {
      for (let c = 0; c < 4; c++) {
        const a0 = s[4 * c] as number;
        const a1 = s[4 * c + 1] as number;
        const a2 = s[4 * c + 2] as number;
        const a3 = s[4 * c + 3] as number;
        s[4 * c] =
          (M14[a0] as number) ^ (M11[a1] as number) ^ (M13[a2] as number) ^ (M9[a3] as number);
        s[4 * c + 1] =
          (M9[a0] as number) ^ (M14[a1] as number) ^ (M11[a2] as number) ^ (M13[a3] as number);
        s[4 * c + 2] =
          (M13[a0] as number) ^ (M9[a1] as number) ^ (M14[a2] as number) ^ (M11[a3] as number);
        s[4 * c + 3] =
          (M11[a0] as number) ^ (M13[a1] as number) ^ (M9[a2] as number) ^ (M14[a3] as number);
      }
    }
  }
}

/** An expanded key, reusable across many CBC runs. */
export class Aes128 {
  private readonly w: Uint8Array;
  constructor(key: Uint8Array) {
    this.w = expandKey(key);
  }

  /** CBC-decrypts whole 16-byte blocks of `data` in place, chaining from `iv`. */
  decryptCbc(data: Uint8Array, iv: Uint8Array): void {
    if (data.length % 16) throw new Error('AES-CBC: data is not whole blocks');
    const prev = new Uint8Array(iv);
    const cur = new Uint8Array(16);
    for (let o = 0; o < data.length; o += 16) {
      cur.set(data.subarray(o, o + 16));
      s.set(cur);
      decryptBlock(this.w);
      for (let i = 0; i < 16; i++) data[o + i] = (s[i] as number) ^ (prev[i] as number);
      prev.set(cur);
    }
  }

  /** CBC-encrypts whole 16-byte blocks of `data` in place (the fixtures' side). */
  encryptCbc(data: Uint8Array, iv: Uint8Array): void {
    if (data.length % 16) throw new Error('AES-CBC: data is not whole blocks');
    const prev = new Uint8Array(iv);
    for (let o = 0; o < data.length; o += 16) {
      for (let i = 0; i < 16; i++) s[i] = (data[o + i] as number) ^ (prev[i] as number);
      encryptBlock(this.w);
      data.set(s, o);
      prev.set(s);
    }
  }
}
