// The job queue (plan 007), owned by the service worker: creates jobs from detected Media,
// runs at most `maxJobs` at once, routes each to chrome.downloads or the offscreen parallel
// engine, replays page headers via DNR, and reconciles after the worker is restarted.
import {
  ACTIVE_STATES,
  type AudioFormat,
  asciiFilename,
  contentTypeOf,
  type DiagEvent,
  type DirectMethod,
  downloadFor,
  inFolder,
  type Job,
  type JobState,
  languageLabel,
  type Media,
  mediaExtensionOf,
  type OutputChoice,
  type PageInfo,
  plainFilename,
  renderFilename,
  type Settings,
  type Source,
  type StreamSelection,
  shortSide,
  sniff,
  titleFor,
  type VideoContainer,
  withType,
} from '@downloader-extension/core';
import { logUrl } from '@downloader-extension/core/event';
import { siteless } from '@downloader-extension/core/view';
import { summary } from '../detect/log.ts';
import { firstBytes } from '../detect/sniffer.ts';
import { registryFor } from '../detect/store.ts';
import { diag } from '../diag.ts';
import { isRecorderMessage } from '../record/protocol.ts';
import { getSettings } from '../settings.ts';
import { db, logJob, patchJob } from './db.ts';
import { addHeaderRule, removeHeaderRule, widenHeaderRule } from './dnr.ts';
import { afterJob, watchLinkTabs } from './links.ts';
import { type FromOffscreen, isFromOffscreen, type ToOffscreen } from './messages.ts';
import {
  type CaptureInput,
  onRecorderMessage,
  type RecordInput,
  startCapture,
  startRecording,
  stopRecording,
  watchRecordedTabs,
} from './record.ts';
import {
  directSelection,
  resolveDirect,
  resolveSabr,
  sabrSelection,
  type YoutubeRoute,
  youtubeChoice,
} from './youtube.ts';

const OFFSCREEN_URL = 'offscreen.html';

async function ensureOffscreen(): Promise<void> {
  const contexts = await browser.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT' as Browser.runtime.ContextType],
  });
  if (contexts.length) return;
  await browser.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['BLOBS' as Browser.offscreen.Reason, 'USER_MEDIA' as Browser.offscreen.Reason],
    justification:
      'Download engine: parallel and segmented fetches assembled into files; tab capture recording.',
  });
}

const toOffscreen = async (m: ToOffscreen) => {
  await ensureOffscreen();
  return browser.runtime.sendMessage(m);
};

/** Last path segment without its extension, or undefined when the URL has none. */
/**
 * A file's own name, when it says something: a stream's "manifest", "master", "index" or
 * "playlist" names every stream alike (ted.com saved "Talk - manifest", plan 096).
 */
const basename = (url: string) => {
  const seg = new URL(url).pathname.split('/').filter(Boolean).at(-1) ?? '';
  // An encoded slash (archive.org `Content%2Ffile.mp4`) still separates folders (plan 102).
  const last = decodeURIComponent(seg).split('/').at(-1) ?? '';
  const name = last.replace(/\.[a-z0-9]{2,4}$/i, '');
  return /^(manifest|master|index|playlist|chunklist|prog_index)$/i.test(name)
    ? undefined
    : name || undefined;
};

/**
 * Plan 127: the file type the path names — only when it names a real media type. A page
 * address (`/play.php`, `/get.aspx`) is not one, and used to be saved as that extension.
 */
const ext = (url: string): string | undefined => mediaExtensionOf(url);

/** The container a file really is, from its first bytes — never a guess (plan 127). */
async function probedContainer(
  url: string,
  headers: Source['headers'],
): Promise<string | undefined> {
  try {
    const found = sniff(await firstBytes(url, headers));
    if (found?.kind !== 'file') return undefined;
    diag({
      area: 'job',
      level: 'info',
      type: 'sniff',
      detail: `no type in the address or headers; its bytes say ${found.container ?? 'nothing known'}`,
      data: { url: logUrl(url), container: found.container },
    });
    return found.container;
  } catch {
    // A server that refuses the range read is no reason to fail the download: keep the default.
    return undefined;
  }
}

export interface StartInput {
  tabId?: number;
  mediaId: string;
  sourceId?: string;
  method?: DirectMethod;
  filename?: string;
  /** HLS/DASH/Smooth: rendition to download (default: the best). */
  renditionId?: string;
  /** HLS/DASH: alternate audio track (default: the rendition's default). */
  audioTrackId?: string;
  /** HLS/DASH: subtitle tracks saved as sidecar files beside the video. */
  subtitleTrackIds?: string[];
  /** Plan 060: save only the chosen subtitle tracks, as files of their own. */
  subtitlesOnly?: boolean;
  /** Plan 060: convert them to VTT or SRT (default: as the site sends them). */
  subtitleFormat?: 'vtt' | 'srt';
  /** HLS/DASH: audio only (M4A/MP3/…). */
  audioOnly?: boolean;
  /** Live HLS: start at the live edge ('now', default) or the window's oldest segment. */
  from?: 'now' | 'start';
  /** Picture only, no sound. */
  videoOnly?: boolean;
  /** YouTube (plan 030): direct files when allowed else recording ('auto'), or force one. */
  route?: YoutubeRoute;
  /** A folder inside Downloads for this download only (plan 043); default: the setting. */
  folder?: string;
  /** Ask where to save this one (Chrome's Save As window); default: the setting. */
  saveAs?: boolean;
  /** File type of a video save (plan 042); default: the setting. */
  container?: VideoContainer;
  /** File type of an audio-only save; MP3/Opus convert the sound when needed. */
  audioFormat?: AudioFormat;
}

/** The file type to write: this download's choice, else the setting; nothing when automatic. */
function outputFor(
  input: Pick<StartInput, 'container' | 'audioFormat' | 'audioOnly'>,
  d: Settings['download'],
): OutputChoice | undefined {
  if (input.audioOnly) {
    const a = input.audioFormat ?? d.audioFormat;
    if (a === 'auto') return undefined;
    return a === 'mp3' ? { audio: a, mp3Bitrate: d.mp3Kbps * 1000 } : { audio: a };
  }
  const c = input.container ?? d.container;
  return c === 'auto' ? undefined : { container: c };
}

/** A download's own place to be saved, when it named one. */
export function placeOf(input: {
  folder?: string;
  saveAs?: boolean;
}): Pick<Job, 'folder' | 'askWhere'> {
  const p: Pick<Job, 'folder' | 'askWhere'> = {};
  if (typeof input.folder === 'string') p.folder = input.folder.trim();
  if (typeof input.saveAs === 'boolean') p.askWhere = input.saveAs;
  return p;
}

