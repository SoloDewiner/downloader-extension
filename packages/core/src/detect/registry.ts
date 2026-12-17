// Per-tab merging registry: every observation becomes Evidence on a Source, and Sources that
// belong to the same video (a master and its variants, a DASH manifest and its BaseURL files, the
// same file seen twice) collapse into one Media. Plain data in, plain data out — the background
// persists it with toJSON/fromJSON because the MV3 service worker is killed when idle.
import type { Classification } from './classify.ts';
import {
  type Container,
  type Evidence,
  type Media,
  type Source,
  type SourceHeaders,
  type SourceKind,
  stableId,
} from './model.ts';
import { bestUrl, normalizeUrl, qualityKey } from './normalize.ts';
import type { ManifestRefs } from './refs.ts';

export interface Observation {
  url: string;
  /** What the classifier (or a hook, or a probe) decided it is. */
  kind: SourceKind;
  container?: Container;
  mime?: string;
  size?: number;
  headers?: SourceHeaders;
  evidence: Evidence;
  pageUrl?: string;
  /** From a site extractor: its own Media, never folded into another; MSE sessions fold into it. */
  site?: { name: string; id: string };
  /**
   * The media element that listed it: every URL one <video> offers (its <source> mirrors)
   * is one Media with several sources, tried in order when a download fails.
   */
  group?: string;
  /** The address the browser asked for before a redirect led here: the same file (plan 102). */
  redirectedFrom?: string;
}

interface RefsEntry {
  /** Key of the manifest these references were read from. */
  manifest: string;
  mediaId: string;
  urls: string[];
  patterns: string[];
}

/** Page metadata for the library (R6). */
export interface PageInfo {
  url?: string;
  title?: string;
  description?: string;
  author?: string;
  canonical?: string;
  thumbnail?: string;
  /**
   * Plan 078: the page's own content as its site extractor names it (URLs). When set, every
   * other find on the page (a feed's preloads, covers, a pop-up's background video) is
   * `offPage` and hidden by default.
   */
  own?: string[];
  /**
   * Plan 090: names for files the page preloads, by URL path (an Instagram profile grid).
   * A find without a title of its own takes its title and picture from here.
   */
  names?: { path: string; title: string; thumbnail?: string }[];
  /**
   * Plan 063: when the page last changed its address without loading anew (an in-app move to
   * another video). Once something new is found after it, finds not seen since are `earlier`.
   */
  movedAt?: number;
}

const contentIsVideo = (m: Media) => !m.content || m.content === 'video';
const hostOfUrl = (u?: string) => {
  try {
    return new URL(u ?? '').hostname;
  } catch {
    return 'this page';
  }
};

/** Requests of the page before can still land this long after an in-app move. */
const MOVE_GRACE = 3000;

export interface RegistryState {
  medias: Media[];
  refs: RefsEntry[];
  /** Frames that asked EME for a DRM key system. */
  drmFrames?: number[];
  page?: PageInfo;
  /** media element group → media id */
  groups?: Record<string, string>;
}

const MANIFEST_KINDS = new Set<SourceKind>(['hls', 'dash', 'smooth']);
const DRM_KINDS = new Set<SourceKind>(['hls', 'dash', 'smooth', 'mse']);
/**
 * Same file on another mirror or with a flag (`…/video.mp4?<token>&error`, `&d` for the
 * download link): same site (last two host labels), same path, same first query token.
 * Only for URLs that carry a query token — a bare path is too weak a match.
 */
export function mirrorKey(url: string): string | undefined {
  try {
    const u = new URL(url);
    const token = u.search.slice(1).split('&')[0];
    if (!token || token.length < 8 || u.pathname.length < 2) return undefined;
    return `${u.hostname.split('.').slice(-2).join('.')}${u.pathname}?${token}`;
  } catch {
    return undefined;
  }
}

/** The preload name (plan 090) one of the Media's files carries, by URL path. */
function nameFor(
  names: Map<string, NonNullable<PageInfo['names']>[number]>,
  m: Media,
): NonNullable<PageInfo['names']>[number] | undefined {
  for (const s of m.sources) {
    try {
      const hit = names.get(new URL(s.url).pathname);
      if (hit) return hit;
    } catch {}
  }
  return undefined;
}

