// A small MPEG-TS rewriter: walks a segment's packets, hands each elementary stream's PES
// payload to a transform (which may change its length), and re-packetizes it. PAT and other
// tables pass through; the PMT's stream types can be remapped (CRC recomputed). Used by the
// SAMPLE-AES decryptor (plan 023) and by the fixtures to build encrypted segments.

const PACKET = 188;

let CRC_TABLE: Uint32Array | undefined;
/** MPEG-2 CRC-32 (poly 0x04C11DB7, no reflection, init 0xFFFFFFFF). */
export function crc32mpeg(data: Uint8Array): number {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i << 24;
      for (let k = 0; k < 8; k++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1;
      CRC_TABLE[i] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const b of data) crc = ((crc << 8) ^ (CRC_TABLE[((crc >>> 24) ^ b) & 0xff] as number)) >>> 0;
  return crc >>> 0;
}

export interface TsRewrite {
  /** New stream type for an elementary stream (PMT); return the same to keep it. */
  streamType?: (type: number) => number;
  /** New PES payload (the elementary stream bytes after the PES header). */
  payload: (streamType: number, data: Uint8Array) => Uint8Array;
}

interface Pes {
  pid: number;
  chunks: Uint8Array[];
  /** Adaptation field (without its length byte) of the PES's first packet: flags + PCR. */
  pcrField?: Uint8Array;
}

function payloadStart(p: Uint8Array): number {
  const afc = ((p[3] as number) >> 4) & 3;
  return afc & 2 ? 5 + (p[4] as number) : 4;
}
const hasPayload = (p: Uint8Array) => (((p[3] as number) >> 4) & 1) === 1;

