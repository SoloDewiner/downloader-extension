// Hidden recorder frame (plan 010), mounted by the content script inside a page being
// recorded. It is extension-origin, so it writes straight into the job's OPFS spool (the
// offscreen engine assembles from there) and its IndexedDB progress is the job's.
// The page can see this frame but not the token: only our content script's port is accepted.

import { logErrors } from '../../lib/diag.ts';
import { patchJob } from '../../lib/engine/db.ts';
import { spoolOf } from '../../lib/engine/spool.ts';
import {
  type PortMessage,
  type RecordedIndex,
  type RecorderMessage,
  recordedData,
  recordedIndex,
} from '../../lib/record/protocol.ts';

logErrors('recorder');

interface Track {
  index: RecordedIndex;
  stream: FileSystemWritableFileStream;
  written: number;
  sinceCommit: number;
}

/** Writes are committed (stream closed and reopened) this often, so a closed tab keeps them. */
const COMMIT_BYTES = 32 * 1024 * 1024;
const COMMIT_MS = 5000;

let jobId: string | undefined;
let bytes = 0;
const tracks = new Map<string, Promise<Track>>();
const ended = new Set<string>();
let finished = false;
let chain: Promise<unknown> = Promise.resolve();
const serial = (f: () => Promise<unknown>) => {
  chain = chain.then(f, f);
  return chain;
};

async function track(sb: string, mime: string): Promise<Track> {
  let t = tracks.get(sb);
  if (!t) {
    t = (async () => {
      const out = await spoolOf(jobId as string).output(recordedData(sb));
      return {
        index: { sb, mime, appends: [], complete: false },
        stream: out.stream,
        written: 0,
        sinceCommit: 0,
      };
    })();
    tracks.set(sb, t);
  }
  return t;
}

async function writeIndex(t: Track): Promise<void> {
  const out = await spoolOf(jobId as string).output(recordedIndex(t.index.sb));
  await out.stream.write(JSON.stringify(t.index));
  await out.stream.close();
}

async function commit(t: Track): Promise<void> {
  await t.stream.close();
  await writeIndex(t);
  const out = await spoolOf(jobId as string).output(recordedData(t.index.sb), true);
  await out.stream.seek(t.written);
  t.stream = out.stream;
  t.sinceCommit = 0;
}

let lastProgress = 0;
async function append(sb: string, mime: string, data: ArrayBuffer): Promise<void> {
  const t = await track(sb, mime);
  await t.stream.write(data);
  t.index.appends.push({ offset: t.written, length: data.byteLength });
  t.written += data.byteLength;
  t.sinceCommit += data.byteLength;
  bytes += data.byteLength;
  if (t.sinceCommit >= COMMIT_BYTES) await commit(t);
  if (Date.now() - lastProgress > 500) {
    lastProgress = Date.now();
    await patchJob(jobId as string, { bytes: { done: bytes } });
  }
}

async function finish(discard = false): Promise<void> {
  if (finished || !jobId) return;
  finished = true;
  for (const p of tracks.values()) {
    const t = await p;
    t.index.complete = ended.has(t.index.sb);
    await t.stream.close().catch(() => {});
    if (!discard) await writeIndex(t);
  }
  if (discard) return;
  await patchJob(jobId, { bytes: { done: bytes } });
  await browser.runtime.sendMessage({ recorder: 'done', jobId, bytes } satisfies RecorderMessage);
}

setInterval(() => {
  if (finished || !jobId) return;
  void serial(async () => {
    for (const p of tracks.values()) {
      const t = await p;
      if (t.sinceCommit) await commit(t);
    }
  });
}, COMMIT_MS);

window.addEventListener('message', async (m) => {
  const port = m.ports[0];
  const hello = m.data as PortMessage | undefined;
  if (!port || hello?.type !== 'hello' || jobId) return;
  const ok = (await browser.runtime.sendMessage({
    recorder: 'verify',
    token: hello.token,
  } satisfies RecorderMessage)) as { jobId: string } | null;
  if (ok?.jobId !== hello.jobId) return;
  jobId = ok.jobId;
  port.onmessage = (e: MessageEvent<PortMessage>) => {
    const msg = e.data;
    if (msg.type === 'append') void serial(() => append(msg.sb, msg.mime, msg.data));
    else if (msg.type === 'eos') {
      for (const sb of msg.sbs) ended.add(sb);
      // Everything this page streamed has ended: the recording is complete.
      void serial(async () => {
        if ([...tracks.keys()].every((sb) => ended.has(sb))) await finish();
      });
    } else if (msg.type === 'stop') void serial(() => finish(msg.discard));
  };
  port.postMessage({ type: 'ready' });
});
