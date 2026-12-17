// Plan 024 diagnostic (run on main): remux a long looped HLS in Node with forced GCs and log
// retained heap as it goes — growth means something is kept per segment, flat means GC lag.
// node --expose-gc packages/core/scripts/heap-probe.ts [loops]
import {
  closeSync,
  mkdirSync,
  openAsBlob,
  openSync,
  readFileSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { MEDIA_DIR } from '../../fixtures/src/media.ts';
import { dynamic } from '../../fixtures/src/playlists.ts';
import { downloadSegmented, type Piece, streamTarget } from '../src/segments/index.ts';

const loops = Number(process.argv[2] ?? 300);
const gc = (globalThis as { gc?: () => void }).gc ?? (() => {});
const BASE = 'http://fx.test/m/';
async function load(p: Piece): Promise<Blob> {
  const rel = new URL(p.url).pathname.replace(/^\/m\//, '');
  const d = dynamic(rel, new URL(p.url).searchParams, Date.now());
  return new Blob([d ? d.body : readFileSync(join(MEDIA_DIR, rel))]);
}
const mb = (n: number) => `${(n / 2 ** 20).toFixed(0)} MiB`;
const fd = openSync('/tmp/heap-probe.mp4', 'w');
let next = 0;
let spooled = 0;
mkdirSync('/tmp/heap-probe-spool', { recursive: true });
const t0 = Date.now();
await downloadSegmented({ format: 'hls' }, `${BASE}big/index.m3u8?loops=${loops}`, {
  load,
  concurrency: 4,
  signal: new AbortController().signal,
  duration: loops * 20,
  // Like the extension's spool: pieces live on disk, not in memory.
  persist: async (_p, blob) => {
    const f = `/tmp/heap-probe-spool/${spooled++}`;
    writeFileSync(f, new Uint8Array(await blob.arrayBuffer()));
    return openAsBlob(f);
  },
  target: async () =>
    streamTarget(
      new WritableStream({
        write(c: { data: Uint8Array; position: number }) {
          writeSync(fd, c.data, 0, c.data.byteLength, c.position);
        },
      }),
    ),
  onProgress: (p) => {
    if (p.phase === 'muxing' && p.done >= next) {
      next += (loops * 20) / 10;
      const raw = process.memoryUsage();
      gc();
      const after = process.memoryUsage();
      console.log(
        `${p.phase} ${p.done.toFixed(0)}/${p.total} s: heapUsed ${mb(raw.heapUsed)} → after gc ${mb(after.heapUsed)}, external ${mb(after.external)}, arrayBuffers ${mb(after.arrayBuffers)}`,
      );
    }
  },
});
closeSync(fd);
console.log(`done in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