/** Rewrites a whole segment; returns it unchanged when it isn't MPEG-TS. */
export function rewriteTs(data: Uint8Array, rw: TsRewrite): Uint8Array {
  if (data[0] !== 0x47) return data;
  const out: Uint8Array[] = [];
  const cc = new Map<number, number>();
  let pmtPid = -1;
  const types = new Map<number, number>();
  const open = new Map<number, Pes>();

  const emit = (
    pid: number,
    pusi: boolean,
    af: Uint8Array | undefined,
    payload: Uint8Array,
  ): number => {
    // How much payload fits after the header and adaptation field.
    const afLen = af ? 1 + af.length : 0;
    const room = PACKET - 4 - afLen;
    const take = Math.min(room, payload.length);
    let field = af;
    if (take < room) {
      // Stuff the rest: grow (or create) the adaptation field.
      const stuff = room - take;
      if (field) field = Uint8Array.of(...field, ...new Uint8Array(stuff).fill(0xff));
      else
        field =
          stuff === 1
            ? new Uint8Array(0)
            : Uint8Array.of(0x00, ...new Uint8Array(stuff - 2).fill(0xff));
    }
    const p = new Uint8Array(PACKET);
    const counter = ((cc.get(pid) ?? -1) + 1) & 0xf;
    cc.set(pid, counter);
    p[0] = 0x47;
    p[1] = (pusi ? 0x40 : 0) | ((pid >> 8) & 0x1f);
    p[2] = pid & 0xff;
    p[3] = (field ? 0x30 : 0x10) | counter;
    let o = 4;
    if (field) {
      p[4] = field.length;
      p.set(field, 5);
      o = 5 + field.length;
    }
    p.set(payload.subarray(0, take), o);
    out.push(p);
    return take;
  };

  const flush = (pes: Pes) => {
    const total = pes.chunks.reduce((n, c) => n + c.length, 0);
    const buf = new Uint8Array(total);
    let o = 0;
    for (const c of pes.chunks) {
      buf.set(c, o);
      o += c.length;
    }
    let bytes = buf;
    if (buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && buf.length >= 9) {
      const sid = buf[3] as number;
      // Stream ids with the optional PES header (everything but padding/private 2/ECM/EMM…).
      const optional =
        sid !== 0xbc &&
        sid !== 0xbe &&
        sid !== 0xbf &&
        sid !== 0xf0 &&
        sid !== 0xf1 &&
        sid !== 0xff &&
        sid !== 0xf2 &&
        sid !== 0xf8;
      const headerEnd = optional ? 9 + (buf[8] as number) : 6;
      const declared = ((buf[4] as number) << 8) | (buf[5] as number);
      // A declared length ends the payload (anything after it is padding we drop).
      const end = declared ? Math.min(buf.length, 6 + declared) : buf.length;
      const next = rw.payload(types.get(pes.pid) ?? 0, buf.subarray(headerEnd, end));
      bytes = new Uint8Array(headerEnd + next.length);
      bytes.set(buf.subarray(0, headerEnd));
      bytes.set(next, headerEnd);
      const len = bytes.length - 6;
      const field = declared && len <= 0xffff ? len : 0;
      bytes[4] = field >> 8;
      bytes[5] = field & 0xff;
    }
    let at = 0;
    let first = true;
    while (at < bytes.length || first) {
      at += emit(pes.pid, first, first ? pes.pcrField : undefined, bytes.subarray(at));
      first = false;
    }
  };

  for (let i = 0; i + PACKET <= data.length; i += PACKET) {
    const p = data.subarray(i, i + PACKET);
    if (p[0] !== 0x47) throw new Error(`MPEG-TS: lost sync at byte ${i}`);
    const pid = (((p[1] as number) & 0x1f) << 8) | (p[2] as number);
    const pusi = ((p[1] as number) & 0x40) !== 0;
    const start = payloadStart(p);

    if (pid === 0 && pusi && hasPayload(p)) {
      const sec = start + 1 + (p[start] as number);
      const len = (((p[sec + 1] as number) & 0x0f) << 8) | (p[sec + 2] as number);
      for (let o = sec + 8; o + 4 <= sec + 3 + len - 4; o += 4) {
        const program = ((p[o] as number) << 8) | (p[o + 1] as number);
        if (program !== 0) {
          pmtPid = (((p[o + 2] as number) & 0x1f) << 8) | (p[o + 3] as number);
          break;
        }
      }
      out.push(p.slice());
      continue;
    }
    if (pid === pmtPid && pusi && hasPayload(p)) {
      const copy = p.slice();
      const sec = start + 1 + (copy[start] as number);
      const len = (((copy[sec + 1] as number) & 0x0f) << 8) | (copy[sec + 2] as number);
      const end = sec + 3 + len - 4;
      if (end + 4 <= PACKET) {
        const infoLen = (((copy[sec + 10] as number) & 0x0f) << 8) | (copy[sec + 11] as number);
        for (let o = sec + 12 + infoLen; o + 5 <= end; ) {
          const esPid = (((copy[o + 1] as number) & 0x1f) << 8) | (copy[o + 2] as number);
          const type = copy[o] as number;
          const next = rw.streamType ? rw.streamType(type) : type;
          copy[o] = next;
          // Transforms see the original type (0xdb/0xcf say "sample-encrypted").
          types.set(esPid, type);
          const esInfo = (((copy[o + 3] as number) & 0x0f) << 8) | (copy[o + 4] as number);
          o += 5 + esInfo;
        }
        const crc = crc32mpeg(copy.subarray(sec, end));
        copy[end] = crc >>> 24;
        copy[end + 1] = (crc >>> 16) & 0xff;
        copy[end + 2] = (crc >>> 8) & 0xff;
        copy[end + 3] = crc & 0xff;
      }
      out.push(copy);
      continue;
    }
    if (!types.has(pid)) {
      out.push(p.slice());
      continue;
    }
    if (pusi) {
      const prev = open.get(pid);
      if (prev) flush(prev);
      const pes: Pes = { pid, chunks: [] };
      const afc = ((p[3] as number) >> 4) & 3;
      // Keep the first packet's random-access/discontinuity flags and PCR (OPCR, splicing
      // and private data are dropped).
      if (afc & 2 && (p[4] as number) > 0) {
        const flags = (p[5] as number) & 0xf0;
        if (flags)
          pes.pcrField =
            flags & 0x10 ? Uint8Array.of(flags, ...p.subarray(6, 12)) : Uint8Array.of(flags);
      }
      open.set(pid, pes);
    }
    const pes = open.get(pid);
    if (pes && hasPayload(p)) pes.chunks.push(p.subarray(start));
  }
  for (const pes of open.values()) flush(pes);
  const result = new Uint8Array(out.length * PACKET);
  out.forEach((p, k) => {
    result.set(p, k * PACKET);
  });
  return result;
}
