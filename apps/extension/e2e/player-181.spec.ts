// Plan 178 (owner 2026-11-20): after seeking back and forth a few times the SOUND and the PICTURE
// are not in step. The element carries one clock, so the only way that happens is that the two
// tracks' buffered timelines disagree — a stretch one track holds and the other does not, or a
// stretch appended at a different place. This harness reads every appended fragment's own tfdt per
// track (audio and video separately, in each track's timescale), so the two timelines can be
// compared directly, which `video.buffered` (one range for both) cannot show.
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdtempSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

const require = createRequire(import.meta.url);
const VP = join(require.resolve('vidplayer'), '..', '..');

let server: Server;
let base = '';
let film = '';

function serve(): Promise<void> {
  server = createServer((req, res) => {
    const url = (req.url ?? '/').split('?')[0] as string;
    if (url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<!doctype html><meta charset=utf8>
<link rel=stylesheet href="/vp.css">
<div id=host></div>
<script src="/vp.js"></script>
<script>
  window.player = vidplayer.createPlayer(document.getElementById('host'), { url: '/film.mp4', kind: 'file' },
    { prefetch: { seconds: 60 }, testId: 'vp' });
</script>`);
      return;
    }
    const file =
      url === '/film.mp4'
        ? film
        : join(VP, url === '/vp.js' ? 'dist/vidplayer.iife.js' : 'dist/vidplayer.css');
    if (!existsSync(file)) {
      res.writeHead(404).end('no ' + url);
      return;
    }
    const size = statSync(file).size;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    if (range && url === '/film.mp4') {
      const start = range[1] ? Number(range[1]) : 0;
      const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      res.writeHead(206, {
        'content-type': 'video/mp4',
        'accept-ranges': 'bytes',
        'content-range': `bytes ${start}-${end}/${size}`,
        'content-length': String(end - start + 1),
        'access-control-allow-origin': '*',
      });
      createReadStream(file, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, {
      'content-type': url.endsWith('.css')
        ? 'text/css'
        : url.endsWith('.js')
          ? 'text/javascript'
          : 'video/mp4',
    });
    createReadStream(file).pipe(res);
  });
  return new Promise((r) =>
    server.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      r();
    }),
  );
}

// Installed BEFORE the page's own scripts: the init segment is appended within the first second of
// the film, and a patch installed later sees every fragment with no timescale and skips them all
// (the first run of this harness reported an empty timeline and passed on defaults).
const probe = (p: Page) =>
  p.addInitScript(() => {
    // biome-ignore lint/suspicious/noExplicitAny: test probe
    const w = window as any;
    const dv = (u8: Uint8Array) => new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const type = (u8: Uint8Array, p: number) =>
      String.fromCharCode(u8[p + 4] ?? 0, u8[p + 5] ?? 0, u8[p + 6] ?? 0, u8[p + 7] ?? 0);
    const head = (u8: Uint8Array, p: number) => (dv(u8).getUint32(p) === 1 ? 16 : 8);
    const kids = (u8: Uint8Array, from: number, to: number) => {
      const d = dv(u8);
      const out: { type: string; at: number; size: number; head: number; end: number }[] = [];
      let p = from;
      while (p + 8 <= to) {
        let size = d.getUint32(p);
        if (size === 1) size = Number(d.getBigUint64(p + 8));
        else if (size === 0) size = to - p;
        if (size < 8 || p + size > to) break;
        out.push({ type: type(u8, p), at: p, size, head: p + head(u8, p), end: p + size });
        p += size;
      }
      return out;
    };
    const SCALE = new Map<number, number>();
    const KIND = new Map<number, string>();
    const TIMELINE: { track: number; kind: string; start: number; end: number; order: number }[] =
      [];
    let order = 0;

    const TREE: string[] = [];
    const readInit = (u8: Uint8Array) => {
      const d = dv(u8);
      for (const top of kids(u8, 0, u8.length)) {
        if (top.type !== 'moov') continue;
        let track = 0;
        let kind = '';
        const walk = (from: number, to: number) => {
          for (const box of kids(u8, from, to)) {
            const version = u8[box.head] ?? 0;
            if (box.type === 'trak') {
              track = 0;
              kind = '';
              walk(box.head, box.end);
              if (track && kind) KIND.set(track, kind);
            } else if (box.type === 'tkhd') {
              track = d.getUint32(box.head + (version === 1 ? 20 : 12));
              TREE.push(`tkhd v${version} id=${track}`);
            } else if (box.type === 'mdhd') {
              const scale = d.getUint32(box.head + (version === 1 ? 20 : 12));
              TREE.push(`mdhd v${version} id=${track} scale=${scale}`);
              if (track && scale) SCALE.set(track, scale);
            } else if (box.type === 'hdlr') {
              TREE.push(`hdlr ${box.type}`);
              kind = String.fromCharCode(
                u8[box.head + 8] ?? 0,
                u8[box.head + 9] ?? 0,
                u8[box.head + 10] ?? 0,
                u8[box.head + 11] ?? 0,
              );
            } else if (box.type === 'mdia' || box.type === 'minf' || box.type === 'moov')
              walk(box.head, box.end);
          }
        };
        walk(top.head, top.at + top.size);
        TREE.push(
          `moov children: ${kids(u8, top.head, top.at + top.size)
            .map((b) => b.type)
            .join(',')}`,
        );
        w.__tree = TREE;
        w.__scaleList = [...SCALE.entries()];
      }
    };

    const readMoof = (u8: Uint8Array) => {
      const d = dv(u8);
      for (const top of kids(u8, 0, u8.length)) {
        if (top.type !== 'moof') continue;
        for (const traf of kids(u8, top.head, top.at + top.size)) {
          if (traf.type !== 'traf') continue;
          let track = 0;
          let tfdt: { head: number } | null = null;
          let trun: { head: number } | null = null;
          let defaultDur = 0;
          for (const inner of kids(u8, traf.head, traf.end)) {
            if (inner.type === 'tfhd') {
              track = d.getUint32(inner.head + 4);
              const flags = d.getUint32(inner.head) & 0xffffff;
              let p = inner.head + 8;
              if (flags & 0x1) p += 8; // base-data-offset
              if (flags & 0x2) p += 4; // sample-description-index
              if (flags & 0x8) defaultDur = d.getUint32(p);
            }
            if (inner.type === 'tfdt') tfdt = inner;
            if (inner.type === 'trun') trun = inner;
          }
          const scale = SCALE.get(track);
          if (!tfdt || !scale) continue;
          const version = u8[tfdt.head] ?? 0;
          const at = tfdt.head + 4;
          const base = version === 1 ? Number(d.getBigUint64(at)) : d.getUint32(at);
          // Sum the sample durations so a fragment's own end is known, not guessed. The muxer
          // writes them per sample only when they are not all equal; otherwise tfhd carries the
          // default.
          let dur = 0;
          if (trun) {
            const flags = d.getUint32(trun.head) & 0xffffff;
            const count = d.getUint32(trun.head + 4);
            let p = trun.head + 8;
            if (flags & 0x1) p += 4; // data-offset
            if (flags & 0x4) p += 4; // first-sample-flags
            const per =
              (flags & 0x100 ? 4 : 0) +
              (flags & 0x200 ? 4 : 0) +
              (flags & 0x400 ? 4 : 0) +
              (flags & 0x800 ? 4 : 0);
            if (flags & 0x100) {
              for (let i = 0; i < count; i++) dur += d.getUint32(p + i * per);
            } else dur = count * defaultDur;
          }
          TIMELINE.push({
            track,
            kind: KIND.get(track) ?? '?',
            start: base / scale,
            end: (base + dur) / scale,
            order: order++,
          });
        }
      }
    };

    w.__probeInstalled = true;
    if (!w.__patched) {
      w.__patched = true;
      w.__calls = 0;
      w.__seen = [];
      const orig = SourceBuffer.prototype.appendBuffer;
      SourceBuffer.prototype.appendBuffer = function (this: SourceBuffer, data: BufferSource) {
        w.__calls++;
        try {
          const u8 =
            data instanceof ArrayBuffer
              ? new Uint8Array(data)
              : new Uint8Array(
                  (data as ArrayBufferView).buffer,
                  (data as ArrayBufferView).byteOffset,
                  (data as ArrayBufferView).byteLength,
                );
          const t0 = type(u8, 0);
          if (w.__seen.length < 8) w.__seen.push(`${t0}:${u8.length}`);
          if (t0 === 'ftyp' || t0 === 'moov') readInit(u8);
          else readMoof(u8);
        } catch (e) {
          w.__parseError = String(e);
        }
        return orig.call(this, data);
      };
    }
    w.__timeline = TIMELINE;
    w.__scaleList = [...SCALE.entries()];
  });

const report = (p: Page) =>
  p.evaluate(() => {
    // biome-ignore lint/suspicious/noExplicitAny: test probe
    const w = window as any;
    const v = document.querySelector('video') as HTMLVideoElement;
    const rows =
      (w.__timeline as {
        track: number;
        kind: string;
        start: number;
        end: number;
        order: number;
      }[]) ?? [];
    const by: Record<string, [number, number][]> = {};
    for (const r of rows) {
      const k = r.kind;
      by[k] ??= [];
      const list = by[k] as [number, number][];
      list.push([r.start, r.end]);
    }
    const merged = (list: [number, number][]) => {
      const s = [...list].sort((a, b) => a[0] - b[0]);
      const out: [number, number][] = [];
      for (const [a, b] of s) {
        const last = out.at(-1);
        if (last && a <= last[1] + 0.05) last[1] = Math.max(last[1], b);
        else out.push([a, b]);
      }
      return out;
    };
    const gaps = (list: [number, number][]) => {
      const out: [number, number][] = [];
      for (let i = 1; i < list.length; i++) {
        const prev = list[i - 1] as [number, number];
        const cur = list[i] as [number, number];
        if (cur[0] - prev[1] > 0.08) out.push([prev[1], cur[0]]);
      }
      return out;
    };
    const per = Object.fromEntries(
      Object.entries(by).map(([k, list]) => {
        const m = merged(list);
        return [
          k,
          {
            merged: m.map(([a, b]) => [Math.round(a * 100) / 100, Math.round(b * 100) / 100]),
            gaps: gaps(m).map(([a, b]) => [Math.round(a * 100) / 100, Math.round(b * 100) / 100]),
          },
        ];
      }),
    );
    // Film handed to Chrome a second time: a fragment that starts before the furthest place the
    // same track already holds. Chrome answers that by dropping its buffer there and decoding
    // again from a keyframe behind the playhead.
    const overlaps: Record<string, { n: number; secs: number; worst: number }> = {};
    for (const [k, list] of Object.entries(by)) {
      let maxEnd = -Infinity;
      let n = 0;
      let secs = 0;
      let worst = 0;
      for (const [a, b] of list) {
        if (a < maxEnd - 0.01) {
          n++;
          const over = Math.min(b, maxEnd) - a;
          secs += over;
          worst = Math.max(worst, over);
        }
        maxEnd = Math.max(maxEnd, b);
      }
      overlaps[k] = { n, secs: Math.round(secs * 100) / 100, worst: Math.round(worst * 100) / 100 };
    }
    // A fragment that carries both tracks: where each one begins, so a fragment whose sound starts
    // seconds away from its picture is visible.
    const skew: { start: number; gap: number }[] = [];
    for (let i = 0; i < rows.length; i++) {
      const here = rows[i] as {
        track: number;
        kind: string;
        start: number;
        end: number;
        order: number;
      };
      const other = rows
        .slice(i - 3, i + 3)
        .find((r) => r.kind !== here.kind && Math.abs((r as typeof here).start - here.start) < 20);
      if (other && Math.abs(other.start - here.start) > 0.25)
        skew.push({
          start: Math.round(here.start * 100) / 100,
          gap: Math.round((other.start - here.start) * 100) / 100,
        });
    }
    // Where the two tracks stop: a picture that ends earlier than the sound is a silent-freeze
    // zone of exactly that length.
    const ends = Object.fromEntries(
      Object.entries(by).map(([k, list]) => [
        k,
        Math.round(Math.max(...list.map((r) => r[1])) * 100) / 100,
      ]),
    );
    return {
      per,
      overlaps,
      skew: skew.slice(0, 12),
      ends,
      parseError: w.__parseError ?? null,
      installed: !!w.__probeInstalled,
      calls: w.__calls ?? -1,
      seen: w.__seen ?? [],
      scales: Object.fromEntries((w.__scaleList as [number, number][]) ?? []),
      tree: w.__tree ?? [],
      t: v.currentTime,
      buffered: (() => {
        const parts: string[] = [];
        for (let i = 0; i < v.buffered.length; i++)
          parts.push(`${v.buffered.start(i).toFixed(2)}-${v.buffered.end(i).toFixed(2)}`);
        return parts.join(',');
      })(),
      windows: v.dataset.plainWindow ?? '',
      pieces: v.dataset.plainPieces ?? '',
      skipped: v.dataset.plainSkipped ?? '',
      appends: v.dataset.plainAppends ?? '',
    };
  });

test('181: sound and picture keep one timeline through repeated seeks', async ({ context }) => {
  test.setTimeout(600_000);
  const dir = mkdtempSync(join(tmpdir(), 'film181-'));
  film = join(dir, 'film.mp4');
  execFileSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=1280x720:rate=25:duration=300',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=300',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-b:v',
      '1500k',
      '-g',
      '150',
      '-keyint_min',
      '150',
      '-sc_threshold',
      '0',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      film,
    ],
    { stdio: 'inherit' },
  );
  await serve();
  try {
    const page = await context.newPage();
    await page.bringToFront();
    page.on('pageerror', (e) => console.log('181 pageerror:', String(e)));
    await probe(page);
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    await page.waitForSelector('video', { state: 'attached', timeout: 20_000 });
    await page.waitForTimeout(25_000);
    // His gesture: back AND forth, several times.
    const steps = [10, 10, -5, 15, -12, 20, 8, -18];
    for (const d of steps) {
      await page.evaluate((delta) => {
        const v = document.querySelector('video') as HTMLVideoElement;
        v.currentTime = Math.max(0, Math.min(v.currentTime + delta, v.duration - 10));
      }, d);
      await page.waitForTimeout(5000);
    }
    await page.waitForTimeout(10_000);
    const after = await report(page);
    console.log('181 at', after.t.toFixed(1), JSON.stringify(after, null, 1));

    expect(after.parseError, 'every appended fragment could be read').toBeNull();
    expect(after.per.vide, 'the picture track was read from the appends').toBeTruthy();
    expect(after.per.soun, 'the sound track was read from the appends').toBeTruthy();
    const sound = after.per.soun as { merged: [number, number][]; gaps: [number, number][] };
    const video = after.per.vide as { merged: [number, number][]; gaps: [number, number][] };
    expect(video.gaps, 'the picture track has no hole of its own').toEqual([]);
    expect(sound.gaps, 'the sound track has no hole of its own').toEqual([]);
    // The whole point (plan 178): a fragment may only overlap film the same track already holds by
    // the one packet that straddles the seam (≤ a frame), never by a keyframe distance. Chrome
    // answers a real overlap by dropping its buffer there and decoding again from a keyframe behind
    // the playhead — the sound plays on and the picture waits, and what is left after a few seeks is
    // a picture that is no longer in step with the sound.
    for (const kind of ['vide', 'soun'] as const) {
      const o = after.overlaps[kind];
      expect(o, `the ${kind} track was read`).toBeTruthy();
      expect(
        o?.worst,
        `${kind}: nothing more than the seam packet is handed over twice`,
      ).toBeLessThan(0.1);
    }
    expect(
      Math.abs((after.ends.soun ?? 0) - (after.ends.vide ?? 0)),
      'both tracks end at the same place',
    ).toBeLessThan(0.5);
  } finally {
    server.close();
  }
});
