// The live popup (plan 012): the active tab's detected media and jobs, polled while open,
// rendered by PopupView; intents go out as capability calls.
import type { Job, Media, PageInfo, Settings } from '@downloader-extension/core';
import {
  type Card,
  cardsFor,
  countTypes,
  elsewhereCards,
  type FilterRules,
  filterMedia,
  type HideReason,
  rulesFrom,
} from '@downloader-extension/core/view';
import { useEffect, useMemo, useRef, useState } from 'react';
import { openFile, showFile } from '../files.ts';
import { callCapability } from '../messages.ts';
import { applyTheme, POPUP_SPEED_KEY } from '../settings.ts';
import {
  defaults,
  extFor,
  type FilterState,
  type PopupActions,
  PopupView,
  type Selection,
  type ViewFilter,
  type ViewMemory,
} from './view.tsx';

export const FIRST_CARD_MARK = 'downloader-extension:first-card';

async function data<T>(name: Parameters<typeof callCapability>[0], input?: unknown): Promise<T> {
  const r = await callCapability<T>(name, input);
  if (!r.ok) throw new Error(r.error);
  return r.data;
}

interface TabState {
  tabId?: number;
  cards: Card[];
  /** Every job, whatever tab it came from: the ones with no card get their own rows (plan 126). */
  jobs: Job[];
  /** What the cards were made from: the filters read it (plan 057). */
  medias: Media[];
  host?: string;
  error?: string;
}

function useTabState(linkTab?: number): TabState {
  const [state, setState] = useState<TabState>({ cards: [], jobs: [], medias: [] });
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    // The last list seen: a link tab closes itself after its download, and the popup keeps
    // showing what was found there while the jobs finish.
    let last: { tabId: number; medias: Media[]; title?: string; host?: string } | undefined;
    const load = async () => {
      try {
        // Jobs and the tab's media are asked for together: the first card waits for one
        // round-trip, not two (plan 036).
        const jobsP = data<Job[]>('downloads.list');
        jobsP.catch(() => {});
        try {
          // ?tabId= points the popup at a given tab (e2e opens it as a page, where it would be
          // the active tab itself).
          const forced = linkTab ?? Number(new URLSearchParams(location.search).get('tabId'));
          const [tab] = forced
            ? [await browser.tabs.get(forced)]
            : await browser.tabs.query({ active: true, currentWindow: true });
          const tabId = tab?.id;
          if (tabId === undefined) return;
          const [medias, page] = await Promise.all([
            data<Media[]>('detection.listMedia', { tabId }),
            data<PageInfo>('detection.pageInfo', { tabId }),
          ]);
          let host: string | undefined;
          try {
            host = tab?.url ? new URL(tab.url).hostname.replace(/^www\./, '') : undefined;
          } catch {}
          // A link tab closing itself is emptied before it is gone: keep what it showed
          // (plan 056 — the cards and their job strips vanished for a moment).
          const kept = linkTab && !medias.length && last?.tabId === tabId ? last.medias : medias;
          last = {
            tabId,
            medias: kept,
            ...(page.title ? { title: page.title } : {}),
            ...(host ? { host } : {}),
          };
        } catch (e) {
          if (!last || !linkTab) throw e;
        }
        const jobs = await jobsP;
        if (alive && last)
          setState({
            tabId: last.tabId,
            cards: cardsFor(last.medias, jobs, last.title, last.tabId),
            jobs,
            medias: last.medias,
            ...(last.host ? { host: last.host } : {}),
          });
      } catch (e) {
        if (alive) setState((st) => ({ ...st, error: String(e) }));
      } finally {
        if (alive) timer = setTimeout(load, 600);
      }
    };
    void load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [linkTab]);
  return state;
}

