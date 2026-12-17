// Board data (plan 012): realistic cards for every popup state, built through the same
// view model the live popup uses (cardsFor), so the board can't drift from the product.
import type { DiagEvent, Job, Media } from '@downloader-extension/core';
import { cardsFor } from '@downloader-extension/core/view';

const now = Date.now();
const src = (url: string, extra: Record<string, unknown> = {}) => ({
  id: `s-${url}`,
  kind: 'file' as const,
  url,
  key: url,
  role: 'primary' as const,
  headers: {},
  evidence: [],
  ...extra,
});
const media = (id: string, over: Partial<Media>): Media => ({
  id,
  key: id,
  kind: 'file',
  drm: false,
  sources: [src(`https://cdn.example.com/${id}.mp4`)],
  renditions: [],
  tracks: [],
  frames: [0],
  firstSeen: now,
  lastSeen: now,
  ...over,
});

export const youtube = media('yt', {
  kind: 'mse',
  site: { name: 'youtube', id: 'x' },
  title: 'Big Buck Bunny 60fps 4K — Official Blender Foundation Short Film',
  duration: 634,
  sources: [src('https://www.youtube.com/watch?v=aqz-KE-bpKQ', { kind: 'mse' })],
  renditions: [
    {
      id: 'v1',
      height: 2160,
      width: 3840,
      fps: 60,
      codecs: 'av01.0.13M.08',
      bandwidth: 25_000_000,
      estimatedSize: 1_980_000_000,
    },
    {
      id: 'v2',
      height: 2160,
      width: 3840,
      fps: 60,
      codecs: 'vp9',
      bandwidth: 28_000_000,
      estimatedSize: 2_210_000_000,
    },
    {
      id: 'v3',
      height: 1440,
      width: 2560,
      fps: 60,
      codecs: 'vp9',
      bandwidth: 13_000_000,
      estimatedSize: 1_030_000_000,
    },
    {
      id: 'v4',
      height: 1080,
      width: 1920,
      fps: 60,
      codecs: 'avc1.64002a',
      bandwidth: 7_500_000,
      estimatedSize: 600_000_000,
    },
    {
      id: 'v5',
      height: 720,
      width: 1280,
      fps: 60,
      codecs: 'avc1.4d4020',
      bandwidth: 4_000_000,
      estimatedSize: 320_000_000,
    },
    {
      id: 'v6',
      height: 480,
      width: 854,
      fps: 30,
      codecs: 'avc1.4d401f',
      bandwidth: 1_200_000,
      estimatedSize: 96_000_000,
    },
    {
      id: 'v7',
      height: 360,
      width: 640,
      fps: 30,
      codecs: 'vp9',
      bandwidth: 600_000,
      estimatedSize: 48_000_000,
    },
  ],
  tracks: [
    {
      id: 'a1',
      type: 'audio',
      name: 'AAC 131 kbps',
      codecs: 'mp4a.40.2',
      bandwidth: 131_000,
      isDefault: true,
    },
    { id: 'a2', type: 'audio', name: 'Opus 143 kbps', codecs: 'opus', bandwidth: 143_000 },
    {
      id: 'a3',
      type: 'audio',
      name: 'AAC 390 kbps · 5.1',
      codecs: 'mp4a.40.2',
      bandwidth: 390_000,
    },
    // Dubbed sound tracks, as YouTube lists them on a video with many (owner's case, msg 018).
    {
      id: 'dub-ar',
      type: 'audio',
      lang: 'ar',
      name: 'Arabic · AAC 129 kbps',
      codecs: 'mp4a.40.2',
      bandwidth: 129_000,
    },
    {
      id: 'dub-bn',
      type: 'audio',
      lang: 'bn',
      name: 'Bangla · AAC 129 kbps',
      codecs: 'mp4a.40.2',
      bandwidth: 129_000,
    },
    {
      id: 'dub-de-DE',
      type: 'audio',
      lang: 'de-DE',
      name: 'German (DE) · AAC 129 kbps',
      codecs: 'mp4a.40.2',
      bandwidth: 129_000,
    },
    {
      id: 'dub-es',
      type: 'audio',
      lang: 'es',
      name: 'Spanish · AAC 129 kbps',
      codecs: 'mp4a.40.2',
      bandwidth: 129_000,
    },
    {
      id: 'dub-fr',
      type: 'audio',
      lang: 'fr',
      name: 'French · AAC 129 kbps',
      codecs: 'mp4a.40.2',
      bandwidth: 129_000,
    },
    {
      id: 'dub-hi',
      type: 'audio',
      lang: 'hi',
      name: 'Hindi · AAC 129 kbps',
      codecs: 'mp4a.40.2',
      bandwidth: 129_000,
    },
    {
      id: 'dub-id',
      type: 'audio',
      lang: 'id',
      name: 'Indonesian · AAC 129 kbps',
      codecs: 'mp4a.40.2',
      bandwidth: 129_000,
    },
    {
      id: 'dub-it',
      type: 'audio',
      lang: 'it',
      name: 'Italian · AAC 129 kbps',
      codecs: 'mp4a.40.2',
      bandwidth: 129_000,
    },
    {
      id: 'dub-ja',
      type: 'audio',
      lang: 'ja',
      name: 'Japanese · AAC 129 kbps',
      codecs: 'mp4a.40.2',
      bandwidth: 129_000,
    },
    {
      id: 'dub-pt-BR',
      type: 'audio',
      lang: 'pt-BR',
      name: 'Portuguese (Brazil) · AAC 129 kbps',
      codecs: 'mp4a.40.2',
      bandwidth: 129_000,
    },
    {
      id: 'dub-ru',
      type: 'audio',
      lang: 'ru',
      name: 'Russian · AAC 129 kbps',
      codecs: 'mp4a.40.2',
      bandwidth: 129_000,
    },
    {
      id: 'dub-tr',
      type: 'audio',
      lang: 'tr',
      name: 'Turkish · AAC 129 kbps',
      codecs: 'mp4a.40.2',
      bandwidth: 129_000,
    },
    { id: 's1', type: 'subtitle', lang: 'en', name: 'English' },
    { id: 's2', type: 'subtitle', lang: 'fa', name: 'Persian (auto)' },
  ],
});

