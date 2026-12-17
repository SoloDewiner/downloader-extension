// Settings (plan 014): every key has a working default; what is stored is a partial overlay,
// merged group by group. Per-site overrides sit on top for the keys a site can change.
// Global 1-3-2: most behaviors offer every mode with a default; power is in availability.

import { DEFAULT_TEMPLATE } from './download/filename.ts';
import type { DirectMethod } from './download/job.ts';
import { AD_HOSTS } from './view/filter.ts';

export type Theme = 'system' | 'light' | 'dark';
/** The popup's sizes and structure (plan 055, owner: all three, default refined). */
export type PopupLook = 'refined' | 'media' | 'compact';
export type OneClick = 'best' | 'ask';
export type YoutubeRoute = 'auto' | 'direct' | 'sabr' | 'record';
export type DefaultMode = 'both' | 'video' | 'audio';
/** File type for video downloads (plan 042): `auto` = whatever fits what the site sent. */
export type VideoContainer = 'auto' | 'mp4' | 'mkv' | 'webm';
/** File type for audio-only downloads: MP3 and Opus are converted to when needed. */
export type AudioFormat = 'auto' | 'm4a' | 'opus' | 'mp3';

/** How far ahead of the playhead the player keeps loading: seconds, or a share of the film. */
export type PrefetchUnit = 'seconds' | 'percent' | 'unlimited';
export type LoaderStyle = 'ring' | 'circle' | 'square' | 'none';
export type StatsPosition = 'off' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

export interface Settings {
  download: {
    /** How single-URL files download (owner: both, configurable). */
    directMethod: DirectMethod;
    /** Clicking Download: open the card's choices first (default, owner msg 014), or best now. */
    oneClick: OneClick;
    /** What one click saves: video with sound, video only, or audio only. */
    defaultMode: DefaultMode;
    /** File type of saved videos, where the engine writes the file itself. */
    container: VideoContainer;
    /** File type of audio-only saves. */
    audioFormat: AudioFormat;
    /** MP3 conversions: kbps. */
    mp3Kbps: number;
    /** Subfolder inside Downloads ('' = Downloads itself). */
    folder: string;
    /** Ask where to save every file (Chrome's Save As). */
    saveAs: boolean;
    filenameTemplate: string;
    /** Parallel method: ranged connections per file. */
    connections: number;
    /** Jobs running at once; the rest queue. */
    maxJobs: number;
    /** Connections to one host across all jobs. */
    perHost: number;
    /** Retries per part/segment before the job fails. */
    retries: number;
    /** Speed limit for everything the extension fetches itself, KB/s (0 = none; plan 044). */
    speedLimitKb: number;
    /** Subtitle files: as the site sends them, or converted to SRT/VTT (plan 060). */
    subtitleFormat: 'auto' | 'vtt' | 'srt';
  };
  youtube: {
    /** Hybrid (plan 030): exact files when allowed, else record; or force one. */
    route: YoutubeRoute;
    /** Playback speed while recording the player (1–2). */
    recordSpeed: number;
  };
  recording: {
    /** playbackRate while recording an MSE player (1–16). */
    speed: number;
    /** Reload the page so the recording starts at the beginning. */
    fromStart: boolean;
  };
  links: {
    /** Close the background tab when its downloads end. */
    closeWhenDone: boolean;
  };
  playback: {
    /** The player's look-ahead is a number of seconds or a percent of the film (plan 139). */
    prefetchUnit: PrefetchUnit;
    /**
     * Seconds (1–3600) or percent (1–100), by `prefetchUnit`: how much film stays held ahead of
     * the playhead, on every kind (owner 2026-11-18: at least a minute, so a jump of a few seconds
     * is always inside what is held).
     */
    prefetch: number;
    /** Keep downloaded parts while the player is open (no eviction behind the playhead). */
    keepBuffered: boolean;
    /** Memory cap for what the player may hold, MB. */
    bufferMaxMB: number;
    /** The essential piece loaded before playing resumes, seconds ahead (1–60); the loader's 100%. */
    chunkSeconds: number;
    /** How the wait before playing is drawn (plan 155). */
    loaderStyle: LoaderStyle;
    /** Live speed and downloaded bytes over the picture, and the corner. */
    statsPosition: StatsPosition;
    /**
     * What the loader says while the player is recovering from a dead link (owner 2026-11-24, plan
     * 180): `hint` writes "Reconnecting…" under the number, `none` keeps the plain loader.
     */
    reconnectHint: 'hint' | 'none';
    /**
     * A newly opened film plays by itself (owner 2026-11-16, plan 169). The player's menu has the
     * toggle; this is what it remembers.
     */
    autoplay: boolean;
  };
  appearance: {
    theme: Theme;
    popupLook: PopupLook;
  };
  detection: {
    /** Show DRM-protected videos (labelled, not downloadable). */
    showDrm: boolean;
    /** Filters (plan 057): files with a known size below this are hidden, KB (0 = none). */
    minSizeKb: number;
    /** Content types hidden: 'video' | 'audio' | 'image' | 'subtitle'. */
    hideTypes: string[];
    /** Extensions hidden ("webm", "m3u8"). */
    hideExts: string[];
    /** The owner's own hidden hosts (suffix match). */
    hideHosts: string[];
    /** Hide media served from ad hosts. */
    adHosts: boolean;
    /** The ad host list (built-in, editable). */
    adHostList: string[];
    /** Images (plan 059): also list large images on any page, not only on sites we know. */
    pageImages: boolean;
    /**
     * An Instagram profile page: the clips its grid preloads named by their post or hidden
     * (plan 090), or every grid post listed as its own card (plan 091).
     */
    instagramProfile: 'name' | 'hide' | 'list';
  };
  diagnostics: {
    /** Keep the local event log. */
    enabled: boolean;
    /** Verbose: also every media response seen, every Chrome download, read-only calls (plan 068). */
    traces: boolean;
    /** Newest events kept. */
    maxEvents: number;
  };
  page: {
    /** A download button on video players that opens the popup (plan 034). */
    button: boolean;
  };
  /** Per-site overrides by host (e.g. "animeheaven.me"). */
  sites: Record<string, SiteOverride>;
}

