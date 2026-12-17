// Network sniffer (plan 004): every response a tab receives is classified; files and manifests
// become Observations in the tab's registry, ambiguous media-element loads are identified by
// their first bytes (D2), and each new manifest is read once so its variants/segments/BaseURL
// files fold into it instead of showing up as more videos.
import {
  type Container,
  classify,
  manifestRefs,
  type Observation,
  observationKind,
  type ParsedManifest,
  parseManifest,
  type SourceHeaders,
  sniff,
  withDuration,
} from '@downloader-extension/core';
import { logUrl } from '@downloader-extension/core/event';
import { diag } from '../diag.ts';
import { withHeaders } from '../engine/dnr.ts';
import { changed, forget, registryFor } from './store.ts';

type Details = Browser.webRequest.OnResponseStartedDetails;

/** Referer/Origin each request was sent with, until its response arrives. */
const sent = new Map<string, SourceHeaders>();
/** requestId → the first address of a redirected request (plan 102). */
const redirects = new Map<string, string>();

function header(
  headers: Browser.webRequest.HttpHeader[] | undefined,
  name: string,
): string | undefined {
  return headers?.find((h) => h.name.toLowerCase() === name)?.value;
}

function totalSize(d: Details): number | undefined {
  const range = header(d.responseHeaders, 'content-range');
  const total = range ? /\/(\d+)$/.exec(range)?.[1] : undefined;
  if (total) return Number(total);
  const len = header(d.responseHeaders, 'content-length');
  return d.statusCode === 200 && len ? Number(len) : undefined;
}

/** First bytes of a URL, fetched by the extension (cookies flow via host permission). */
export async function firstBytes(
  url: string,
  headers: SourceHeaders = {},
  n = 64,
): Promise<Uint8Array> {
  const init: RequestInit = { credentials: 'include', headers: { Range: `bytes=0-${n - 1}` } };
  // Referer/Origin are forbidden fetch headers: a DNR rule replays them for this read.
  const res = await withHeaders(url, headers, () => fetch(url, init));
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const { value } = await reader.read();
  void reader.cancel();
  return (value ?? new Uint8Array()).subarray(0, n);
}

async function fetchText(url: string, headers?: SourceHeaders): Promise<string | null> {
  try {
    return await withHeaders(url, headers, async () => {
      const res = await fetch(url, { credentials: 'include' });
      return res.ok ? await res.text() : null;
    });
  } catch {
    return null;
  }
}

/** A file's size as its server states it (HEAD), or undefined. */
export async function fileSize(url: string, headers?: SourceHeaders): Promise<number | undefined> {
  try {
    return await withHeaders(url, headers, async () => {
      const res = await fetch(url, { method: 'HEAD', credentials: 'include' });
      const n = Number(res.headers.get('content-length') ?? 0);
      return res.ok && n > 0 ? n : undefined;
    });
  } catch {
    return undefined;
  }
}

const pages = new Map<string, boolean>();

/**
 * Plan 098: a link whose address ends like a media file but whose server answers with a web
 * page (a wiki's "File:Clip.webm" page). Only a clear "text/html" says so; no answer says nothing.
 */
export async function isWebPage(url: string, headers?: SourceHeaders): Promise<boolean> {
  const known = pages.get(url);
  if (known !== undefined) return known;
  let page = false;
  try {
    page = await withHeaders(url, headers, async () => {
      const res = await fetch(url, { method: 'HEAD', credentials: 'include' });
      // Any answer in HTML, an error page included: no video comes back as a web page.
      return /^(text\/html|application\/xhtml)/i.test(res.headers.get('content-type') ?? '');
    });
  } catch {}
  if (pages.size > 2000) pages.clear();
  pages.set(url, page);
  return page;
}

/**
 * The body of an address a site's API named as a stream (plan 063), when it really is a
 * playlist — some sites answer an ad schedule or an error page at a `.m3u8` address.
 */
export async function playlistText(url: string, headers?: SourceHeaders): Promise<string | null> {
  const text = await fetchText(url, headers);
  if (text === null) return null;
  return sniff(new TextEncoder().encode(text.slice(0, 256)))?.kind === 'manifest' ? text : null;
}

/**
 * Reads a newly seen manifest once: its references fold variants/files into its Media (004),
 * its parse fills renditions, tracks, duration, live and DRM (006). An HLS master has no
 * duration of its own, so its smallest variant is read too.
 */
