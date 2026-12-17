// MSE recording assembly (plan 010): what a page appended to each SourceBuffer, in order,
// becomes packets for the remuxer. Every init segment starts a run; runs whose init is the
// same (a player re-initialising, a switch back) merge into one; when the init really differs
// (another resolution/codec) the longest merged run wins per buffer. Re-appended packets
// (after a seek) are dropped.
import { ALL_FORMATS, BlobSource, type EncodedPacket, EncodedPacketSink, Input } from 'mediabunny';
import type { PacketLane } from './remux.ts';

/** One appendBuffer call, as stored by the recorder: where its bytes sit in the buffer's file. */
export interface AppendRecord {
  offset: number;
  length: number;
}

export interface RecordedBuffer {
  /** Every append of one SourceBuffer, concatenated in order. */
  blob: Blob;
  appends: AppendRecord[];
  /** addSourceBuffer's MIME type, e.g. `video/mp4; codecs="avc1.64001f"`. */
  mime: string;
}

/** True when the bytes begin an init segment: ISO `ftyp`/`moov`, or a WebM EBML header. */
export function isInitSegment(head: Uint8Array): boolean {
  if (
    head.length >= 4 &&
    head[0] === 0x1a &&
    head[1] === 0x45 &&
    head[2] === 0xdf &&
    head[3] === 0xa3
  )
    return true;
  if (head.length < 8) return false;
  const type = String.fromCharCode(head[4] ?? 0, head[5] ?? 0, head[6] ?? 0, head[7] ?? 0);
  return type === 'ftyp' || type === 'moov';
}

/** A run: one init segment and the media appends that followed it. */
export interface Run {
  init?: AppendRecord;
  media: AppendRecord[];
}

/** Splits a buffer's appends into runs, each starting at an init segment. */
export async function runsOf(b: RecordedBuffer): Promise<Run[]> {
  const runs: Run[] = [];
  for (const a of b.appends) {
    const head = new Uint8Array(await b.blob.slice(a.offset, a.offset + 16).arrayBuffer());
    if (isInitSegment(head)) runs.push({ init: a, media: [] });
    else {
      if (!runs.length) runs.push({ media: [] });
      runs.at(-1)?.media.push(a);
    }
  }
  return runs;
}

const sameBytes = async (blob: Blob, a: AppendRecord, b: AppendRecord) => {
  if (a.length !== b.length) return false;
  const [x, y] = await Promise.all(
    [a, b].map(
      async (r) => new Uint8Array(await blob.slice(r.offset, r.offset + r.length).arrayBuffer()),
    ),
  );
  return (x as Uint8Array).every((v, i) => v === (y as Uint8Array)[i]);
};

/** Runs that share an init segment, merged (first init + all their media, in order). */
export async function mergedRuns(b: RecordedBuffer): Promise<Run[]> {
  const merged: Run[] = [];
  for (const run of await runsOf(b)) {
    let into: Run | undefined;
    for (const m of merged)
      if (m.init && run.init && (await sameBytes(b.blob, m.init, run.init))) into = m;
    if (into) into.media.push(...run.media);
    else merged.push({ ...(run.init ? { init: run.init } : {}), media: [...run.media] });
  }
  return merged;
}

const slices = (b: RecordedBuffer, run: Run) =>
  new Blob(
    [...(run.init ? [run.init] : []), ...run.media].map((r) =>
      b.blob.slice(r.offset, r.offset + r.length),
    ),
  );

/** Packets of a track in decode order, minus any whose timestamp was already seen (re-appends). */
async function* unique(sink: EncodedPacketSink): AsyncGenerator<EncodedPacket> {
  const seen = new Set<number>();
  for await (const p of sink.packets()) {
    const key = Math.round(p.timestamp * 1e6);
    if (seen.has(key)) continue;
    seen.add(key);
    yield p;
  }
}

/** One packet lane per recorded track, from each buffer's longest run. */
export async function recordedLanes(
  buffers: RecordedBuffer[],
): Promise<{ lanes: PacketLane[]; inputs: Input[]; dropped: number }> {
  const lanes: PacketLane[] = [];
  const inputs: Input[] = [];
  /** Seconds of media left out because the quality changed mid-recording. */
  let dropped = 0;
  for (const b of buffers) {
    let best: { input: Input; duration: number } | undefined;
    for (const run of await mergedRuns(b)) {
      const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(slices(b, run)) });
      const duration = await input.computeDuration().catch(() => 0);
      if (!best || duration > best.duration) {
        if (best) dropped += best.duration;
        best?.input.dispose();
        best = { input, duration };
      } else {
        dropped += duration;
        input.dispose();
      }
    }
    if (!best) continue;
    inputs.push(best.input);
    for (const track of await best.input.getTracks()) {
      if (!track.isVideoTrack() && !track.isAudioTrack()) continue;
      const codec = await track.getCodec();
      const config = await track.getDecoderConfig();
      if (!codec || !config) continue;
      lanes.push({
        type: track.isVideoTrack() ? 'video' : 'audio',
        codec,
        config,
        packets: unique(new EncodedPacketSink(track)),
      });
    }
  }
  return { lanes, inputs, dropped };
}
