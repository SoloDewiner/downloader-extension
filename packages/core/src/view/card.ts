// What the popup shows for one detected Media (plan 012): a card's title, chips, the choices
// a download can make, and the one-click default. Pure, so it is unit-tested and the board
// page renders exactly what the popup does.
import {
  type Evidence,
  type Media,
  type Rendition,
  shortSide,
  type Track,
} from '../detect/model.ts';
import { ACTIVE_STATES, type Job } from '../download/job.ts';
import { contentTypeOf, extensionOfMedia } from './filter.ts';

export type Tone = 'primary' | 'success' | 'warning' | 'info' | 'destructive' | 'muted';
export type KindHue = 'file' | 'stream' | 'live' | 'record' | 'site';

export interface Chip {
  label: string;
  tone: Tone;
}

export interface Choice {
  id: string;
  label: string;
  /** Second line: codec, size, bitrate… */
  detail?: string;
  /** Bytes, when known or estimated. */
  size?: number;
  estimated?: boolean;
  /** RFC 6381 codecs of an audio track: what "Automatic" keeps it as (Opus → .opus). */
  codecs?: string;
}

/** One line of "About this video": what it is, in words. */
export interface Fact {
  label: string;
  value: string;
}

export type Mode = 'both' | 'video' | 'audio';

/** How this Media gets saved, in the user's words. */
export type Action = 'download' | 'record' | 'capture' | 'live' | 'none';

export interface Card {
  id: string;
  /** What it is (plans 057, 059): video, audio, image or subtitle. */
  content?: 'video' | 'audio' | 'image' | 'subtitle';
  title: string;
  /** Host, or "YouTube". */
  source: string;
  hue: KindHue;
  thumbnail?: string;
  /** seconds */
  duration?: number;
  chips: Chip[];
  /** The best quality in one line: "1920×1080 · 60 fps · H.264 · 7.5 Mbps" (plan 040). */
  summary?: string;
  /** Everything known about the file, for "About this video" (plan 040). */
  facts: Fact[];
  action: Action;
  /** Why it can't be saved (DRM). */
  blocked?: string;
  videos: Choice[];
  /**
   * The quality row (plan 039): one choice per quality label, best first — where a quality
   * comes in several codecs, the highest-bitrate one; every codec stays in `videos`.
   */
  quick: Choice[];
  audios: Choice[];
  subtitles: Choice[];
  modes: Mode[];
  /** The engine writes this file itself, so its type can be chosen (plan 042). */
  outputs: boolean;
  /** A single direct file: nothing to ask before downloading it as it is. */
  plain: boolean;
  /** The file's own type when it is a direct file ("mp4"). */
  fileType?: string;
  /** What one click saves. */
  best: { videoId?: string; audioId?: string; label: string; size?: number };
  /** The newest job for this Media, if any. */
  job?: Job;
}