/** Ids that are not URLs (blob:, webrtc:) are their own key. */
const keyOf = (o: Pick<Observation, 'url' | 'kind'>) =>
  o.kind === 'mse' || o.kind === 'webrtc' || o.kind === 'canvas' ? o.url : normalizeUrl(o.url);

/** Which classifier results become an Observation; segments and noise never do. */
export function observationKind(c: Classification): SourceKind | null {
  if (c.kind === 'file') return 'file';
  if (c.kind === 'manifest') return c.format;
  return null;
}

export class MediaRegistry {
  private medias = new Map<string, Media>();
  /** source key → media id */
  private byKey = new Map<string, string>();
  private refs: RefsEntry[] = [];
  private drmFrames = new Set<number>();
  private groups = new Map<string, string>();
  page: PageInfo = {};

  constructor(state?: RegistryState) {
    if (!state) return;
    for (const m of state.medias) this.medias.set(m.id, m);
    for (const m of state.medias)
      for (const s of m.sources) {
        this.byKey.set(s.key, m.id);
        if (s.from && !this.byKey.has(s.from)) this.byKey.set(s.from, m.id);
      }
    this.refs = state.refs;
    this.drmFrames = new Set(state.drmFrames ?? []);
    this.page = state.page ?? {};
    this.groups = new Map(Object.entries(state.groups ?? {}));
  }

  toJSON(): RegistryState {
    return {
      medias: this.list(),
      refs: this.refs,
      drmFrames: [...this.drmFrames],
      page: this.page,
      groups: Object.fromEntries(this.groups),
    };
  }

  list(): Media[] {
    const all = [...this.medias.values()]
      .filter((m) => !m.empty)
      .sort((a, b) => a.firstSeen - b.firstSeen);
    // An empty list says nothing on the page is its own content (plan 090: Hide).
    const own = this.page.own ? new Set(this.page.own.map((u) => normalizeUrl(u))) : undefined;
    const names = this.page.names?.length
      ? new Map(this.page.names.map((n) => [n.path, n]))
      : undefined;
    // Plan 063: on a site nobody wrote rules for, a video from before an in-app move is the
    // page before's — once the new page has shown something of its own.
    const moved = own ? undefined : this.page.movedAt;
    const fresh = moved !== undefined && all.some((m) => m.firstSeen > moved);
    // Plan 144: a page whose <video> element names its own file, and a different file fetched
    // that no element lists (a site preloading another episode), must not both wear the page's
    // title — the unlisted one is named for what it is.
    const listed = (m: Media) =>
      m.kind === 'file' &&
      m.sources.some((s) => s.evidence.some((e) => e.via === 'element' || e.via === 'dom'));
    const ownFile = !own && all.some((m) => listed(m) && contentIsVideo(m));
    return all.map((m) => {
      const off = !!own && !m.sources.some((s) => own.has(s.key));
      const claimed = !!own && !off;
      const earlier =
        fresh && moved !== undefined && m.firstSeen <= moved && m.lastSeen < moved + MOVE_GRACE;
      const name = names && !m.title ? nameFor(names, m) : undefined;
      const stray =
        ownFile && !m.title && m.kind === 'file' && !listed(m) && contentIsVideo(m)
          ? `Other video file · ${hostOfUrl(m.sources[0]?.url)}`
          : undefined;
      if (stray) {
        const c = { ...m, title: stray };
        if (earlier) c.earlier = true;
        else delete c.earlier;
        return c;
      }
      if (off === !!m.offPage && claimed === !!m.claimed && earlier === !!m.earlier && !name)
        return m;
      const copy = { ...m };
      if (claimed) copy.claimed = true;
      else delete copy.claimed;
      if (earlier) copy.earlier = true;
      else delete copy.earlier;
      if (name) {
        copy.title = name.title;
        if (name.thumbnail && !copy.thumbnail) copy.thumbnail = name.thumbnail;
      }
      if (off) copy.offPage = true;
      else delete copy.offPage;
      return copy;
    });
  }

  get(id: string): Media | undefined {
    return this.medias.get(id);
  }

