// MSE recording jobs (plan 010), owned by the service worker. Recording a blob: player means
// capturing what the page appends to its SourceBuffers: the tab is reloaded so capture starts
// at the beginning, the hook copies every append to a hidden recorder frame that spools it,
// and when the stream ends (or the user stops) the offscreen engine assembles and remuxes it.
import type { AudioFormat, Job, OutputChoice, VideoContainer } from '@downloader-extension/core';
import { registryFor } from '../detect/store.ts';
import { diag } from '../diag.ts';
import type { RecorderMessage, RecordingTicket } from '../record/protocol.ts';
import { db, logJob, patchJob } from './db.ts';

const KEY = (tabId: number) => `rec:${tabId}`;

export async function ticketFor(tabId: number): Promise<RecordingTicket | null> {
  const got = await browser.storage.session.get(KEY(tabId));
  return (got[KEY(tabId)] as RecordingTicket | undefined) ?? null;
}

async function clearTicket(tabId: number): Promise<void> {
  await browser.storage.session.remove(KEY(tabId));
}

export interface RecordInput {
  mediaId: string;
  /** Known sites (plan 015): hold the player at this rendition's height while recording. */
  renditionId?: string;
  /** playbackRate while recording (1–16, default 1). */
  speed?: number;
  /** Reload so capture starts at the beginning (default true). */
  fromStart?: boolean;
  /** Keep only the sound or only the picture. */
  only?: 'audio' | 'video';
  /** Known sites: the audio language to switch the player to (dubs). */
  audioLang?: string;
  filename?: string;
  /** File type (plan 042): this recording's choice; `output` is what the queue resolved. */
  container?: VideoContainer;
  audioFormat?: AudioFormat;
  output?: OutputChoice;
  /** This recording's own folder inside Downloads / Save As (plan 043). */
  folder?: string;
  saveAs?: boolean;
}

/** downloads.record: start recording an MSE Media of a tab. */
export async function startRecording(
  tabId: number,
  input: RecordInput,
  name: (title: string, height?: number) => string,
): Promise<Job> {
  const registry = await registryFor(tabId);
  const media = registry.get(input.mediaId);
  if (!media) throw new Error(`no media ${input.mediaId} in tab ${tabId}`);
  if (media.drm) throw new Error('Protected (DRM): not downloadable');
  if (media.kind !== 'mse') throw new Error(`recording is for MSE players; this is ${media.kind}`);
  if (await ticketFor(tabId)) throw new Error('this tab is already being recorded');
  const title = media.title ?? registry.page.title ?? 'recording';
  const now = Date.now();
  const job: Job = {
    id: crypto.randomUUID(),
    createdAt: now,
    updatedAt: now,
    state: 'running',
    kind: 'mse',
    method: 'record',
    url: media.sources[0]?.url ?? '',
    headers: {},
    filename:
      input.filename ??
      name(
        title,
        media.site
          ? (media.renditions.find((r) => r.id === input.renditionId) ?? media.renditions[0])
              ?.height
          : undefined,
      ),
    tabId,
    mediaId: media.id,
    title,
    page: { ...registry.page },
    bytes: { done: 0 },
    attempts: 1,
    note: 'Recording what the player receives',
  };
  if (input.only) job.only = input.only;
  if (input.output) job.output = input.output;
  if (typeof input.folder === 'string') job.folder = input.folder.trim();
  if (typeof input.saveAs === 'boolean') job.askWhere = input.saveAs;
  await db.jobs.add(job);
  void logJob(job, 'start');
  const ticket: RecordingTicket = {
    jobId: job.id,
    token: crypto.randomUUID(),
    speed: Math.max(1, Math.min(16, input.speed ?? 1)),
  };
  if (media.site) ticket.site = media.site.name;
  const rendition = input.renditionId
    ? media.renditions.find((r) => r.id === input.renditionId)
    : media.renditions[0];
  if (input.renditionId && !rendition) throw new Error(`no rendition ${input.renditionId}`);
  if (media.site && rendition?.height) ticket.quality = rendition.height;
  if (media.site && input.audioLang) ticket.audioLang = input.audioLang;
  // Plan 073 (msg 066/081: no reload, no playing it through): a player on any other site is
  // walked in place — paused, stepped through its timeline, every part it appends copied.
  if (!media.site) {
    ticket.walk = true;
    job.note = 'Fetched through the page’s player, at network speed (no reload, no playback)';
    await patchJob(job.id, { note: job.note });
    await browser.storage.session.set({ [KEY(tabId)]: ticket });
    await browser.tabs.sendMessage(tabId, { recorder: 'begin', ticket } satisfies RecorderMessage);
    return job;
  }
  await browser.storage.session.set({ [KEY(tabId)]: ticket });
  if (input.fromStart !== false) {
    diag({
      area: 'job',
      level: 'info',
      type: 'tab-reload',
      jobId: job.id,
      tabId,
      mediaId: media.id,
      url: registry.page.url,
      detail: 'recording: the tab is reloaded so capture starts at the beginning',
    });
    await browser.tabs.reload(tabId);
  }
  return job;
}