/** The extension a save will most likely get (the muxer has the last word). */
const extFor = (output: OutputChoice | undefined, audioOnly?: boolean) =>
  audioOnly ? (output?.audio ?? 'm4a') : (output?.container ?? 'mp4');

/** Single files the muxer can read, so they can be saved as another type or as sound only. */
const CONVERTIBLE = ['mp4', 'mov', 'webm', 'mkv', 'm4a'];

const SEGMENTED = ['hls', 'dash', 'smooth'] as const;

/** What to fetch from a manifest Media: the chosen rendition, its audio, subtitles. */
function selectionFor(media: Media, source: Source, input: StartInput): StreamSelection {
  const format = source.kind as StreamSelection['format'];
  const sel: StreamSelection = { format };
  const rendition = input.renditionId
    ? media.renditions.find((r) => r.id === input.renditionId)
    : media.renditions[0];
  if (input.renditionId && !rendition) throw new Error(`no rendition ${input.renditionId}`);
  if (rendition?.uri) sel.video = rendition.uri;
  const p = rendition && shortSide(rendition);
  if (p) sel.height = p;
  const audios = media.tracks.filter((t) => t.type === 'audio' && t.uri);
  const audio = input.audioTrackId
    ? audios.find((t) => t.id === input.audioTrackId)
    : format === 'hls'
      ? (audios.find((t) => t.group === rendition?.audioGroup && t.isDefault) ??
        audios.find((t) => t.group === rendition?.audioGroup))
      : (audios.find((t) => t.isDefault) ?? audios[0]);
  if (input.audioTrackId && !audio) throw new Error(`no audio track ${input.audioTrackId}`);
  if (audio?.uri) {
    sel.audio = { uri: audio.uri };
    if (audio.lang) sel.audio.lang = audio.lang;
    if (audio.name) sel.audio.name = audio.name;
  }
  const subs = media.tracks.filter(
    (t) => t.type === 'subtitle' && t.uri && input.subtitleTrackIds?.includes(t.id),
  );
  if (subs.length)
    sel.subtitles = subs.map((t) => {
      const url = format === 'dash' ? new URL(t.uri as string, source.url).href : (t.uri as string);
      return { url, ...(t.lang ? { lang: t.lang } : {}), ...(t.name ? { name: t.name } : {}) };
    });
  if (input.audioOnly) sel.audioOnly = true;
  if (input.videoOnly) sel.videoOnly = true;
  if (input.subtitleFormat) sel.subtitleFormat = input.subtitleFormat;
  if (input.subtitlesOnly) {
    if (!sel.subtitles?.length) throw new Error('choose at least one subtitle track');
    sel.subtitlesOnly = true;
  }
  return sel;
}

