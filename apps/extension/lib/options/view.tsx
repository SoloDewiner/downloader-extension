// The settings page (plan 014), pure presentation over a draft. Global 1-3-3: tab per feature
// → groups → an Advanced fold inside every group (collapsed, labelled with what it hides);
// search matches titles and help text and opens folds; nothing is saved until Save (6-6).
import type { Settings, SiteOverride } from '@downloader-extension/core';
import {
  Button,
  Check,
  Disclosure,
  EmptyState,
  Field,
  GlowTabs,
  Icon,
  InfoButton,
  ListField,
  Segmented,
  Toggle,
} from '@downloader-extension/ui';
import { type ReactNode, useEffect, useState } from 'react';
import { type Group, type Row, search, TABS, type TabId } from './spec.ts';

type PageTab = TabId | 'sites';

export interface OptionsActions {
  save: (draft: Settings) => void;
  reset: () => void;
  exportSettings: () => void;
  importSettings: (file: File) => void;
}

export interface OptionsState {
  appName: string;
  version: string;
  saved: Settings;
  /** ms from opening the popup to its first card, the last time it showed one. */
  popupSpeed?: number;
  /** Board/test: open this tab, show these folds open, or start with a search. */
  tab?: PageTab;
  openFolds?: string[];
  query?: string;
  draft?: Settings;
}

const get = (s: Settings, path: string): unknown => {
  const [g, k] = path.split('.') as [string, string];
  return (s as unknown as Record<string, Record<string, unknown>>)[g]?.[k];
};
const set = (s: Settings, path: string, v: unknown): Settings => {
  const [g, k] = path.split('.') as [string, string];
  const next = structuredClone(s) as unknown as Record<string, Record<string, unknown>>;
  (next[g] as Record<string, unknown>)[k] = v;
  return next as unknown as Settings;
};

