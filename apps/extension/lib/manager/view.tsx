// The Downloads page (plan 013), pure presentation: jobs and events in, intents out. The live
// page (app.tsx) and the board render this same component.
import type { DiagEvent, Job } from '@downloader-extension/core';
import { counts, type Row, type RowFilter, rowsFor } from '@downloader-extension/core/view';
import {
  Button,
  Chip,
  EmptyState,
  Field,
  FilterChip,
  GlowTabs,
  Icon,
  Progress,
  type Tone,
} from '@downloader-extension/ui';
import { Fragment, useState } from 'react';

export type ManagerTab = 'downloads' | 'diagnostics';

export interface ManagerActions {
  control: (
    row: Row,
    op: 'pause' | 'resume' | 'cancel' | 'stop' | 'retry' | 'show' | 'open' | 'remove',
  ) => void;
  openPage: (url: string) => void;
  /** Saves the whole log (not only the rows shown) as one JSON file. */
  exportDiagnostics: (events: DiagEvent[]) => void;
}

export interface ManagerState {
  appName: string;
  jobs: Job[];
  events: DiagEvent[];
  /** Board/test: start on this tab/filter. */
  tab?: ManagerTab;
  filter?: RowFilter;
  now?: number;
}

const STATE_CHIP: Record<Row['state'], { label: string; tone: Tone }> = {
  active: { label: 'Active', tone: 'primary' },
  done: { label: 'Saved', tone: 'success' },
  failed: { label: 'Failed', tone: 'destructive' },
  canceled: { label: 'Canceled', tone: 'muted' },
};

function Tabs({
  tab,
  onTab,
  active,
}: {
  tab: ManagerTab;
  onTab: (t: ManagerTab) => void;
  active: number;
}) {
  return (
    <GlowTabs<ManagerTab>
      value={tab}
      onChange={onTab}
      items={[
        {
          id: 'downloads',
          label: active ? `Downloads · ${active} active` : 'Downloads',
          icon: 'download',
        },
        { id: 'diagnostics', label: 'Diagnostics', icon: 'info', hue: '--info' },
      ]}
    />
  );
}

function RowView({ row, actions }: { row: Row; actions: ManagerActions }) {
  const chip = STATE_CHIP[row.state];
  const recording = row.method === 'record' && row.jobState === 'running';
  return (
    <article
      className="vg-card grid grid-cols-[56px_1fr_auto] items-center gap-3 rounded-lg border border-border px-3 py-2 hover:border-border-strong"
      data-testid="row"
      data-state={row.state}
    >
      <div className="grid h-10 w-14 place-items-center overflow-hidden rounded-md border border-kind-file/40 bg-kind-file/15 text-kind-file">
        {row.thumbnail ? (
          <img src={row.thumbnail} alt="" className="h-full w-full object-cover" loading="lazy" />
        ) : (
          <Icon name={row.method === 'record' ? 'record' : 'film'} size={16} />
        )}
      </div>
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <h3 className="m-0 truncate text-[13px] font-semibold" title={row.title}>
            {row.title}
          </h3>
          <Chip tone={chip.tone}>{chip.label}</Chip>
        </div>
        <p className="m-0 mt-0.5 truncate text-[11.5px] text-muted-foreground">
          {[row.site, row.facts, row.when].filter(Boolean).join(' · ')}
        </p>
        {row.progress && (
          <div className="mt-1.5 flex items-center gap-2">
            <div className="flex-1">
              <Progress
                {...(row.progress.ratio !== undefined ? { ratio: row.progress.ratio } : {})}
              />
            </div>
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
              {row.progress.text}
            </span>
          </div>
        )}
        {row.error && (
          <p className="m-0 mt-1 text-[11.5px] text-destructive-soft-foreground">{row.error}</p>
        )}
        {row.note && !row.error && (
          <p className="m-0 mt-1 text-[11px] text-muted-foreground">{row.note}</p>
        )}
        {row.path && row.state === 'done' && (
          <p
            className="m-0 mt-0.5 truncate font-mono text-[10.5px] text-muted-foreground"
            title={row.path}
          >
            {row.path}
          </p>
        )}
      </div>
      <div className="flex max-w-[330px] flex-wrap items-center justify-end gap-1">
        {row.jobState === 'running' && !recording && (
          <Button
            size="sm"
            variant="ghost"
            icon="pause"
            onClick={() => actions.control(row, 'pause')}
          >
            Pause
          </Button>
        )}
        {recording && (
          <Button
            size="sm"
            variant="secondary"
            icon="stop"
            onClick={() => actions.control(row, 'stop')}
          >
            Stop & save
          </Button>
        )}
        {row.jobState === 'paused' && (
          <Button
            size="sm"
            variant="ghost"
            icon="play"
            onClick={() => actions.control(row, 'resume')}
          >
            Resume
          </Button>
        )}
        {row.state === 'active' && (
          <Button size="sm" variant="ghost" icon="x" onClick={() => actions.control(row, 'cancel')}>
            Cancel
          </Button>
        )}
        {(row.state === 'failed' || row.state === 'canceled') && row.method !== 'record' && (
          <Button
            size="sm"
            variant="ghost"
            icon="retry"
            onClick={() => actions.control(row, 'retry')}
          >
            Retry
          </Button>
        )}
        {row.state === 'done' && row.downloadId !== undefined && (
          <>
            <Button
              size="sm"
              variant="secondary"
              icon="play"
              onClick={() => actions.control(row, 'open')}
              data-testid="open-file"
            >
              Open file
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon="folder"
              onClick={() => actions.control(row, 'show')}
              data-testid="show-file"
            >
              Show in folder
            </Button>
          </>
        )}
        {row.pageUrl && (
          <Button
            size="sm"
            variant="ghost"
            icon="external"
            title="Open the page this video came from"
            onClick={() => actions.openPage(row.pageUrl as string)}
          >
            Page
          </Button>
        )}
        {row.state !== 'active' && (
          <Button
            size="sm"
            variant="ghost"
            icon="x"
            title="Remove from the list (the file stays)"
            onClick={() => actions.control(row, 'remove')}
            data-testid="remove"
          >
            Remove
          </Button>
        )}
      </div>
    </article>
  );
}