/** downloads.start: snapshot a detected Media into a queued job. */
export async function startDownload(tabId: number, input: StartInput): Promise<Job> {
  const registry = await registryFor(tabId);
  const media = registry.get(input.mediaId);
  if (!media) throw new Error(`no media ${input.mediaId} in tab ${tabId}`);
  if (media.drm) throw new Error('Protected (DRM): not downloadable');
  const listed = input.sourceId
    ? media.sources.find((s) => s.id === input.sourceId)
    : media.sources[0];
  if (!listed) throw new Error(`no source ${input.sourceId}`);
  // A plain file with qualities (plan 079): each quality is its own file at `uri`.
  // With no choice made, the best one — what the card's one click names (plan 078: the file the
  // player plays is not always the best the page lists).
  const fileRendition =
    listed.kind !== 'file'
      ? undefined
      : input.renditionId
        ? media.renditions.find((r) => r.id === input.renditionId)
        : media.renditions.find((r) => r.id.startsWith('file:') && r.uri);
  if (listed.kind === 'file' && input.renditionId && !fileRendition)
    throw new Error(`no rendition ${input.renditionId}`);
  // The quality's own file: its size and type are its own, not the listed file's.
  const { size: _, container: __, mime: ___, ...unsized } = listed;
  const source: Source =
    fileRendition?.uri && fileRendition.uri !== listed.url
      ? {
          ...unsized,
          url: fileRendition.uri,
          ...(fileRendition.size ? { size: fileRendition.size } : {}),
        }
      : listed;
  if (media.site?.name === 'youtube') return youtubeDownload(tabId, media, registry.page, input);
  const segmented = (SEGMENTED as readonly string[]).includes(source.kind);
  if (source.kind !== 'file' && !segmented)
    throw new Error(`${source.kind} downloads are not available yet (plans 010–011)`);
  const live = segmented && !!media.live;
  if (live && source.kind !== 'hls')
    throw new Error('Live DASH/Smooth recording is not supported yet (live HLS is)');
  const settings = await getSettings();
  const output = outputFor(input, settings.download);
  let stream = segmented ? selectionFor(media, source, input) : undefined;
  if (stream && output) stream.output = output;
  // A plain file saved as another type, or as its sound/picture only: fetched by us and
  // rewritten (nothing re-encoded but MP3/Opus sound). Only when this download asks for it.
  const fileType = source.container ?? ext(source.url);
  const wanted = outputFor(input, { ...settings.download, container: 'auto', audioFormat: 'auto' });
  const convert =
    !segmented &&
    CONVERTIBLE.includes(fileType ?? '') &&
    (input.audioOnly || input.videoOnly || (wanted?.container && wanted.container !== fileType));
  if (convert) {
    stream = { format: 'files', video: source.url, muxed: true };
    if (source.size) stream.sizes = { [source.url]: source.size };
    if (input.audioOnly) stream.audioOnly = true;
    if (input.videoOnly) stream.videoOnly = true;
    const o = input.audioOnly ? output : wanted;
    if (o) stream.output = o;
  }
  // One video on the page: the page title names it. Several: page title + the file's own name.
  const own = basename(source.url);
  // The page title as the card shows it, without the site's tail (plan 102).
  const pageTitle = registry.page.title && siteless(registry.page.title, media);
  // Plan 102: the title the card shows — a grid's names (Pinterest, Instagram) live in list().
  const named = media.title ?? registry.list().find((m) => m.id === media.id)?.title;
  const title =
    named ??
    (pageTitle && registry.size > 1 && own
      ? `${pageTitle} - ${own}`
      : titleFor(source.url, pageTitle));
  const container = stream ? undefined : (source.container ?? undefined);
  // Images (plan 059): their own extension, else the one their type names; never "[1080p]".
  const content = contentTypeOf(media);
  const image = content === 'image';
  const imageExt = source.mime?.startsWith('image/')
    ? source.mime.slice(6).replace('jpeg', 'jpg').replace(/\+.*$/, '')
    : undefined;
  // Plan 127: nothing names this file's type — read its first bytes rather than guess "mp4".
  // A wrong extension here is what put a webm or a transport stream in Downloads as ".mp4".
  let probed: string | undefined;
  if (!stream && !live && !image && content !== 'subtitle' && !container && !ext(source.url))
    probed = await probedContainer(source.url, source.headers);
  const fileExt = stream?.subtitlesOnly
    ? (stream.subtitleFormat ?? 'vtt')
    : stream
      ? extFor(stream.output, stream.audioOnly)
      : container === 'm4a'
        ? 'm4a'
        : (container ??
          ext(source.url) ??
          probed ??
          (image ? (imageExt ?? 'jpg') : content === 'subtitle' ? 'vtt' : 'mp4'));
  const fields: Parameters<typeof renderFilename>[1] = {
    title,
    ext: fileExt,
    site: new URL(source.url).hostname,
  };
  const first = fileRendition ?? media.renditions[0];
  const h =
    image || content === 'subtitle' || stream?.subtitlesOnly
      ? undefined
      : stream
        ? stream.audioOnly
          ? undefined
          : stream.height
        : first && shortSide(first);
  if (h) fields.height = h;
  // Plan 095: the saved sound's language, whenever the stream names it.
  const language =
    stream && !stream.videoOnly && !stream.subtitlesOnly
      ? languageLabel(stream.audio?.lang, stream.audio?.name)
      : undefined;
  if (language) fields.language = language;
  const now = Date.now();
  const refused = !stream && !live && (await refusesBrowser(source.url));
  const why = live
    ? 'live stream: recorded'
    : convert
      ? 'saved as another type: fetched by the extension and rewritten'
      : stream
        ? `${source.kind}: segments fetched by the extension`
        : input.method
          ? `method ${input.method} asked for`
          : refused
            ? 'this host refused Chrome’s downloader before'
            : settings.download.speedLimitKb > 0
              ? 'speed limit on: the extension fetches'
              : 'plain file: the site setting’s method';
  const job: Job = {
    id: crypto.randomUUID(),
    createdAt: now,
    updatedAt: now,
    state: 'queued',
    kind: source.kind,
    // Segments are always ours to fetch: the offscreen engine. Live streams are recorded.
    method: live
      ? 'record'
      : stream
        ? 'parallel'
        : (input.method ??
          (refused || settings.download.speedLimitKb > 0
            ? 'parallel'
            : downloadFor(
                settings,
                registry.page.url ? new URL(registry.page.url).hostname : undefined,
              ).directMethod)),
    url: source.url,
    headers: { ...source.headers },
    // Plan 127: a name chosen in the popup keeps its words, but the type is always the one the
    // engine will really write — the popup's guess and the engine's answer used to disagree.
    filename: input.filename
      ? withType(input.filename, fileExt)
      : renderFilename(settings.download.filenameTemplate, fields),
    tabId,
    mediaId: media.id,
    sourceId: source.id,
    title,
    page: { ...registry.page },
    bytes: source.size !== undefined ? { done: 0, total: source.size } : { done: 0 },
    attempts: 0,
  };
  Object.assign(job, placeOf(input));
  if (container) job.container = container;
  if (stream) job.stream = stream;
  if (convert) job.note = 'Saved as another file type: fetched by the extension and rewritten';
  if (!stream) {
    const mirrors = media.sources
      .filter((s) => s.kind === 'file' && s.url !== source.url && source === listed)
      .map((s) => s.url);
    if (mirrors.length) job.mirrors = mirrors;
  }
  if (live) {
    job.liveFrom = input.from ?? 'now';
    job.note = 'Recording the live stream';
  }
  if (media.duration !== undefined) job.duration = media.duration;
  await db.jobs.add(job);
  void logJob(job, 'start', why, {
    source: { url: logUrl(source.url), kind: source.kind, size: source.size, mime: source.mime },
    filename: job.filename,
    ...(stream ? { stream: streamFacts(stream) } : {}),
    ...(job.mirrors ? { mirrors: job.mirrors.length } : {}),
    media: summary(media),
    input: { ...input },
  });
  void pump();
  return job;
}

/** A stream selection, for the log: what will be fetched, never the full segment lists. */
function streamFacts(sel: NonNullable<Job['stream']>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(sel)) {
    if (typeof v === 'string') out[k] = logUrl(v, 200);
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else if (Array.isArray(v)) out[k] = `${v.length} item(s)`;
    else if (v && typeof v === 'object')
      out[k] = Object.keys(v).length > 6 ? `${Object.keys(v).length} keys` : v;
  }
  return out;
}

let pumping: Promise<void> | null = null;

/** Starts queued jobs while slots are free (serialised). */
export function pump(): Promise<void> {
  pumping ??= (async () => {
    try {
      const { maxJobs } = (await getSettings()).download;
      for (;;) {
        const runningCount = await db.jobs.where('state').equals('running').count();
        if (runningCount >= maxJobs) return;
        const next = (await db.jobs.where('state').equals('queued').sortBy('createdAt'))[0];
        if (!next) return;
        await run(next);
      }
    } finally {
      pumping = null;
    }
  })();
  return pumping;
}

/** Chrome download ids this worker created: `byExtensionId` is empty when onCreated fires. */
const ourDownloads = new Set<number>();

/** chrome.downloads.download, retried once with an ASCII name if the OS rejects the filename. */
async function saveAs(job: Job, url: string): Promise<number> {
  const d = (await getSettings()).download;
  const folder = job.folder ?? d.folder;
  const filename = inFolder(job.filename, folder);
  const options = {
    url,
    filename,
    conflictAction: 'uniquify' as const,
    saveAs: job.askWhere ?? d.saveAs,
  };
  const logged = (downloadId: number, filename: string) => {
    ourDownloads.add(downloadId);
    diag({
      area: 'chrome',
      level: 'info',
      type: 'save',
      jobId: job.id,
      tabId: job.tabId,
      downloadId,
      method: job.method,
      kind: job.kind,
      url: job.page?.url ?? job.url,
      detail: `chrome.downloads #${downloadId} ← ${url.startsWith('blob:') ? 'assembled file (blob)' : 'the site URL'} as ${filename}`,
      data: { url: logUrl(url), filename, saveAs: options.saveAs, attempt: job.attempts },
    });
    return downloadId;
  };
  try {
    return logged(await browser.downloads.download(options), filename);
  } catch (e) {
    if (!/invalid filename/i.test(String(e))) throw e;
    // The same words without invisible characters first (a Persian title keeps its text);
    // plain ASCII only when that is refused too.
    const names = [plainFilename(job.filename), asciiFilename(job.filename)].filter(
      (n, i, all) => n !== job.filename && all.indexOf(n) === i,
    );
    for (const [i, filename] of names.entries()) {
      const f = inFolder(filename, folder);
      try {
        const id = await browser.downloads.download({ ...options, filename: f });
        await patchJob(job.id, {
          filename,
          note: `Saved as "${filename}": this system rejected "${job.filename}"`,
        });
        return logged(id, f);
      } catch (again) {
        if (i === names.length - 1 || !/invalid filename/i.test(String(again))) throw again;
      }
    }
    throw e;
  }
}