function ControlFor({
  row,
  value,
  onChange,
}: {
  row: Row;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  const c = row.control;
  if (c.type === 'toggle')
    return <Toggle checked={!!value} onChange={onChange} label={row.title} />;
  if (c.type === 'choice')
    return (
      // At least the column's width; wider when the labels need it — never wrapped.
      <div className="w-max min-w-[340px] max-w-full">
        <Segmented
          value={String(value)}
          options={c.options}
          onChange={(v) => onChange(c.numeric ? Number(v) : v)}
        />
      </div>
    );
  if (c.type === 'checks') {
    // Inverted: the setting lists what is OFF (hidden kinds), the boxes show what is on.
    const list = (value as string[] | undefined) ?? [];
    const on = (v: string) => (c.inverted ? !list.includes(v) : list.includes(v));
    return (
      <fieldset className="m-0 flex w-[340px] max-w-full flex-wrap gap-x-4 gap-y-1.5 border-0 p-0">
        {c.options.map((o) => (
          <span key={o.value} className="inline-flex items-center gap-1.5 text-[13px]">
            <Check
              checked={on(o.value)}
              label={o.label}
              onChange={() =>
                onChange(
                  list.includes(o.value) ? list.filter((x) => x !== o.value) : [...list, o.value],
                )
              }
            />
            {o.label}
          </span>
        ))}
      </fieldset>
    );
  }
  if (c.type === 'list')
    return (
      <div className="w-[340px] max-w-full">
        <ListField
          title={row.title}
          value={(value as string[] | undefined) ?? []}
          onChange={onChange}
          {...(c.placeholder ? { placeholder: c.placeholder } : {})}
        />
      </div>
    );
  if (c.type === 'number')
    return (
      <div className="w-28">
        <Field
          title={`${c.min}–${c.max}`}
          mono
          value={String(value)}
          onChange={(v) => {
            const n = Number(v);
            if (v.trim() !== '' && Number.isFinite(n))
              onChange(Math.min(c.max, Math.max(c.min, Math.round(n))));
          }}
        />
      </div>
    );
  return (
    <div className="w-[340px] max-w-full">
      <Field
        title={row.title}
        value={String(value ?? '')}
        onChange={onChange}
        {...(c.placeholder ? { placeholder: c.placeholder } : {})}
        {...(c.mono ? { mono: true } : {})}
      />
    </div>
  );
}

function RowView({
  row,
  draft,
  saved,
  onChange,
}: {
  row: Row;
  draft: Settings;
  saved: Settings;
  onChange: (path: string, v: unknown) => void;
}) {
  const changed = JSON.stringify(get(draft, row.path)) !== JSON.stringify(get(saved, row.path));
  return (
    <div
      className="flex flex-wrap items-center gap-3 border-t border-border px-3 py-2.5 first:border-t-0"
      data-setting={row.path}
    >
      <div className="flex min-w-[220px] flex-1 items-center gap-2">
        <span className="text-[13px] font-medium">{row.title}</span>
        <InfoButton text={row.info} label={`About “${row.title}”`} />
        {changed && (
          <span className="h-1.5 w-1.5 rounded-full bg-warning" title="Changed, not saved yet" />
        )}
      </div>
      <ControlFor row={row} value={get(draft, row.path)} onChange={(v) => onChange(row.path, v)} />
    </div>
  );
}

function GroupView({
  group,
  draft,
  saved,
  onChange,
  forceOpen,
}: {
  group: Group;
  draft: Settings;
  saved: Settings;
  onChange: (path: string, v: unknown) => void;
  forceOpen?: boolean;
}) {
  const basic = group.rows.filter((r) => !r.advanced);
  const advanced = group.rows.filter((r) => r.advanced);
  const [open, setOpen] = useState(!!forceOpen);
  const isOpen = open || !!forceOpen;
  return (
    <section
      className="overflow-hidden rounded-lg border border-border bg-card"
      data-group={group.title}
    >
      <h2 className="m-0 border-b border-border bg-surface-2 px-3 py-2 text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">
        {group.title}
      </h2>
      {basic.map((r) => (
        <RowView key={r.path} row={r} draft={draft} saved={saved} onChange={onChange} />
      ))}
      {advanced.length > 0 && (
        <div className="border-t border-border">
          <button
            type="button"
            aria-expanded={isOpen}
            onClick={() => setOpen(!open)}
            className="flex w-full items-center gap-1.5 bg-surface-2/60 px-3 py-1.5 text-left text-[12px] font-semibold text-muted-foreground hover:text-foreground"
            data-testid="advanced"
          >
            <Icon
              name="chevron"
              size={13}
              className={`transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`}
            />
            Advanced ({advanced.length})
          </button>
          <Disclosure open={isOpen}>
            {advanced.map((r) => (
              <RowView key={r.path} row={r} draft={draft} saved={saved} onChange={onChange} />
            ))}
          </Disclosure>
        </div>
      )}
    </section>
  );
}

function SitesView({
  draft,
  onSites,
}: {
  draft: Settings;
  onSites: (sites: Settings['sites']) => void;
}) {
  const [host, setHost] = useState('');
  const hosts = Object.keys(draft.sites).sort();
  const add = () => {
    const h = host
      .trim()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '')
      .replace(/^www\./, '');
    if (!h) return;
    onSites({ ...draft.sites, [h]: draft.sites[h] ?? {} });
    setHost('');
  };
  const patch = (h: string, o: SiteOverride) => onSites({ ...draft.sites, [h]: o });
  const fields: {
    key: keyof SiteOverride;
    title: string;
    options: { value: string; label: string }[];
  }[] = [
    {
      key: 'oneClick',
      title: 'Clicking Download',
      options: [
        { value: '', label: 'Default' },
        { value: 'best', label: 'Best now' },
        { value: 'ask', label: 'Ask me' },
      ],
    },
    {
      key: 'defaultMode',
      title: 'Save',
      options: [
        { value: '', label: 'Default' },
        { value: 'both', label: 'Both' },
        { value: 'video', label: 'Video' },
        { value: 'audio', label: 'Audio' },
      ],
    },
    {
      key: 'directMethod',
      title: 'Single files with',
      options: [
        { value: '', label: 'Default' },
        { value: 'browser', label: 'Chrome' },
        { value: 'parallel', label: 'Parallel' },
      ],
    },
    {
      key: 'pageButton',
      title: 'Download button on players',
      options: [
        { value: '', label: 'Default' },
        { value: 'on', label: 'Show' },
        { value: 'off', label: 'Hide' },
      ],
    },
    {
      key: 'filters',
      title: 'Detection filters',
      options: [
        { value: '', label: 'Default' },
        { value: 'on', label: 'On' },
        { value: 'off', label: 'Off — show all' },
      ],
    },
  ];
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <Field
            title="Add a site"
            value={host}
            onChange={setHost}
            onEnter={add}
            placeholder="e.g. animeheaven.me or *.example.com"
          />
        </div>
        <Button variant="secondary" icon="sparkle" onClick={add} disabled={!host.trim()}>
          Add
        </Button>
      </div>
      {hosts.length === 0 ? (
        <EmptyState icon="settings" title="No site rules">
          A site rule changes how one site downloads, over the defaults on the other tabs.
        </EmptyState>
      ) : (
        hosts.map((h) => (
          <section
            key={h}
            className="overflow-hidden rounded-lg border border-border bg-card"
            data-site={h}
          >
            <h2 className="m-0 flex items-center gap-2 border-b border-border bg-surface-2 px-3 py-2 text-[13px] font-semibold">
              <span className="flex-1">{h}</span>
              <Button
                size="sm"
                variant="danger"
                icon="x"
                onClick={() => {
                  const { [h]: _, ...rest } = draft.sites;
                  onSites(rest);
                }}
              >
                Remove
              </Button>
            </h2>
            {fields.map((f) => (
              <div
                key={f.key}
                className="flex flex-wrap items-center gap-3 border-t border-border px-3 py-2.5 first:border-t-0"
              >
                <span className="min-w-[220px] flex-1 text-[13px] font-medium">{f.title}</span>
                <div className="w-[340px] max-w-full">
                  <Segmented
                    value={String(draft.sites[h]?.[f.key] ?? '')}
                    options={f.options}
                    onChange={(v) => {
                      const o = { ...draft.sites[h] } as Record<string, string>;
                      if (v) o[f.key] = v;
                      else delete o[f.key];
                      patch(h, o as SiteOverride);
                    }}
                  />
                </div>
              </div>
            ))}
            <div
              className="flex flex-wrap items-center gap-3 border-t border-border px-3 py-2.5"
              data-testid="site-prefetch"
            >
              <span className="min-w-[220px] flex-1 text-[13px] font-medium">
                Player loads ahead
              </span>
              <div className="flex w-[340px] max-w-full items-center gap-2">
                <div className="flex-1">
                  <Segmented
                    value={String(draft.sites[h]?.prefetchUnit ?? '')}
                    options={[
                      { value: '', label: 'Default' },
                      { value: 'seconds', label: 'Seconds' },
                      { value: 'percent', label: 'Percent' },
                      { value: 'unlimited', label: 'Unlimited' },
                    ]}
                    onChange={(v) => {
                      const o = { ...draft.sites[h] } as Record<string, unknown>;
                      if (v) o.prefetchUnit = v;
                      else {
                        o.prefetchUnit = undefined;
                        o.prefetch = undefined;
                      }
                      patch(h, JSON.parse(JSON.stringify(o)) as SiteOverride);
                    }}
                  />
                </div>
                {draft.sites[h]?.prefetchUnit && draft.sites[h]?.prefetchUnit !== 'unlimited' && (
                  <div className="w-24">
                    <Field
                      title={draft.sites[h]?.prefetchUnit === 'percent' ? '1–100' : '1–3600'}
                      mono
                      value={String(draft.sites[h]?.prefetch ?? '')}
                      onChange={(v) => {
                        const n = Number(v);
                        if (v.trim() === '' || !Number.isFinite(n)) return;
                        const max = draft.sites[h]?.prefetchUnit === 'percent' ? 100 : 3600;
                        patch(h, {
                          ...draft.sites[h],
                          prefetch: Math.min(max, Math.max(1, Math.round(n))),
                        });
                      }}
                    />
                  </div>
                )}
              </div>
            </div>
          </section>
        ))
      )}
    </div>
  );
}

