// Design board (plan 012, design rule 0-1 via the real components): every popup state side by
// side, light or dark (?theme=). It renders the same PopupView the popup does, with mock data
// through the same view model, so the board is the spec and can't drift from the product.
import '@downloader-extension/ui/styles.css';
import type { PopupLook } from '@downloader-extension/core';
import { DEFAULT_SETTINGS } from '@downloader-extension/core/settings';
import { createRoot } from 'react-dom/client';
import { type ManagerActions, ManagerView } from '../../lib/manager/view.tsx';
import { OptionsView } from '../../lib/options/view.tsx';
import { createPageButton } from '../../lib/page-button.ts';
import { boards, managerEvents, managerJobs } from '../../lib/popup/mock.ts';
import { type PopupActions, PopupView } from '../../lib/popup/view.tsx';

const params = new URLSearchParams(location.search);
const theme = params.get('theme') ?? 'dark';
const pageName = params.get('page') ?? 'popup';
document.documentElement.dataset.theme = theme;
document.title = `downloader-extension board — ${pageName} (${theme})`;

const noop: PopupActions = {
  openLink: () => {},
  recordTab: () => {},
  rescan: () => {},
  closeLink: () => {},
  start: () => {},
  control: () => {},
  openManager: () => {},
  openSettings: () => {},
  batch: () => {},
  setLimits: () => {},
};

const frames: { name: string; note: string; cards: typeof boards.list; expanded?: string[] }[] = [
  {
    name: '1 · YouTube, all options open',
    note: 'Quality row on the card (one click saves it); every codec, sound, subtitles, name below',
    cards: boards.list,
    expanded: ['yt'],
  },
  {
    name: '2 · Page with several videos',
    note: 'Qualities with sizes in plain sight; Download asks first; DRM last, blocked',
    cards: boards.list,
  },
  { name: '3 · Working', note: 'Downloading, recording, saved', cards: boards.listDownloading },
  {
    name: '4 · Live + a failure',
    note: 'Live recording, failed download with retry',
    cards: boards.liveAndFailed,
  },
  { name: '5 · Nothing yet', note: 'Empty state + link field', cards: boards.empty },
];

/** Frame 6: the real on-player button (plan 034) over a mock player, resting and after a refusal. */
function PageButtonFrame() {
  const mount = (help: boolean) => (el: HTMLDivElement | null) => {
    if (!el || el.firstChild) return;
    const b = createPageButton();
    b.setLabel(help);
    el.append(b.host);
  };
  return (
    <div className="flex w-[380px] flex-col gap-2 bg-black p-2">
      {[false, true].map((help) => (
        <div
          key={String(help)}
          className="relative aspect-video rounded-md bg-gradient-to-br from-slate-700 to-slate-900"
        >
          <div className="absolute top-2 right-2" ref={mount(help)} />
          <div className="absolute inset-x-3 bottom-3 h-1 rounded bg-white/30" />
        </div>
      ))}
    </div>
  );
}

const managerNoop: ManagerActions = {
  control: () => {},
  openPage: () => {},
  exportDiagnostics: () => {},
};
const managerFrames: {
  name: string;
  note: string;
  jobs: typeof managerJobs;
  tab?: 'diagnostics';
  filter?: 'failed';
}[] = [
  {
    name: '1 · Downloads',
    note: 'Active first (progress, recording), then the library newest first',
    jobs: managerJobs,
  },
  {
    name: '2 · Failed filter',
    note: 'Errors in words, Retry, Remove',
    jobs: managerJobs,
    filter: 'failed',
  },
  {
    name: '3 · Diagnostics',
    note: 'Local event log, export',
    jobs: managerJobs,
    tab: 'diagnostics',
  },
  { name: '4 · Empty', note: 'First run', jobs: [] },
];