/**
 * A blob URL's name: Chrome drops `chrome.downloads.download`'s `filename` for a blob
 * (Chromium 579563), so the document that owns the blob clicks an anchor with `download`.
 * The folder argument is honoured only for real URLs; a blob lands in the default folder.
 */
async function saveBlob(job: Job, url: string): Promise<number> {
  const d = (await getSettings()).download;
  const folder = job.folder ?? d.folder;
  const filename = inFolder(job.filename, folder);
  // Listen before the click, or a tiny file could come and go unseen. The offscreen document
  // owns the blob and clicks the anchor; the id is only visible here in the worker.
  const started = new Promise<number | undefined>((resolve) => {
    const seen = (item: Browser.downloads.DownloadItem) => {
      if (item.url === url) done(item.id);
    };
    const timer = setTimeout(() => done(undefined), 5000);
    const done = (id: number | undefined) => {
      clearTimeout(timer);
      browser.downloads.onCreated.removeListener(seen);
      resolve(id);
    };
    browser.downloads.onCreated.addListener(seen);
  });
  await toOffscreen({ offscreen: 'save', url, filename });
  const id = await started;
  if (id === undefined)
    throw new Error('the blob download did not start (the anchor click saved nothing)');
  ourDownloads.add(id);
  diag({
    area: 'chrome',
    level: 'info',
    type: 'save',
    jobId: job.id,
    tabId: job.tabId,
    downloadId: id,
    method: job.method,
    kind: job.kind,
    url: job.page?.url ?? job.url,
    detail: `chrome.downloads #${id} ← assembled file (blob) as ${filename}`,
    data: { url: logUrl(url), filename, saveAs: false, attempt: job.attempts },
  });
  return id;
}

async function run(job: Job): Promise<void> {
  const ruleId = job.ruleId ?? (await addHeaderRule(job.url, job.headers));
  const patch: Partial<Job> = { state: 'running', attempts: job.attempts + 1 };
  if (ruleId !== undefined) patch.ruleId = ruleId;
  await patchJob(job.id, patch);
  try {
    if (job.method === 'browser') {
      if (job.downloadId !== undefined) {
        await browser.downloads.resume(job.downloadId);
      } else {
        const downloadId = await saveAs(job, job.url);
        await patchJob(job.id, { downloadId });
      }
      watchProgress();
    } else {
      const { connections, perHost, retries, speedLimitKb } = (await getSettings()).download;
      await toOffscreen({
        offscreen: 'start',
        job: { ...job, ...patch },
        connections,
        perHost,
        retries,
        speedLimit: speedLimitKb * 1000,
      });
    }
  } catch (e) {
    await finish(job.id, 'failed', String((e as Error).message ?? e));
  }
}

/** A failed file job moves to the next mirror of the same video, if any. */
async function tryMirror(job: Job, error: string): Promise<boolean> {
  const [next, ...rest] = job.mirrors ?? [];
  if (!next) return false;
  await removeHeaderRule(job.ruleId);
  const fresh: Job = {
    ...job,
    url: next,
    mirrors: rest,
    state: 'queued',
    bytes: { done: 0 },
    updatedAt: Date.now(),
    note: `${new URL(job.url).host} failed (${error}); trying the mirror ${new URL(next).host}`,
  };
  delete fresh.downloadId;
  delete fresh.parts;
  delete fresh.ruleId;
  delete fresh.error;
  await db.jobs.put(fresh);
  void logJob(fresh, 'mirror', fresh.note);
  void pump();
  return true;
}

async function finish(jobId: string, state: JobState, error?: string): Promise<void> {
  const job = await db.jobs.get(jobId);
  if (!job) return;
  await removeHeaderRule(job.ruleId);
  const patch: Partial<Job> = { state };
  if (error) patch.error = error;
  if (state === 'done' && job.bytes.total !== undefined)
    patch.bytes = { done: job.bytes.total, total: job.bytes.total };
  await patchJob(jobId, patch);
  void logJob(
    { ...job, ...patch },
    state === 'done' ? 'done' : state === 'failed' ? 'failed' : 'canceled',
    error,
  );
  void pump();
  void afterJob(job.tabId);
}

// --- chrome.downloads method ---

/** storage.local: hosts that refused Chrome's downloader (they want the page's headers). */
const REFUSED_KEY = 'browserRefusedHosts';

async function refusedHosts(): Promise<string[]> {
  const got = await browser.storage.local.get(REFUSED_KEY);
  return Array.isArray(got[REFUSED_KEY]) ? (got[REFUSED_KEY] as string[]) : [];
}

async function refusesBrowser(url: string): Promise<boolean> {
  return (await refusedHosts()).includes(new URL(url).hostname);
}

async function rememberRefusal(url: string): Promise<void> {
  const host = new URL(url).hostname;
  const hosts = await refusedHosts();
  if (!hosts.includes(host))
    await browser.storage.local.set({ [REFUSED_KEY]: [...hosts, host].slice(-200) });
}
let watching: ReturnType<typeof setInterval> | undefined;

/** Polls bytes of running browser downloads (onChanged doesn't report progress). */
function watchProgress(): void {
  watching ??= setInterval(async () => {
    const jobs = (await db.jobs.where('state').equals('running').toArray()).filter(
      (j) => j.downloadId !== undefined,
    );
    if (!jobs.length) {
      clearInterval(watching);
      watching = undefined;
      return;
    }
    for (const j of jobs) {
      const [item] = await browser.downloads.search({ id: j.downloadId as number });
      if (!item) continue;
      const now = Date.now();
      const dt = (now - j.updatedAt) / 1000;
      const speed = dt > 0 ? Math.max(0, Math.round((item.bytesReceived - j.bytes.done) / dt)) : 0;
      const bytes: Job['bytes'] = { done: item.bytesReceived };
      if (item.totalBytes > 0) bytes.total = item.totalBytes;
      await patchJob(j.id, { bytes, speed });
    }
  }, 1000);
}