/** downloads.start/record/capture input for a card + selection. */
export function startInput(
  card: Card,
  sel: Selection,
  tabId: number,
  prefs?: { folder?: string; saveAs?: boolean },
): { name: Parameters<typeof callCapability>[0]; input: Record<string, unknown> } {
  const ext = extFor(card, sel);
  const base: Record<string, unknown> = { tabId, mediaId: card.id };
  const name = sel.name.trim();
  if (name && name !== card.title) base.filename = `${name}.${ext}`;
  // Where it goes (plan 043): sent only when this download differs from the settings.
  if (sel.folder.trim() !== (prefs?.folder ?? '')) base.folder = sel.folder.trim();
  if (sel.saveAs !== (prefs?.saveAs ?? false)) base.saveAs = sel.saveAs;
  if (card.action === 'record') return { name: 'downloads.record', input: base };
  if (card.action === 'capture') return { name: 'downloads.capture', input: base };
  if (sel.videoId && sel.mode !== 'audio') base.renditionId = sel.videoId;
  if (sel.audioId && sel.mode !== 'video') base.audioTrackId = sel.audioId;
  if (sel.subtitleIds.length) base.subtitleTrackIds = sel.subtitleIds;
  if (sel.subtitleIds.length && sel.subtitleFormat && sel.subtitleFormat !== 'auto')
    base.subtitleFormat = sel.subtitleFormat;
  if (sel.subtitlesOnly) {
    base.subtitlesOnly = true;
    delete base.renditionId;
    delete base.audioTrackId;
    return { name: 'downloads.start', input: base };
  }
  if (sel.mode === 'audio') base.audioOnly = true;
  if (sel.mode === 'video') base.videoOnly = true;
  if (card.outputs && sel.mode === 'audio' && sel.audioFormat !== 'auto')
    base.audioFormat = sel.audioFormat;
  if (card.outputs && sel.mode !== 'audio' && sel.container !== 'auto')
    base.container = sel.container;
  return { name: 'downloads.start', input: base };
}

/** storage.session: the popup's view per tab, valid for the page it was saved on (plan 052). */
const memoryKey = (tabId: number) => `popup:view:${tabId}`;