  /** Finds the Source with this id across all Media. */
  source(id: string): { media: Media; source: Source } | undefined {
    for (const media of this.medias.values()) {
      const source = media.sources.find((s) => s.id === id);
      if (source) return { media, source };
    }
    return undefined;
  }

  get size(): number {
    return this.medias.size;
  }

  private owner(key: string): string | undefined {
    for (const r of this.refs) {
      if (r.urls.includes(key) || r.patterns.some((p) => new RegExp(p).test(key))) return r.mediaId;
    }
    return undefined;
  }

  private newSource(o: Observation, key: string, role: Source['role']): Source {
    const s: Source = {
      id: stableId('s', key),
      kind: o.kind,
      url: o.url,
      key,
      role,
      headers: { ...o.headers },
      evidence: [o.evidence],
    };
    if (o.mime) s.mime = o.mime;
    if (o.container) s.container = o.container;
    if (o.size !== undefined) s.size = o.size;
    return s;
  }

  private touch(m: Media, e: Evidence): void {
    m.lastSeen = Math.max(m.lastSeen, e.at);
    if (!m.frames.includes(e.frameId)) m.frames.push(e.frameId);
  }

  /** Records an observation; returns the Media it now belongs to. */
  add(o: Observation): Media {
    // Plan 107: the original instead of a known low-quality copy; the copy's size is not its.
    const best = bestUrl(o.url);
    if (best !== o.url) {
      o = { ...o, url: best };
      delete o.size;
    }
    const key = keyOf(o);
    const from = o.redirectedFrom ? keyOf({ url: o.redirectedFrom, kind: o.kind }) : undefined;
    // Plan 102: a redirect's start and end are one file, whichever is seen first.
    if (from && from !== key && !this.byKey.has(key) && this.byKey.has(from)) {
      const m = this.medias.get(this.byKey.get(from) as string);
      if (m) {
        const s = this.newSource(o, key, 'variant');
        s.from = from;
        m.sources.push(s);
        this.byKey.set(key, m.id);
        this.touch(m, o.evidence);
        return o.group ? this.joinGroup(m, o.group) : m;
      }
    }
    if (from && !this.byKey.has(from) && this.byKey.has(key)) {
      const id = this.byKey.get(key) as string;
      const s = this.medias.get(id)?.sources.find((x) => x.key === key);
      if (s) s.from = from;
      this.byKey.set(from, id);
    }
    const known = this.byKey.get(key);
    if (known) {
      const m = this.medias.get(known);
      if (m) {
        const s = m.sources.find((x) => x.key === key);
        if (s) {
          if (s.evidence.length < 20) s.evidence.push(o.evidence);
          // MSE sessions grow: keep their latest byte count.
          if (o.size !== undefined && (s.size === undefined || s.kind === 'mse')) s.size = o.size;
          if (o.container && !s.container) s.container = o.container;
          // What the network saw is the truth; page-side reports only fill gaps (a default Referer).
          for (const [k, v] of Object.entries(o.headers ?? {}) as [keyof SourceHeaders, string][])
            if (v && (o.evidence.via === 'network' || !s.headers[k])) s.headers[k] = v;
        }
        this.touch(m, o.evidence);
        if (o.group) return this.joinGroup(m, o.group);
        return m;
      }
    }
    // Plan 111: another quality of a file already listed (`…-360p/…` beside `…-720p/…`) is one
    // more rendition of that card, never a card of its own.
    const q = o.kind === 'file' && !o.site ? qualityKey(o.url) : undefined;
    const sibling = q ? this.qualitySibling(q.key) : undefined;
    if (q && sibling) {
      sibling.sources.push(this.newSource(o, key, 'variant'));
      this.byKey.set(key, sibling.id);
      this.addQuality(sibling, o.url, q.height, o.size);
      this.touch(sibling, o.evidence);
      return sibling;
    }
    const mirror = o.kind === 'file' ? mirrorKey(o.url) : undefined;
    const mirrored = mirror ? this.fileMirror(mirror) : undefined;
    const grouped = (o.group ? this.groups.get(o.group) : undefined) ?? mirrored;
    const ownerId = o.site
      ? undefined
      : grouped && this.medias.has(grouped)
        ? grouped
        : o.kind === 'mse'
          ? this.frameManifest(o.evidence.frameId)
          : this.owner(key);
    const owner = ownerId ? this.medias.get(ownerId) : undefined;
    if (owner) {
      owner.sources.push(this.newSource(o, key, 'variant'));
      this.byKey.set(key, owner.id);
      this.touch(owner, o.evidence);
      return owner;
    }
    const m: Media = {
      id: stableId('m', key),
      key,
      kind: o.kind,
      drm: false,
      sources: [this.newSource(o, key, 'primary')],
      renditions: [],
      tracks: [],
      frames: [o.evidence.frameId],
      firstSeen: o.evidence.at,
      lastSeen: o.evidence.at,
    };
    if (o.pageUrl) m.pageUrl = o.pageUrl;
    if (o.site) m.site = { ...o.site };
    if (o.group) this.groups.set(o.group, m.id);
    if (DRM_KINDS.has(o.kind) && this.drmFrames.has(o.evidence.frameId)) m.drm = true;
    this.medias.set(m.id, m);
    this.byKey.set(key, m.id);
    if (from && !this.byKey.has(from)) {
      (m.sources[0] as Source).from = from;
      this.byKey.set(from, m.id);
    }
    if (MANIFEST_KINDS.has(o.kind) || o.site) this.absorbMse(m);
    return m;
  }

