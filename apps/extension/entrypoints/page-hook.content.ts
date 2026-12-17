// MAIN-world hooks (plan 005): run in every frame at document_start, before page scripts.
// Registered as a MAIN-world content script, so no web_accessible_resources are needed.
// What they see that the network can't: manifest bodies behind disguised/one-shot URLs
// (fetch/XHR), MediaSource sessions (D15), WebRTC tracks (D18) and EME requests (D12).
// Wrappers keep name/length and report native source from toString; idle cost is one check.
import { sniff, streamsInJson } from '@downloader-extension/core/classify';
import {
  androidVrPlayerRequest,
  findInstagramItem,
  type InstagramPost,
  instagramCode,
  instagramFromItem,
  instagramGridPosts,
  instagramHighlight,
  instagramManifestUrl,
  instagramPost,
  instagramPreloadNames,
  instagramProfile,
  instagramReel,
  instagramReelFromPage,
  instagramStoryId,
  instagramStoryUser,
  instagramUserStory,
  instagramUserStoryFromPage,
  jsonObjectsIn,
  type PlayerResponse,
  pinterestPin,
  pinterestPinId,
  pinterestVideoNames,
  tiktokItem,
  tiktokPhotos,
  tiktokVideoId,
  xPost,
  xStatusId,
  xVideoNames,
  youtubeCaptions,
  youtubeDirectFormats,
  youtubeMedia,
  youtubeQuality,
} from '@downloader-extension/core/sites';
import {
  CAPTURE_TAG,
  type CaptureControl,
  type CaptureEvent,
  type CaptureTarget,
  CONTROL_TAG,
  type DetectEvent,
  HOOK_TAG,
  RESOLVE_TAG,
  type ResolveRequest,
  type ResolveResponse,
} from '../lib/hook/protocol.ts';

export default defineContentScript({
  matches: ['<all_urls>'],
  allFrames: true,
  matchAboutBlank: true,
  runAt: 'document_start',
  world: 'MAIN',
  main() {
    installHooks();
  },
});

const MAX_MANIFEST = 2 * 1024 * 1024;