/** Every change Chrome reports for any download (state, error, file name, file deleted …). */
function logChromeChange(delta: Browser.downloads.DownloadDelta): void {
  const change: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(delta))
    if (k !== 'id' && v && typeof v === 'object' && 'current' in v)
      change[k] = (v as { current: unknown }).current;
  if (!Object.keys(change).length) return;
  const bad = change.state === 'interrupted' || change.error || change.exists === false;
  diag({
    area: 'chrome',
    level: bad ? 'warn' : 'info',
    type: 'chrome-changed',
    downloadId: delta.id,
    detail: `#${delta.id} ${Object.entries(change)
      .map(([k, v]) => `${k}=${typeof v === 'string' ? v.split(/[\\/]/).pop() : v}`)
      .join(', ')}`,
    data: change,
  });
}

async function onDownloadChanged(delta: Browser.downloads.DownloadDelta): Promise<void> {
  let job = await db.jobs.where('downloadId').equals(delta.id).first();
  // A tiny file can complete before its id is stored on the job: look again a moment later.
  if (!job && delta.state?.current) {
    await new Promise((r) => setTimeout(r, 400));
    job = await db.jobs.where('downloadId').equals(delta.id).first();
  }
  if (!job) {
    // A sidecar (subtitles) of a segmented job: free its blob once written.
    if (delta.state?.current === 'complete') {
      const [item] = await browser.downloads.search({ id: delta.id });
      if (item?.url.startsWith(`blob:${location.origin}`))
        void toOffscreen({ offscreen: 'revoke', url: item.url });
    }
    return;
  }
  if (delta.filename?.current) await patchJob(job.id, { path: delta.filename.current });
  const state = delta.state?.current;
  if (state === 'complete') {
    const [item] = await browser.downloads.search({ id: delta.id });
    const patch: Partial<Job> = {};
    if (item) {
      patch.path = item.filename;
      patch.bytes = { done: item.bytesReceived, total: item.bytesReceived };
    }
    await patchJob(job.id, patch);
    // An assembled file's blob (and its spool) is no longer needed once Chrome has written it.
    if (job.method !== 'browser' && job.url !== item?.url && item?.url.startsWith('blob:'))
      void toOffscreen({ offscreen: 'revoke', url: item.url, jobId: job.id });
    await finish(job.id, 'done');
  } else if (state === 'interrupted') {
    const [item] = await browser.downloads.search({ id: delta.id });
    if (job.state === 'canceled' || item?.error === 'USER_CANCELED') return;
    const error = item?.error ?? delta.error?.current ?? 'interrupted';
    // chrome.downloads can't send Referer/Origin (DNR doesn't reach it, `headers` refuses them):
    // a server refusal on a page that sent them → the parallel engine, which can.
    if (
      job.method === 'browser' &&
      /^SERVER_/.test(error) &&
      (job.headers.referer || job.headers.origin) &&
      !job.note
    ) {
      await db.jobs.update(job.id, {
        method: 'parallel',
        state: 'queued',
        note: `Switched to parallel download: the site refused Chrome's downloader (${error}) and needs the page's headers`,
        downloadId: undefined,
        updatedAt: Date.now(),
      });
      void logJob(job, 'switch', `browser → parallel (${error})`);
      // The refused attempt must not sit in Chrome's own list as a failed download, and the
      // next file from this host skips the attempt altogether.
      void browser.downloads.erase({ id: delta.id }).catch(() => {});
      void rememberRefusal(job.url);
      void pump();
      return;
    }
    // Chrome couldn't write our assembled file (disk full, …): its scratch copy goes too.
    if (job.method !== 'browser' && item?.url.startsWith('blob:'))
      void toOffscreen({ offscreen: 'revoke', url: item.url, jobId: job.id });
    if (await tryMirror(job, error)) return;
    await finish(job.id, 'failed', error);
  }
}

/**
 * Plan 101: YouTube served a direct file's first ranges and then refused the rest (HTTP 403,
 * seen on a Short in the owner's Chrome — the mid-file probe had passed). The same job carries
 * on over YouTube's stream route (SABR), from the start: one job, one file. Once only.
 */
async function tryYoutubeSabr(job: Job, error: string): Promise<boolean> {
  if (!job.choice || job.stream?.sabr || !/\b403\b/.test(error) || job.tabId === undefined)
    return false;
  const media = job.mediaId ? (await registryFor(job.tabId)).get(job.mediaId) : undefined;
  if (media?.site?.name !== 'youtube') return false;
  const input = job.choice as unknown as StartInput;
  let sel: StreamSelection | undefined;
  let why: string | undefined;
  try {
    const s = await resolveSabr(job.tabId, media.site.id);
    const got = s.sabr
      ? sabrSelection(youtubeChoice(media, input), s.sabr)
      : { why: s.error ?? 'no stream inputs' };
    sel = got.sel;
    why = got.why;
  } catch (e) {
    why = String(e);
  }
  if (!sel) {
    void logJob(job, 'switch', `youtube direct refused (${error}); SABR not possible: ${why}`);
    return false;
  }
  if (job.stream?.output) sel.output = job.stream.output;
  if (job.ruleId !== undefined) await removeHeaderRule(job.ruleId).catch(() => {});
  const size = Object.values(sel.sizes ?? {}).reduce((a, b) => a + b, 0);
  const patch: Partial<Job> = {
    state: 'queued',
    stream: sel,
    url: sel.sabr?.url ?? job.url,
    headers: { origin: 'https://www.youtube.com', referer: 'https://www.youtube.com/' },
    bytes: size ? { done: 0, total: size } : { done: 0 },
    note: `Fetched through YouTube's stream (SABR): YouTube refused the direct file half-way (${error})`,
    updatedAt: Date.now(),
  };
  await db.jobs.put({
    ...job,
    ...patch,
    downloadId: undefined,
    ruleId: undefined,
    parts: undefined,
    segments: undefined,
  } as Job);
  void logJob(job, 'switch', `youtube direct → SABR (${error})`);
  void pump();
  return true;
}