  /**
   * The manifest Media an MSE session in this frame most likely plays: players fetch the
   * manifest, then feed its segments to MediaSource — one video, not two.
   */
  private frameManifest(frameId: number): string | undefined {
    let best: Media | undefined;
    for (const m of this.medias.values())
      if (
        (MANIFEST_KINDS.has(m.kind) || m.site) &&
        m.frames.includes(frameId) &&
        (!best || m.lastSeen > best.lastSeen)
      )
        best = m;
    return best?.id;
  }

  /** The Media holding a file with this mirror key, if any. */
  private fileMirror(key: string): string | undefined {
    for (const m of this.medias.values())
      if (m.kind === 'file' && m.sources.some((s) => mirrorKey(s.url) === key)) return m.id;
    return undefined;
  }

  /**
   * A known Media turns out to belong to a media element's group: it becomes (or joins) the
   * group's Media — e.g. the network saw one mirror before the page listed them all.
   */
  private joinGroup(m: Media, group: string): Media {
    const target = this.groups.get(group);
    const into = target ? this.medias.get(target) : undefined;
    if (!into) {
      this.groups.set(group, m.id);
      return m;
    }
    if (into === m) return m;
    for (const s of m.sources) {
      into.sources.push({ ...s, role: 'variant' });
      this.byKey.set(s.key, into.id);
    }
    for (const f of m.frames) if (!into.frames.includes(f)) into.frames.push(f);
    into.firstSeen = Math.min(into.firstSeen, m.firstSeen);
    this.medias.delete(m.id);
    return into;
  }

  /**
   * Plan 098: one file under two addresses (a CDN address and an API address that answers with
   * the same bytes — streamable.com) is one Media. Told by the exact size its server states;
   * small files are left alone (a shared size proves little there). The earlier-seen Media
   * keeps its place; returns the id that disappeared, if any.
   */
  foldSameFile(id: string): string | undefined {
    const m = this.medias.get(id);
    const size = m?.sources.find((s) => s.size)?.size;
    // Only finds a player config named: a page that lists or plays one file under two addresses
    // shows them as two players, and those stay two cards.
    const configOnly = (x: Media) =>
      x.sources.every((s) => s.evidence.every((e) => e.via === 'config'));
    if (!m || m.kind !== 'file' || m.site || m.content === 'image' || !size || size < 65_536)
      return undefined;
    if (!configOnly(m)) return undefined;
    for (const other of this.medias.values()) {
      if (other === m || other.kind !== 'file' || other.site || other.content === 'image') continue;
      if (!configOnly(other)) continue;
      if (!other.sources.some((s) => s.size === size)) continue;
      const [into, from] = other.firstSeen <= m.firstSeen ? [other, m] : [m, other];
      for (const s of from.sources) {
        into.sources.push({ ...s, role: 'variant' });
        this.byKey.set(s.key, into.id);
      }
      for (const f of from.frames) if (!into.frames.includes(f)) into.frames.push(f);
      into.lastSeen = Math.max(into.lastSeen, from.lastSeen);
      if (!into.title && from.title) into.title = from.title;
      if (!into.thumbnail && from.thumbnail) into.thumbnail = from.thumbnail;
      if (into.duration === undefined && from.duration !== undefined) into.duration = from.duration;
      if (!into.renditions.length) into.renditions = from.renditions;
      for (const [g, mid] of this.groups) if (mid === from.id) this.groups.set(g, into.id);
      this.medias.delete(from.id);
      return from.id;
    }
    return undefined;
  }