function installHooks(): void {
  const w = window as unknown as Record<string, unknown>;
  if (w[HOOK_TAG]) return;
  Object.defineProperty(w, HOOK_TAG, { value: true });

  const post = (event: DetectEvent) => window.postMessage({ [HOOK_TAG]: event }, '*');

  // --- invisibility: wrapped functions report the original's source ---
  const originals = new WeakMap<object, (...a: unknown[]) => unknown>();
  const nativeToString = Function.prototype.toString;
  const patchedToString = function (this: unknown) {
    const orig = typeof this === 'function' ? originals.get(this) : undefined;
    return nativeToString.call(orig ?? this);
  };
  Object.defineProperty(patchedToString, 'name', { value: 'toString' });
  originals.set(patchedToString, nativeToString as never);
  Object.defineProperty(Function.prototype, 'toString', {
    value: patchedToString,
    writable: true,
    configurable: true,
  });

  // biome-ignore lint/suspicious/noExplicitAny: generic over any method signature
  function wrap<T extends object>(target: T, key: string, make: (orig: any) => any): void {
    const desc = Object.getOwnPropertyDescriptor(target, key);
    if (!desc || typeof desc.value !== 'function') return;
    const orig = desc.value;
    const wrapped = make(orig);
    Object.defineProperty(wrapped, 'name', { value: orig.name });
    Object.defineProperty(wrapped, 'length', { value: orig.length });
    originals.set(wrapped, orig);
    Object.defineProperty(target, key, { ...desc, value: wrapped });
  }

  // --- manifest bodies in fetch / XHR ---
  const reported = new Set<string>();
  const report = (url: string, text: string) => {
    const found = sniff(new TextEncoder().encode(text.slice(0, 256)));
    if (found?.kind !== 'manifest' || reported.has(url)) return;
    reported.add(url);
    post({ type: 'media', url, kind: found.format, via: 'hook', text });
  };
  const textual = (type: string | null, length: string | null) =>
    !/^(video|audio|image|font)\//.test(type ?? '') && Number(length ?? 0) <= MAX_MANIFEST;

  // Plan 063: a JSON answer that names a stream (a player asking its site what to play) — the
  // stream is offered without the player having to load it. Sites with their own reader skip it.
  const MAX_API = 1024 * 1024;
  const readsApi =
    !/(^|\.)(youtube\.com|youtube-nocookie\.com|tiktok\.com|instagram\.com|x\.com|twitter\.com|pinterest\.[a-z.]+)$/.test(
      location.hostname,
    );
  const named = new Set<string>();
  const reportApi = (text: string) => {
    if (text.length > MAX_API) return;
    for (const s of streamsInJson(text)) {
      if (named.has(s.url)) continue;
      named.add(s.url);
      const e: DetectEvent = { type: 'media', url: s.url, kind: s.kind, via: 'hook', named: true };
      if (s.title) e.title = s.title;
      if (s.duration) e.duration = s.duration;
      if (s.poster) e.poster = s.poster;
      post(e);
    }
  };
  const isJson = (type: string | null) => /[/+]json/i.test(type ?? '');

  /** Body of a response that starts like a manifest (≤ MAX_MANIFEST), else null. */
  async function readManifest(res: Response): Promise<string | null> {
    const reader = res.body?.getReader();
    if (!reader) return null;
    try {
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!chunks.length && sniff(value.subarray(0, 64))?.kind !== 'manifest') break;
        chunks.push(value);
        total += value.byteLength;
        if (total > MAX_MANIFEST) return null;
      }
      if (!chunks.length) return null;
      const all = new Uint8Array(total);
      let o = 0;
      for (const c of chunks) {
        all.set(c, o);
        o += c.byteLength;
      }
      return new TextDecoder().decode(all);
    } catch {
      return null;
    } finally {
      reader.cancel().catch(() => {});
    }
  }

  // Plan 081: the YouTube player's own SABR requests carry what a SABR fetch needs — the
  // deciphered stream URL, the client info and the PO token (in the protobuf body). The last one
  // per video is kept; the worker decodes it. Nothing is changed or delayed.
  const ytPlayerEl = (): HTMLElement | null =>
    (location.pathname.startsWith('/shorts/') ? document.getElementById('shorts-player') : null) ??
    document.getElementById('movie_player') ??
    document.getElementById('shorts-player');
  const onYoutube = /(^|\.)(youtube\.com|youtube-nocookie\.com)$/.test(location.hostname);
  const onTiktok = /(^|\.)tiktok\.com$/.test(location.hostname);
  const onInstagram = /(^|\.)instagram\.com$/.test(location.hostname);
  const onX = /(^|\.)(x|twitter)\.com$/.test(location.hostname);
  // Site API answers (plans 077, 079): a site whose media come in its app's own JSON answers
  // registers which URLs and what text to keep; the last few are kept, each one re-checks.
  const apiTaps: { url: RegExp; text: RegExp; store: unknown[]; report: () => void }[] = [];
  const tapWants = (url: string) => apiTaps.some((t) => t.url.test(url));
  const tapAnswer = (url: string, text: string) => {
    if (text.length > 8_000_000) return;
    for (const t of apiTaps) {
      if (!t.url.test(url) || !t.text.test(text)) continue;
      try {
        t.store.push(JSON.parse(text));
      } catch {
        continue;
      }
      if (t.store.length > 20) t.store.shift();
      t.report();
    }
  };
  let sabrSeen:
    | { url: string; body: string; videoId?: string; at: number; first: number; count: number }
    | undefined;
  /** Called on every kept SABR request: a waiting resolve checks whether it has enough. */
  const sabrWaiters = new Set<() => void>();
  const base64 = (b: Uint8Array) => {
    let out = '';
    for (let i = 0; i < b.length; i += 0x8000)
      out += String.fromCharCode(...b.subarray(i, i + 0x8000));
    return btoa(out);
  };
  function captureSabr(input: unknown, body: unknown): void {
    try {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input instanceof Request
              ? input.url
              : '';
      if (!/\/videoplayback\?/.test(url) || !/[?&]sabr=1(&|$)/.test(url)) return;
      const videoId = (
        ytPlayerEl() as (HTMLElement & { getVideoData?: () => { video_id?: string } }) | null
      )?.getVideoData?.().video_id;
      const keep = (b: ArrayBuffer | ArrayBufferView) => {
        const bytes =
          b instanceof ArrayBuffer
            ? new Uint8Array(b)
            : new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
        const same = sabrSeen && sabrSeen.videoId === videoId;
        const now = Date.now();
        sabrSeen = {
          url,
          body: base64(bytes),
          at: now,
          first: same && sabrSeen ? sabrSeen.first : now,
          count: same && sabrSeen ? sabrSeen.count + 1 : 1,
          ...(videoId ? { videoId } : {}),
        };
        for (const w of sabrWaiters) w();
      };
      if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) keep(body);
      else if (input instanceof Request)
        void input
          .clone()
          .arrayBuffer()
          .then(keep, () => {});
    } catch {}
  }

  wrap(
    window,
    'fetch',
    (orig) =>
      function fetch(this: unknown, ...args: unknown[]) {
        if (onYoutube) captureSabr(args[0], (args[1] as RequestInit | undefined)?.body);
        const p = orig.apply(this, args) as Promise<Response>;
        p.then(
          (res) => {
            if (!res.ok || !res.url || res.url.startsWith('blob:') || res.url.startsWith('data:'))
              return;
            if (tapWants(res.url))
              void res
                .clone()
                .text()
                .then(
                  (t) => tapAnswer(res.url, t),
                  () => {},
                );
            if (!textual(res.headers.get('content-type'), res.headers.get('content-length')))
              return;
            if (
              readsApi &&
              isJson(res.headers.get('content-type')) &&
              Number(res.headers.get('content-length') ?? 0) <= MAX_API
            )
              void res
                .clone()
                .text()
                .then(reportApi, () => {});
            void readManifest(res.clone()).then((t) => t !== null && report(res.url, t));
          },
          () => {},
        );
        return p;
      },
  );

  const xhrUrls = new WeakMap<XMLHttpRequest, string>();
  const addListener = EventTarget.prototype.addEventListener;
  wrap(
    XMLHttpRequest.prototype,
    'open',
    (orig) =>
      function open(this: XMLHttpRequest, ...args: unknown[]) {
        try {
          xhrUrls.set(this, new URL(String(args[1]), location.href).href);
        } catch {}
        return orig.apply(this, args);
      },
  );
  wrap(
    XMLHttpRequest.prototype,
    'send',
    (orig) =>
      function send(this: XMLHttpRequest, ...args: unknown[]) {
        if (onYoutube) captureSabr(xhrUrls.get(this), args[0]);
        addListener.call(this, 'load', () => {
          try {
            const url = this.responseURL || xhrUrls.get(this);
            if (!url || this.status < 200 || this.status > 299) return;
            if (tapWants(url) && (this.responseType === '' || this.responseType === 'text'))
              tapAnswer(url, this.responseText);
            if (readsApi && isJson(this.getResponseHeader('content-type'))) {
              if (this.responseType === '' || this.responseType === 'text')
                reportApi(this.responseText);
              else if (this.responseType === 'json' && this.response)
                reportApi(JSON.stringify(this.response));
            }
            if (this.responseType === '' || this.responseType === 'text') {
              if (this.responseText.length <= MAX_MANIFEST) report(url, this.responseText);
            } else if (this.responseType === 'arraybuffer' && this.response) {
              const buf = this.response as ArrayBuffer;
              if (
                buf.byteLength <= MAX_MANIFEST &&
                sniff(new Uint8Array(buf, 0, Math.min(64, buf.byteLength)))?.kind === 'manifest'
              )
                report(url, new TextDecoder().decode(buf));
            }
          } catch {}
        });
        return orig.apply(this, args);
      },
  );

  // --- MediaSource sessions (D15) ---
  interface Session {
    blobUrl?: string;
    mimes: string[];
    bytes: number;
    appends: number;
    last: number;
    trailing?: ReturnType<typeof setTimeout> | undefined;
  }
  const sessions = new WeakMap<MediaSource, Session>();
  const bufferOwner = new WeakMap<SourceBuffer, MediaSource>();

  // --- recording (plan 010): copies of every append while the content script asks ---
  // Until it answers (a few ms after document_start) appends are queued, bounded; 'off' drops
  // the queue and stops copying, so pages that aren't being recorded pay one check per append.
  let capture: 'pending' | 'on' | 'off' = 'pending';
  const queued: [CaptureEvent, ArrayBuffer[]][] = [];
  let queuedBytes = 0;
  const QUEUE_LIMIT = 64 * 1024 * 1024;
  setTimeout(() => {
    if (capture === 'pending') control({ capture: 'off' });
  }, 5000);
  const bufferIds = new WeakMap<SourceBuffer, { id: string; mime: string }>();
  /** Plan 073: each buffer's latest start-up segment (fMP4 ftyp/moov, WebM EBML), kept always —
   *  a capture that starts mid-play needs it, and it is a few KB. */
  const inits = new Map<string, ArrayBuffer>();
  const buffersOf = new Map<MediaSource, SourceBuffer[]>();
  const looksInit = (b: Uint8Array) => {
    if (b.length < 8) return false;
    if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return true;
    const box = String.fromCharCode(b[4] ?? 0, b[5] ?? 0, b[6] ?? 0, b[7] ?? 0);
    return box === 'ftyp' || box === 'moov';
  };
  const sourceBuffers = new WeakMap<MediaSource, string[]>();
  let nextBuffer = 0;
  let nextSource = 0;
  const msIndex = new WeakMap<MediaSource, number>();
  const blobSources = new Map<string, MediaSource>();
  const frameKey = Math.random().toString(36).slice(2, 8);
  const emit = (e: CaptureEvent, transfer: ArrayBuffer[] = []) => {
    if (capture === 'on') window.postMessage({ [CAPTURE_TAG]: e }, '*', transfer);
    else if (capture === 'pending' && queuedBytes < QUEUE_LIMIT) {
      queued.push([e, transfer]);
      queuedBytes += transfer.reduce((n, b) => n + b.byteLength, 0);
    }
  };
  let restore: (() => void) | undefined;
  function control(c: CaptureControl): void {
    if (c.capture === 'on' && c.target) return void startRecorder(c.target);
    if (c.capture === 'off' && recorder) stopRecorder();
    if (c.capture === 'on' && c.site === 'youtube')
      void prepareYoutube(c.quality, c.speed ?? 1, c.audioLang);
    if (c.capture === 'on' && c.walk) {
      // In place (plan 073): only what the walk makes the player append counts.
      queued.length = 0;
      queuedBytes = 0;
      capture = 'on';
      void walkCapture();
      return;
    }
    capture = c.capture;
    if (capture === 'on') for (const [e, t] of queued.splice(0)) emit(e, t);
    else queued.length = 0;
    queuedBytes = 0;
    restore?.();
    restore = undefined;
    if (capture === 'on' && c.speed && c.speed > 1) {
      // Faster playback makes players fetch (and append) ahead faster; muted so it isn't heard.
      const els = [...document.querySelectorAll('video, audio')] as HTMLMediaElement[];
      const before = els.map((el) => [el, el.playbackRate, el.muted] as const);
      for (const el of els) {
        el.muted = true;
        el.playbackRate = Math.min(16, c.speed);
      }
      restore = () => {
        for (const [el, rate, muted] of before) {
          el.playbackRate = rate;
          el.muted = muted;
        }
      };
    }
  }
  /**
   * Plan 073 — capture in place, at network speed: the video's buffers are emptied (the player
   * refetches what it lacks, as it does after any eviction), the player is paused and muted, and
   * its position is stepped to the end of what it has buffered, again and again, so it fetches,
   * decodes and appends every part; each append is copied as in a recording. Its start-up
   * segments, kept since the page loaded, go first. Ends with eos; the player is left paused at
   * the start, sound as it was.
   */
  async function walkCapture(): Promise<void> {
    const videos = [...document.querySelectorAll('video')] as HTMLVideoElement[];
    const v = videos
      .filter((x) => x.currentSrc && blobSources.has(x.currentSrc))
      .sort((a, b) => b.videoWidth * b.videoHeight - a.videoWidth * a.videoHeight)[0];
    const ms = v ? blobSources.get(v.currentSrc) : undefined;
    const sbs = ms ? (buffersOf.get(ms) ?? []) : [];
    // Every frame hears the ticket; only the one playing the stream walks it.
    if (!v || !ms || !sbs.length) return;
    const ids = sbs.map((sb) => bufferIds.get(sb)?.id).filter((x): x is string => !!x);
    for (const sb of sbs) {
      const info = bufferIds.get(sb);
      const init = info && inits.get(info.id);
      if (info && init) {
        const copy = init.slice(0);
        emit({ type: 'append', sb: info.id, mime: info.mime, data: copy }, [copy]);
      }
    }
    const muted = v.muted;
    v.muted = true;
    v.pause();
    const idle = (sb: SourceBuffer) =>
      sb.updating
        ? new Promise<void>((r) => addListener.call(sb, 'updateend', () => r(), { once: true }))
        : Promise.resolve();
    for (const sb of sbs) {
      try {
        await idle(sb);
        if (sb.buffered.length) {
          sb.remove(0, Number.POSITIVE_INFINITY);
          await idle(sb);
        }
      } catch {}
    }
    const end = (from: number) => {
      // The end of the buffered range holding `from` (every buffer must have it).
      let e = Number.POSITIVE_INFINITY;
      for (const sb of sbs) {
        let got = from;
        try {
          for (let i = 0; i < sb.buffered.length; i++)
            if (sb.buffered.start(i) <= from + 0.3 && sb.buffered.end(i) > from)
              got = sb.buffered.end(i);
        } catch {}
        e = Math.min(e, got);
      }
      return e;
    };
    const duration = () =>
      Number.isFinite(ms.duration) && ms.duration > 0 ? ms.duration : v.duration;
    let at = 0;
    let stuck = 0;
    while (capture === 'on' && at < duration() - 0.3 && stuck < 3) {
      v.currentTime = at;
      let reached = at;
      for (let i = 0; i < 75; i++) {
        await new Promise((r) => setTimeout(r, 200));
        reached = end(at);
        if (reached > at + 0.5) {
          // Let the player finish its read-ahead before stepping on.
          await new Promise((r) => setTimeout(r, 300));
          reached = end(at);
          break;
        }
      }
      if (reached <= at + 0.1) {
        // Some players fetch only while playing: a muted moment at 16× wakes them.
        stuck++;
        v.playbackRate = 16;
        void v.play().catch(() => {});
        await new Promise((r) => setTimeout(r, 1500));
        v.pause();
        v.playbackRate = 1;
        reached = end(at);
        if (reached <= at + 0.1) continue;
      }
      stuck = 0;
      at = reached;
    }
    v.currentTime = 0;
    v.pause();
    v.muted = muted;
    if (capture === 'on') emit({ type: 'eos', sbs: ids });
  }

  // YouTube plays its ads through the same <video>, each from its own MediaSource (plan 054: a
  // 25 s pre-roll was recorded and saved as the video). The MediaSource playing while the
  // player shows an ad is marked: nothing of it is recorded and its end finishes nothing.
  const adSources = new WeakSet<MediaSource>();
  const isAd = (ms: MediaSource | undefined): boolean => {
    if (!ms) return false;
    const el = ytPlayerEl();
    if (el?.matches('.ad-showing, .ad-interrupting')) {
      const v = el.querySelector<HTMLVideoElement>('video');
      const playing = v?.currentSrc ? blobSources.get(v.currentSrc) : undefined;
      if (playing) adSources.add(playing);
    }
    return adSources.has(ms);
  };
  // The stream played to its end: its buffers are complete (players don't always call
  // endOfStream). `ended` doesn't bubble; a capturing listener on the document still sees it.
  document.addEventListener(
    'ended',
    (e) => {
      if (capture !== 'on') return;
      const el = e.target as HTMLMediaElement | null;
      const ms = el?.currentSrc ? blobSources.get(el.currentSrc) : undefined;
      const sbs = ms && sourceBuffers.get(ms);
      if (sbs?.length && !isAd(ms)) emit({ type: 'eos', sbs });
    },
    true,
  );

  window.addEventListener('message', (m) => {
    if (m.source !== window) return;
    const c = (m.data as Record<string, unknown> | null)?.[CONTROL_TAG] as
      | CaptureControl
      | undefined;
    if (c && (c.capture === 'on' || c.capture === 'off')) control(c);
  });
  const session = (ms: MediaSource) => {
    let s = sessions.get(ms);
    if (!s) {
      s = { mimes: [], bytes: 0, appends: 0, last: 0 };
      sessions.set(ms, s);
    }
    return s;
  };
  // First append reports at once; later ones at most every 2 s, with a trailing report so the
  // final byte count always arrives even when the player stops appending.
  const flush = (s: Session, force = false) => {
    if (!s.blobUrl || !s.appends) return;
    const now = Date.now();
    if (!force && now - s.last < 2000) {
      s.trailing ??= setTimeout(
        () => {
          s.trailing = undefined;
          flush(s, true);
        },
        2000 - (now - s.last),
      );
      return;
    }
    s.last = now;
    // TikTok video pages (plan 078): the player streams the same file the page names — one card.
    if (onTiktok && /\/video\/\d+/.test(location.pathname)) return;
    post({ type: 'mse', blobUrl: s.blobUrl, mimes: s.mimes, bytes: s.bytes, appends: s.appends });
  };

  if (typeof MediaSource !== 'undefined') {
    wrap(
      URL,
      'createObjectURL',
      (orig) =>
        function createObjectURL(this: unknown, obj: unknown) {
          const url = orig.call(this, obj) as string;
          if (obj instanceof MediaSource) {
            session(obj).blobUrl = url;
            blobSources.set(url, obj);
          }
          return url;
        },
    );
    wrap(
      MediaSource.prototype,
      'addSourceBuffer',
      (orig) =>
        function addSourceBuffer(this: MediaSource, mime: string) {
          const sb = orig.call(this, mime) as SourceBuffer;
          session(this).mimes.push(String(mime));
          bufferOwner.set(sb, this);
          // frame-MediaSource-buffer: assembly keeps one MediaSource (an ad has its own).
          let ms = msIndex.get(this);
          if (ms === undefined) {
            ms = nextSource++;
            msIndex.set(this, ms);
          }
          const id = `${frameKey}-${ms}-${nextBuffer++}`;
          bufferIds.set(sb, { id, mime: String(mime) });
          buffersOf.set(this, [...(buffersOf.get(this) ?? []), sb]);
          sourceBuffers.set(this, [...(sourceBuffers.get(this) ?? []), id]);
          return sb;
        },
    );
    wrap(
      SourceBuffer.prototype,
      'appendBuffer',
      (orig) =>
        function appendBuffer(this: SourceBuffer, data: BufferSource) {
          const ms = bufferOwner.get(this);
          if (ms) {
            const s = session(ms);
            s.bytes += data.byteLength;
            s.appends += 1;
            flush(s, s.appends === 1);
          }
          const sb = bufferIds.get(this);
          if (sb && !isAd(ms)) {
            const v = ArrayBuffer.isView(data)
              ? new Uint8Array(data.buffer, data.byteOffset, Math.min(64, data.byteLength))
              : new Uint8Array(data, 0, Math.min(64, data.byteLength));
            if (looksInit(v)) {
              const all = ArrayBuffer.isView(data)
                ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
                : new Uint8Array(data);
              if (all.byteLength < 4 * 1024 * 1024) inits.set(sb.id, all.slice().buffer);
            }
          }
          if (sb && capture !== 'off' && !isAd(ms)) {
            // A copy: the player may reuse or detach its buffer after appending.
            const view = ArrayBuffer.isView(data)
              ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
              : new Uint8Array(data);
            const copy = view.slice().buffer;
            emit({ type: 'append', sb: sb.id, mime: sb.mime, data: copy }, [copy]);
          }
          return orig.call(this, data);
        },
    );
  }

  if (typeof MediaSource !== 'undefined')
    wrap(
      MediaSource.prototype,
      'endOfStream',
      (orig) =>
        function endOfStream(this: MediaSource, ...args: unknown[]) {
          const sbs = sourceBuffers.get(this);
          if (sbs?.length && capture !== 'off' && !isAd(this)) emit({ type: 'eos', sbs });
          return orig.apply(this, args);
        },
    );

  // --- canvas players (D17): count redraws per canvas; report one drawn like a video ---
  const canvasIds = new WeakMap<HTMLCanvasElement, string>();
  const canvases = new Map<string, WeakRef<HTMLCanvasElement>>();
  const drawn = new WeakMap<
    HTMLCanvasElement,
    { frames: number; since: number; bucket: number; reported: boolean }
  >();
  let nextCanvas = 0;
  const painted = (canvas: unknown) => {
    if (!(canvas instanceof HTMLCanvasElement)) return;
    const now = performance.now();
    let d = drawn.get(canvas);
    if (!d) {
      d = { frames: 0, since: now, bucket: -1, reported: false };
      drawn.set(canvas, d);
    }
    if (d.reported) return;
    const bucket = Math.floor(now / 30);
    if (bucket !== d.bucket) {
      d.bucket = bucket;
      d.frames++;
    }
    const elapsed = now - d.since;
    if (elapsed < 2000) return;
    if (d.frames / (elapsed / 1000) >= 10 && canvas.width >= 320 && canvas.height >= 180) {
      d.reported = true;
      const id = `${location.href}#canvas${nextCanvas++}`;
      canvasIds.set(canvas, id);
      canvases.set(id, new WeakRef(canvas));
      post({ type: 'canvas', id, width: canvas.width, height: canvas.height });
    } else {
      d.frames = 0;
      d.since = now;
    }
  };
  const countDraws = (proto: object | undefined, names: string[]) => {
    if (!proto) return;
    for (const name of names)
      wrap(
        proto,
        name,
        (orig) =>
          function (this: { canvas: unknown }, ...args: unknown[]) {
            painted(this.canvas);
            return orig.apply(this, args);
          },
      );
  };
  countDraws(globalThis.CanvasRenderingContext2D?.prototype, [
    'fillRect',
    'drawImage',
    'putImageData',
    'clearRect',
  ]);
  countDraws(globalThis.WebGLRenderingContext?.prototype, ['drawArrays', 'drawElements']);
  countDraws(globalThis.WebGL2RenderingContext?.prototype, ['drawArrays', 'drawElements']);

  // --- WebAudio heading for the speakers, so a canvas capture can take its sound ---
  const audible = new Map<BaseAudioContext, Set<AudioNode>>();
  if (typeof AudioNode !== 'undefined')
    wrap(
      AudioNode.prototype,
      'connect',
      (orig) =>
        function connect(this: AudioNode, dest: unknown, ...rest: unknown[]) {
          if (dest instanceof AudioDestinationNode) {
            const set = audible.get(this.context) ?? new Set<AudioNode>();
            set.add(this);
            audible.set(this.context, set);
          }
          return orig.call(this, dest, ...rest);
        },
    );

  // --- real-time capture (plan 011): MediaRecorder on an element, canvas or peer connection ---
  const peers = new Map<string, WeakRef<RTCPeerConnection>>();
  let recorder: MediaRecorder | undefined;
  const recordedId = `${frameKey}-cap`;
  // Recorder output bypasses the append switch: it exists only because capture was asked for.
  const send = (e: CaptureEvent, transfer: ArrayBuffer[] = []) =>
    window.postMessage({ [CAPTURE_TAG]: e }, '*', transfer);

  function streamFor(t: CaptureTarget): MediaStream | undefined {
    if (t.kind === 'webrtc') {
      const pc = peers.get(t.id)?.deref();
      const tracks =
        pc
          ?.getReceivers()
          .map((r) => r.track)
          .filter((x) => x.readyState === 'live') ?? [];
      return tracks.length ? new MediaStream(tracks) : undefined;
    }
    if (t.kind === 'canvas') {
      const canvas = canvases.get(t.id)?.deref();
      if (!canvas) return undefined;
      const stream = canvas.captureStream(30);
      for (const [ctx, nodes] of audible) {
        if (!(ctx instanceof AudioContext) || !nodes.size) continue;
        const dest = ctx.createMediaStreamDestination();
        for (const n of nodes) n.connect(dest);
        for (const track of dest.stream.getAudioTracks()) stream.addTrack(track);
        break;
      }
      return stream;
    }
    const el = ([...document.querySelectorAll('video, audio')] as HTMLMediaElement[]).find(
      (m) => m.currentSrc === t.id || m.src === t.id,
    ) as (HTMLMediaElement & { captureStream?: () => MediaStream }) | undefined;
    if (!el?.captureStream) return undefined;
    // A capture lasts as long as the element plays: start it, and stop when it ends.
    el.addEventListener('ended', () => stopRecorder(), { once: true });
    if (el.paused) void el.play().catch(() => {});
    return el.captureStream();
  }

  function startRecorder(t: CaptureTarget): void {
    if (recorder) return;
    const stream = streamFor(t);
    if (!stream) return; // not this frame's (every frame is asked)
    const video = stream.getVideoTracks().length > 0;
    const types = video
      ? [
          'video/mp4;codecs=avc1.640028,mp4a.40.2',
          'video/webm;codecs=vp9,opus',
          'video/webm;codecs=vp8,opus',
          'video/webm',
        ]
      : ['audio/webm;codecs=opus', 'audio/mp4'];
    const mimeType = types.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
    const r = new MediaRecorder(
      stream,
      mimeType ? { mimeType, videoBitsPerSecond: 8_000_000 } : {},
    );
    recorder = r;
    let chain = Promise.resolve();
    r.ondataavailable = (e) => {
      if (!e.data.size) return;
      chain = chain.then(async () => {
        const data = await e.data.arrayBuffer();
        send({ type: 'append', sb: recordedId, mime: r.mimeType, data }, [data]);
      });
    };
    r.onstop = () => {
      chain = chain.then(() => send({ type: 'eos', sbs: [recordedId] }));
      recorder = undefined;
    };
    r.start(1000);
  }

  function stopRecorder(): void {
    if (recorder?.state !== 'inactive') recorder?.stop();
  }

  // --- site extractors (plan 015) ---
  interface YtPlayer extends HTMLElement {
    getPlayerResponse?: () => PlayerResponse | undefined;
    setPlaybackQualityRange?: (min: string, max: string) => void;
    setPlaybackQuality?: (q: string) => void;
    setPlaybackRate?: (r: number) => void;
    seekTo?: (s: number, allowAhead: boolean) => void;
    playVideo?: () => void;
    mute?: () => void;
  }
  const isYoutube = /(^|\.)(youtube\.com|youtube-nocookie\.com)$/.test(location.hostname);
  // A Short plays in its own player (`#shorts-player`); `#movie_player`, when present there, is
  // the watch page's idle one and answers for another video or none (plan 075).
  const ytPlayer = () => ytPlayerEl() as YtPlayer | null;
  const ytReported = new Set<string>();
  const reportYoutube = () => {
    const resp =
      ytPlayer()?.getPlayerResponse?.() ??
      (window as unknown as { ytInitialPlayerResponse?: PlayerResponse }).ytInitialPlayerResponse;
    const media = resp && youtubeMedia(resp);
    if (!media || ytReported.has(media.site.id)) return;
    // ytInitialPlayerResponse is stale after an in-app navigation: trust it only on its own page.
    const here =
      new URLSearchParams(location.search).get('v') ?? location.pathname.split('/').at(-1);
    if (here && here !== media.site.id) return;
    ytReported.add(media.site.id);
    post({ type: 'site', media });
  };
  // Instagram (plans 028, 077): a post opened directly ships its item in the page's JSON; one
  // opened inside the app, a carousel's later pictures and every story arrive in the app's own
  // API answers, kept here (the last few). The item on screen is reported picture by picture,
  // video by video: DASH manifests to the DASH pipeline, plain MP4s and pictures as files.
  const igReported = new Set<string>();
  const igJson: unknown[] = [];
  /** One post, picture by picture, video by video → the URLs it was reported under. */
  const postInstagram = (found: InstagramPost, grid?: true): string[] => {
    const { title, media } = found;
    const several = media.length > 1;
    const own: string[] = [];
    for (const [i, m] of media.entries()) {
      const name = title ? (several ? `${title} (${i + 1})` : title) : undefined;
      const dims = m.width && m.height ? { width: m.width, height: m.height } : {};
      const url = m.kind === 'dash' ? instagramManifestUrl(m) : m.url;
      own.push(url);
      post({
        type: 'media',
        url,
        kind: m.kind === 'dash' ? 'dash' : 'file',
        via: 'config',
        ...(m.kind === 'dash' ? { text: m.mpd } : {}),
        ...(m.kind === 'image' ? { content: 'image' as const } : {}),
        ...(m.kind === 'video' ? { mime: 'video/mp4' } : {}),
        ...(name ? { title: name } : {}),
        ...(found.thumbnail && m.kind !== 'image' ? { poster: found.thumbnail } : {}),
        ...(m.kind === 'dash' ? {} : dims),
        ...(m.kind === 'video' && m.variants ? { variants: m.variants } : {}),
        ...(m.kind !== 'image' && found.duration ? { duration: found.duration } : {}),
        ...(grid ? { grid } : {}),
      });
    }
    return own;
  };
  const reportInstagram = () => {
    const code = instagramCode(location.href);
    const reel = code ? undefined : instagramHighlight(location.href);
    const story = code || reel ? undefined : instagramStoryId(location.href);
    // Plan 077: a story opened through the "View story" gate keeps /stories/<user>/.
    const user = code || reel || story ? undefined : instagramStoryUser(location.href);
    const key = code ?? reel ?? story ?? (user ? `story:${user}` : undefined);
    if (!key || igReported.has(key)) return;
    const html = code || reel || user ? document.documentElement.outerHTML : '';
    let found = code
      ? instagramPost(html, code)
      : reel
        ? instagramReelFromPage(html, reel)
        : user
          ? instagramUserStoryFromPage(html, user)
          : undefined;
    for (let i = igJson.length - 1; !found && i >= 0; i--) {
      if (reel) {
        found = instagramReel(igJson[i], reel);
        continue;
      }
      if (user) {
        found = instagramUserStory(igJson[i], user);
        continue;
      }
      const item = findInstagramItem(igJson[i], code ? { code } : { pk: key });
      if (item) found = instagramFromItem(item, key);
    }
    if (!found) return;
    igReported.add(key);
    // This post is the page's content; feed and suggestions around it are "elsewhere".
    post({ type: 'page', own: postInstagram(found) });
  };
  // Profile pages (plan 090): the grid preloads clips; each answer's posts name them by path.
  const igNamed = new Set<string>();
  const reportProfile = () => {
    if (!instagramProfile(location.href)) return;
    const names = igJson
      .flatMap((j) => instagramPreloadNames(j))
      .filter((n) => !igNamed.has(n.path));
    if (!names.length) return;
    for (const n of names) igNamed.add(n.path);
    post({ type: 'page', names });
  };
  // Plan 091: every post the grid has loaded, one by one (the background keeps them only in
  // "List every post"); the list so far is the profile's own content. Only the answer that
  // just arrived is read: older ones may be another page's (the feed, another profile), and
  // the owner's name can't tell — a shared post is listed under its co-author.
  const igListed = new Set<string>();
  const igListedUrls = new Map<string, string[]>();
  const reportGrid = (answer?: unknown) => {
    const user = instagramProfile(location.href);
    if (!user) return;
    const urls = igListedUrls.get(user) ?? [];
    const before = urls.length;
    for (const found of answer ? instagramGridPosts(answer) : []) {
      if (igListed.has(found.code)) continue;
      igListed.add(found.code);
      urls.push(...postInstagram(found, true));
    }
    igListedUrls.set(user, urls);
    if (urls.length > before || (!answer && urls.length)) post({ type: 'page', listed: urls });
  };
  if (onInstagram) {
    apiTaps.push({
      url: /\/(api\/v1|graphql)\//,
      text: /image_versions2|video_versions|video_dash_manifest/,
      store: igJson,
      report: () => {
        reportInstagram();
        reportProfile();
        reportGrid(igJson.at(-1));
      },
    });
    // Up to ten reads after each URL change (the page fills its data after load); between
    // changes only a URL compare a second — the page HTML is large (~1 MB).
    let last = '';
    let tries = 0;
    setInterval(() => {
      if (location.href !== last) {
        last = location.href;
        tries = 0;
        // Back on a profile after a post: its list is the page's own content again.
        reportGrid();
      }
      if (tries++ < 10) reportInstagram();
    }, 1000);
  }
  // X / Twitter (plan 079): a post's media come in the app's GraphQL answers; the post on
  // screen is reported picture by picture, video by video. The app's own interface clips
  // (abs.twimg.com, pbs.twimg.com/static) are "elsewhere on the page".
  const xReported = new Set<string>();
  const xJson: unknown[] = [];
  const reportX = () => {
    const id = xStatusId(location.href);
    if (!id || xReported.has(id)) return;
    let found: ReturnType<typeof xPost>;
    for (let i = xJson.length - 1; !found && i >= 0; i--) found = xPost(xJson[i], id);
    if (!found) return;
    xReported.add(id);
    const several = found.media.length > 1;
    for (const [i, m] of found.media.entries()) {
      const name = found.title ? (several ? `${found.title} (${i + 1})` : found.title) : undefined;
      post({
        type: 'media',
        url: m.url,
        kind: 'file',
        via: 'config',
        ...(m.kind === 'image' ? { content: 'image' as const } : { mime: 'video/mp4' }),
        ...(name ? { title: name } : {}),
        ...(m.kind === 'video' && m.poster ? { poster: m.poster } : {}),
        ...(m.width && m.height ? { width: m.width, height: m.height } : {}),
        ...(m.kind === 'video' && m.duration ? { duration: m.duration } : {}),
        ...(m.kind === 'video' && m.variants.length > 1
          ? {
              variants: m.variants.map((v) => ({
                url: v.url,
                ...(v.width && v.height ? { width: v.width, height: v.height } : {}),
                ...(v.bitrate ? { bandwidth: v.bitrate } : {}),
              })),
            }
          : {}),
      });
    }
    post({ type: 'page', own: found.media.map((m) => m.url) });
  };
  // Plan 102: a timeline's videos are named by their posts, path by path (as on Pinterest).
  const xNamed = new Set<string>();
  const reportXNames = (answer: unknown) => {
    const names = xVideoNames(answer).filter((n) => !xNamed.has(n.path));
    if (!names.length) return;
    for (const n of names) xNamed.add(n.path);
    post({ type: 'page', names });
  };
  if (onX) {
    apiTaps.push({
      url: /\/i\/api\/graphql\//,
      text: /extended_entities/,
      store: xJson,
      report: () => {
        reportX();
        reportXNames(xJson.at(-1));
      },
    });
    let last = '';
    let tries = 0;
    setInterval(() => {
      if (location.href !== last) {
        last = location.href;
        tries = 0;
      }
      if (tries++ < 10) reportX();
    }, 1000);
  }
  // Pinterest (plan 062): the pin page ships its pin (videos as MP4/HLS, original pictures);
  // each is reported with the pin's title. Checked after load and as the app navigates.
  const pinReported = new Set<string>();
  let pinOwns = false;
  const reportPinterest = () => {
    const id = pinterestPinId(location.href);
    // Off a pin (back to a grid in-app): the pin's claim no longer holds.
    if (!id && pinOwns) {
      pinOwns = false;
      pinReported.clear();
      post({ type: 'page', own: null });
    }
    if (!id || pinReported.has(id)) return;
    const pin = pinterestPin(document.documentElement.outerHTML, id);
    if (!pin) return;
    pinReported.add(id);
    // Plan 102: a pin with no words of its own is still named after itself, not the tab.
    const title = pin.title ?? `Pinterest pin ${id}`;
    // One video per pin: the best MP4 (or the HLS stream), its other sizes are the same video.
    const video = pin.videos[0];
    // Plan 102: a video pin is the page's own content; related pins' previews (and the pin's
    // own HLS copy of the same video) are "elsewhere". Only when the video was read — a claim
    // without it would hide the pin's real video.
    if (video) {
      post({ type: 'page', own: [video.url, ...pin.images.map((i) => i.url)] });
      pinOwns = true;
    }
    if (video)
      post({
        type: 'media',
        url: video.url,
        kind: video.kind,
        via: 'config',
        title,
        siteTitle: true,
        ...(pin.thumbnail ? { poster: pin.thumbnail } : {}),
        ...(video.width && video.height ? { width: video.width, height: video.height } : {}),
      });
    for (const [i, img] of pin.images.entries())
      post({
        type: 'media',
        url: img.url,
        kind: 'file',
        via: 'config',
        content: 'image',
        title: pin.images.length > 1 ? `${title} (${i + 1})` : title,
        siteTitle: true,
        ...(img.width && img.height ? { width: img.width, height: img.height } : {}),
      });
  };
  // TikTok (plan 078): the video page's rehydration JSON holds the item — its caption, author,
  // cover and the address the player plays; reported so the card the network found gets them.
  const ttReported = new Set<string>();
  const ttJson: unknown[] = [];
  const reportTiktok = () => {
    const id = tiktokVideoId(location.href);
    if (!id || ttReported.has(id)) return;
    const json: unknown[] = [];
    for (const el of document.querySelectorAll(
      'script#__UNIVERSAL_DATA_FOR_REHYDRATION__, script#SIGI_STATE, script#__NEXT_DATA__',
    ))
      try {
        json.push(JSON.parse(el.textContent ?? ''));
      } catch {}
    // After an in-app move (next video, a photo post) the item is only in the app's API answers.
    json.push(...ttJson);
    const photos = tiktokPhotos(json, id);
    if (photos) {
      ttReported.add(id);
      post({ type: 'page', own: photos.images.map((i) => i.url) });
      for (const [i, img] of photos.images.entries())
        post({
          type: 'media',
          url: img.url,
          kind: 'file',
          via: 'config',
          content: 'image',
          ...(photos.title
            ? { title: photos.images.length > 1 ? `${photos.title} (${i + 1})` : photos.title }
            : {}),
          ...(img.width && img.height ? { width: img.width, height: img.height } : {}),
        });
      return;
    }
    const item = tiktokItem(json, id);
    if (!item) return;
    ttReported.add(id);
    // This video is the page's content; the feed's preloads, covers and the login pop-up's
    // background video are hidden as "elsewhere on the page".
    post({ type: 'page', own: [item.url] });
    post({
      type: 'media',
      url: item.url,
      kind: 'file',
      via: 'config',
      mime: 'video/mp4',
      ...(item.title ? { title: item.title } : {}),
      ...(item.cover ? { poster: item.cover } : {}),
      ...(item.width && item.height ? { width: item.width, height: item.height } : {}),
      ...(item.duration ? { duration: item.duration } : {}),
      ...(item.variants
        ? {
            variants: item.variants.map((v) => ({
              url: v.url,
              ...(v.width && v.height ? { width: v.width, height: v.height } : {}),
              ...(v.bitrate ? { bandwidth: v.bitrate } : {}),
              ...(v.size ? { size: v.size } : {}),
              ...(v.codecs ? { codecs: v.codecs } : {}),
            })),
          }
        : {}),
    });
  };
  if (onTiktok) {
    apiTaps.push({
      url: /\/api\//,
      text: /"playAddr"|"imagePost"/,
      store: ttJson,
      report: () => reportTiktok(),
    });
    let last = '';
    let tries = 0;
    setInterval(() => {
      if (location.href !== last) {
        last = location.href;
        tries = 0;
      }
      if (tries++ < 10) reportTiktok();
    }, 1000);
  }
  if (/(^|\.)pinterest\.[a-z.]+$/.test(location.hostname)) {
    // Plan 102: a grid (search, home, a board, related pins) preloads its videos; each pin's
    // JSON — in the page's scripts, then in every answer as the grid scrolls — names them.
    const pinNamed = new Set<string>();
    const nameFrom = (data: unknown) => {
      const names = pinterestVideoNames(data).filter((n) => !pinNamed.has(n.path));
      if (!names.length) return;
      for (const n of names) pinNamed.add(n.path);
      post({ type: 'page', names });
    };
    const pinJson: unknown[] = [];
    apiTaps.push({
      url: /\/resource\/|graphql/,
      text: /"video_list"|"videoList"/,
      store: pinJson,
      report: () => nameFrom(pinJson.at(-1)),
    });
    const nameFromScripts = () => {
      for (const el of document.querySelectorAll('script')) {
        const text = el.textContent ?? '';
        if (/"video_list"|"videoList"/.test(text)) for (const d of jsonObjectsIn(text)) nameFrom(d);
      }
    };
    let last = '';
    let tries = 0;
    setInterval(() => {
      if (location.href !== last) {
        last = location.href;
        tries = 0;
      }
      if (tries === 0 || tries === 4) nameFromScripts();
      if (tries++ < 10) reportPinterest();
    }, 1000);
  }
  if (isYoutube) {
    // The page fills its player data after load and on every in-app navigation.
    for (const ev of ['DOMContentLoaded', 'yt-navigate-finish', 'yt-player-updated'])
      document.addEventListener(ev, () => setTimeout(reportYoutube, 300));
    let tries = 0;
    const poll = setInterval(() => {
      reportYoutube();
      if (++tries > 20) clearInterval(poll);
    }, 1000);
  }

  // Direct formats from the page's own session (plan 030): the ANDROID_VR client answers with
  // plain URLs for many videos; the worker probes them and falls back to recording if not.
  if (isYoutube)
    window.addEventListener('message', async (m) => {
      if (m.source !== window) return;
      const req = (m.data as Record<string, unknown> | null)?.[RESOLVE_TAG] as
        | ResolveRequest
        | undefined;
      if (!req || typeof req !== 'object' || !('videoId' in req)) return;
      const reply = (r: ResolveResponse) =>
        window.postMessage({ [RESOLVE_TAG]: { reply: r } }, '*');
      if (req.want === 'sabr') {
        try {
          reply(await sabrInputs(req));
        } catch (e) {
          reply({ id: req.id, error: String(e) });
        }
        return;
      }
      try {
        const cfg = (window as unknown as { ytcfg?: { get: (k: string) => unknown } }).ytcfg;
        const context = cfg?.get('INNERTUBE_CONTEXT') as
          | { client: Record<string, unknown> }
          | undefined;
        if (!cfg || !context)
          return reply({ id: req.id, error: 'the YouTube page has no player context yet' });
        const key = cfg.get('INNERTUBE_API_KEY');
        const sts = cfg.get('STS') as number | undefined;
        const res = await fetch(`/youtubei/v1/player?key=${key}&prettyPrint=false`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(androidVrPlayerRequest(context, req.videoId, sts)),
        });
        const json = await res.json();
        const status = json?.playabilityStatus?.status;
        if (status !== 'OK')
          return reply({
            id: req.id,
            error: json?.playabilityStatus?.reason ?? status ?? `HTTP ${res.status}`,
          });
        reply({ id: req.id, formats: youtubeDirectFormats(json), captions: youtubeCaptions(json) });
      } catch (e) {
        reply({ id: req.id, error: String(e) });
      }
    });

  /**
   * Plan 081: the inputs of a SABR fetch for the video on screen. Needs one SABR request of the
   * player for this video; when there is none yet (no autoplay), the player is started muted for
   * a moment and paused again — no reload, nothing kept playing.
   */
  async function sabrInputs(req: ResolveRequest): Promise<ResolveResponse> {
    type Fmt = Record<string, unknown> & {
      itag: number;
      audioTrack?: { id?: string; audioIsDefault?: boolean; displayName?: string };
    };
    type Resp = {
      videoDetails?: { videoId?: string; lengthSeconds?: string };
      streamingData?: { serverAbrStreamingUrl?: string; adaptiveFormats?: Fmt[] };
      playerConfig?: {
        mediaCommonConfig?: {
          mediaUstreamerRequestConfig?: { videoPlaybackUstreamerConfig?: string };
        };
      };
    };
    const p = ytPlayer() as
      | (YtPlayer & {
          isMuted?: () => boolean;
          unMute?: () => void;
          pauseVideo?: () => void;
        })
      | null;
    const resp = (p?.getPlayerResponse?.() ?? undefined) as Resp | undefined;
    if (!resp || resp.videoDetails?.videoId !== req.videoId)
      return { id: req.id, error: 'the player is not on this video' };
    const ustreamerConfig =
      resp.playerConfig?.mediaCommonConfig?.mediaUstreamerRequestConfig
        ?.videoPlaybackUstreamerConfig;
    if (!ustreamerConfig || !resp.streamingData?.serverAbrStreamingUrl)
      return { id: req.id, error: 'this video has no SABR stream' };
    const fresh = () => sabrSeen && (!sabrSeen.videoId || sabrSeen.videoId === req.videoId);
    // The player's first requests can go out before its attestation (PO token) is ready: a few
    // requests in, the token is there. Enough of them already → nothing is played.
    // Its first seconds use a short-lived "cold start" token; the attested one comes once the
    // player's check has run — a request from 5 s after the first, measured on a 24-min video.
    const ready = () =>
      fresh() &&
      (sabrSeen?.count ?? 0) >= 2 &&
      (sabrSeen?.at ?? 0) - (sabrSeen?.first ?? 0) >= 5000;
    if (!ready() && p) {
      const muted = p.isMuted?.() ?? false;
      p.mute?.();
      p.playVideo?.();
      // At most ~12 s; a short video may be fully loaded in one or two requests — then the
      // latest one is used as it is. Woken by the requests themselves plus one deadline: a
      // background tab clamps timers, so a 200 ms poll took over a minute there (plan 089).
      await new Promise<void>((resolve) => {
        const done = () => {
          sabrWaiters.delete(check);
          clearTimeout(timer);
          resolve();
        };
        const check = () => {
          if (ready()) done();
        };
        const timer = setTimeout(done, 12_000);
        sabrWaiters.add(check);
      });
      p.pauseVideo?.();
      if (!muted) p.unMute?.();
    }
    const seen = fresh() ? sabrSeen : undefined;
    const formats = (resp.streamingData.adaptiveFormats ?? []).map((f) => {
      const out: Record<string, unknown> = {
        itag: f.itag,
        lastModified: String(f.lastModified ?? ''),
        bitrate: Number(f.bitrate ?? 0),
        approxDurationMs: Number(f.approxDurationMs ?? 0),
      };
      for (const k of [
        'xtags',
        'width',
        'height',
        'mimeType',
        'quality',
        'qualityLabel',
        'audioQuality',
      ])
        if (f[k] !== undefined) out[k] = f[k];
      if (f.contentLength) out.contentLength = Number(f.contentLength);
      if (f.averageBitrate) out.averageBitrate = Number(f.averageBitrate);
      if (f.isDrc) out.isDrc = true;
      if (f.audioTrack?.id) {
        out.audioTrackId = f.audioTrack.id;
        out.language = f.audioTrack.id.split('.')[0] ?? null;
        out.isOriginal = !!f.audioTrack.audioIsDefault;
      }
      return out;
    });
    const durationMs =
      Number(resp.videoDetails?.lengthSeconds ?? 0) * 1000 ||
      Math.max(...formats.map((f) => Number(f.approxDurationMs) || 0));
    const cfg = (window as unknown as { ytcfg?: { get: (k: string) => unknown } }).ytcfg;
    const clientVersion = cfg?.get('INNERTUBE_CLIENT_VERSION');
    const sabr: NonNullable<ResolveResponse['sabr']> = {
      // The player's URL is already deciphered; its request number is SABR's own business.
      url: (seen?.url ?? resp.streamingData.serverAbrStreamingUrl).replace(/([?&])rn=\d+&?/, '$1'),
      ustreamerConfig,
      formats,
      durationMs,
    };
    if (seen) sabr.requestBody = seen.body;
    if (typeof clientVersion === 'string') sabr.clientVersion = clientVersion;
    return { id: req.id, sabr };
  }

  /** Recording a YouTube video: hold the quality, start over, mute, and play as fast as allowed. */
  async function prepareYoutube(
    quality: number | undefined,
    speed: number,
    audioLang?: string,
  ): Promise<void> {
    for (let i = 0; i < 100 && !ytPlayer()?.getPlayerResponse; i++)
      await new Promise((r) => setTimeout(r, 200));
    const p = ytPlayer();
    if (!p) return;
    if (quality) {
      const q = youtubeQuality(quality);
      p.setPlaybackQualityRange?.(q, q);
      p.setPlaybackQuality?.(q);
    }
    if (audioLang) {
      // Dubbed audio: pick the player's track in that language (best effort, internal API).
      type AudioTrack = { id?: string; getLanguageInfo?: () => { getId?: () => string } };
      const player = p as YtPlayer & {
        getAvailableAudioTracks?: () => AudioTrack[];
        setAudioTrack?: (t: AudioTrack) => void;
      };
      const tracks = player.getAvailableAudioTracks?.() ?? [];
      const want = tracks.find(
        (t) => (t.getLanguageInfo?.().getId?.() ?? t.id ?? '').split('.')[0] === audioLang,
      );
      if (want) player.setAudioTrack?.(want);
    }
    p.mute?.();
    p.seekTo?.(0, true);
    p.playVideo?.();
    p.setPlaybackRate?.(Math.min(2, speed));
    const v = p.querySelector('video');
    if (v && speed > 2) v.playbackRate = Math.min(16, speed);
    // The player may pick its own quality once streaming starts: hold it again then.
    if (quality && v) {
      const q = youtubeQuality(quality);
      const hold = () => {
        p.setPlaybackQualityRange?.(q, q);
        p.setPlaybackQuality?.(q);
      };
      v.addEventListener('playing', hold, { once: true });
      for (const ms of [1000, 3000]) setTimeout(hold, ms);
    }
  }

  // --- WebRTC remote tracks (D18) ---
  if (typeof RTCPeerConnection !== 'undefined') {
    let next = 0;
    const ids = new WeakMap<RTCPeerConnection, string>();
    wrap(
      RTCPeerConnection.prototype,
      'setRemoteDescription',
      (orig) =>
        function setRemoteDescription(this: RTCPeerConnection, ...args: unknown[]) {
          if (!ids.has(this)) {
            const id = `${location.href}#pc${next++}`;
            ids.set(this, id);
            peers.set(id, new WeakRef(this));
            const kinds = new Set<'audio' | 'video'>();
            addListener.call(this, 'track', (e: Event) => {
              kinds.add((e as RTCTrackEvent).track.kind as 'audio' | 'video');
              post({ type: 'webrtc', id, tracks: [...kinds] });
            });
          }
          return orig.apply(this, args);
        },
    );
  }

  // --- EME (D12): the page asks for a key system ---
  if ('requestMediaKeySystemAccess' in Navigator.prototype) {
    wrap(
      Navigator.prototype,
      'requestMediaKeySystemAccess',
      (orig) =>
        function requestMediaKeySystemAccess(this: Navigator, ...args: unknown[]) {
          post({ type: 'drm', keySystem: String(args[0]) });
          return orig.apply(this, args);
        },
    );
  }
}