/** What a site may change. */
export interface SiteOverride {
  directMethod?: DirectMethod;
  oneClick?: OneClick;
  defaultMode?: DefaultMode;
  pageButton?: 'on' | 'off';
  /** 'off' shows everything on this site, whatever the filters say (plan 057). */
  filters?: 'on' | 'off';
  /** The player's look-ahead on this site (plan 139). */
  prefetchUnit?: PrefetchUnit;
  prefetch?: number;
}

export const DEFAULT_SETTINGS: Settings = {
  download: {
    directMethod: 'browser',
    oneClick: 'ask',
    defaultMode: 'both',
    container: 'auto',
    audioFormat: 'auto',
    mp3Kbps: 192,
    folder: '',
    saveAs: false,
    filenameTemplate: DEFAULT_TEMPLATE,
    connections: 4,
    maxJobs: 3,
    perHost: 6,
    retries: 5,
    speedLimitKb: 0,
    subtitleFormat: 'auto',
  },
  youtube: { route: 'auto', recordSpeed: 2 },
  recording: { speed: 1, fromStart: true },
  links: { closeWhenDone: true },
  playback: {
    prefetchUnit: 'seconds',
    prefetch: 60,
    keepBuffered: true,
    bufferMaxMB: 200,
    chunkSeconds: 5,
    loaderStyle: 'square',
    statsPosition: 'off',
    reconnectHint: 'hint',
    autoplay: true,
  },
  appearance: { theme: 'system', popupLook: 'refined' },
  detection: {
    showDrm: true,
    minSizeKb: 1024,
    hideTypes: [],
    hideExts: [],
    hideHosts: [],
    adHosts: true,
    adHostList: AD_HOSTS,
    pageImages: true,
    instagramProfile: 'name',
  },
  diagnostics: { enabled: true, traces: false, maxEvents: 20_000 },
  page: { button: false },
  sites: {},
};

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends Record<string, unknown> ? DeepPartial<T[K]> : T[K];
};

type Group = Exclude<keyof Settings, 'sites'>;
const GROUPS = Object.keys(DEFAULT_SETTINGS).filter((k) => k !== 'sites') as Group[];

export function mergeSettings(stored: DeepPartial<Settings> | undefined): Settings {
  const out = structuredClone(DEFAULT_SETTINGS);
  for (const g of GROUPS) Object.assign(out[g], (stored?.[g] as object | undefined) ?? {});
  out.sites = { ...((stored?.sites as Settings['sites'] | undefined) ?? {}) };
  return out;
}

/**
 * The site rule for a host: an exact rule ("example.com", with or without www), else the most
 * specific wildcard ("*.example.com", "example.*", "*cdn*"; `*` matches any text).
 */