function AboutExtras({ state, actions }: { state: OptionsState; actions: OptionsActions }) {
  const facts: [string, ReactNode][] = [
    ['Build', state.appName],
    [
      'Version',
      <span className="font-mono" key="v">
        {state.version}
      </span>,
    ],
    ...(state.popupSpeed !== undefined
      ? ([
          [
            'Popup speed',
            <span key="s" data-testid="popup-speed">
              First video shown in <span className="font-mono">{state.popupSpeed} ms</span> the last
              time the popup opened.
            </span>,
          ],
        ] as [string, ReactNode][])
      : []),
    [
      'Data',
      'Settings in this browser; downloads and the diagnostics log in this extension’s storage. Nothing is sent anywhere.',
    ],
  ];
  return (
    <>
      <section className="overflow-hidden rounded-lg border border-border bg-card">
        <h2 className="m-0 border-b border-border bg-surface-2 px-3 py-2 text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">
          This build
        </h2>
        {facts.map(([k, v]) => (
          <div
            key={k}
            className="flex gap-3 border-t border-border px-3 py-2 text-[13px] first:border-t-0"
          >
            <span className="w-28 shrink-0 text-muted-foreground">{k}</span>
            <span>{v}</span>
          </div>
        ))}
      </section>
      <section className="overflow-hidden rounded-lg border border-border bg-card">
        <h2 className="m-0 border-b border-border bg-surface-2 px-3 py-2 text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">
          Backup
        </h2>
        <div className="flex flex-wrap gap-2 px-3 py-3">
          <Button variant="secondary" icon="download" onClick={actions.exportSettings}>
            Export settings
          </Button>
          <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-border-strong bg-surface-2 px-3 text-[12.5px] font-medium hover:bg-surface-3">
            <Icon name="folder" size={15} />
            Import settings…
            <input
              type="file"
              accept="application/json"
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) actions.importSettings(f);
                e.target.value = '';
              }}
            />
          </label>
          <Button variant="danger" icon="retry" onClick={actions.reset} data-testid="reset">
            Reset everything
          </Button>
        </div>
      </section>
    </>
  );
}