export async function readManifest(
  tabId: number,
  url: string,
  format: 'hls' | 'dash' | 'smooth',
  body?: string,
  sent?: SourceHeaders,
  /** `body` is the page's own copy (the hook read it), not our fetch. */
  pages = false,
): Promise<void> {
  const attempt = `${tabId} ${url} ${JSON.stringify(sent ?? null)} ${body ? 'body' : ''}`;
  if (reading.has(attempt) || (failures.get(url) ?? 0) >= 3) return;
  reading.add(attempt);
  try {
    if (!(await read(tabId, url, format, body, sent, pages)))
      failures.set(url, (failures.get(url) ?? 0) + 1);
  } finally {
    reading.delete(attempt);
    if (failures.size > 500) failures.delete(failures.keys().next().value as string);
  }
}

/** Each tab's top-frame address at its last in-app move. */
const moves = new Map<number, string>();
/** Manifests whose body the page itself handed over, per tab. */
const fromPage = new Set<string>();
/** Reads in flight, so one manifest seen by several paths at once is fetched once per header set. */
const reading = new Set<string>();
/** Refused reads per manifest: a live playlist polled every few seconds is retried 3 times, not forever. */
const failures = new Map<string, number>();

async function read(
  tabId: number,
  url: string,
  format: 'hls' | 'dash' | 'smooth',
  body?: string,
  sent?: SourceHeaders,
  pages = false,
): Promise<boolean> {
  const registry = await registryFor(tabId);
  // The page's own copy was already read (plan 063): asking the address again can only get a
  // differently signed, sometimes poorer answer — the player's is the one that plays.
  if (!pages && fromPage.has(`${tabId} ${url}`)) return true;
  if (pages && body) {
    fromPage.add(`${tabId} ${url}`);
    if (fromPage.size > 500) fromPage.delete(fromPage.values().next().value as string);
  }
  // The headers the page sent for it (sniffer), else those recorded on its source (hook path).
  const headers =
    sent ??
    registry
      .list()
      .flatMap((m) => m.sources)
      .find((s) => s.url === url)?.headers;
  // A body the page hook already read wins: one-shot or POST-only manifests can't be refetched.
  const text = body ?? (await fetchText(url, headers));
  if (text === null) return false;
  registry.setRefs(url, manifestRefs(format, text, url));
  let parsed: ParsedManifest;
  try {
    parsed = parseManifest(format, text, url);
  } catch (e) {
    console.warn('downloader-extension: manifest parse failed', url, e);
    await changed(tabId);
    return true;
  }
  if (parsed.type === 'master') {
    const smallest = parsed.renditions.at(-1)?.uri;
    const variant = smallest ? await fetchText(smallest, headers) : null;
    if (variant !== null) {
      try {
        parsed = withDuration(parsed, parseManifest('hls', variant, smallest ?? url));
      } catch {
        // keep the master's own facts
      }
    }
  }
  const media = registry.list().find((m) => m.sources[0]?.url === url);
  diag({
    area: 'detect',
    level: 'info',
    type: 'step',
    tabId,
    url,
    detail: `manifest read (${pages ? "the page's copy" : body ? 'named, fetched' : 'fetched'}): ${parsed.renditions.length} quality(ies), ${parsed.audio.length + parsed.subtitles.length} track(s)${media ? '' : ' — no card for it'}`,
  });
  if (media) {
    const patch: Parameters<typeof registry.update>[1] = {
      live: parsed.live,
      drm: parsed.drm,
      renditions: parsed.renditions,
      tracks: [...parsed.audio, ...parsed.subtitles],
    };
    if (parsed.duration !== undefined) patch.duration = parsed.duration;
    // Plan 105: nothing to play (BBC's thumbnail-only DASH): never a card.
    if (
      parsed.format === 'dash' &&
      !parsed.live &&
      !parsed.renditions.length &&
      !parsed.audio.length &&
      !parsed.subtitles.length
    )
      patch.empty = true;
    registry.update(media.id, patch);
    // Plan 098: the same stream at another address of the same playlist is the same video.
    registry.foldSameStream(media.id);
  }
  await changed(tabId);
  return true;
}

