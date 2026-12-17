// Plan 024 diagnostic: the HLS demuxer alone (no muxer) over a long looped playlist, retained
// heap after forced GCs. node --expose-gc packages/core/scripts/heap-probe-demux.ts [loops]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ALL_FORMATS,
  BufferSource,
  CustomPathedSource,
  EncodedPacketSink,
  Input,
} from 'mediabunny';
import { MEDIA_DIR } from '../../fixtures/src/media.ts';
import { dynamic } from '../../fixtures/src/playlists.ts';

const loops = Number(process.argv[2] ?? 300);
const gc = (globalThis as { gc?: () => void }).gc ?? (() => {});
const root = `http://fx.test/m/big/index.m3u8?loops=${loops}`;
const input = new Input({
  formats: ALL_FORMATS,
  source: new CustomPathedSource(root, (req) => {
    const u = new URL(req.path, root);
    const rel = u.pathname.replace(/^\/m\//, '');
    const d = dynamic(rel, u.searchParams, Date.now());
    return new BufferSource(
      d ? new TextEncoder().encode(d.body) : readFileSync(join(MEDIA_DIR, rel)),
    );
  }),
});
const track = await input.getPrimaryVideoTrack();
if (!track) throw new Error('no video');
let n = 0;
let next = 0;
for await (const p of new EncodedPacketSink(track).packets()) {
  n++;
  if (p.timestamp >= next) {
    next += (loops * 20) / 10;
    gc();
    console.log(
      `demux ${p.timestamp.toFixed(0)} s: after gc ${(process.memoryUsage().heapUsed / 2 ** 20).toFixed(0)} MiB`,
    );
  }
}
console.log(`packets ${n}`);