const root = createRoot(document.getElementById('root') as HTMLElement);
const optionsNoop = {
  save: () => {},
  reset: () => {},
  exportSettings: () => {},
  importSettings: () => {},
};
const withSite = {
  ...DEFAULT_SETTINGS,
  sites: {
    'animeheaven.me': { directMethod: 'parallel' as const },
    'youtube.com': { oneClick: 'ask' as const },
  },
};
const optionFrames: {
  name: string;
  note: string;
  state: Partial<Parameters<typeof OptionsView>[0]['state']>;
}[] = [
  {
    name: '1 · Downloads tab',
    note: 'Groups; Engine’s Advanced fold opened',
    state: { tab: 'downloads', openFolds: ['Engine'] },
  },
  {
    name: '2 · Search',
    note: '“speed” finds rows on three tabs, folds opened',
    state: { query: 'speed' },
  },
  { name: '3 · Sites', note: 'Per-site overrides', state: { tab: 'sites', saved: withSite } },
  {
    name: '3b · Detection',
    note: 'Filters: size, kinds, ad servers, hidden sites and types; ad list in Advanced',
    state: { tab: 'detection', openFolds: ['Filters'] },
  },
  { name: '4 · About & data', note: 'Build facts, diagnostics, backup', state: { tab: 'about' } },
  {
    name: '5 · Unsaved',
    note: 'Changed rows marked; Save / Discard bar',
    state: {
      tab: 'youtube',
      draft: { ...DEFAULT_SETTINGS, youtube: { route: 'record', recordSpeed: 2 } },
    },
  },
];
// Plan 055 (owner, msg 018/020/021): the three popup looks Settings offers, as built. Row 1 a page with several videos; row 2 his YouTube
// video open on Audio only (the long sound-track list).
const LOOKS: { id: PopupLook; name: string; note: string }[] = [
  {
    id: 'refined',
    name: 'Refined (default)',
    note: 'bigger type, even quality grid, one bordered list of 38 px rows',
  },
  {
    id: 'media',
    name: 'Media-first',
    note: 'wide thumbnail leads, title under it, qualities as one joined block',
  },
  {
    id: 'compact',
    name: 'Compact',
    note: 'small thumbnail, one-line title, qualities on one scrolling line',
  },
];
const soloId = boards.solo[0]?.id ?? '';
const audioMemory = {
  open: [soloId],
  // Scrolled to the sound tracks: the part of the popup the directions change most.
  scroll: 360,
  sels: {
    [soloId]: {
      mode: 'audio' as const,
      subtitleIds: [],
      name: boards.solo[0]?.title ?? '',
      container: 'auto' as const,
      audioFormat: 'auto' as const,
      folder: '',
      saveAs: false,
      ...(boards.solo[0]?.audios[3] ? { audioId: boards.solo[0].audios[3].id } : {}),
    },
  },
};

// One popup alone, as the document itself — the size and scrolling a real popup has, so
// what happens to the PAGE when a choice is clicked can be tested and photographed (plan 051).
if (pageName === 'solo')
  root.render(
    <PopupView
      state={{
        appName: 'Downloader Extension Dev',
        host: 'youtube.com',
        cards: boards.solo,
        prefs: { oneClick: 'ask', defaultMode: 'both', speedLimitKb: 0, connections: 4 },
      }}
      actions={noop}
    />,
  );
else if (pageName === 'looks2')
  root.render(
    <div className="vg-ground min-h-screen p-6" id="board">
      <h1 className="m-0 mb-4 text-lg font-semibold">Popup looks — {theme}</h1>
      <div className="flex items-start gap-6">
        {LOOKS.map((l) => (
          <div key={l.id} className="flex w-[420px] flex-col gap-6">
            <p className="m-0 h-[34px] text-[12px]">
              <b>{l.name}</b> <span className="text-muted-foreground">— {l.note}</span>
            </p>
            <figure className="m-0" data-frame={`${l.id}-list`}>
              <div className="h-[600px] overflow-hidden rounded-xl border border-border-strong shadow-2xl">
                <PopupView
                  state={{
                    appName: 'Downloader Extension Dev',
                    host: 'example.com',
                    cards: boards.list,
                    look: l.id,
                    prefs: {
                      oneClick: 'ask',
                      defaultMode: 'both',
                      speedLimitKb: 0,
                      connections: 4,
                    },
                  }}
                  actions={noop}
                />
              </div>
            </figure>
            <figure className="m-0" data-frame={`${l.id}-audio`}>
              <div className="h-[600px] overflow-hidden rounded-xl border border-border-strong shadow-2xl">
                <PopupView
                  state={{
                    appName: 'Downloader Extension Dev',
                    host: 'youtube.com',
                    cards: boards.solo,
                    memory: audioMemory,
                    look: l.id,
                    prefs: {
                      oneClick: 'ask',
                      defaultMode: 'both',
                      speedLimitKb: 0,
                      connections: 4,
                    },
                  }}
                  actions={noop}
                />
              </div>
            </figure>
          </div>
        ))}
      </div>
    </div>,
  );