export function PopupApp() {
  const [settings, setSettings] = useState<Settings>();
  useEffect(() => {
    void applyTheme();
    // Retried until it answers: a worker that is just restarting can drop the first call, and a
    // popup without settings would list everything unfiltered (plan 057).
    let alive = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      void data<Settings>('settings.get').then(
        (s) => alive && setSettings(s),
        () => {
          if (alive) retry = setTimeout(load, 300);
        },
      );
    load();
    // Settings changed elsewhere (Settings page, Save as default) reach the open popup.
    const onChanged = (c: Record<string, unknown>, area: string) => {
      if (area === 'local' && 'settings' in c) load();
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => {
      alive = false;
      clearTimeout(retry);
      browser.storage.onChanged.removeListener(onChanged);
    };
  }, []);
  const [link, setLink] = useState<{ tabId: number; url: string; since: number }>();
  const s = useTabState(link?.tabId);
  // Speed budget (plan 036): when the first card is on screen, measured from navigation start.
  const hasCards = s.cards.length > 0;
  useEffect(() => {
    if (!hasCards || performance.getEntriesByName(FIRST_CARD_MARK).length) return;
    const { startTime } = performance.mark(FIRST_CARD_MARK);
    // Kept for Settings → About, so the number can be read on the owner's own Chrome.
    void browser.storage.local.set({ [POPUP_SPEED_KEY]: Math.round(startTime) }).catch(() => {});
  }, [hasCards]);
  // The view as it was when the popup last closed on this tab and page: loaded once the tab is
  // known, before the first card is drawn (null = nothing remembered).
  const [memory, setMemory] = useState<ViewMemory | null>();
  const memoryFor = link?.tabId ?? s.tabId;
  useEffect(() => {
    if (memoryFor === undefined) return;
    let alive = true;
    const key = memoryKey(memoryFor);
    Promise.all([browser.storage.session.get(key), browser.tabs.get(memoryFor)])
      .then(([got, tab]) => {
        const saved = got[key] as (ViewMemory & { url?: string }) | undefined;
        if (alive) setMemory(saved && saved.url === tab.url ? saved : null);
      })
      .catch(() => alive && setMemory(null));
    return () => {
      alive = false;
    };
  }, [memoryFor]);
  // Filters (plans 057, 058): the saved rules for this site, changed per tab from the bar.
  const [view, setViewState] = useState<Partial<ViewFilter>>({});
  const viewRef = useRef(view);
  const setView = (v: Partial<ViewFilter> | ((p: Partial<ViewFilter>) => Partial<ViewFilter>)) => {
    const next = typeof v === 'function' ? v(viewRef.current) : v;
    viewRef.current = next;
    setViewState(next);
  };
  const lastMemory = useRef<ViewMemory | undefined>(undefined);
  useEffect(() => {
    if (memory) {
      lastMemory.current = memory;
      viewRef.current = memory.filter ?? {};
      setViewState(viewRef.current);
    }
  }, [memory]);
  const saved = useMemo(() => settings && rulesFrom(settings, s.host), [settings, s.host]);
  const filter = useMemo((): { rules?: FilterRules; state?: FilterState } => {
    if (!settings) return {};
    if (!saved)
      return {
        state: {
          hideTypes: [],
          minSizeKb: 0,
          showHidden: false,
          counts: countTypes(s.medias),
          hidden: 0,
          reasons: {},
          differs: false,
          off: true,
        },
      };
    const rules: FilterRules = {
      ...saved,
      ...(view.hideTypes ? { hideTypes: view.hideTypes } : {}),
      ...(view.minSizeKb !== undefined ? { minSizeKb: view.minSizeKb } : {}),
    };
    const { hidden } = filterMedia(s.medias, rules);
    const reasons: Record<string, HideReason> = {};
    for (const h of hidden) reasons[h.media.id] = h.reason;
    return {
      rules,
      state: {
        hideTypes: rules.hideTypes,
        minSizeKb: rules.minSizeKb,
        showHidden: !!view.showHidden,
        // Kinds counted over what isn't an ad or a hidden site: those are never "a kind here".
        counts: countTypes(s.medias.filter((m) => !['ad', 'host'].includes(reasons[m.id] ?? ''))),
        hidden: hidden.length,
        reasons: view.showHidden ? reasons : {},
        differs:
          rules.minSizeKb !== saved.minSizeKb ||
          [...rules.hideTypes].sort().join() !== [...saved.hideTypes].sort().join(),
      },
    };
  }, [settings, saved, view, s.medias]);
  const hiding = !!filter.rules && !filter.state?.showHidden;
  const isHidden = (c: Card): boolean => {
    if (!hiding || !filter.rules) return false;
    // A card with a download running, or started from this tab, stays whatever the filters
    // say. A file saved from another tab long ago doesn't: its media id is the same everywhere.
    if (c.job && (['running', 'queued', 'paused'].includes(c.job.state) || c.job.tabId === s.tabId))
      return false;
    const m = s.medias.find((x) => x.id === c.id);
    return !!m && filterMedia([m], filter.rules).hidden.length > 0;
  };
  const [error, setError] = useState<string>();
  const run = (p: Promise<unknown>) => p.catch((e) => setError(String(e).replace(/^Error: /, '')));
  const prefs = settings && {
    oneClick: settings.download.oneClick,
    defaultMode: settings.download.defaultMode,
    container: settings.download.container,
    audioFormat: settings.download.audioFormat,
    folder: settings.download.folder,
    saveAs: settings.download.saveAs,
    speedLimitKb: settings.download.speedLimitKb,
    connections: settings.download.connections,
    subtitleFormat: settings.download.subtitleFormat,
  };
  const actions: PopupActions = {
    start: (card, sel) => {
      if (s.tabId === undefined) return;
      const { name, input } = startInput(card, sel, s.tabId, prefs);
      void run(data(name, input));
    },
    control: (job, op) => {
      if (op === 'show' || op === 'open') {
        if (job.downloadId !== undefined)
          void run((op === 'open' ? openFile : showFile)(job.downloadId));
        return;
      }
      void run(data(`downloads.${op}`, { jobId: job.id }));
    },
    // Plan 125: the chosen quality travels with it; the sound is picked in the player itself.
    play: (card, sel) => {
      if (s.tabId === undefined) return;
      void run(
        data('playback.open', {
          tabId: s.tabId,
          mediaId: card.id,
          ...(sel.videoId ? { renditionId: sel.videoId } : {}),
        }),
      );
    },
    openManager: () => void browser.tabs.create({ url: browser.runtime.getURL('/manager.html') }),
    openSettings: () => void browser.runtime.openOptionsPage(),
    openLink: (url) =>
      void run(
        data<{ tabId: number; url: string }>('detection.openLink', { url }).then((r) =>
          setLink({ ...r, since: Date.now() }),
        ),
      ),
    rescan: () => {
      if (s.tabId !== undefined) void run(data('detection.rescan', { tabId: s.tabId }));
    },
    recordTab: () => {
      if (s.tabId === undefined) return;
      const tabId = s.tabId;
      // Called straight from the click: Chrome hands out the stream id only during a gesture.
      // Chrome may also never answer (seen in the e2e gate): after 3 s the person is told what
      // to do instead of watching nothing happen; a late answer is then ignored.
      let answered = false;
      const silent = setTimeout(() => {
        answered = true;
        setError(
          "Chrome didn't allow recording this tab: no answer. Click the toolbar icon on that tab and try again.",
        );
      }, 3000);
      chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (streamId) => {
        const err = chrome.runtime.lastError?.message?.replace(/\.+$/, '');
        if (answered) return;
        answered = true;
        clearTimeout(silent);
        if (err || !streamId)
          return setError(
            `Chrome didn't allow recording this tab: ${err ?? 'no stream'}. Click the toolbar icon on that tab and try again.`,
          );
        void run(data('downloads.captureTab', { tabId, streamId }));
      });
    },
    setFilter: (patch) => {
      const next = { ...view, ...patch };
      setView(next);
      actions.remember?.({ ...(lastMemory.current ?? { open: [], sels: {}, scroll: 0 }) });
    },
    saveFilter: () => {
      const { hideTypes, minSizeKb } = filter.state ?? {};
      void run(
        data<Settings>('settings.update', { detection: { hideTypes, minSizeKb } }).then((st) => {
          setSettings(st);
          setView((v) => ({ showHidden: !!v.showHidden }));
        }),
      );
    },
    remember: (m) => {
      lastMemory.current = m;
      if (memoryFor === undefined) return;
      const tabId = memoryFor;
      void browser.tabs
        .get(tabId)
        .then((tab) =>
          browser.storage.session.set({
            [memoryKey(tabId)]: { ...m, filter: viewRef.current, url: tab.url },
          }),
        )
        .catch(() => {});
    },
    setLimits: (patch) =>
      void run(data<Settings>('settings.update', { download: patch }).then(setSettings)),
    closeLink: () => {
      if (link) void run(data('detection.closeLink', { tabId: link.tabId }));
      setLink(undefined);
    },
    batch: (cards) => {
      if (s.tabId === undefined) return;
      for (const card of cards) {
        const sel: Selection = { ...defaults(card, prefs), mode: 'both' };
        const { name, input } = startInput(card, sel, s.tabId, prefs);
        void run(data(name, input));
      }
    },
  };
  // Cards wait one tick for the remembered view, so they are drawn once, as they were.
  // Cards wait for the settings too: the filters decide which ones show.
  const cards = (
    memory === undefined || !settings || (link && s.tabId !== link.tabId) ? [] : s.cards
  ).filter((c) => (settings?.detection.showDrm !== false || c.action !== 'none') && !isHidden(c));
  // Plan 126: jobs with no card here — a download whose tab is closed — get their own rows,
  // so the popup never looks like nothing was ever downloaded.
  const shownJobs = new Set(cards.flatMap((c) => (c.job ? [c.job.id] : [])));
  const others = elsewhereCards(s.jobs, shownJobs).flatMap((c) => (c.job ? [c.job] : []));
  return (
    <>
      <PopupView
        state={{
          appName: browser.runtime.getManifest().name,
          // While switching to a link's tab, don't show the previous tab's cards under it.
          ...(memory ? { memory } : {}),
          cards,
          ...(others.length ? { others } : {}),
          ...(filter.state ? { filter: filter.state } : {}),
          ...(prefs ? { prefs } : {}),
          ...(settings ? { look: settings.appearance.popupLook } : {}),
          ...(s.host ? { host: s.host } : {}),
          ...(link ? { link: { url: link.url, since: link.since } } : {}),
        }}
        actions={actions}
      />
      {error && (
        <div
          role="alert"
          className="fixed inset-x-2 bottom-2 flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive-soft px-2 py-1.5 text-[12px] text-destructive-soft-foreground shadow-lg"
        >
          <span className="flex-1">{error}</span>
          <button type="button" className="font-semibold" onClick={() => setError(undefined)}>
            OK
          </button>
        </div>
      )}
    </>
  );
}