const EVENT_TONE: Partial<Record<DiagEvent['type'], Tone>> = {
  start: 'primary',
  switch: 'warning',
  mirror: 'warning',
  done: 'success',
  failed: 'destructive',
  canceled: 'muted',
  route: 'warning',
  save: 'info',
  'chrome-created': 'info',
  'media-new': 'primary',
  'media-hidden': 'muted',
  error: 'destructive',
  'tab-reload': 'warning',
};

const LEVEL_TONE: Partial<Record<NonNullable<DiagEvent['level']>, Tone>> = {
  warn: 'warning',
  error: 'destructive',
};

type Area = NonNullable<DiagEvent['area']>;

const AREAS: { id: Area; label: string }[] = [
  { id: 'job', label: 'Downloads' },
  { id: 'chrome', label: 'Chrome' },
  { id: 'detect', label: 'Detection' },
  { id: 'popup', label: 'Clicks' },
  { id: 'error', label: 'Errors' },
  { id: 'player', label: 'Player' },
  { id: 'system', label: 'System' },
];

const areaOf = (e: DiagEvent): Area => e.area ?? 'job';

/** The ids a row carries, short: tab, media, job, Chrome download. */
function ids(e: DiagEvent): string {
  return [
    e.tabId !== undefined ? `tab ${e.tabId}` : '',
    e.mediaId ? `media ${e.mediaId.slice(0, 6)}` : '',
    e.jobId ? `job ${e.jobId.slice(0, 6)}` : '',
    e.downloadId !== undefined ? `#${e.downloadId}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

function Diagnostics({ events, actions }: { events: DiagEvent[]; actions: ManagerActions }) {
  const [off, setOff] = useState<Set<Area>>(new Set());
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<number | undefined>();
  if (!events.length)
    return (
      <EmptyState icon="info" title="No events yet">
        Downloads, what pages offered, what was clicked and any error are written here. It never
        leaves this computer.
      </EmptyState>
    );
  const count = (a: Area) => events.filter((e) => areaOf(e) === a).length;
  const q = query.trim().toLowerCase();
  const shown = events.filter(
    (e) =>
      !off.has(areaOf(e)) &&
      (!q ||
        `${e.type} ${e.site ?? ''} ${e.detail ?? ''} ${ids(e)} ${e.jobId ?? ''} ${e.mediaId ?? ''} ${
          e.data ? JSON.stringify(e.data) : ''
        }`
          .toLowerCase()
          .includes(q)),
  );
  return (
    <section>
      <div className="mb-2 flex items-center gap-2">
        <p className="m-0 flex-1 text-[12px] text-muted-foreground">
          {shown.length === events.length
            ? `${events.length} newest events`
            : `${shown.length} of ${events.length} newest events`}
          , newest first. Stays on this computer; export to share when reporting a problem.
        </p>
        <Button
          size="sm"
          variant="secondary"
          icon="download"
          onClick={() => actions.exportDiagnostics(events)}
          data-testid="export"
        >
          Export all
        </Button>
      </div>
      <div className="mb-2 flex flex-wrap items-center gap-1.5" data-testid="diag-areas">
        {AREAS.map((a) => (
          <FilterChip
            key={a.id}
            label={a.label}
            count={count(a.id)}
            pressed={!off.has(a.id)}
            testId={`diag-area-${a.id}`}
            onToggle={() => {
              const next = new Set(off);
              if (next.has(a.id)) next.delete(a.id);
              else next.add(a.id);
              setOff(next);
            }}
          />
        ))}
        <div className="ml-auto w-[260px]">
          <Field
            title="Search the log"
            value={query}
            onChange={setQuery}
            placeholder="site, id, error…"
          />
        </div>
      </div>
      <div className="overflow-hidden rounded-lg border border-border">
        <table className="w-full border-collapse text-[12px]">
          <thead className="bg-surface-2 text-left text-[11px] uppercase tracking-wide text-muted-foreground">
            <tr>
              {['Time', 'Event', 'Site', 'Ids', 'Detail'].map((h) => (
                <th key={h} className="border-b border-border px-2.5 py-1.5 font-semibold">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((e, i) => {
              const key = e.id ?? i;
              const expanded = open === key;
              return (
                <Fragment key={key}>
                  <tr
                    className="cursor-pointer border-b border-border bg-card last:border-0 hover:bg-surface-2"
                    onClick={() => setOpen(expanded ? undefined : key)}
                    aria-expanded={expanded}
                    data-testid="diag-row"
                    data-type={e.type}
                  >
                    <td className="whitespace-nowrap px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
                      {new Date(e.at).toLocaleTimeString('en', { hour12: false })}
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-1.5">
                      <Chip tone={LEVEL_TONE[e.level ?? 'info'] ?? EVENT_TONE[e.type] ?? 'muted'}>
                        {e.type}
                      </Chip>
                    </td>
                    <td className="px-2.5 py-1.5">{e.site ?? '—'}</td>
                    <td className="whitespace-nowrap px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
                      {ids(e) || '—'}
                    </td>
                    <td
                      className="max-w-[460px] truncate px-2.5 py-1.5 text-muted-foreground"
                      title={e.detail}
                    >
                      {e.errorClass ? (
                        <b className="text-destructive-soft-foreground">{e.errorClass} </b>
                      ) : null}
                      {e.kind && e.method ? `${e.kind} · ${e.method} — ` : ''}
                      {e.detail ?? ''}
                    </td>
                  </tr>
                  {expanded && (
                    <tr className="border-b border-border bg-surface-2" data-testid="diag-data">
                      <td colSpan={5} className="px-2.5 py-2">
                        <pre className="m-0 max-h-[360px] overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-foreground">
                          {JSON.stringify(e, null, 2)}
                        </pre>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function ManagerView({ state, actions }: { state: ManagerState; actions: ManagerActions }) {
  const [tab, setTab] = useState<ManagerTab>(state.tab ?? 'downloads');
  const [filter, setFilter] = useState<RowFilter>(state.filter ?? 'all');
  const [query, setQuery] = useState('');
  const n = counts(state.jobs);
  const rows = rowsFor(state.jobs, filter, query, state.now);
  const filters: { id: RowFilter; label: string }[] = [
    { id: 'all', label: `All ${n.all}` },
    { id: 'active', label: `Active ${n.active}` },
    { id: 'done', label: `Saved ${n.done}` },
    { id: 'failed', label: `Failed ${n.failed}` },
  ];
  return (
    <div className="vg-ground min-h-screen text-foreground">
      <header className="sticky top-0 z-10 border-b border-border bg-card">
        <div className="mx-auto flex max-w-[1100px] items-center gap-3 px-5 py-3">
          <span className="vg-fill-primary grid h-8 w-8 place-items-center rounded-md text-[14px] font-black text-primary-foreground">
            V
          </span>
          <div className="mr-2">
            <p className="m-0 text-[14px] font-semibold leading-tight">{state.appName}</p>
            <h1 className="m-0 text-[12px] font-medium text-muted-foreground">Downloads</h1>
          </div>
          <Tabs tab={tab} onTab={setTab} active={n.active} />
        </div>
      </header>
      <main className="mx-auto max-w-[1100px] px-5 py-4">
        {tab === 'downloads' ? (
          <>
            <div className="mb-3 flex flex-wrap items-end gap-3">
              <div className="min-w-[260px] flex-1">
                <Field
                  title="Search"
                  value={query}
                  onChange={setQuery}
                  placeholder="Title, site or file"
                />
              </div>
              <fieldset className="m-0 flex gap-1 border-0 p-0" aria-label="Filter">
                {filters.map((f) => (
                  <Button
                    key={f.id}
                    size="sm"
                    variant={filter === f.id ? 'primary' : 'ghost'}
                    onClick={() => setFilter(f.id)}
                  >
                    {f.label}
                  </Button>
                ))}
              </fieldset>
            </div>
            {rows.length ? (
              <div className="flex flex-col gap-2">
                {rows.map((r) => (
                  <RowView key={r.id} row={r} actions={actions} />
                ))}
              </div>
            ) : (
              <EmptyState
                icon="download"
                title={query || filter !== 'all' ? 'Nothing matches' : 'No downloads yet'}
              >
                {query || filter !== 'all'
                  ? 'Try another search or filter.'
                  : 'Open a page with a video, click the toolbar icon, and press Download.'}
              </EmptyState>
            )}
          </>
        ) : (
          <Diagnostics events={state.events} actions={actions} />
        )}
      </main>
    </div>
  );
}
