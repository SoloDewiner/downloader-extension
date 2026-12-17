// Offscreen document: long-running engine work that must outlive the service worker —
// parallel ranged downloads (plan 007) and segmented HLS/DASH fetch + remux (plan 008),
// both spooling to disk (plan 024).
import { ACTIVE_STATES } from '@downloader-extension/core';
import { logErrors } from '../../lib/diag.ts';
import { assembleRecording } from '../../lib/engine/assemble.ts';
import { clickBlobUrl } from '../../lib/engine/blobsave.ts';
import { db } from '../../lib/engine/db.ts';
import type { FromOffscreen } from '../../lib/engine/messages.ts';
import { isToOffscreen } from '../../lib/engine/messages.ts';
import { setSpeedLimit } from '../../lib/engine/net.ts';
import { runningJobs, startParallel, stopParallel } from '../../lib/engine/parallel.ts';
import { runningSegmented, startSegmented, stopSegmented } from '../../lib/engine/segmented.ts';
import { clearSpool, sweepSpools } from '../../lib/engine/spool.ts';
import { capturingTabs, startTabCapture, stopTabCapture } from '../../lib/engine/tabcapture.ts';

logErrors('offscreen');

// A new document means the last one is gone: its scratch files go too — except those of jobs
// still active (a recording's frame writes its spool before any offscreen document exists).
// Work waits for the sweep, so it never deletes a folder a starting job just created.
const ready = db.jobs
  .where('state')
  .anyOf([...ACTIVE_STATES])
  .primaryKeys()
  .then((ids) => sweepSpools(new Set(ids)))
  .catch(() => {});

browser.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse) => {
  if (!isToOffscreen(msg)) return undefined;
  switch (msg.offscreen) {
    case 'limit':
      setSpeedLimit(msg.speedLimit);
      sendResponse(true);
      return undefined;
    case 'start': {
      const { job } = msg;
      setSpeedLimit(msg.speedLimit);
      void ready.then(() => (job.stream ? startSegmented(job, msg) : startParallel(job, msg)));
      sendResponse(true);
      return undefined;
    }
    case 'tabcapture':
      void ready
        .then(() => startTabCapture(msg.jobId, msg.streamId))
        .then(
          () => sendResponse({ ok: true }),
          (e) => sendResponse({ ok: false, error: String((e as Error).message ?? e) }),
        );
      return true;
    case 'tabcapture-stop': {
      const { job, discard } = msg;
      void stopTabCapture(job.id, discard).then((had) => {
        if (had && !discard) void assembleRecording(job);
        if (!had && !discard)
          void browser.runtime
            .sendMessage({
              engine: 'failed',
              jobId: job.id,
              error: 'the capture was no longer running',
            } satisfies FromOffscreen)
            .catch(() => {});
      });
      sendResponse(true);
      return undefined;
    }
    case 'assemble':
      void ready.then(() => assembleRecording(msg.job));
      sendResponse(true);
      return undefined;
    case 'stop':
      stopParallel(msg.jobId, msg.reason);
      stopSegmented(msg.jobId, msg.reason);
      sendResponse(true);
      return undefined;
    case 'save': {
      // The click that names a blob download; the worker reads the download id itself (this
      // document has no `chrome.downloads`, so it can neither search nor listen for it).
      clickBlobUrl(msg.url, msg.filename);
      sendResponse({ ok: true });
      return undefined;
    }
    case 'revoke':
      URL.revokeObjectURL(msg.url);
      if (msg.jobId) void clearSpool(msg.jobId);
      sendResponse(true);
      return undefined;
    case 'memory':
      sendResponse({
        heap: (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
          ?.usedJSHeapSize,
      });
      return undefined;
    case 'status':
      sendResponse([...runningJobs(), ...runningSegmented(), ...capturingTabs()]);
      return undefined;
  }
});