export const anime = media('anime', {
  title: 'A Wild Last Boss Appeared! Episode 12',
  duration: 1420,
  sources: [
    src('https://cv.animeheaven.me/video.mp4?dad73c38', { container: 'mp4', size: 169_433_806 }),
  ],
});

export const hls = media('hls', {
  kind: 'hls',
  title: 'Product launch keynote',
  duration: 3125,
  sources: [src('https://media.example.com/master.m3u8', { kind: 'hls' })],
  renditions: [
    {
      id: 'h1',
      height: 1080,
      width: 1920,
      codecs: 'avc1.640028',
      bandwidth: 5_000_000,
      estimatedSize: 1_950_000_000,
    },
    {
      id: 'h2',
      height: 720,
      width: 1280,
      codecs: 'avc1.64001f',
      bandwidth: 2_800_000,
      estimatedSize: 1_090_000_000,
    },
  ],
  tracks: [
    { id: 'ha1', type: 'audio', lang: 'en', name: 'English', isDefault: true },
    { id: 'ha2', type: 'audio', lang: 'fa', name: 'Persian' },
  ],
});

export const live = media('live', {
  kind: 'hls',
  live: true,
  title: 'Live: city cam',
  sources: [src('https://live.example.com/stream.m3u8', { kind: 'hls' })],
  renditions: [{ id: 'l1', height: 720, width: 1280, codecs: 'avc1.64001f' }],
});

export const mse = media('mse', {
  kind: 'mse',
  title: 'Course lesson 4 — streamed player',
  duration: 905,
  sources: [src('blob:https://learn.example.com/1', { kind: 'mse' })],
});

export const drm = media('drm', {
  kind: 'dash',
  drm: true,
  title: 'Premium series S1E1',
  duration: 2700,
  sources: [src('https://stream.example.com/manifest.mpd', { kind: 'dash' })],
});

const job = (id: string, mediaId: string, over: Partial<Job>): Job =>
  ({
    id,
    createdAt: now,
    updatedAt: now,
    state: 'running',
    kind: 'file',
    method: 'parallel',
    url: '',
    headers: {},
    filename: '',
    mediaId,
    bytes: { done: 0 },
    attempts: 1,
    ...over,
  }) as Job;

export const jobs = {
  downloading: job('j1', 'hls', {
    kind: 'hls',
    bytes: { done: 512_000_000, total: 1_090_000_000 },
    speed: 8_400_000,
    segments: { phase: 'fetching', done: 401, total: 852 },
  }),
  recording: job('j2', 'mse', {
    kind: 'mse',
    method: 'record',
    bytes: { done: 84_000_000 },
    note: 'Recording what the player receives',
  }),
  done: job('j3', 'anime', {
    state: 'done',
    bytes: { done: 169_433_806, total: 169_433_806 },
    downloadId: 1,
    note: "Switched to parallel download: the site refused Chrome's downloader and needs the page's headers",
  }),
  failed: job('j4', 'anime', {
    state: 'failed',
    error: 'HTTP 403 — the link expired; reload the page and try again',
  }),
  live: job('j5', 'live', {
    kind: 'hls',
    method: 'record',
    stream: { format: 'hls' },
    bytes: { done: 23_000_000 },
    segments: { phase: 'fetching', done: 37, total: 0 },
    note: 'Recording the live stream',
  }),
};

