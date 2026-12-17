// Detection in the diagnostics log (plan 068): what each page's list gained, how a find changed
// (sources, qualities, tracks), and why a find is hidden — the evidence behind "the popup offered
// qualities the site doesn't have" or "it found nothing". Diffed against the last snapshot per
// tab, so the many registry notifications of one page load write a handful of rows.
import type { Media, MediaRegistry } from '@downloader-extension/core';
import { logUrl } from '@downloader-extension/core/event';
import { filterMedia, rulesFrom } from '@downloader-extension/core/view';
import { diag } from '../diag.ts';
import { getSettings } from '../settings.ts';

/** tab → media id → signature last logged (and the hide reason last logged). */
const seen = new Map<number, Map<string, { sig: string; hidden?: string }>>();

function rendition(r: Media['renditions'][number]): string {
  const size = r.width && r.height ? `${r.width}×${r.height}` : '';
  const kb = r.bandwidth ? `${Math.round(r.bandwidth / 1000)}k` : '';
  return [r.id, size, kb, r.codecs].filter(Boolean).join(' ');
}

/** What a find is, in the facts that explain the popup's card. */
export function summary(m: Media): Record<string, unknown> {
  const out: Record<string, unknown> = {
    kind: m.kind,
    sources: m.sources.map((s) => ({
      url: logUrl(s.url, 200),
      role: s.role,
      mime: s.mime,
      size: s.size,
      via: [...new Set(s.evidence.map((e) => e.via))].join('+'),
    })),
    renditions: m.renditions.map(rendition),
  };
  if (m.title) out.title = m.title;
  if (m.content) out.content = m.content;
  if (m.site) out.site = `${m.site.name}:${m.site.id}`;
  if (m.duration !== undefined) out.duration = Math.round(m.duration);
  if (m.drm) out.drm = true;
  if (m.live) out.live = true;
  if (m.tracks.length)
    out.tracks = m.tracks.map((t) => [t.type, t.lang, t.name, t.codecs].filter(Boolean).join(' '));
  return out;
}

function signature(m: Media): string {
  return JSON.stringify([
    m.sources.map((s) => s.key),
    m.renditions.map(rendition),
    m.tracks.map((t) => t.id),
    m.title,
    m.drm,
    m.content,
    m.duration !== undefined ? Math.round(m.duration) : undefined,
  ]);
}

export function logDetection(tabId: number, registry: MediaRegistry): void {
  void (async () => {
    try {
      const list = registry.list();
      let tab = seen.get(tabId);
      if (!list.length) {
        if (tab?.size) seen.delete(tabId);
        return;
      }
      if (!tab) {
        tab = new Map();
        seen.set(tabId, tab);
      }
      const pageUrl = registry.page.url;
      let hidden = new Map<string, string>();
      try {
        const settings = await getSettings();
        let host: string | undefined;
        try {
          host = pageUrl ? new URL(pageUrl).hostname : undefined;
        } catch {}
        const r = filterMedia(list, rulesFrom(settings, host));
        hidden = new Map(r.hidden.map((h) => [h.media.id, h.reason]));
      } catch {}
      for (const m of list) {
        const sig = signature(m);
        const before = tab.get(m.id);
        const reason = hidden.get(m.id);
        if (!before || before.sig !== sig) {
          const e: Parameters<typeof diag>[0] = {
            area: 'detect',
            level: 'info',
            type: before ? 'media-changed' : 'media-new',
            tabId,
            mediaId: m.id,
            kind: m.kind,
            detail: `${m.title ?? logUrl(m.sources[0]?.url, 120) ?? m.id} — ${m.sources.length} source(s), ${m.renditions.length} quality(ies)`,
            data: { ...summary(m), page: logUrl(pageUrl, 200) },
          };
          if (pageUrl) e.url = pageUrl;
          diag(e);
        }
        if (reason && before?.hidden !== reason) {
          const e: Parameters<typeof diag>[0] = {
            area: 'detect',
            level: 'info',
            type: 'media-hidden',
            tabId,
            mediaId: m.id,
            kind: m.kind,
            detail: `hidden by the ${reason} filter`,
            data: { reason, size: m.sources[0]?.size, url: logUrl(m.sources[0]?.url, 200) },
          };
          if (pageUrl) e.url = pageUrl;
          diag(e);
        }
        const next: { sig: string; hidden?: string } = { sig };
        if (reason) next.hidden = reason;
        tab.set(m.id, next);
      }
      // Gone from the list (navigation, frame removed): forget, so a return is logged again.
      const ids = new Set(list.map((m) => m.id));
      for (const id of tab.keys()) if (!ids.has(id)) tab.delete(id);
    } catch {}
  })();
}