async function onOffscreen(m: FromOffscreen): Promise<void> {
  const job = await db.jobs.get(m.jobId);
  if (job?.state !== 'running') return;
  if (m.engine === 'failed') {
    if (await tryMirror(job, m.error)) return;
    if (await tryYoutubeSabr(job, m.error)) return;
    return finish(job.id, 'failed', m.error);
  }
  if (m.engine === 'hosts') {
    await widenHeaderRule(job.ruleId, m.hosts, job.headers);
    return;
  }
  // Assembled: Chrome writes the blob to disk; completion arrives via onDownloadChanged.
  try {
    // The rendition the player actually delivered names the file, not the one asked for.
    if (m.height) {
      const named = job.filename.replace(/\[\d{3,4}p\]/, `[${m.height}p]`);
      if (named !== job.filename) {
        job.filename = named;
        await patchJob(job.id, { filename: named });
      }
    }
    if (m.ext && !job.filename.endsWith(`.${m.ext}`)) {
      job.filename = `${job.filename.replace(/\.[a-z0-9]+$/i, '')}.${m.ext}`;
      await patchJob(job.id, { filename: job.filename });
    }
    const downloadId = await saveBlob(job, m.url);
    // Stored at once: a tiny file (a subtitle) can finish before the sidecars below are
    // started, and its completion is matched to the job by this id (plan 060).
    await patchJob(job.id, { downloadId });
    const extras: NonNullable<Job['extras']> = [];
    // Sidecars share the file's name without its extension (a subtitles-only save's "en.vtt").
    const base =
      m.ext && job.filename.endsWith(`.${m.ext}`)
        ? job.filename.slice(0, -(m.ext.length + 1))
        : job.filename.replace(/\.[a-z0-9]+$/i, '');
    for (const x of m.extras ?? []) {
      const filename = `${base}.${x.suffix}`;
      const id = await saveBlob({ ...job, filename }, x.url).catch(() => undefined);
      extras.push(id === undefined ? { filename } : { filename, downloadId: id });
    }
    if (extras.length) await patchJob(job.id, { extras });
  } catch (e) {
    await finish(job.id, 'failed', String(e));
  }
}

// --- controls ---
export async function pauseDownload(jobId: string): Promise<Job> {
  const job = await mustGet(jobId);
  if (job.method === 'record')
    throw new Error("a recording can't pause: stop it to save what was captured");
  if (job.state === 'running') {
    if (job.method === 'browser' && job.downloadId !== undefined)
      await browser.downloads.pause(job.downloadId);
    else await toOffscreen({ offscreen: 'stop', jobId, reason: 'pause' });
  }
  if (job.state === 'running' || job.state === 'queued') await patchJob(jobId, { state: 'paused' });
  void pump();
  return mustGet(jobId);
}

export async function resumeDownload(jobId: string): Promise<Job> {
  const job = await mustGet(jobId);
  if (job.state === 'paused') await patchJob(jobId, { state: 'queued' });
  await pump();
  return mustGet(jobId);
}

export async function cancelDownload(jobId: string): Promise<Job> {
  const job = await mustGet(jobId);
  if (!ACTIVE_STATES.includes(job.state)) return job;
  await patchJob(jobId, { state: 'canceled' });
  void logJob(job, 'canceled');
  if (job.method === 'browser' && job.downloadId !== undefined)
    await browser.downloads.cancel(job.downloadId).catch(() => {});
  if (job.method === 'parallel')
    await toOffscreen({ offscreen: 'stop', jobId, reason: 'cancel' }).catch(() => {});
  if (job.tabCapture)
    await toOffscreen({ offscreen: 'tabcapture-stop', job, discard: true }).catch(() => {});
  if (job.method === 'record') {
    await stopRecording(job, true);
    await toOffscreen({ offscreen: 'stop', jobId, reason: 'cancel' }).catch(() => {});
  }
  await removeHeaderRule(job.ruleId);
  void pump();
  void afterJob(job.tabId);
  return mustGet(jobId);
}

/** Failed or canceled → queued again from scratch (a fresh file). */
export async function retryDownload(jobId: string): Promise<Job> {
  const job = await mustGet(jobId);
  if (job.method === 'record') throw new Error('a recording is retried by recording again');
  if (job.state !== 'failed' && job.state !== 'canceled') return job;
  const fresh: Job = { ...job, state: 'queued', bytes: { done: 0 }, updatedAt: Date.now() };
  if (job.bytes.total !== undefined) fresh.bytes.total = job.bytes.total;
  delete fresh.error;
  delete fresh.downloadId;
  delete fresh.parts;
  delete fresh.ruleId;
  delete fresh.path;
  await db.jobs.put(fresh);
  await pump();
  return mustGet(jobId);
}

/** library.remove: forget a finished job (the file on disk stays). */
export async function removeDownload(jobId: string): Promise<{ removed: boolean }> {
  const job = await mustGet(jobId);
  if (ACTIVE_STATES.includes(job.state))
    throw new Error('cancel it first: the job is still active');
  await db.jobs.delete(jobId);
  return { removed: true };
}

/** library.diagnostics: the newest local diagnostics events. */
export async function diagnostics(limit = 500): Promise<DiagEvent[]> {
  return db.events
    .orderBy('id')
    .reverse()
    .limit(Math.min(200_000, Math.max(1, limit)))
    .toArray();
}

export async function listDownloads(): Promise<Job[]> {
  return db.jobs.orderBy('createdAt').toArray();
}

async function mustGet(jobId: string): Promise<Job> {
  const job = await db.jobs.get(jobId);
  if (!job) throw new Error(`no job ${jobId}`);
  return job;
}

/**
 * After a worker restart: browser downloads keep running in Chrome (just resume watching);
 * parallel jobs keep running in the offscreen document unless it is gone (then requeue).
 */
async function reconcile(): Promise<void> {
  const running = await db.jobs.where('state').equals('running').toArray();
  if (!running.length) return void pump();
  const contexts = await browser.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT' as Browser.runtime.ContextType],
  });
  const alive: string[] = contexts.length
    ? ((await browser.runtime
        .sendMessage({ offscreen: 'status' } satisfies ToOffscreen)
        .catch(() => [])) as string[])
    : [];
  for (const j of running) {
    if (j.method === 'browser') {
      watchProgress();
      if (j.downloadId !== undefined) {
        const [item] = await browser.downloads.search({ id: j.downloadId });
        if (item?.state === 'complete')
          await onDownloadChanged({ id: j.downloadId, state: { current: 'complete' } });
      }
    } else if (j.method !== 'record' && !alive.includes(j.id) && j.downloadId === undefined) {
      await patchJob(j.id, { state: 'queued' });
    } else if (
      j.method === 'record' &&
      (j.stream || j.tabCapture) &&
      !alive.includes(j.id) &&
      j.downloadId === undefined
    ) {
      // A live recording lived in the offscreen document that is gone: it can't resume.
      await finish(j.id, 'failed', 'The recording stopped: the engine restarted. Record again.');
    }
  }
  void pump();
}