export function formatBytes(n?: number): string | undefined {
  if (!n || n <= 0) return undefined;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export function formatDuration(s?: number): string | undefined {
  if (s === undefined || !Number.isFinite(s)) return undefined;
  const t = Math.round(s);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = t % 60;
  const ss = String(sec).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export function codecName(c?: string): string | undefined {
  if (!c) return undefined;
  if (/^(avc|h264)/i.test(c)) return 'H.264';
  if (/^(hvc|hev)/i.test(c)) return 'HEVC';
  if (/^vp0?9/i.test(c)) return 'VP9';
  if (/^vp0?8/i.test(c)) return 'VP8';
  if (/^av01/i.test(c)) return 'AV1';
  if (/^mp4a/i.test(c)) return 'AAC';
  if (/opus/i.test(c)) return 'Opus';
  return c.split('.')[0]?.toUpperCase();
}

const kbps = (b?: number) => (b ? `${Math.round(b / 1000)} kbps` : undefined);
const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' · ') || undefined;

export function videoChoice(r: Rendition): Choice {
  const fps = r.fps && r.fps > 30 ? String(Math.round(r.fps)) : '';
  const p = shortSide(r);
  const label = p ? `${p}p${fps}${r.hdr ? ' HDR' : ''}` : 'Video';
  const c: Choice = { id: r.id, label };
  const dims = r.width && r.height ? `${r.width}×${r.height}` : undefined;
  const detail = join(codecName(r.codecs), dims, kbps(r.bandwidth));
  if (detail) c.detail = detail;
  if (r.size) c.size = r.size;
  else if (r.estimatedSize) {
    c.size = r.estimatedSize;
    c.estimated = true;
  }
  return c;
}

const LANG: Record<string, string> = {
  en: 'English',
  fa: 'Persian',
  de: 'German',
  fr: 'French',
  es: 'Spanish',
  ar: 'Arabic',
  ja: 'Japanese',
  ko: 'Korean',
  zh: 'Chinese',
  ru: 'Russian',
  tr: 'Turkish',
  it: 'Italian',
  pt: 'Portuguese',
  hi: 'Hindi',
};
export const langName = (l?: string) => (l ? (LANG[l.split('-')[0] ?? ''] ?? l) : undefined);

export function trackChoice(t: Track): Choice {
  // A manifest that names a track by its language code ("en") is saying nothing: use the word.
  const bare = !t.name || /^[a-z]{2,3}(-[A-Za-z0-9]+)?$/.test(t.name);
  const label =
    (bare ? langName(t.lang ?? t.name) : t.name) ??
    t.name ??
    (t.type === 'audio' ? 'Audio' : 'Subtitles');
  const c: Choice = { id: t.id, label };
  if (t.type === 'audio' && t.codecs) c.codecs = t.codecs;
  const named = !bare;
  const audioExtra = t.type === 'audio' && !/kbps/.test(label);
  const detail = join(
    named && langName(t.lang) !== label ? langName(t.lang) : undefined,
    audioExtra ? codecName(t.codecs) : undefined,
    audioExtra ? kbps(t.bandwidth) : undefined,
  );
  if (detail) c.detail = detail;
  return c;
}

function hostOf(url?: string): string {
  try {
    return url ? new URL(url).hostname.replace(/^www\./, '') : '';
  } catch {
    return '';
  }
}

const KIND_LABEL: Record<string, string> = {
  hls: 'HLS',
  dash: 'DASH',
  smooth: 'Smooth',
  mse: 'Stream',
  element: 'Player',
  canvas: 'Canvas',
  webrtc: 'Call',
};

const TYPE_WORDS: Record<string, string> = {
  hls: 'HLS stream — its pieces are joined into one file',
  dash: 'DASH stream — its pieces are joined into one file',
  smooth: 'Smooth Streaming — its pieces are joined into one file',
  mse: 'Streamed player — recorded while it plays',
  element: 'Video player on the page',
  canvas: 'Drawn on a canvas — captured from the screen picture',
  webrtc: 'Live call (WebRTC) — captured while it runs',
};
const VIA_WORDS: Record<Evidence['via'], string> = {
  network: 'network request',
  element: 'video element',
  hook: 'the player itself',
  config: 'player settings on the page',
  dom: 'a link on the page',
  probe: 'file check',
};
const rate = (b?: number) =>
  b
    ? b >= 1_000_000
      ? `${(b / 1_000_000).toFixed(1)} Mbps`
      : `${Math.round(b / 1000)} kbps`
    : undefined;
const uniq = (a: (string | undefined)[]) => [...new Set(a.filter((x): x is string => !!x))];

/** What is known about a Media, in words (plan 040: more information about each listed file). */
/**
 * A DASH/Smooth stream with qualities and no sound set has no sound at all (plan 028: an
 * Instagram reel with licensed music, `has_audio: false`). HLS can't tell: sound is often
 * inside the variants.
 */
export const silentStream = (m: Media): boolean =>
  (m.kind === 'dash' || m.kind === 'smooth') &&
  m.renditions.length > 0 &&
  !m.tracks.some((t) => t.type === 'audio');

export function factsFor(media: Media): { summary?: string; facts: Fact[] } {
  const primary = media.sources[0];
  const top = media.renditions[0];
  const audio = media.tracks.filter((t) => t.type === 'audio');
  const subs = media.tracks.filter((t) => t.type === 'subtitle');
  const facts: Fact[] = [];
  const add = (label: string, value?: string) => {
    if (value) facts.push({ label, value });
  };
  const container = primary?.container?.toUpperCase();
  add(
    'Type',
    media.site?.name === 'youtube'
      ? 'YouTube video'
      : media.live
        ? 'Live stream — recorded while it runs'
        : media.kind === 'file'
          ? `Direct file${container ? ` (${container})` : ''}`
          : (TYPE_WORDS[media.kind] ?? media.kind),
  );
  const dims = top?.width && top.height ? `${top.width}×${top.height}` : undefined;
  const fps = top?.fps ? `${Math.round(top.fps)} fps` : undefined;
  add(
    'Best picture',
    join(
      dims ?? (top && shortSide(top) ? `${shortSide(top)}p` : undefined),
      fps,
      top?.hdr ? 'HDR' : undefined,
    ),
  );
  const heights = uniq(
    media.renditions.map((r) => (shortSide(r) ? `${shortSide(r)}p` : undefined)),
  );
  if (heights.length > 1)
    add('Qualities', `${heights.length} — ${heights.at(-1)} to ${heights[0]}`);
  add('Video format', uniq(media.renditions.map((r) => codecName(r.codecs))).join(', '));
  add('Bitrate', rate(top?.bandwidth));
  add('Sound format', uniq(audio.map((t) => codecName(t.codecs))).join(', '));
  if (silentStream(media)) add('Sound', 'none — the site serves this video without sound');
  const langs = uniq(audio.map((t) => langName(t.lang)));
  if (audio.length > 1 || langs.length)
    add('Sound tracks', join(String(audio.length), langs.join(', ')));
  add('Subtitles', uniq(subs.map((t) => t.name ?? langName(t.lang))).join(', '));
  add('Length', formatDuration(media.duration));
  const size = top?.size ?? top?.estimatedSize ?? primary?.size;
  add(
    'Size',
    size
      ? `${top?.estimatedSize && !top.size ? 'about ' : ''}${formatBytes(size)}${top ? ' at best quality' : ''}`
      : undefined,
  );
  add('Server says', primary?.mime);
  add(
    'Found by',
    uniq(media.sources.flatMap((s) => s.evidence.map((e) => VIA_WORDS[e.via]))).join(', '),
  );
  if (media.sources.length > 1)
    add('Copies', `${media.sources.length} addresses of the same video`);
  add('From', hostOf(primary?.url));
  if (media.drm) add('Protection', 'DRM — plays here, cannot be saved');
  const summary = join(
    dims,
    top?.fps && top.fps > 30 ? fps : undefined,
    codecName(top?.codecs),
    rate(top?.bandwidth),
    top?.hdr ? 'HDR' : undefined,
  );
  return summary ? { summary, facts } : { facts };
}

/**
 * Several encodes at one resolution and codec (plan 071: an Instagram reel lists "1080p" five
 * times, 3.5 down to 0.36 Mbit/s) are all real and all stay — each named by its bitrate, so no
 * two rows read the same. Different codecs at one resolution are told apart by their detail
 * line, as before.
 */
export function tellApart(videos: Choice[], renditions: Rendition[]): Choice[] {
  const key = (i: number) => `${videos[i]?.label}|${codecName(renditions[i]?.codecs) ?? ''}`;
  const count = new Map<string, number>();
  for (let i = 0; i < videos.length; i++) count.set(key(i), (count.get(key(i)) ?? 0) + 1);
  return videos.map((v, i) => {
    const r = renditions[i];
    if ((count.get(key(i)) ?? 0) < 2 || !r?.bandwidth) return v;
    return { ...v, label: `${v.label} · ${rate(r.bandwidth)}` };
  });
}

export function cardFor(media: Media, jobs: Job[] = [], pageTitle?: string): Card {
  const primary = media.sources[0];
  const site = media.site?.name;
  const live = !!media.live;
  const kind = media.kind;
  const recorded = kind === 'mse' || kind === 'canvas' || kind === 'webrtc';
  const hue: KindHue = site
    ? 'site'
    : live
      ? 'live'
      : kind === 'file'
        ? 'file'
        : recorded
          ? 'record'
          : 'stream';
  const action: Action = media.drm
    ? 'none'
    : live
      ? 'live'
      : kind === 'canvas' || kind === 'webrtc'
        ? 'capture'
        : kind === 'mse' && !site
          ? 'record'
          : 'download';
  const chips: Chip[] = [];
  if (media.drm) chips.push({ label: 'DRM', tone: 'destructive' });
  if (site === 'youtube') chips.push({ label: 'YouTube', tone: 'destructive' });
  if (live) chips.push({ label: 'LIVE', tone: 'destructive' });
  if (!site) {
    const label =
      kind === 'file' ? (primary?.container?.toUpperCase() ?? 'File') : (KIND_LABEL[kind] ?? kind);
    chips.push({ label, tone: kind === 'file' ? 'info' : 'primary' });
  }
  const videos = tellApart(media.renditions.map(videoChoice), media.renditions);
  // The row keeps one entry per resolution (the list below it has every encode).
  const plainLabel = (v: Choice) => v.label.split(' · ')[0] as string;
  const quick = videos
    .filter((v, i) => videos.findIndex((x) => plainLabel(x) === plainLabel(v)) === i)
    .map((v) => (v.label === plainLabel(v) ? v : { ...v, label: plainLabel(v) }));
  const audios = media.tracks.filter((t) => t.type === 'audio').map(trackChoice);
  const subtitles = media.tracks.filter((t) => t.type === 'subtitle').map(trackChoice);
  const top = media.renditions[0];
  const h = top && shortSide(top);
  if (h) {
    chips.push({
      label: h >= 2160 ? '4K' : h >= 1440 ? '2K' : h >= 720 ? 'HD' : 'SD',
      tone: 'success',
    });
  }
  if (subtitles.length) chips.push({ label: 'CC', tone: 'muted' });
  const about = factsFor(media);
  // Plan 073 (msg 083): what can only be captured while it plays says so before the click.
  if (action === 'capture')
    about.facts.unshift({
      label: 'How',
      value: 'Captured while it plays — takes as long as the video; the page is never reloaded',
    });
  // A direct file the muxer can read can also be saved as sound/picture only, or another type.
  const fileType = kind === 'file' ? primary?.container : undefined;
  const convertible = !!fileType && ['mp4', 'mov', 'webm', 'mkv'].includes(fileType);
  // Streams and site videos are written by the muxer: any of them can be saved as sound or
  // picture only, with or without a list of qualities.
  const separable = action === 'download' && (kind === 'file' ? convertible : true);
  const modes: Mode[] = media.drm
    ? []
    : separable && !silentStream(media)
      ? ['both', 'video', 'audio']
      : ['both'];
  const outputs = action === 'download' && (kind === 'file' ? convertible : true);
  const defaultAudio =
    media.tracks.find((t) => t.type === 'audio' && t.isDefault) ??
    media.tracks.find((t) => t.type === 'audio');
  const size = top?.size ?? top?.estimatedSize ?? primary?.size;
  const best: Card['best'] = {
    label:
      top && shortSide(top) ? `${shortSide(top)}p` : (primary?.container?.toUpperCase() ?? 'Best'),
  };
  if (top) best.videoId = top.id;
  if (defaultAudio) best.audioId = defaultAudio.id;
  if (size) best.size = size;
  const content = contentTypeOf(media);
  if (content === 'image') return imageCard(media, jobs, pageTitle);
  if (content === 'subtitle' && kind === 'file') return subtitleCard(media, jobs, pageTitle);
  const card: Card = {
    id: media.id,
    content: contentTypeOf(media),
    title: media.title ?? pageTitle ?? (hostOf(primary?.url) || 'Video'),
    source: site === 'youtube' ? 'YouTube' : hostOf(primary?.url) || 'this page',
    hue,
    chips,
    facts: about.facts,
    action,
    videos,
    quick,
    audios,
    subtitles,
    modes,
    outputs,
    plain: kind === 'file',
    best,
  };
  if (fileType) card.fileType = fileType;
  if (about.summary) card.summary = about.summary;
  if (media.thumbnail) card.thumbnail = media.thumbnail;
  if (media.duration !== undefined) card.duration = media.duration;
  if (media.drm) card.blocked = 'Protected (DRM): it plays here but cannot be saved.';
  const job = jobs
    .filter((j) => j.mediaId === media.id)
    .sort((a, b) => b.createdAt - a.createdAt)[0];
  if (job) card.job = job;
  return card;
}

/** An image (plan 059): its type and pixel size, the picture itself as the thumbnail. */
function imageCard(media: Media, jobs: Job[], pageTitle?: string): Card {
  const primary = media.sources[0];
  const ext = extensionOfMedia(media) || primary?.mime?.split('/')[1] || 'image';
  const type = ext === 'jpeg' ? 'JPG' : ext.toUpperCase();
  const r = media.renditions[0];
  const dims = r?.width && r.height ? `${r.width}×${r.height}` : undefined;
  const gif = ext === 'gif';
  const chips: Chip[] = [{ label: gif ? 'GIF' : type, tone: 'info' }];
  if (media.site?.name) chips.unshift({ label: siteLabel(media.site.name), tone: 'primary' });
  const facts: Fact[] = [
    { label: 'Type', value: gif ? 'Animated image (GIF)' : `Image (${type})` },
  ];
  if (dims) facts.push({ label: 'Size', value: `${dims} px` });
  if (primary?.size) facts.push({ label: 'File', value: formatBytes(primary.size) ?? '' });
  const host = hostOf(primary?.url);
  if (host) facts.push({ label: 'Host', value: host });
  const card: Card = {
    id: media.id,
    content: 'image',
    title: media.title ?? pageTitle ?? (host || 'Image'),
    source: media.site?.name ? siteLabel(media.site.name) : host || 'this page',
    hue: 'file',
    chips,
    facts,
    action: 'download',
    videos: [],
    quick: [],
    audios: [],
    subtitles: [],
    modes: ['both'],
    outputs: false,
    plain: true,
    fileType: gif ? 'gif' : ext === 'jpeg' ? 'jpg' : ext,
    best: { label: dims ?? type, ...(primary?.size ? { size: primary.size } : {}) },
  };
  if (dims) card.summary = `${dims} · ${type}`;
  const thumb = media.thumbnail ?? primary?.url;
  if (thumb) card.thumbnail = thumb;
  const job = jobs
    .filter((j) => j.mediaId === media.id)
    .sort((a, b) => b.createdAt - a.createdAt)[0];
  if (job) card.job = job;
  return card;
}

/** A subtitle file on its own (plan 060): its format and language, one plain download. */
function subtitleCard(media: Media, jobs: Job[], pageTitle?: string): Card {
  const primary = media.sources[0];
  const ext = extensionOfMedia(media) || (primary?.mime === 'application/x-subrip' ? 'srt' : 'vtt');
  const type = ext.toUpperCase();
  const host = hostOf(primary?.url);
  const card: Card = {
    id: media.id,
    content: 'subtitle',
    title: media.title ?? (pageTitle ? `${pageTitle} — subtitles` : 'Subtitles'),
    source: host || 'this page',
    hue: 'file',
    chips: [
      { label: type, tone: 'info' },
      { label: 'CC', tone: 'muted' },
    ],
    facts: [
      { label: 'Type', value: `Subtitles (${type})` },
      ...(host ? [{ label: 'Host', value: host }] : []),
    ],
    action: 'download',
    videos: [],
    quick: [],
    audios: [],
    subtitles: [],
    modes: ['both'],
    outputs: false,
    plain: true,
    fileType: ext,
    best: { label: type, ...(primary?.size ? { size: primary.size } : {}) },
  };
  const job = jobs
    .filter((j) => j.mediaId === media.id)
    .sort((a, b) => b.createdAt - a.createdAt)[0];
  if (job) card.job = job;
  return card;
}

const siteLabel = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

const RUNNING = ['running', 'queued', 'paused'];

/**
 * A job with no card on the page in front (plan 126): its own compact card, so a download
 * started on a tab that is now closed still shows in the popup instead of vanishing. The
 * recording case below is the same shape.
 */
export function jobCard(job: Job): Card {
  let source = '';
  try {
    source = new URL(job.page?.url ?? job.url).hostname.replace(/^www\./, '');
  } catch {}
  const card: Card = {
    id: job.mediaId ?? job.id,
    title: job.title ?? job.filename,
    source,
    hue: 'record',
    chips: [],
    facts: [],
    action: job.method === 'record' ? 'record' : 'download',
    videos: [],
    quick: [],
    audios: [],
    subtitles: [],
    modes: ['both'],
    outputs: false,
    plain: false,
    best: { label: 'Recording' },
    job,
  };
  if (job.page?.thumbnail) card.thumbnail = job.page.thumbnail;
  return card;
}

/**
 * The page title without its site's tail: "Big Buck Bunny | Videos & Movies on Vimeo" →
 * "Big Buck Bunny", when the last part names the site the media comes from (plan 063).
 */
export function siteless(title: string, media: Media): string {
  const brands = media.sources
    .map((s) => hostOf(s.url).split('.').at(-2) ?? '')
    .map((b) => b.replace(/cdn$|^cdn/, ''))
    .filter((b) => b.length >= 3);
  // Plan 102: archive.org writes "Big Buck Bunny : Free Download, Borrow, and Streaming :
  // Internet Archive" — the site's tail, then a stock phrase before it.
  let out = title;
  for (let named = false; ; ) {
    const cut = [...out.matchAll(/\s+[|\-–—·:]\s+/g)].at(-1);
    if (cut?.index === undefined) return out;
    const tail = out.slice(cut.index + cut[0].length).toLowerCase();
    const site = tail.length <= 40 && brands.some((b) => tail.includes(b));
    const stock =
      named && /\b(free download|streaming|watch (online|free)|full movie)\b/.test(tail);
    if (!site && !stock) return out;
    const head = out.slice(0, cut.index).trim();
    if (!head) return out;
    out = head;
    named = true;
  }
}

/**
 * Cards in the order the popup lists them: savable and longest first, DRM last.
 * `tabId`: a recording reloads its page, and the reloaded player is a NEW Media (a new blob
 * address) — the running recording of this tab then belongs to the card that records, or the
 * person who pressed Record sees nothing happen (found by the scenario sweep, plan 053).
 */
export function cardsFor(
  medias: Media[],
  jobs: Job[] = [],
  pageTitle?: string,
  tabId?: number,
): Card[] {
  const cards = medias.map((m) => cardFor(m, jobs, pageTitle && siteless(pageTitle, m)));
  if (tabId !== undefined) {
    const known = new Set(medias.map((m) => m.id));
    const orphans = jobs
      .filter(
        (j) =>
          j.tabId === tabId &&
          j.method === 'record' &&
          !j.tabCapture &&
          !(j.mediaId && known.has(j.mediaId)),
      )
      .sort((a, b) => b.createdAt - a.createdAt);
    const live = orphans.find((j) => RUNNING.includes(j.state)) ?? orphans[0];
    const host = cards.find((c) => c.action === 'record' && !c.job);
    if (live && host && (RUNNING.includes(live.state) || Date.now() - live.updatedAt < 600_000))
      host.job = live;
    // The page is still reloading for its recording and nothing is detected yet: the recording
    // gets a card of its own, instead of "Nothing found" with no way to stop it (plan 054).
    else if (live && !host && !cards.length && RUNNING.includes(live.state))
      cards.push(jobCard(live));
  }
  return cards.sort(
    (a, b) =>
      Number(a.action === 'none') - Number(b.action === 'none') ||
      (b.duration ?? 0) - (a.duration ?? 0) ||
      (b.best.size ?? 0) - (a.best.size ?? 0),
  );
}

/**
 * Jobs the cards on this page do not show (plan 126): closing the tab used to make a download
 * look like it never existed. Only what is still going gets a row — a finished file is in
 * Downloads, and rows for old files would crowd every page. `shown` is the job ids the page's
 * own cards already carry.
 */
export function elsewhereCards(jobs: Job[], shown: Set<string>): Card[] {
  return jobs
    .filter((j) => !shown.has(j.id) && ACTIVE_STATES.includes(j.state))
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(jobCard);
}

/** One job's progress line: "45% · 2.1 MB/s · 0:42 left", or its state. */
export function progressOf(job: Job): { ratio?: number; text: string } {
  const pct = job.bytes.total ? Math.min(1, job.bytes.done / job.bytes.total) : undefined;
  const withRatio = (r: number | undefined, text: string) =>
    r === undefined ? { text } : { ratio: r, text };
  if (job.state === 'done') return { ratio: 1, text: 'Saved' };
  if (job.state === 'failed') return { text: job.error ?? 'Failed' };
  if (job.state === 'canceled') return { text: 'Canceled' };
  if (job.state === 'paused') return withRatio(pct, 'Paused');
  if (job.state === 'queued') return { text: 'Waiting for a free slot' };
  if (job.method === 'record' && !job.stream)
    return { text: `Recording · ${formatBytes(job.bytes.done) ?? '0 B'}` };
  if (job.segments?.phase === 'muxing') {
    const r = job.segments.total ? job.segments.done / job.segments.total : undefined;
    return withRatio(r, 'Putting the file together');
  }
  const speed = job.speed ? `${formatBytes(job.speed)}/s` : undefined;
  const left =
    pct !== undefined && job.speed && job.bytes.total
      ? formatDuration((job.bytes.total - job.bytes.done) / job.speed)
      : undefined;
  // With a byte total the percentage says it all; pieces are the only measure without one.
  const pieces = job.segments?.total ? job.segments.done / job.segments.total : undefined;
  const parts =
    pct !== undefined
      ? `${formatBytes(job.bytes.done) ?? '0 B'} of ${formatBytes(job.bytes.total)}`
      : job.segments?.total
        ? `${job.segments.done}/${job.segments.total} parts`
        : job.method === 'record'
          ? `${job.segments?.done ?? 0} parts`
          : undefined;
  const first = pct !== undefined ? `${Math.round(pct * 100)}%` : formatBytes(job.bytes.done);
  return withRatio(
    pct ?? pieces,
    join(first, parts, speed, left ? `${left} left` : undefined) ?? 'Starting',
  );
}

/** "3 videos", "1 image", "5 files" (mixed kinds): what a list of cards is, in words. */
export function countLabel(cards: Card[]): string {
  const n = cards.length;
  const kinds = new Set(cards.map((c) => c.content ?? 'video'));
  const [only] = kinds;
  const word =
    kinds.size > 1
      ? 'file'
      : only === 'image'
        ? 'image'
        : only === 'audio'
          ? 'audio file'
          : only === 'subtitle'
            ? 'subtitle'
            : 'video';
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}
