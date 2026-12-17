// Messages from the MAIN-world page hook and the isolated content script to the background.
// Internal plumbing, not capabilities: nothing an AI agent should call (global 1-5-7).
import type { SiteMedia } from '@downloader-extension/core';

/** window.postMessage tag the page hook uses; the content script only accepts these. */
export const HOOK_TAG = '__dlext_hook__';

export type DetectEvent =
  /** A media URL seen in the DOM, a link, a player config, or a manifest body in fetch/XHR. */
  | {
      type: 'media';
      url: string;
      kind: 'file' | 'hls' | 'dash' | 'smooth';
      via: 'element' | 'dom' | 'config' | 'hook';
      /** Manifest body when the hook already read it (disguised or one-shot URLs). */
      text?: string;
      mime?: string;
      poster?: string;
      /** What the page's own data calls it (site extractors that hand over a manifest). */
      title?: string;
      /** Element URLs: which media element listed it (its <source> mirrors are one video). */
      group?: string;
      /** What it is, when the page says (an <audio> element; plans 057, 059, 060). */
      content?: 'audio' | 'image' | 'subtitle';
      /** Pixel size, when known (images, plan 059). */
      width?: number;
      height?: number;
      /** Other sizes of the same file, best first; each its own URL (plan 079: X). */
      variants?: {
        url: string;
        width?: number;
        height?: number;
        bandwidth?: number;
        /** bytes, when the site says (plan 078) */
        size?: number;
        codecs?: string;
      }[];
      /** seconds, when the page says */
      duration?: number;
      /** Plan 063: named by a JSON API answer, not seen loading — checked before it is listed. */
      named?: true;
      /** Plan 091: a post of an Instagram profile grid — kept only in "List every post". */
      grid?: true;
      /** Plan 102: a site reader's title — replaces one a generic scan took from the tab. */
      siteTitle?: true;
    }
  /** A MediaSource that received data, keyed by its blob: URL. */
  | { type: 'mse'; blobUrl: string; mimes: string[]; bytes: number; appends: number }
  /** Remote tracks arriving on an RTCPeerConnection. */
  | { type: 'webrtc'; id: string; tracks: ('audio' | 'video')[] }
  /** A site extractor (plan 015) read the page's player data. */
  | { type: 'site'; media: SiteMedia }
  /** A canvas redrawn like a video (≥10 fps for 2 s, ≥320×180): canvas-rendered players (D17). */
  | { type: 'canvas'; id: string; width: number; height: number }
  /** EME: the page asked for a key system. */
  | { type: 'drm'; keySystem: string }
  /** Page metadata for the library (R6), top frame only. */
  | {
      type: 'page';
      title?: string;
      description?: string;
      author?: string;
      canonical?: string;
      thumbnail?: string;
      /** Plan 078: the page's own content, as a site extractor names it (URLs); null drops the claim (plan 102). */
      own?: string[] | null;
      /** Plan 090: names for preloaded files, by URL path (Instagram profile grid). */
      names?: { path: string; title: string; thumbnail?: string }[];
      /** Plan 091: every grid post listed on this profile so far (URLs) — `own` in that mode. */
      listed?: string[];
    };

/**
 * Recording (plan 010), hook → content script, on the same window channel. `data` is a copy of
 * one appendBuffer, transferred (zero-copy) — only while the content script asked for capture.
 */
export type CaptureEvent =
  | { type: 'append'; sb: string; mime: string; data: ArrayBuffer }
  /** MediaSource.endOfStream(): every buffer of that source is complete. */
  | { type: 'eos'; sbs: string[] };

/** What to record in real time (plan 011) instead of copying MSE appends. */
export interface CaptureTarget {
  kind: 'element' | 'canvas' | 'webrtc';
  /** element: the media's URL (src/currentSrc, blob: for MSE); canvas/webrtc: the hook's id. */
  id: string;
}

/** Content script → hook: start or stop copying appends / recording a target. */
export interface CaptureControl {
  capture: 'on' | 'off';
  /** playbackRate while recording (1 = leave alone). */
  speed?: number;
  /** Record this element/canvas/peer connection with MediaRecorder. */
  target?: CaptureTarget;
  /** MSE recording on a known site: hold the player at this height (plan 015). */
  quality?: number;
  site?: string;
  audioLang?: string;
  /**
   * Plan 073: capture in place — no reload, no real-time playback. The player's buffers are
   * emptied, the player is paused and stepped through its timeline so it fetches and appends
   * every part at network speed; each buffer's kept start-up segment goes first.
   */
  walk?: boolean;
}
export const CAPTURE_TAG = '__dlext_capture__';
export const CONTROL_TAG = '__dlext_control__';

/** Envelope the content script sends with runtime.sendMessage. */
export interface DetectMessage {
  vgEvent: DetectEvent;
}

export function isDetectMessage(m: unknown): m is DetectMessage {
  return typeof m === 'object' && m !== null && 'vgEvent' in m;
}

/** Worker → (content script) → hook on a site's page: ask the page's own session (plan 030). */
export const RESOLVE_TAG = '__dlext_resolve__';
export interface ResolveRequest {
  id: string;
  site: 'youtube';
  videoId: string;
  /** `sabr` (plan 081): the page's stream inputs instead of ANDROID_VR's direct formats. */
  want?: 'direct' | 'sabr';
}
export interface ResolveResponse {
  id: string;
  /** The ANDROID_VR player response's direct formats, or why there are none. */
  formats?: import('@downloader-extension/core').YoutubeDirectFormat[];
  /** The same client's captions (its URLs aren't PO-token gated like the web player's). */
  captions?: { lang: string; auto: boolean; name: string; url: string }[];
  /** Plan 081: what a SABR fetch needs (without itags: the worker picks them). */
  sabr?: import('@downloader-extension/core/segments').SabrInputs;
  error?: string;
}