// --- YouTube (plan 030): exact files when YouTube allows it, else record the player ---
/** A YouTube job for a ready selection (direct files or SABR), logged with how it was chosen. */
async function youtubeJob(
  tabId: number,
  media: Media,
  page: PageInfo,
  input: StartInput,
  choice: ReturnType<typeof youtubeChoice>,
  sel: StreamSelection,
  note: string | undefined,
  log: { detail: string } & Record<string, unknown>,
): Promise<Job> {
  const settings = await getSettings();
  const output = outputFor(input, settings.download);
  if (output) sel.output = output;
  const title = media.title ?? page.title ?? 'video';
  const ext = choice.subtitlesOnly
    ? (choice.subtitleFormat ?? 'vtt')
    : extFor(output, choice.audioOnly);
  const h = choice.audioOnly || !choice.rendition ? undefined : shortSide(choice.rendition);
  const language =
    choice.audio && !choice.subtitlesOnly
      ? languageLabel(choice.audio.lang, choice.audio.name)
      : undefined;
  const now = Date.now();
  const job: Job = {
    id: crypto.randomUUID(),
    createdAt: now,
    updatedAt: now,
    state: 'queued',
    kind: media.kind,
    method: 'parallel',
    url: sel.sabr ? sel.sabr.url : (sel.video ?? sel.audio?.uri ?? sel.subtitles?.[0]?.url ?? ''),
    // SABR requests must look like the player's own (DNR sets them on our fetches).
    headers: sel.sabr
      ? { origin: 'https://www.youtube.com', referer: 'https://www.youtube.com/' }
      : {},
    filename:
      input.filename ??
      renderFilename(settings.download.filenameTemplate, {
        title,
        ext,
        ...(h ? { height: h } : {}),
        ...(language ? { language } : {}),
      }),
    tabId,
    mediaId: media.id,
    title,
    page: { ...page },
    bytes: { done: 0 },
    attempts: 0,
    stream: sel,
  };
  Object.assign(job, placeOf(input));
  if (!sel.sabr) job.choice = JSON.parse(JSON.stringify(input)) as Record<string, unknown>;
  const size = Object.values(sel.sizes ?? {}).reduce((a, b) => a + b, 0);
  if (size) job.bytes.total = size;
  if (media.duration !== undefined) job.duration = media.duration;
  if (note) job.note = note;
  await db.jobs.add(job);
  const { detail, ...rest } = log;
  void logJob(job, 'start', detail, {
    ...rest,
    stream: streamFacts(sel),
    filename: job.filename,
    media: summary(media),
    input: { ...input },
  });
  void pump();
  return job;
}

async function youtubeDownload(
  tabId: number,
  media: Media,
  page: PageInfo,
  input: StartInput,
): Promise<Job> {
  if (media.live)
    throw new Error('Live YouTube streams: record them from the page (not yet automatic)');
  const choice = youtubeChoice(media, input);
  const yt = (await getSettings()).youtube;
  // Plan 073: Settings no longer offers recording; an old saved "record" or "direct" is Automatic.
  const saved = yt.route === 'record' || yt.route === 'direct' ? 'auto' : yt.route;
  const route = input.route ?? saved;
  let why = 'recording was asked for';
  if (route !== 'record') {
    // `sabr` (plan 081) skips the ANDROID_VR attempt.
    const resolved: Awaited<ReturnType<typeof resolveDirect>> =
      route === 'sabr'
        ? { id: '', error: 'SABR asked for' }
        : await resolveDirect(tabId, media.site?.id ?? '');
    const direct = resolved.formats
      ? await directSelection(choice, resolved.formats, resolved.captions)
      : { why: resolved.error ?? 'no direct formats' };
    if (direct.sel)
      return youtubeJob(tabId, media, page, input, choice, direct.sel, direct.note, {
        detail: 'youtube direct (ANDROID_VR formats from the page)',
        formats: resolved.formats?.length,
      });
    why = direct.why ?? 'direct download unavailable';
    diag({
      area: 'job',
      level: 'warn',
      type: 'route',
      tabId,
      mediaId: media.id,
      url: page.url,
      detail: `youtube direct not used: ${why}`,
      data: { route, formats: resolved.formats?.length, error: resolved.error },
    });
    if (choice.subtitlesOnly) throw new Error(`YouTube captions: ${why}`);
    // Plan 081: YouTube's own stream protocol, from the page — no playback, no reload.
    const s = await resolveSabr(tabId, media.site?.id ?? '');
    const got = s.sabr ? sabrSelection(choice, s.sabr) : { why: s.error ?? 'no stream inputs' };
    if (got.sel)
      return youtubeJob(
        tabId,
        media,
        page,
        input,
        choice,
        got.sel,
        `Fetched through YouTube's stream (SABR): ${why}`,
        {
          detail: 'youtube SABR (the page player\u2019s stream)',
          poToken: !!s.sabr?.requestBody,
        },
      );
    diag({
      area: 'job',
      level: 'warn',
      type: 'route',
      tabId,
      mediaId: media.id,
      url: page.url,
      detail: `youtube SABR not used: ${got.why}`,
    });
    why = `${why}; SABR: ${got.why}`;
    // Plan 073/081 (msg 066/081): no recording behind the person's back — it reloads the page
    // and plays the video through. Only an explicit "record" route still records.
    throw new Error(`YouTube download: ${why}`);
  }
  const recording = await recordDownload(tabId, {
    mediaId: media.id,
    speed: yt.recordSpeed,
    ...(choice.rendition ? { renditionId: choice.rendition.id } : {}),
    ...(input.filename ? { filename: input.filename } : {}),
    ...(choice.audioOnly
      ? { only: 'audio' as const }
      : choice.videoOnly
        ? { only: 'video' as const }
        : {}),
    ...(choice.audio?.lang && !choice.audio.isDefault ? { audioLang: choice.audio.lang } : {}),
    ...(input.container ? { container: input.container } : {}),
    ...(input.audioFormat ? { audioFormat: input.audioFormat } : {}),
    ...(input.folder !== undefined ? { folder: input.folder } : {}),
    ...(input.saveAs !== undefined ? { saveAs: input.saveAs } : {}),
  });
  await patchJob(recording.id, { note: `Recording the player: ${why}` });
  return mustGet(recording.id);
}

