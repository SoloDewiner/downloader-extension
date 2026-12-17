// Offscreen side of MSE recording (plan 010): the recorder frame left one data file + index
// per SourceBuffer in the job's spool; the frame (page or embed) that streamed the most wins,
// its buffers become packet lanes (longest run, re-appends dropped) and are remuxed to disk.
import type { Job } from '@downloader-extension/core';
import {
  type RecordedBuffer,
  recordedLanes,
  remux,
  streamTarget,
} from '@downloader-extension/core/segments';
import { type RecordedIndex, recordedData } from '../record/protocol.ts';
import { patchJob } from './db.ts';
import type { FromOffscreen } from './messages.ts';
import { clearSpool, spoolOf } from './spool.ts';

const send = (m: FromOffscreen) => browser.runtime.sendMessage(m).catch(() => undefined);

export async function assembleRecording(job: Job): Promise<void> {
  const spool = spoolOf(job.id);
  try {
    const groups = new Map<string, { bytes: number; buffers: RecordedBuffer[] }>();
    for (const name of await spool.names()) {
      if (!name.startsWith('rec-') || !name.endsWith('.json')) continue;
      const index = JSON.parse(await ((await spool.file(name)) as File).text()) as RecordedIndex;
      const blob = await spool.file(recordedData(index.sb));
      if (!blob || !index.appends.length) continue;
      // frame-MediaSource-buffer: keep one MediaSource (a pre-roll ad streams through its own).
      const frame = index.sb.split('-').slice(0, -1).join('-');
      const g = groups.get(frame) ?? { bytes: 0, buffers: [] };
      g.bytes += blob.size;
      g.buffers.push({ blob, appends: index.appends, mime: index.mime });
      groups.set(frame, g);
    }
    const best = [...groups.values()].sort((a, b) => b.bytes - a.bytes)[0];
    if (!best) throw new Error('nothing was recorded (the player appended no media)');
    const recorded = await recordedLanes(best.buffers);
    const { inputs, dropped } = recorded;
    const lanes = job.only ? recorded.lanes.filter((l) => l.type === job.only) : recorded.lanes;
    if (dropped >= 1)
      await patchJob(job.id, {
        note: `The quality changed while recording: kept the longest rendition; ${Math.round(dropped)} s at another quality left out`,
      });
    let output: Awaited<ReturnType<typeof spool.output>> | undefined;
    try {
      const result = await remux(lanes, {
        ...(job.output ? { output: job.output } : {}),
        target: async (ext) => {
          output = await spool.output(`out.${ext}`);
          return streamTarget(output.stream as unknown as WritableStream);
        },
      });
      if (!output) throw new Error('muxer wrote no output');
      const file = await output.file();
      await patchJob(job.id, {
        bytes: { done: file.size, total: file.size },
        duration: Math.round(result.duration * 1000) / 1000,
        ...(result.note ? { note: result.note } : {}),
      });
      await send({
        engine: 'assembled',
        jobId: job.id,
        url: URL.createObjectURL(file),
        ext: result.ext,
        ...(result.height ? { height: result.height } : {}),
      });
    } finally {
      for (const i of inputs) i.dispose();
    }
  } catch (e) {
    await clearSpool(job.id);
    await send({ engine: 'failed', jobId: job.id, error: String((e as Error).message ?? e) });
  }
}