async function onResponse(d: Details): Promise<void> {
  if (d.tabId < 0) return; // our own requests, and anything not in a tab
  const headers = sent.get(d.requestId) ?? {};
  sent.delete(d.requestId);
  const redirectedFrom = redirects.get(d.requestId);
  redirects.delete(d.requestId);
  const mime = header(d.responseHeaders, 'content-type')?.split(';')[0]?.trim().toLowerCase();
  const size = totalSize(d);
  const info: Parameters<typeof classify>[0] = {
    url: d.url,
    status: d.statusCode,
    requestType: d.type,
  };
  if (mime) info.mime = mime;
  if (size !== undefined) info.size = size;
  let c = classify(info);
  let container: Container | undefined = c.kind === 'file' ? c.container : undefined;
  let via: 'network' | 'probe' = 'network';
  if (c.kind === 'sniff') {
    const found = await firstBytes(d.url, headers).then(sniff, () => null);
    if (!found) return;
    c = found;
    container = found.kind === 'file' ? found.container : undefined;
    via = 'probe';
  }
  const kind = observationKind(c);
  if (!kind) return;
  const o: Observation = {
    url: d.url,
    kind,
    headers,
    evidence: { via, at: Date.now(), frameId: d.frameId, detail: `${d.type} ${mime ?? 'no type'}` },
  };
  if (mime) o.mime = mime;
  if (size !== undefined) o.size = size;
  if (container) o.container = container;
  if (redirectedFrom && redirectedFrom !== d.url) o.redirectedFrom = redirectedFrom;

  const registry = await registryFor(d.tabId);
  const media = registry.add(o);
  diag({
    area: 'detect',
    level: 'trace',
    type: 'sniff',
    tabId: d.tabId,
    mediaId: media.id,
    kind,
    url: d.url,
    detail: `${via} ${d.type} ${d.statusCode} ${mime ?? 'no type'}${size !== undefined ? ` ${size} B` : ''}`,
    data: { url: logUrl(d.url), frameId: d.frameId },
  });
  await changed(d.tabId);
  // Not only when new: an earlier read (from the page's report, without the headers the
  // network shows) may have been refused; refs are set only once a read succeeds.
  if (c.kind === 'manifest' && media.sources[0]?.url === d.url && !registry.hasRefs(d.url))
    await readManifest(d.tabId, d.url, c.format, undefined, headers);
}

export function startSniffer(): void {
  const filter = { urls: ['<all_urls>'] };
  browser.webRequest.onSendHeaders.addListener(
    (d) => {
      if (d.tabId < 0) return;
      const h: SourceHeaders = {};
      const referer = header(d.requestHeaders, 'referer');
      const origin = header(d.requestHeaders, 'origin');
      if (referer) h.referer = referer;
      if (origin) h.origin = origin;
      if (referer || origin) sent.set(d.requestId, h);
      if (sent.size > 2000) sent.delete(sent.keys().next().value as string);
    },
    filter,
    ['requestHeaders', 'extraHeaders'],
  );
  browser.webRequest.onResponseStarted.addListener(
    (d) =>
      void onResponse(d).catch((e) => console.warn('downloader-extension: sniff failed', d.url, e)),
    filter,
    ['responseHeaders', 'extraHeaders'],
  );
  browser.webRequest.onBeforeRedirect.addListener((d) => {
    if (d.tabId < 0 || redirects.has(d.requestId)) return;
    redirects.set(d.requestId, d.url);
    if (redirects.size > 2000) redirects.delete(redirects.keys().next().value as string);
  }, filter);
  browser.webRequest.onErrorOccurred.addListener((d) => {
    sent.delete(d.requestId);
    redirects.delete(d.requestId);
  }, filter);

  browser.webNavigation.onCommitted.addListener(async (d) => {
    const registry = await registryFor(d.tabId);
    if (d.frameId === 0 && registry.size)
      diag({
        area: 'detect',
        level: 'trace',
        type: 'step',
        tabId: d.tabId,
        url: d.url,
        detail: `page navigated (${d.transitionType}): ${registry.size} find(s) cleared`,
      });
    if (d.frameId === 0) registry.clear();
    else if (registry.removeFrame(d.frameId).length === 0) return;
    await changed(d.tabId);
  });
  // Plan 063: an in-app move (history API) to another address — what was found before it and
  // is not seen again belongs to the page before, once the new page shows something.
  browser.webNavigation.onHistoryStateUpdated.addListener(async (d) => {
    if (d.frameId !== 0) return;
    const registry = await registryFor(d.tabId);
    if (!registry.size) return;
    const strip = (u?: string) => (u ?? '').split('#')[0];
    const before = moves.get(d.tabId) ?? registry.page.url;
    moves.set(d.tabId, d.url);
    if (moves.size > 300) moves.delete(moves.keys().next().value as number);
    if (!before || strip(before) === strip(d.url)) return;
    registry.page = { ...registry.page, movedAt: Date.now() };
    diag({
      area: 'detect',
      level: 'info',
      type: 'step',
      tabId: d.tabId,
      url: d.url,
      detail: `page moved on in-app: ${registry.size} earlier find(s) step back once something new is found`,
    });
    await changed(d.tabId);
  });
  browser.tabs.onRemoved.addListener((tabId) => {
    moves.delete(tabId);
    void forget(tabId);
  });
}
