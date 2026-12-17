// Tab capture (plan 027): the last resort for anything visible that can't be fetched or hooked.
// The popup gets a stream id on the user's click (Chrome requires that gesture); this records
// it in the offscreen document with MediaRecorder, keeps the tab audible (capturing mutes it),
// and writes the same spool files as an MSE recording, so assembly is shared (assemble.ts).
import type { RecordedIndex } from '../record/protocol.ts';
import { recordedData, recordedIndex } from '../record/protocol.ts';
import { patchJob } from './db.ts';
import { clearSpool, spoolOf } from './spool.ts';

interface Active {
  recorder: MediaRecorder;
  stream: MediaStream;
  audio?: AudioContext;
  done: Promise<void>;
}
const active = new Map<string, Active>();

export async function startTabCapture(jobId: string, streamId: string): Promise<void> {
  const constraints = {
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: streamId,
        maxWidth: 3840,
        maxHeight: 2160,
        maxFrameRate: 60,
      },
    },
  } as unknown as MediaStreamConstraints;
  const stream = await navigator.mediaDevices.getUserMedia(constraints);
  // Capturing a tab silences it; play its sound back so the user still hears the page.
  let audio: AudioContext | undefined;
  if (stream.getAudioTracks().length) {
    audio = new AudioContext();
    audio.createMediaStreamSource(stream).connect(audio.destination);
  }
  const types = [
    'video/mp4;codecs=avc1.640028,mp4a.40.2',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  const mimeType = types.find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
  const recorder = new MediaRecorder(
    stream,
    mimeType ? { mimeType, videoBitsPerSecond: 8_000_000 } : {},
  );
  const sb = 'tab-0-0';
  const out = await spoolOf(jobId).output(recordedData(sb));
  const index: RecordedIndex = { sb, mime: recorder.mimeType, appends: [], complete: false };
  let written = 0;
  let chain = Promise.resolve();
  let finish: () => void = () => {};
  const done = new Promise<void>((r) => {
    finish = r;
  });
  recorder.ondataavailable = (e) => {
    if (!e.data.size) return;
    chain = chain.then(async () => {
      await out.stream.write(e.data);
      index.appends.push({ offset: written, length: e.data.size });
      written += e.data.size;
      await patchJob(jobId, { bytes: { done: written } });
    });
  };
  recorder.onstop = () => {
    chain = chain.then(async () => {
      index.complete = true;
      await out.stream.close();
      const idx = await spoolOf(jobId).output(recordedIndex(sb));
      await idx.stream.write(JSON.stringify(index));
      await idx.stream.close();
      finish();
    });
  };
  // The user stopped sharing from Chrome's own UI, or the tab closed.
  stream.getVideoTracks()[0]?.addEventListener('ended', () => {
    if (recorder.state !== 'inactive') recorder.stop();
  });
  recorder.start(1000);
  const a: Active = { recorder, stream, done };
  if (audio) a.audio = audio;
  active.set(jobId, a);
}

/** Stops a tab capture; resolves once its files are on disk. */
export async function stopTabCapture(jobId: string, discard = false): Promise<boolean> {
  const a = active.get(jobId);
  if (!a) return false;
  active.delete(jobId);
  if (a.recorder.state !== 'inactive') a.recorder.stop();
  for (const t of a.stream.getTracks()) t.stop();
  await a.audio?.close().catch(() => {});
  await a.done;
  if (discard) await clearSpool(jobId);
  return true;
}

export const capturingTabs = () => [...active.keys()];
