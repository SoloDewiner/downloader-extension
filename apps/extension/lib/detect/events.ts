// Reports from the content script and page hook (plan 005) → the tab's registry. The network
// sniffer (004) sees requests; these see what the page itself knows: elements, links, player
// configs, manifest bodies, MediaSource sessions, WebRTC tracks and EME calls.
import { defaultReferer, type Observation, sniff } from '@downloader-extension/core';
import { type DetectEvent, isDetectMessage } from '../hook/protocol.ts';
import { getSettings } from '../settings.ts';
import { fileSize, firstBytes, isWebPage, playlistText, readManifest } from './sniffer.ts';
import { changed, registryFor } from './store.ts';

/** Exact sizes for a file's quality choices that came without one (plan 079). */
async function measure(tabId: number, mediaId: string, referer?: string): Promise<void> {
  const registry = await registryFor(tabId);
  const media = registry.list().find((m) => m.id === mediaId);
  if (!media) return;
  const sizes = await Promise.all(
    media.renditions.map((r) =>
      r.size || !r.uri ? undefined : fileSize(r.uri, referer ? { referer } : undefined),
    ),
  );
  if (!sizes.some(Boolean)) return;
  const now = registry.list().find((m) => m.id === mediaId);
  if (!now) return;
  registry.update(mediaId, {
    renditions: now.renditions.map((r, i) => {
      const size = now.renditions.length === sizes.length ? sizes[i] : undefined;
      return size ? { ...r, size } : r;
    }),
  });
  await changed(tabId);
}