else if (pageName === 'filters') {
  // Plans 057, 058: the popup's filter bar — defaults, hidden shown with why, a changed view.
  const ids = boards.list.map((c) => c.id);
  const base = {
    counts: { video: 4, audio: 3, image: 0, subtitle: 0 },
    hidden: 3,
    hideTypes: [] as ('video' | 'audio' | 'image' | 'subtitle')[],
    minSizeKb: 1024,
    showHidden: false,
    reasons: {},
    differs: false,
  };
  const filterFrames = [
    { name: '1 · Defaults', note: 'Under 1 MB and ad servers hidden, counted', filter: base },
    {
      name: '2 · Hidden shown',
      note: 'Each hidden card says why',
      filter: {
        ...base,
        showHidden: true,
        reasons: { [ids[0] ?? '']: 'size', [ids[1] ?? '']: 'ad' },
      },
    },
    {
      name: '3 · Changed for this page',
      note: 'Audio off, any size; Save as default',
      filter: { ...base, hideTypes: ['audio'], minSizeKb: 0, hidden: 3, differs: true },
    },
  ];
  root.render(
    <div className="vg-ground min-h-screen p-6" id="board">
      <h1 className="m-0 mb-4 text-lg font-semibold">Popup filters — {theme}</h1>
      <div className="flex flex-wrap gap-8">
        {filterFrames.map((f) => (
          <figure key={f.name} className="m-0 flex flex-col gap-1.5" data-frame={f.name}>
            <figcaption className="text-[12px]">
              <b>{f.name}</b> <span className="text-muted-foreground">— {f.note}</span>
            </figcaption>
            <div className="w-[420px] overflow-hidden rounded-xl border border-border-strong shadow-2xl">
              <PopupView
                state={{
                  appName: 'Downloader Extension Dev',
                  host: 'example.com',
                  cards: boards.list,
                  filter: f.filter as Parameters<typeof PopupView>[0]['state']['filter'] & {},
                  prefs: { oneClick: 'ask', defaultMode: 'both', speedLimitKb: 0, connections: 4 },
                }}
                actions={{ ...noop, setFilter: () => {}, saveFilter: () => {} }}
              />
            </div>
          </figure>
        ))}
      </div>
    </div>,
  );
} else if (pageName === 'options')
  root.render(
    <div className="vg-ground min-h-screen p-6" id="board">
      <h1 className="m-0 mb-4 text-lg font-semibold">Settings — {theme}</h1>
      <div className="flex flex-col gap-8">
        {optionFrames.map((f) => (
          <figure key={f.name} className="m-0 flex flex-col gap-1.5" data-frame={f.name}>
            <figcaption className="text-[12px]">
              <b>{f.name}</b> <span className="text-muted-foreground">— {f.note}</span>
            </figcaption>
            <div className="relative h-[620px] w-[1040px] overflow-hidden rounded-xl border border-border-strong shadow-2xl [transform:translateZ(0)]">
              <OptionsView
                state={{
                  appName: 'Downloader Extension Dev',
                  version: '0.1.0-dev',
                  saved: DEFAULT_SETTINGS,
                  ...f.state,
                }}
                actions={optionsNoop}
              />
            </div>
          </figure>
        ))}
      </div>
    </div>,
  );
else if (pageName === 'manager')
  root.render(
    <div className="vg-ground min-h-screen p-6" id="board">
      <h1 className="m-0 mb-4 text-lg font-semibold">Downloads page — {theme}</h1>
      <div className="flex flex-col gap-8">
        {managerFrames.map((f) => (
          <figure key={f.name} className="m-0 flex flex-col gap-1.5" data-frame={f.name}>
            <figcaption className="text-[12px]">
              <b>{f.name}</b> <span className="text-muted-foreground">— {f.note}</span>
            </figcaption>
            <div className="h-[560px] w-[1180px] overflow-hidden rounded-xl border border-border-strong shadow-2xl">
              <ManagerView
                state={{
                  appName: 'Downloader Extension Dev',
                  jobs: f.jobs,
                  events: managerEvents,
                  ...(f.tab ? { tab: f.tab } : {}),
                  ...(f.filter ? { filter: f.filter } : {}),
                }}
                actions={managerNoop}
              />
            </div>
          </figure>
        ))}
      </div>
    </div>,
  );
else
  root.render(
    <div className="vg-ground min-h-screen p-6" id="board">
      <h1 className="m-0 mb-4 text-lg font-semibold">Popup — {theme}</h1>
      <div className="flex flex-wrap items-start gap-6">
        {frames.map((f) => (
          <figure key={f.name} className="m-0 flex flex-col gap-1.5" data-frame={f.name}>
            <figcaption className="text-[12px]">
              <b>{f.name}</b> <span className="text-muted-foreground">— {f.note}</span>
            </figcaption>
            <div className="overflow-hidden rounded-xl border border-border-strong shadow-2xl">
              <PopupView
                state={{
                  appName: 'Downloader Extension Dev',
                  host: 'example.com',
                  cards: f.cards,
                  prefs: { oneClick: 'ask', defaultMode: 'both', speedLimitKb: 0, connections: 4 },
                  ...(f.expanded ? { expanded: f.expanded } : {}),
                }}
                actions={noop}
              />
            </div>
          </figure>
        ))}
        <figure className="m-0 flex flex-col gap-1.5" data-frame="6 · On-player button">
          <figcaption className="text-[12px]">
            <b>6 · On-player button</b>{' '}
            <span className="text-muted-foreground">
              — optional, on the page: resting; after Chrome refuses the popup
            </span>
          </figcaption>
          <div className="overflow-hidden rounded-xl border border-border-strong shadow-2xl">
            <PageButtonFrame />
          </div>
        </figure>
      </div>
    </div>,
  );