export const boards = {
  list: cardsFor([youtube, anime, hls, drm]),
  listDownloading: cardsFor([hls, anime, mse], [jobs.downloading, jobs.done, jobs.recording]),
  liveAndFailed: cardsFor([live, anime], [jobs.live, jobs.failed]),
  empty: cardsFor([]),
  /** A real popup's content for one YouTube video with many sound tracks. */
  solo: cardsFor([youtube]),
};

/** Downloads page board data. */
const lib = (id: string, ago: number, over: Partial<Job>): Job =>
  job(id, 'x', {
    createdAt: now - ago,
    state: 'done',
    title: 'Untitled',
    page: { url: 'https://example.com/watch' },
    ...over,
  });

export const managerJobs: Job[] = [
  lib('m1', 60_000, {
    ...jobs.downloading,
    id: 'm1',
    title: 'Product launch keynote',
    filename: 'Product launch keynote [720p].mp4',
    duration: 3125,
    page: { url: 'https://media.example.com/events/keynote' },
  }),
  lib('m2', 30_000, {
    ...jobs.recording,
    id: 'm2',
    title: 'Course lesson 4 — streamed player',
    filename: 'Course lesson 4.mp4',
    page: { url: 'https://learn.example.com/c/4' },
  }),
  lib('m3', 3_600_000, {
    title: 'A Wild Last Boss Appeared! Episode 12',
    filename: 'A Wild Last Boss Appeared! Episode 12.mp4',
    bytes: { done: 169_433_806, total: 169_433_806 },
    duration: 1420,
    downloadId: 1,
    path: '/Users/me/Downloads/A Wild Last Boss Appeared! Episode 12.mp4',
    page: { url: 'https://animeheaven.me/gate.php' },
    note: "Switched to parallel download: the site refused Chrome's downloader and needs the page's headers",
  }),
  lib('m4', 7_200_000, {
    title: 'Me at the zoo',
    filename: 'Me at the zoo [240p].mp4',
    bytes: { done: 790_000, total: 790_000 },
    duration: 19,
    downloadId: 2,
    path: '/Users/me/Downloads/Me at the zoo [240p].mp4',
    page: { url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' },
  }),
  lib('m5', 90_000_000, {
    state: 'failed',
    title: 'Premium trailer',
    filename: 'Premium trailer [1080p].mp4',
    error: 'HTTP 403 — the link expired; reload the page and try again',
    page: { url: 'https://stream.example.com/t' },
  }),
  lib('m6', 200_000_000, {
    title: 'Big Buck Bunny 60fps 4K',
    filename: 'Big Buck Bunny 60fps 4K [2160p].webm',
    bytes: { done: 1_980_000_000, total: 1_980_000_000 },
    duration: 634,
    downloadId: 3,
    path: '/Users/me/Downloads/Big Buck Bunny 60fps 4K [2160p].webm',
    page: { url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' },
  }),
];

export const managerEvents: DiagEvent[] = [
  {
    id: 6,
    at: now - 30_000,
    jobId: 'm2',
    type: 'start',
    site: 'learn.example.com',
    kind: 'mse',
    method: 'record',
  },
  {
    id: 5,
    at: now - 60_000,
    jobId: 'm1',
    type: 'start',
    site: 'media.example.com',
    kind: 'hls',
    method: 'parallel',
  },
  {
    id: 4,
    at: now - 3_590_000,
    jobId: 'm3',
    type: 'done',
    site: 'animeheaven.me',
    kind: 'file',
    method: 'parallel',
    bytes: 169_433_806,
  },
  {
    id: 3,
    at: now - 3_595_000,
    jobId: 'm3',
    type: 'switch',
    site: 'animeheaven.me',
    kind: 'file',
    method: 'browser',
    detail: 'browser → parallel (SERVER_FAILED)',
  },
  {
    id: 2,
    at: now - 3_600_000,
    jobId: 'm3',
    type: 'start',
    site: 'animeheaven.me',
    kind: 'file',
    method: 'browser',
  },
  {
    id: 1,
    at: now - 90_000_000,
    jobId: 'm5',
    type: 'failed',
    site: 'stream.example.com',
    kind: 'file',
    method: 'parallel',
    detail: 'HTTP 403',
    errorClass: 'http-4xx',
  },
];