// --- MSE recording (plan 010) ---
/** downloads.record */
export async function recordDownload(tabId: number, input: RecordInput): Promise<Job> {
  const settings = await getSettings();
  const { filenameTemplate } = settings.download;
  const output = outputFor({ ...input, audioOnly: input.only === 'audio' }, settings.download);
  input = {
    ...input,
    speed: input.speed ?? settings.recording.speed,
    fromStart: input.fromStart ?? settings.recording.fromStart,
    ...(output ? { output } : {}),
  };
  return startRecording(tabId, input, (title, height) =>
    renderFilename(filenameTemplate, {
      title,
      ext: extFor(output, input.only === 'audio'),
      ...(height && input.only !== 'audio' ? { height } : {}),
    }),
  );
}

/** downloads.capture */
export async function captureDownload(tabId: number, input: CaptureInput): Promise<Job> {
  const { filenameTemplate } = (await getSettings()).download;
  return startCapture(tabId, input, (title, ext) =>
    renderFilename(filenameTemplate, { title, ext }),
  );
}

/**
 * downloads.captureTab (plan 027): record a whole tab. `streamId` comes from
 * chrome.tabCapture.getMediaStreamId in the popup, which needs the user's click.
 */
export async function captureTab(tabId: number, streamId: string, title?: string): Promise<Job> {
  const settings = await getSettings();
  const tab = await browser.tabs.get(tabId);
  const name = title ?? tab.title ?? 'tab';
  const now = Date.now();
  const job: Job = {
    id: crypto.randomUUID(),
    createdAt: now,
    updatedAt: now,
    state: 'running',
    kind: 'element',
    method: 'record',
    url: tab.url ?? '',
    headers: {},
    filename: renderFilename(settings.download.filenameTemplate, { title: name, ext: 'webm' }),
    tabId,
    title: name,
    page: { ...(tab.url ? { url: tab.url } : {}), ...(tab.title ? { title: tab.title } : {}) },
    bytes: { done: 0 },
    attempts: 1,
    note: 'Recording the whole tab, picture and sound, in real time',
    tabCapture: true,
  };
  await db.jobs.add(job);
  void logJob(job, 'start');
  const r = (await toOffscreen({ offscreen: 'tabcapture', jobId: job.id, streamId })) as {
    ok: boolean;
    error?: string;
  };
  if (!r?.ok) {
    await finish(job.id, 'failed', r?.error ?? 'tab capture did not start');
    throw new Error(r?.error ?? 'tab capture did not start');
  }
  return job;
}

/** downloads.stop: finish a recording now and save what was captured. */
export async function stopDownload(jobId: string): Promise<Job> {
  const job = await mustGet(jobId);
  if (job.method !== 'record') throw new Error('only recordings stop; use cancel or pause');
  if (job.state === 'running') {
    // Live HLS records in the offscreen engine; MSE recordings in the page's recorder frame.
    if (job.tabCapture) await toOffscreen({ offscreen: 'tabcapture-stop', job });
    else if (job.stream) await toOffscreen({ offscreen: 'stop', jobId, reason: 'finish' });
    else await stopRecording(job);
  }
  return mustGet(jobId);
}

async function assemble(job: Job): Promise<void> {
  await toOffscreen({ offscreen: 'assemble', job });
}

export function startEngine(): void {
  watchLinkTabs();
  // A speed limit changed in Settings or the popup reaches running jobs at once (plan 044).
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.settings) return;
    void (async () => {
      const contexts = await browser.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT' as Browser.runtime.ContextType],
      });
      if (!contexts.length) return;
      const { speedLimitKb } = (await getSettings()).download;
      await browser.runtime
        .sendMessage({ offscreen: 'limit', speedLimit: speedLimitKb * 1000 } satisfies ToOffscreen)
        .catch(() => {});
    })();
  });
  browser.downloads.onChanged.addListener((d) => {
    logChromeChange(d);
    void onDownloadChanged(d);
  });
  browser.downloads.onCreated.addListener((created) => {
    void (async () => {
      // Ours is known once download() has returned its id (or Chrome has filled byExtensionId).
      await new Promise((r) => setTimeout(r, 500));
      const item =
        (await browser.downloads.search({ id: created.id }).catch(() => []))[0] ?? created;
      const ours =
        ourDownloads.has(item.id) ||
        item.byExtensionId === browser.runtime.id ||
        item.url.startsWith(`blob:${location.origin}`);
      const by = ours
        ? 'by Downloader Extension'
        : item.byExtensionId
          ? `by another extension (${item.byExtensionName ?? item.byExtensionId})`
          : 'by Chrome / the page (not Downloader Extension)';
      diag({
        area: 'chrome',
        level: 'info',
        type: 'chrome-created',
        downloadId: item.id,
        url: item.referrer || item.url,
        detail: `#${item.id} ${by}: ${item.mime || 'no type'}${item.totalBytes > 0 ? `, ${item.totalBytes} B` : ''}`,
        data: {
          url: logUrl(item.finalUrl || item.url),
          filename: item.filename || undefined,
          mime: item.mime,
          ours,
          state: item.state,
        },
      });
    })();
  });
  browser.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
    if (!isRecorderMessage(msg)) return undefined;
    void onRecorderMessage(msg, sender, assemble).then(sendResponse, () => sendResponse(null));
    return true;
  });
  watchRecordedTabs(async (jobId) => {
    const job = await db.jobs.get(jobId);
    if (job?.state === 'running') await assemble(job);
  });
  // Plan 081: a SABR fetch that stalled or was refused asks for fresh inputs (a newer PO token)
  // from the video's page, and resumes from where it stopped.
  browser.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse) => {
    const jobId = (msg as { sabrRefresh?: unknown } | null)?.sabrRefresh;
    if (typeof jobId !== 'string') return undefined;
    void (async () => {
      const job = await db.jobs.get(jobId);
      const videoId = job?.mediaId
        ? (await registryFor(job.tabId ?? -1)).get(job.mediaId)?.site?.id
        : undefined;
      if (!job || job.tabId === undefined || !videoId) return { error: 'the video page is gone' };
      const r = await resolveSabr(job.tabId, videoId);
      diag({
        area: 'job',
        level: r.sabr ? 'info' : 'warn',
        type: 'step',
        jobId,
        tabId: job.tabId,
        detail: r.sabr
          ? 'SABR: fresh inputs from the page, resuming'
          : `SABR refresh failed: ${r.error}`,
      });
      return r.sabr ? { sabr: r.sabr } : { error: r.error ?? 'no inputs' };
    })().then(sendResponse, (e) => sendResponse({ error: String(e) }));
    return true;
  });
  browser.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse) => {
    if (!isFromOffscreen(msg)) return undefined;
    // `hosts` waits for the reply: the offscreen fetch must not start before the rule covers it.
    void onOffscreen(msg).finally(() => sendResponse(true));
    return true;
  });
  void reconcile();
}