export interface CaptureInput {
  mediaId: string;
  filename?: string;
  folder?: string;
  saveAs?: boolean;
}

/**
 * downloads.capture (plan 011): record a playing element, a canvas player or a WebRTC call in
 * real time with MediaRecorder — from now, no reload. The fallback for what can't be fetched.
 */
export async function startCapture(
  tabId: number,
  input: CaptureInput,
  name: (title: string, ext: string) => string,
): Promise<Job> {
  const registry = await registryFor(tabId);
  const media = registry.get(input.mediaId);
  if (!media) throw new Error(`no media ${input.mediaId} in tab ${tabId}`);
  if (media.drm) throw new Error('Protected (DRM): not downloadable');
  if (await ticketFor(tabId)) throw new Error('this tab is already being recorded');
  const source = media.sources[0];
  if (!source) throw new Error('media has no source');
  const kind = media.kind === 'canvas' ? 'canvas' : media.kind === 'webrtc' ? 'webrtc' : 'element';
  const title = media.title ?? registry.page.title ?? 'capture';
  const now = Date.now();
  const job: Job = {
    id: crypto.randomUUID(),
    createdAt: now,
    updatedAt: now,
    state: 'running',
    kind: media.kind,
    method: 'record',
    url: source.url,
    headers: {},
    filename: input.filename ?? name(title, 'webm'),
    tabId,
    mediaId: media.id,
    title,
    page: { ...registry.page },
    bytes: { done: 0 },
    attempts: 1,
    note: 'Capturing in real time: it lasts as long as the video plays',
  };
  if (typeof input.folder === 'string') job.folder = input.folder.trim();
  if (typeof input.saveAs === 'boolean') job.askWhere = input.saveAs;
  await db.jobs.add(job);
  void logJob(job, 'start');
  const ticket: RecordingTicket = {
    jobId: job.id,
    token: crypto.randomUUID(),
    speed: 1,
    target: { kind, id: source.url },
  };
  await browser.storage.session.set({ [KEY(tabId)]: ticket });
  await browser.tabs.sendMessage(tabId, { recorder: 'begin', ticket } satisfies RecorderMessage);
  return job;
}

/** Tells the tab's recorder to finish (or throw away) what it has. */
export async function stopRecording(job: Job, discard = false): Promise<void> {
  if (job.tabId === undefined) return;
  await browser.tabs
    .sendMessage(job.tabId, {
      recorder: 'stop',
      jobId: job.id,
      ...(discard ? { discard } : {}),
    } satisfies RecorderMessage)
    .catch(() => {});
  if (discard) await clearTicket(job.tabId);
}

/**
 * Worker side of the recorder protocol. `assemble` hands a finished recording to the
 * offscreen engine. Returns the reply for runtime.onMessage (undefined = not ours).
 */
export async function onRecorderMessage(
  msg: RecorderMessage,
  sender: Browser.runtime.MessageSender,
  assemble: (job: Job) => Promise<void>,
): Promise<unknown> {
  const tabId = sender.tab?.id;
  if (tabId === undefined) return null;
  if (msg.recorder === 'query') return ticketFor(tabId);
  if (msg.recorder === 'verify') {
    const t = await ticketFor(tabId);
    return t && t.token === msg.token ? { jobId: t.jobId } : null;
  }
  if (msg.recorder === 'done') {
    const t = await ticketFor(tabId);
    if (t?.jobId !== msg.jobId) return null;
    await clearTicket(tabId);
    const job = await db.jobs.get(msg.jobId);
    if (job?.state !== 'running') return null;
    // Keep the job's note (why it is recording); progress says the rest.
    await patchJob(job.id, { bytes: { done: msg.bytes } });
    await assemble(job);
    return true;
  }
  return null;
}

/**
 * A closed tab ends its recording with what was captured; so does leaving the page during a
 * real-time capture (an MSE recording reloads on purpose and continues).
 */
export function watchRecordedTabs(assemble: (jobId: string) => Promise<void>): void {
  browser.tabs.onRemoved.addListener(async (tabId) => {
    const t = await ticketFor(tabId);
    if (!t) return;
    await clearTicket(tabId);
    await assemble(t.jobId);
  });
  browser.webNavigation.onCommitted.addListener(async (d) => {
    if (d.frameId !== 0) return;
    const t = await ticketFor(d.tabId);
    if (!t?.target) return;
    await clearTicket(d.tabId);
    await assemble(t.jobId);
  });
}