  /**
   * Plan 098 (ted.com): one stream named at two addresses that differ only in their query
   * (`…/manifest.m3u8?intro=1` and `…&preview`) — same host and path, the same qualities, the
   * same length — is one Media. Live streams are left alone. Returns the id that disappeared.
   */
  foldSameStream(id: string): string | undefined {
    const m = this.medias.get(id);
    const where = (x: Media) => {
      try {
        const u = new URL(x.sources[0]?.url ?? '');
        return `${u.hostname}${u.pathname}`;
      } catch {
        return undefined;
      }
    };
    const shape = (x: Media) =>
      x.renditions.map((r) => `${r.width ?? 0}x${r.height ?? 0}:${r.bandwidth ?? 0}`).join(',');
    if (!m || !MANIFEST_KINDS.has(m.kind) || m.live || !m.renditions.length) return undefined;
    const at = where(m);
    if (!at) return undefined;
    for (const other of this.medias.values()) {
      if (other === m || other.kind !== m.kind || other.live || other.site) continue;
      if (where(other) !== at || shape(other) !== shape(m)) continue;
      if (Math.abs((other.duration ?? -1) - (m.duration ?? -2)) > 1) continue;
      const [into, from] = other.firstSeen <= m.firstSeen ? [other, m] : [m, other];
      for (const s of from.sources) {
        into.sources.push({ ...s, role: 'variant' });
        this.byKey.set(s.key, into.id);
      }
      for (const f of from.frames) if (!into.frames.includes(f)) into.frames.push(f);
      into.lastSeen = Math.max(into.lastSeen, from.lastSeen);
      if (!into.title && from.title) into.title = from.title;
      if (!into.thumbnail && from.thumbnail) into.thumbnail = from.thumbnail;
      for (const ref of this.refs) if (ref.mediaId === from.id) ref.mediaId = into.id;
      for (const [g, mid] of this.groups) if (mid === from.id) this.groups.set(g, into.id);
      this.medias.delete(from.id);
      return from.id;
    }
    return undefined;
  }

  /** A manifest appeared after the player had already created its MediaSource. */
  private absorbMse(target: Media): void {
    for (const m of [...this.medias.values()]) {
      if (m === target || m.site || m.kind !== 'mse') continue;
      if (!m.frames.some((f) => target.frames.includes(f))) continue;
      for (const s of m.sources) {
        target.sources.push({ ...s, role: 'variant' });
        this.byKey.set(s.key, target.id);
      }
      this.medias.delete(m.id);
    }
  }

  /**
   * The frame asked EME for a key system: its streamed Media are protected. Clear Key is
   * not DRM (learnings/003). Returns ids of Media newly marked.
   */
  markDrm(frameId: number, keySystem: string): string[] {
    if (/clearkey/i.test(keySystem)) return [];
    this.drmFrames.add(frameId);
    const marked: string[] = [];
    for (const m of this.medias.values()) {
      if (!m.drm && DRM_KINDS.has(m.kind) && m.frames.includes(frameId)) {
        m.drm = true;
        marked.push(m.id);
      }
    }
    return marked;
  }

