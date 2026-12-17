// Fetched pieces of a segmented job, held as Blobs (Chrome spills large Blobs to disk) and
// served back to the demuxer by URL — whole files, or the byte ranges a playlist references.
import type { ByteRange } from '../manifest/parse.ts';
import type { Piece } from './plan.ts';

export const pieceKey = (p: Piece) =>
  p.range ? `${p.url}#${p.range.offset}+${p.range.length}` : p.url;

export class PieceStore {
  readonly whole = new Map<string, Blob>();
  /** url → ranges fetched from it, sorted by offset. */
  readonly ranges = new Map<string, { range: ByteRange; blob: Blob }[]>();
  bytes = 0;

  has(p: Piece): boolean {
    if (!p.range) return this.whole.has(p.url);
    return !!this.ranges
      .get(p.url)
      ?.some((r) => r.range.offset === p.range?.offset && r.range.length === p.range.length);
  }

  put(p: Piece, blob: Blob): void {
    if (this.has(p)) return;
    this.bytes += blob.size;
    if (!p.range) {
      this.whole.set(p.url, blob);
      return;
    }
    const list = this.ranges.get(p.url) ?? [];
    list.push({ range: { ...p.range }, blob });
    list.sort((a, b) => a.range.offset - b.range.offset);
    this.ranges.set(p.url, list);
  }

  /** Swaps a stored piece's bytes (a decrypted segment, a rewritten playlist). */
  replace(p: Piece, blob: Blob): void {
    const old = this.get(p);
    if (!old) {
      this.put(p, blob);
      return;
    }
    this.bytes += blob.size - old.size;
    if (!p.range) this.whole.set(p.url, blob);
    else {
      const r = this.ranges
        .get(p.url)
        ?.find((x) => x.range.offset === p.range?.offset && x.range.length === p.range.length);
      if (r) r.blob = blob;
    }
  }

  get(p: Piece): Blob | undefined {
    if (!p.range) return this.whole.get(p.url);
    return this.ranges
      .get(p.url)
      ?.find((r) => r.range.offset === p.range?.offset && r.range.length === p.range.length)?.blob;
  }

  /**
   * Bytes [start, end) of `url` assembled from fetched ranges; undefined when any byte is missing.
   * Gaps between ranges the playlist never references read as zeros (nothing parses them).
   */
  async read(url: string, start: number, end: number): Promise<Uint8Array | undefined> {
    const whole = this.whole.get(url);
    if (whole) return new Uint8Array(await whole.slice(start, end).arrayBuffer());
    const list = this.ranges.get(url);
    if (!list) return undefined;
    const out = new Uint8Array(end - start);
    let covered = 0;
    for (const { range, blob } of list) {
      const a = Math.max(start, range.offset);
      const b = Math.min(end, range.offset + range.length);
      if (a >= b) continue;
      out.set(
        new Uint8Array(await blob.slice(a - range.offset, b - range.offset).arrayBuffer()),
        a - start,
      );
      covered += b - a;
    }
    return covered ? out : undefined;
  }

  /**
   * The fetched ranges of `url` as one Blob at their real offsets, with zero-filled gaps (bytes
   * no playlist entry references). Disk-backed pieces stay on disk; undefined when the gaps
   * would exceed `maxGap` bytes of memory.
   */
  sparseBlob(url: string, maxGap = 64 * 1024 * 1024): Blob | undefined {
    const whole = this.whole.get(url);
    if (whole) return whole;
    const list = this.ranges.get(url);
    if (!list?.length) return undefined;
    const parts: BlobPart[] = [];
    let at = 0;
    let gaps = 0;
    for (const { range, blob } of list) {
      if (range.offset < at) {
        // Overlap: keep only the new tail.
        const skip = at - range.offset;
        if (skip < blob.size) parts.push(blob.slice(skip));
        at = Math.max(at, range.offset + range.length);
        continue;
      }
      const gap = range.offset - at;
      gaps += gap;
      if (gaps > maxGap) return undefined;
      if (gap) parts.push(new Uint8Array(gap));
      parts.push(blob);
      at = range.offset + range.length;
    }
    return new Blob(parts);
  }

  /** Size of the sparse file: the end of its last fetched range. */
  sizeOf(url: string): number | undefined {
    const whole = this.whole.get(url);
    if (whole) return whole.size;
    const last = this.ranges.get(url)?.at(-1);
    return last ? last.range.offset + last.range.length : undefined;
  }
}