export function OptionsView({ state, actions }: { state: OptionsState; actions: OptionsActions }) {
  const [tab, setTab] = useState<PageTab>(state.tab ?? 'downloads');
  const [draft, setDraft] = useState<Settings>(state.draft ?? state.saved);
  const [query, setQuery] = useState(state.query ?? '');
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.saved);
  // Leaving with unsaved changes asks (design 6-6).
  useEffect(() => {
    if (!dirty) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [dirty]);
  const onChange = (path: string, v: unknown) => setDraft(set(draft, path, v));
  const hits = search(query);
  const current = TABS.find((t) => t.id === tab);
  return (
    <div className="vg-ground min-h-screen pb-20 text-foreground">
      <header className="sticky top-0 z-10 border-b border-border bg-card">
        <div className="mx-auto flex max-w-[980px] flex-wrap items-center gap-3 px-5 py-3">
          <span className="vg-fill-primary grid h-8 w-8 place-items-center rounded-md text-[14px] font-black text-primary-foreground">
            V
          </span>
          <div className="mr-auto">
            <p className="m-0 text-[14px] font-semibold leading-tight">{state.appName}</p>
            <h1 className="m-0 text-[12px] font-medium text-muted-foreground">Settings</h1>
          </div>
          <div className="w-72">
            <Field
              title="Search settings"
              value={query}
              onChange={setQuery}
              placeholder="e.g. folder, speed, theme"
            />
          </div>
        </div>
        {!query && (
          <div className="mx-auto max-w-[980px] px-5 pb-3">
            <GlowTabs<PageTab>
              value={tab}
              onChange={setTab}
              items={[
                ...TABS.map((t) => ({
                  id: t.id as PageTab,
                  label: t.label,
                  icon: t.icon,
                  hue: t.hue,
                })),
                { id: 'sites' as PageTab, label: 'Sites', icon: 'list' as const, hue: '--warning' },
              ]}
            />
          </div>
        )}
      </header>

      {/* Room under the last row for the fixed save bar, or it covers that row. */}
      <main
        className={`mx-auto flex max-w-[980px] flex-col gap-3 px-5 pt-4 ${dirty ? 'pb-20' : 'pb-4'}`}
      >
        {query ? (
          hits.length ? (
            // Search results: each match in its group, folds opened where it hides.
            [...new Map(hits.map((h) => [`${h.tab.id}/${h.group.title}`, h])).values()].map((h) => (
              <div key={`${h.tab.id}/${h.group.title}`}>
                <p className="m-0 mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {h.tab.label}
                </p>
                <GroupView
                  group={{
                    title: h.group.title,
                    rows: hits.filter((x) => x.group === h.group).map((x) => x.row),
                  }}
                  draft={draft}
                  saved={state.saved}
                  onChange={onChange}
                  forceOpen
                />
              </div>
            ))
          ) : (
            <EmptyState icon="info" title="No setting matches">
              Try another word.
            </EmptyState>
          )
        ) : tab === 'sites' ? (
          <SitesView draft={draft} onSites={(sites) => setDraft({ ...draft, sites })} />
        ) : (
          <>
            {current?.groups.map((g) => (
              <GroupView
                key={g.title}
                group={g}
                draft={draft}
                saved={state.saved}
                onChange={onChange}
                forceOpen={state.openFolds?.includes(g.title) ?? false}
              />
            ))}
            {tab === 'about' && <AboutExtras state={state} actions={actions} />}
          </>
        )}
      </main>

      {dirty && (
        <footer
          className="fixed inset-x-0 bottom-0 z-20 border-t border-warning/40 bg-card"
          data-testid="savebar"
        >
          <div className="mx-auto flex max-w-[980px] items-center gap-2 px-5 py-2.5">
            <span className="h-2 w-2 rounded-full bg-warning" />
            <span className="flex-1 text-[13px]">Unsaved changes</span>
            <Button variant="ghost" onClick={() => setDraft(state.saved)}>
              Discard
            </Button>
            <Button
              variant="primary"
              icon="check"
              onClick={() => actions.save(draft)}
              data-testid="save"
            >
              Save
            </Button>
          </div>
        </footer>
      )}
    </div>
  );
}