export function siteOverrideFor(s: Settings, host?: string): SiteOverride | undefined {
  if (!host) return undefined;
  const h = host.toLowerCase();
  const bare = h.replace(/^www\./, '');
  const exact = s.sites[bare] ?? s.sites[h];
  if (exact) return exact;
  let best: SiteOverride | undefined;
  let bestScore = -1;
  for (const [pattern, rule] of Object.entries(s.sites)) {
    if (!pattern.includes('*')) continue;
    const re = new RegExp(
      `^${pattern
        .toLowerCase()
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*')}$`,
    );
    const score = pattern.replace(/\*/g, '').length;
    if ((re.test(bare) || re.test(h)) && score > bestScore) {
      best = rule;
      bestScore = score;
    }
  }
  return best;
}

/** The download settings in force for a host: the site's overrides over the global ones. */
export function downloadFor(s: Settings, host?: string): Settings['download'] {
  const {
    pageButton: _,
    filters: __,
    prefetch: ___,
    prefetchUnit: ____,
    ...o
  } = siteOverrideFor(s, host) || {};
  return { ...s.download, ...o };
}

/** Whether the on-player button shows on a host: the site's rule over the global switch. */
export function pageButtonFor(s: Settings, host?: string): boolean {
  const rule = siteOverrideFor(s, host)?.pageButton;
  return rule ? rule === 'on' : s.page.button;
}

/** The player's loading settings for a host: the site's rule over the global ones. */
export function playbackFor(s: Settings, host?: string): Settings['playback'] {
  const o = siteOverrideFor(s, host);
  const unit = o?.prefetchUnit ?? s.playback.prefetchUnit;
  const raw = o?.prefetch ?? s.playback.prefetch;
  const prefetch = Math.max(1, Math.min(unit === 'percent' ? 100 : 3600, Math.round(raw)));
  return { ...s.playback, prefetchUnit: unit, prefetch };
}

/** Clamps numbers to their allowed ranges and drops unknown keys (imports, hand edits). */
export function cleanSettings(input: unknown): DeepPartial<Settings> {
  const src = (input && typeof input === 'object' ? input : {}) as Record<
    string,
    Record<string, unknown>
  >;
  const out: Record<string, unknown> = {};
  const clamp = (v: unknown, lo: number, hi: number) =>
    typeof v === 'number' && Number.isFinite(v)
      ? Math.min(hi, Math.max(lo, Math.round(v)))
      : undefined;
  const ranges: Record<string, [number, number]> = {
    'download.connections': [1, 16],
    'download.maxJobs': [1, 10],
    'download.perHost': [1, 16],
    'download.retries': [0, 20],
    'download.mp3Kbps': [64, 320],
    'download.speedLimitKb': [0, 1_000_000],
    'playback.prefetch': [1, 3600],
    'playback.bufferMaxMB': [50, 2000],
    'playback.chunkSeconds': [1, 60],
    'youtube.recordSpeed': [1, 2],
    'recording.speed': [1, 16],
    'detection.minSizeKb': [0, 10_000_000],
    'diagnostics.maxEvents': [1_000, 200_000],
  };
  for (const g of GROUPS) {
    const def = DEFAULT_SETTINGS[g] as unknown as Record<string, unknown>;
    const got = src[g];
    if (!got || typeof got !== 'object') continue;
    const group: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(got)) {
      if (!(k in def) || typeof v !== typeof def[k]) continue;
      if (Array.isArray(def[k])) {
        // String lists (filters): trimmed, lowercased, no blanks, no repeats.
        if (!Array.isArray(v)) continue;
        group[k] = [
          ...new Set(
            v
              .filter((x): x is string => typeof x === 'string')
              .map((x) => x.trim().toLowerCase())
              .filter(Boolean),
          ),
        ];
        continue;
      }
      const r = ranges[`${g}.${k}`];
      group[k] = r ? clamp(v, r[0], r[1]) : v;
    }
    if (Object.keys(group).length) out[g] = group;
  }
  if (src.sites && typeof src.sites === 'object') out.sites = src.sites;
  return out as DeepPartial<Settings>;
}

/** The difference from defaults: what gets stored (and exported). */
export function diffSettings(s: Settings): DeepPartial<Settings> {
  const out: Record<string, unknown> = {};
  for (const g of GROUPS) {
    const def = DEFAULT_SETTINGS[g] as unknown as Record<string, unknown>;
    const cur = s[g] as unknown as Record<string, unknown>;
    const d: Record<string, unknown> = {};
    for (const k of Object.keys(def))
      if (
        Array.isArray(def[k])
          ? JSON.stringify(cur[k]) !== JSON.stringify(def[k])
          : cur[k] !== def[k]
      )
        d[k] = cur[k];
    if (Object.keys(d).length) out[g] = d;
  }
  if (Object.keys(s.sites).length) out.sites = s.sites;
  return out as DeepPartial<Settings>;
}