async function handle(tabId: number, frameId: number, e: DetectEvent, doc?: string): Promise<void> {
  const registry = await registryFor(tabId);
  const evidence = (via: Observation['evidence']['via'], detail?: string) =>
    detail ? { via, at: Date.now(), frameId, detail } : { via, at: Date.now(), frameId };

  switch (e.type) {
    case 'media': {
      // Plan 091: a profile's grid posts are cards only in "List every post".
      if (e.grid && (await getSettings()).detection.instagramProfile !== 'list') return;
      const via =
        e.via === 'element'
          ? 'element'
          : e.via === 'config'
            ? 'config'
            : e.via === 'hook'
              ? 'hook'
              : 'dom';
      const referer = defaultReferer(doc, e.url);
      // Plan 063: a stream an API answer named becomes a card only once it reads as a playlist.
      if (e.named) {
        // Already seen loading: only what the answer says about it (title, picture) is news.
        if (!registry.list().some((m) => m.sources.some((x) => x.url === e.url))) {
          const text = await playlistText(e.url, referer ? { referer } : undefined);
          if (text === null) return;
          e.text = text;
        }
      }
      // Plan 098: a link or a script's address that only looks like a file (a wiki's
      // "File:Clip.webm" page, an HTML error page) is no video. Metadata that names its type
      // (og:video with a type, JSON-LD) is believed.
      if (
        (via === 'dom' || (via === 'config' && !e.mime)) &&
        e.kind === 'file' &&
        e.content !== 'image' &&
        !registry.list().some((m) => m.sources.some((x) => x.url === e.url)) &&
        (await isWebPage(e.url, referer ? { referer } : undefined))
      )
        return;
      const o: Observation = { url: e.url, kind: e.kind, evidence: evidence(via, e.mime) };
      if (e.mime) o.mime = e.mime;
      if (referer) o.headers = { referer };
      if (e.group) o.group = `${frameId}:${e.group}`;
      const before = registry.size;
      const media = registry.add(o);
      if (e.poster && !media.thumbnail) registry.update(media.id, { thumbnail: e.poster });
      if (e.title && (!media.title || e.siteTitle)) registry.update(media.id, { title: e.title });
      if (e.content && !media.content) registry.update(media.id, { content: e.content });
      if (e.duration && media.duration === undefined)
        registry.update(media.id, { duration: e.duration });
      if (
        e.variants &&
        e.variants.length > 1 &&
        !media.renditions.some((r) => r.id.startsWith('file:'))
      ) {
        // Qualities of a plain file (plan 079): each rendition is its own file (`uri`).
        registry.update(media.id, {
          renditions: e.variants.map((v) => ({
            id: `file:${v.width ?? 0}x${v.height ?? 0}:${v.bandwidth ?? 0}`,
            uri: v.url,
            ...(v.width && v.height
              ? { width: v.width, height: v.height }
              : v.height
                ? { height: v.height }
                : {}),
            ...(v.bandwidth ? { bandwidth: v.bandwidth } : {}),
            ...(v.codecs ? { codecs: v.codecs } : {}),
            ...(v.size ? { size: v.size } : {}),
            ...(v.bandwidth && e.duration
              ? { estimatedSize: Math.round((v.bandwidth * e.duration) / 8) }
              : {}),
          })),
        });
        // A bitrate is a ceiling on some sites (X: the estimate ran 2.5× high): ask each file.
        void measure(tabId, media.id, referer).catch(() => {});
      } else if (e.width && e.height && !media.renditions.length)
        registry.update(media.id, {
          renditions: [
            { id: e.content === 'image' ? 'image' : 'file', width: e.width, height: e.height },
          ],
          ...(e.content === 'image' && !media.thumbnail ? { thumbnail: e.url } : {}),
        });
      await changed(tabId);
      const isNew = registry.size > before;
      // A file the page only names (an unplayed element, a player config, a link) has no size
      // yet, and its address may say nothing true about its type (watch.php, a bare id): ask its
      // server, read its bytes. Plan 100: configs and links too — a card with no size says little.
      if (
        isNew &&
        via !== 'hook' &&
        e.kind === 'file' &&
        e.content !== 'image' &&
        e.content !== 'subtitle' &&
        media.sources[0]?.size === undefined
      ) {
        const headers = referer ? { referer } : undefined;
        void Promise.all([
          fileSize(e.url, headers),
          firstBytes(e.url, headers)
            .then(sniff)
            .catch(() => null),
        ])
          .then(async ([size, sniffed]) => {
            const container = sniffed?.kind === 'file' ? sniffed.container : undefined;
            if (!size && !container) return;
            const now = await registryFor(tabId);
            const sized = now.add({
              ...o,
              ...(size ? { size } : {}),
              ...(container ? { container } : {}),
            });
            // Plan 098: the same bytes under another address are the same video.
            if (size) now.foldSameFile(sized.id);
            await changed(tabId);
          })
          .catch(() => {});
      }
      if (e.kind !== 'file' && (isNew || e.text) && media.sources[0]?.url === e.url) {
        // The page's own copy counts even after we read the address ourselves: a site that
        // signs every answer (Dailymotion) gave us other addresses, sometimes fewer qualities.
        if (e.text || !registry.hasRefs(e.url))
          await readManifest(tabId, e.url, e.kind, e.text, undefined, !!e.text && !e.named);
      }
      return;
    }
    case 'mse':
      registry.add({
        url: e.blobUrl,
        kind: 'mse',
        size: e.bytes,
        mime: e.mimes.join(', '),
        evidence: evidence('hook', `${e.appends} appends`),
      });
      return changed(tabId);
    case 'webrtc':
      registry.add({ url: e.id, kind: 'webrtc', evidence: evidence('hook', e.tracks.join('+')) });
      return changed(tabId);
    case 'site': {
      const m = e.media;
      const media = registry.add({
        url: m.url,
        kind: 'mse',
        site: m.site,
        evidence: evidence('hook', m.site.name),
      });
      const patch: Parameters<typeof registry.update>[1] = {
        live: m.live,
        drm: m.drm,
        renditions: m.renditions,
        tracks: m.tracks,
      };
      if (m.title) patch.title = m.title;
      if (m.duration !== undefined) patch.duration = m.duration;
      if (m.thumbnail) patch.thumbnail = m.thumbnail;
      registry.update(media.id, patch);
      return changed(tabId);
    }
    case 'canvas':
      registry.add({
        url: e.id,
        kind: 'canvas',
        evidence: evidence('hook', `${e.width}×${e.height}`),
      });
      return changed(tabId);
    case 'drm':
      registry.markDrm(frameId, e.keySystem);
      return changed(tabId);
    case 'page': {
      const { type: _, ...info } = e;
      // Plan 090: a profile grid's preloads are named, or (Settings) all go "elsewhere".
      const profile =
        info.names || info.listed ? (await getSettings()).detection.instagramProfile : undefined;
      if (info.names && profile === 'hide') {
        delete info.names;
        info.own = [];
      }
      // Plan 091: the listed posts are the profile's own content; in the other modes no list.
      if (info.listed) {
        if (profile === 'list') info.own = info.listed;
        delete info.listed;
        if (profile !== 'list' && !Object.keys(info).length) return;
      }
      // Plan 102: null drops the claim (the app moved off the content it named).
      const { own, ...known } = info;
      if (own === null) {
        const { own: _own, ...rest } = registry.page;
        registry.page = rest;
      } else if (own) (known as typeof known & { own?: string[] }).own = own;
      // Names arrive answer by answer: keep the earlier ones.
      if (known.names && registry.page.names)
        known.names = [...registry.page.names, ...known.names];
      registry.page = { ...registry.page, ...known };
      return changed(tabId);
    }
  }
}

export function startEvents(): void {
  browser.runtime.onMessage.addListener((msg: unknown, sender) => {
    if (!isDetectMessage(msg)) return undefined;
    const tabId = sender.tab?.id;
    if (tabId === undefined) return undefined;
    if (msg.vgEvent.type === 'page' && sender.url) {
      // keep the page URL the metadata belongs to
      (msg.vgEvent as { url?: string }).url = sender.url;
    }
    void handle(tabId, sender.frameId ?? 0, msg.vgEvent, sender.url).catch((e) =>
      console.warn('downloader-extension: detect event failed', msg.vgEvent.type, e),
    );
    return undefined;
  });
}