  /**
   * Records what a manifest references. Any Media whose primary source it references is folded
   * into the manifest's Media — whichever was seen first. Returns ids of Media that disappeared.
   */
  setRefs(manifestUrl: string, refs: ManifestRefs): string[] {
    const manifest = normalizeUrl(manifestUrl);
    const mediaId = this.byKey.get(manifest);
    const target = mediaId ? this.medias.get(mediaId) : undefined;
    if (!target) return [];
    // Another reading of the same manifest adds to what the first one named: a site that signs
    // every answer afresh (plan 063: Dailymotion) hands the player and us different addresses
    // for the same variants, and both must fold in. Bounded for live playlists.
    const before = this.refs.find((r) => r.manifest === manifest);
    const urls = before ? [...new Set([...before.urls, ...refs.urls])].slice(-4000) : refs.urls;
    const patterns = before ? [...new Set([...before.patterns, ...refs.patterns])] : refs.patterns;
    this.refs = this.refs.filter((r) => r.manifest !== manifest);
    this.refs.push({ manifest, mediaId: target.id, urls, patterns });
    const absorbed: string[] = [];
    for (const m of [...this.medias.values()]) {
      if (m.id === target.id) continue;
      const primary = m.sources[0];
      if (!primary || this.owner(primary.key) !== target.id) continue;
      for (const s of m.sources) {
        target.sources.push({ ...s, role: 'variant' });
        this.byKey.set(s.key, target.id);
      }
      for (const f of m.frames) if (!target.frames.includes(f)) target.frames.push(f);
      target.firstSeen = Math.min(target.firstSeen, m.firstSeen);
      target.lastSeen = Math.max(target.lastSeen, m.lastSeen);
      for (const r of this.refs) if (r.mediaId === m.id) r.mediaId = target.id;
      this.medias.delete(m.id);
      absorbed.push(m.id);
    }
    return absorbed;
  }

  /** Has this manifest's references already been recorded? */
  hasRefs(manifestUrl: string): boolean {
    const manifest = normalizeUrl(manifestUrl);
    return this.refs.some((r) => r.manifest === manifest);
  }

  /** The top frame navigated: everything goes. */
  clear(): void {
    this.medias.clear();
    this.byKey.clear();
    this.refs = [];
    this.drmFrames.clear();
    this.page = {};
  }

  /** Applies a patch (duration, live, drm, renditions…) to a Media. */
  update(
    id: string,
    patch: Partial<
      Pick<
        Media,
        | 'title'
        | 'duration'
        | 'live'
        | 'drm'
        | 'thumbnail'
        | 'renditions'
        | 'tracks'
        | 'content'
        | 'empty'
      >
    >,
  ): void {
    const m = this.medias.get(id);
    if (m) Object.assign(m, patch);
  }

  /** Plan 111: the listed file Media whose primary URL shares this quality key. */
  private qualitySibling(qkey: string): Media | undefined {
    for (const m of this.medias.values())
      if (m.kind === 'file' && m.sources.some((s) => qualityKey(s.url)?.key === qkey)) return m;
    return undefined;
  }

  /** Adds (or keeps) one quality of a plain file as a rendition with its own file; best first. */
  private addQuality(m: Media, url: string, height: number, size?: number): void {
    const list = m.renditions.length
      ? m.renditions
      : m.sources
          .map((s) => ({ s, q: qualityKey(s.url) }))
          .filter((x) => x.q && x.s.url !== url)
          .map(({ s, q }) => ({
            id: `file:0x${q?.height}:0`,
            uri: s.url,
            height: q?.height as number,
            ...(s.size ? { size: s.size } : {}),
          }));
    if (!list.some((r) => r.uri === url))
      list.push({ id: `file:0x${height}:0`, uri: url, height, ...(size ? { size } : {}) });
    m.renditions = list.sort((a, b) => (b.height ?? 0) - (a.height ?? 0));
  }

  /** A frame navigated away: drop its evidence; Media seen only there go. Returns removed ids. */
  removeFrame(frameId: number): string[] {
    this.drmFrames.delete(frameId);
    const removed: string[] = [];
    for (const m of [...this.medias.values()]) {
      m.frames = m.frames.filter((f) => f !== frameId);
      if (m.frames.length) continue;
      this.medias.delete(m.id);
      for (const s of m.sources) this.byKey.delete(s.key);
      this.refs = this.refs.filter((r) => r.mediaId !== m.id);
      removed.push(m.id);
    }
    return removed;
  }
}
