// The popup, as pure presentation (plan 012): cards in, user intents out. The live popup
// (app.tsx) and the design board (entrypoints/board) render this same component.
import type { AudioFormat, Job, PopupLook, VideoContainer } from '@downloader-extension/core';
import {
  type Card,
  type ContentType,
  countLabel,
  formatBytes,
  formatDuration,
  type HideReason,
  type Mode,
  progressOf,
} from '@downloader-extension/core/view';
import {
  Button,
  Check,
  Chip,
  ChipSelect,
  Disclosure,
  EmptyState,
  Facts,
  Field,
  FilterChip,
  Icon,
  type IconName,
  InfoButton,
  Option,
  PickButton,
  Progress,
  Segmented,
} from '@downloader-extension/ui';
import { useEffect, useMemo, useRef, useState } from 'react';

export interface Selection {
  mode: Mode;
  videoId?: string;
  audioId?: string;
  subtitleIds: string[];
  /** Base name, without extension. */
  name: string;
  /** File type (plan 042): of a video save, and of an audio-only save. */
  container: VideoContainer;
  audioFormat: AudioFormat;
  /** Where this one is saved (plan 043): a folder inside Downloads, or ask each time. */
  folder: string;
  saveAs: boolean;
  /** Subtitle files as the site sends them, or converted (plan 060). */
  subtitleFormat?: 'auto' | 'vtt' | 'srt';
  /** This start saves only the checked subtitles (plan 060). */
  subtitlesOnly?: boolean;
}

export interface PopupActions {
  /** Download / record / capture with the card's choices (or its one-click default). */
  start: (card: Card, sel: Selection) => void;
  control: (
    job: Job,
    op: 'pause' | 'resume' | 'cancel' | 'stop' | 'retry' | 'show' | 'open',
  ) => void;
  openManager: () => void;
  openSettings: () => void;
  batch: (cards: Card[]) => void;
  /** Speed limit (KB/s, 0 = none) and connections per file, changed from the footer. */
  setLimits: (patch: { speedLimitKb?: number; connections?: number }) => void;
  /** The view changed: keep it for the next time the popup opens. */
  remember?: (memory: ViewMemory) => void;
  /** Download from a link (plan 032): open it in the background and show its videos. */
  openLink: (url: string) => void;
  closeLink: () => void;
  /** Record the whole tab (plan 027): the last resort. */
  recordTab: () => void;
  /** Watch it in the extension's own player window (plan 125). */
  play?: (card: Card, sel: Selection) => void;
  /** Read the page again (plan 063): for a player the page watcher missed. */
  rescan?: () => void;
  /** Popup filters (plan 058): change this tab's view; save it as the default rules. */
  setFilter?: (patch: Partial<ViewFilter>) => void;
  saveFilter?: () => void;
}

/** What the popup's filter bar changes for this tab (plan 058); kept with the view memory. */
export interface ViewFilter {
  hideTypes: ContentType[];
  minSizeKb: number;
  showHidden: boolean;
}

/** The filter bar's facts: counts per kind, what the rules hide, and the view's own choices. */
export interface FilterState extends ViewFilter {
  counts: Record<ContentType, number>;
  hidden: number;
  /** Cards shown although hidden (Show hidden): why each would be hidden. */
  reasons: Record<string, HideReason>;
  /** The view differs from the saved rules (offer Save as default). */
  differs: boolean;
  /** This site's rule turns filters off. */
  off?: boolean;
}

/**
 * What the popup looked like when it was closed (plan 052): a popup is destroyed every time
 * it closes, so this is what brings it back as it was — per tab, for the page it was on.
 */
export interface ViewMemory {
  open: string[];
  sels: Record<string, Selection>;
  scroll: number;
  filter?: ViewFilter;
}

export interface PopupState {
  /** The remembered view to start from. */
  memory?: ViewMemory;
  appName: string;
  host?: string;
  cards: Card[];
  /** Downloads whose page is not in front — a closed tab's job (plan 126). */
  others?: Job[];
  /** Board only: cards shown expanded. */
  expanded?: string[];
  /** Sizes and structure (plan 055): Settings → Appearance → Popup look. */
  look?: PopupLook;
  /** Showing a link's videos instead of this tab's. */
  link?: { url: string; since: number };
  /** Detection filters (plans 057, 058). */
  filter?: FilterState;
  /** From settings: what clicking Download does and what it saves. */
  prefs?: {
    oneClick: 'best' | 'ask';
    defaultMode: Mode;
    container?: VideoContainer;
    audioFormat?: AudioFormat;
    folder?: string;
    saveAs?: boolean;
    /** KB/s, 0 = none; and ranged connections per file (plan 044). */
    speedLimitKb?: number;
    connections?: number;
    subtitleFormat?: 'auto' | 'vtt' | 'srt';
  };
}

// A tile in the kind's hue: a soft wash, the glyph in the hue itself (no gradients, plan 049).
const HUE: Record<Card['hue'], string> = {
  file: 'bg-kind-file/15 text-kind-file',
  stream: 'bg-kind-stream/15 text-kind-stream',
  live: 'bg-kind-live/15 text-kind-live',
  record: 'bg-kind-record/15 text-kind-record',
  site: 'bg-kind-site/15 text-kind-site',
};
const HUE_ICON: Record<Card['hue'], IconName> = {
  file: 'film',
  stream: 'wave',
  live: 'record',
  record: 'record',
  site: 'play',
};

function Thumb({ card, onPlay }: { card: Card; onPlay?: () => void }) {
  const d = formatDuration(card.duration);
  return (
    <div
      data-part="thumb"
      className="relative h-[54px] w-[96px] shrink-0 overflow-hidden rounded-md border border-border-strong bg-surface-3"
    >
      {card.thumbnail ? (
        <img src={card.thumbnail} alt="" className="h-full w-full object-cover" loading="lazy" />
      ) : (
        <div className={`grid h-full w-full place-items-center ${HUE[card.hue]}`}>
          <Icon
            name={
              card.content === 'subtitle'
                ? 'captions'
                : card.content === 'audio'
                  ? 'music'
                  : card.content === 'image'
                    ? 'image'
                    : HUE_ICON[card.hue]
            }
            size={22}
          />
        </div>
      )}
      {d && (
        <span className="absolute right-1 bottom-1 rounded-[4px] bg-black/75 px-1 font-mono text-[10px] leading-[14px] text-white">
          {d}
        </span>
      )}
      {card.action === 'live' && (
        <span className="absolute top-1 left-1 h-2 w-2 animate-pulse rounded-full bg-kind-live shadow-[0_0_8px_hsl(var(--kind-live))]" />
      )}
      {/* Plan 125: watch it here. On the picture, where every player puts it, and it costs no
          room in the action row (which must stay one line for the progress strip). */}
      {onPlay && (
        <button
          type="button"
          onClick={onPlay}
          title="Watch it in the extension's player"
          aria-label="Play in the extension's player"
          data-testid="play"
          className="absolute inset-0 grid place-items-center text-white transition-colors hover:bg-black/35 focus-visible:bg-black/35"
        >
          <span className="grid h-7 w-7 place-items-center rounded-full bg-black/70">
            <Icon name="play" size={14} />
          </span>
        </button>
      )}
    </div>
  );
}

const VERB: Record<Card['action'], { label: string; icon: IconName }> = {
  download: { label: 'Download', icon: 'download' },
  // Plan 073: a player-only stream is fetched through its player in place, not recorded.
  record: { label: 'Download', icon: 'download' },
  capture: { label: 'Capture while playing', icon: 'record' },
  live: { label: 'Record live', icon: 'record' },
  none: { label: 'Protected', icon: 'lock' },
};

/** The extension the save will most likely get (the muxer has the last word). */
export const extFor = (
  card: Card,
  sel: Pick<Selection, 'mode' | 'container' | 'audioFormat'> & { audioId?: string },
) =>
  sel.mode === 'audio'
    ? sel.audioFormat === 'auto'
      ? // Automatic keeps the sound as it is: Opus stays .opus (plan 054 — said .m4a, saved .opus).
        /opus/i.test(card.audios.find((a) => a.id === sel.audioId)?.codecs ?? '')
        ? 'opus'
        : 'm4a'
      : sel.audioFormat
    : sel.container !== 'auto' && card.outputs
      ? sel.container
      : card.action === 'capture'
        ? 'webm'
        : (card.fileType ?? 'mp4');

/**
 * Whether the extension's own player can show this card (plan 125): a video we can address
 * directly — a file, an HLS or a DASH stream. A capture or a DRM video cannot.
 */
export const playable = (card: Card): boolean =>
  !card.blocked &&
  (card.content ?? 'video') === 'video' &&
  (card.action === 'download' || card.action === 'live');

export function defaults(card: Card, prefs?: PopupState['prefs']): Selection {
  const mode = prefs?.defaultMode ?? 'both';
  const s: Selection = {
    mode: card.modes.includes(mode) ? mode : 'both',
    subtitleIds: [],
    name: card.title,
    // A direct file is saved as it is unless this download asks for another type.
    container: card.plain ? 'auto' : (prefs?.container ?? 'auto'),
    audioFormat: prefs?.audioFormat ?? 'auto',
    folder: prefs?.folder ?? '',
    saveAs: prefs?.saveAs ?? false,
    subtitleFormat: prefs?.subtitleFormat ?? 'auto',
  };
  if (card.best.videoId) s.videoId = card.best.videoId;
  if (card.best.audioId) s.audioId = card.best.audioId;
  return s;
}

/** Speed presets in KB/s; 0 = no limit. */
const SPEEDS = [0, 250, 500, 1000, 2000, 5000];
export const speedLabel = (kb: number) =>
  kb <= 0 ? 'No limit' : kb >= 1000 ? `${kb / 1000} MB/s` : `${kb} KB/s`;

const CONTAINERS: { value: VideoContainer; label: string }[] = [
  { value: 'auto', label: 'Automatic' },
  { value: 'mp4', label: 'MP4' },
  { value: 'mkv', label: 'MKV' },
  { value: 'webm', label: 'WebM' },
];
const AUDIO_FORMATS: { value: AudioFormat; label: string }[] = [
  { value: 'auto', label: 'Automatic' },
  { value: 'm4a', label: 'M4A' },
  { value: 'opus', label: 'Opus' },
  { value: 'mp3', label: 'MP3' },
];

function JobStrip({ job, control }: { job: Job; control: PopupActions['control'] }) {
  const p = progressOf(job);
  const recording = job.method === 'record' && job.state === 'running';
  const tone =
    job.state === 'done' ? 'success' : job.state === 'failed' ? 'destructive' : 'primary';
  return (
    <div
      className="mt-2 rounded-md border border-border bg-surface-2 px-2.5 py-2"
      data-testid="job-strip"
    >
      <Progress
        {...(p.ratio !== undefined || job.state !== 'running' ? { ratio: p.ratio ?? 0 } : {})}
        tone={tone}
      />
      <div className="mt-1 flex items-center gap-1.5">
        <span
          className={`min-w-0 flex-1 line-clamp-2 text-[12px] leading-snug ${job.state === 'failed' ? 'text-destructive-soft-foreground' : 'text-muted-foreground'}`}
          title={job.note ?? p.text}
        >
          {p.text}
        </span>
        {job.state === 'running' && !recording && (
          <Button size="sm" variant="ghost" icon="pause" onClick={() => control(job, 'pause')}>
            Pause
          </Button>
        )}
        {recording && (
          <Button size="sm" variant="secondary" icon="stop" onClick={() => control(job, 'stop')}>
            Stop & save
          </Button>
        )}
        {job.state === 'paused' && (
          <Button size="sm" variant="ghost" icon="play" onClick={() => control(job, 'resume')}>
            Resume
          </Button>
        )}
        {(job.state === 'running' || job.state === 'paused' || job.state === 'queued') && (
          <Button size="sm" variant="ghost" icon="x" onClick={() => control(job, 'cancel')}>
            Cancel
          </Button>
        )}
        {(job.state === 'failed' || job.state === 'canceled') && job.method !== 'record' && (
          <Button size="sm" variant="ghost" icon="retry" onClick={() => control(job, 'retry')}>
            Retry
          </Button>
        )}
        {job.state === 'done' && job.downloadId !== undefined && (
          <>
            <Button
              size="sm"
              variant="secondary"
              icon="play"
              onClick={() => control(job, 'open')}
              data-testid="open-file"
            >
              Open file
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon="folder"
              onClick={() => control(job, 'show')}
              data-testid="show-file"
            >
              Show in folder
            </Button>
          </>
        )}
      </div>
      {job.note && job.state !== 'failed' && (
        <p className="m-0 mt-1 text-[10.5px] leading-snug text-muted-foreground">{job.note}</p>
      )}
    </div>
  );
}

/**
 * A download whose page is not the one in front (plan 126): its own row, so closing the tab
 * never makes a running download look like it never existed. No choices — it is already going.
 */
function JobRow({ job, control }: { job: Job; control: PopupActions['control'] }) {
  let host = '';
  try {
    host = new URL(job.page?.url ?? job.url).hostname.replace(/^www\./, '');
  } catch {}
  return (
    <article
      className="vg-card rounded-lg border border-border p-3"
      data-testid="elsewhere-job"
      data-job-id={job.id}
    >
      <div className="flex items-start gap-2">
        <div
          className={`grid h-[34px] w-[34px] shrink-0 place-items-center rounded-md ${HUE.record}`}
        >
          <Icon name={job.method === 'record' ? 'record' : 'download'} size={17} />
        </div>
        <div className="min-w-0 flex-1">
          <h2
            className="m-0 line-clamp-2 text-[13px] font-semibold leading-[1.3] text-card-foreground"
            title={job.title ?? job.filename}
          >
            {job.title ?? job.filename}
          </h2>
          {host && <span className="truncate text-[11.5px] text-muted-foreground">{host}</span>}
        </div>
      </div>
      <JobStrip job={job} control={control} />
    </article>
  );
}

function MediaCard({
  card,
  actions,
  open,
  onToggle,
  included,
  onInclude,
  prefs,
  remembered,
  onSel,
  hiddenBy,
}: {
  /** Shown although the filters hide it (Show hidden, plan 057): why. */
  hiddenBy?: HideReason;
  card: Card;
  actions: PopupActions;
  open: boolean;
  onToggle: () => void;
  included: boolean;
  onInclude: () => void;
  prefs?: PopupState['prefs'];
  /** The choices made before the popup was last closed. */
  remembered?: Selection;
  onSel?: (sel: Selection) => void;
}) {
  const [sel, setSelState] = useState<Selection>(() => {
    const d = defaults(card, prefs);
    if (!remembered) return d;
    // Only what still exists on the card: a quality or track that is gone falls back.
    const m: Selection = { ...d, ...remembered };
    if (!card.modes.includes(m.mode)) m.mode = d.mode;
    if (m.videoId && !card.videos.some((v) => v.id === m.videoId)) {
      if (d.videoId) m.videoId = d.videoId;
      else delete m.videoId;
    }
    if (m.audioId && !card.audios.some((a) => a.id === m.audioId)) {
      if (d.audioId) m.audioId = d.audioId;
      else delete m.audioId;
    }
    m.subtitleIds = m.subtitleIds.filter((id) => card.subtitles.some((x) => x.id === id));
    return m;
  });
  const setSel = (next: Selection) => {
    setSelState(next);
    onSel?.(next);
  };
  // Opening the choices brings the card's own top into view: its title says which video
  // these choices belong to (owner, msg 018: "unclear which page it is").
  const article = useRef<HTMLElement>(null);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open && !wasOpen.current) {
      const t = setTimeout(
        () => article.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }),
        230,
      );
      wasOpen.current = open;
      return () => clearTimeout(t);
    }
    wasOpen.current = open;
    return undefined;
  }, [open]);
  const [showAll, setShowAll] = useState(false);
  const [allAudio, setAllAudio] = useState(false);
  const verb = VERB[card.action];
  const busy = card.job && ['running', 'queued', 'paused'].includes(card.job.state);
  const chosen = card.videos.find((v) => v.id === sel.videoId);
  const summary = sel.mode === 'audio' ? 'Audio' : (chosen?.label ?? card.best.label);
  const size = sel.mode === 'audio' ? undefined : (chosen?.size ?? card.best.size);
  const videos = showAll ? card.videos : card.videos.slice(0, 6);
  // A long list of dubs: the first five, and always the one that is chosen.
  const audios = allAudio
    ? card.audios
    : card.audios.filter((a, i) => i < 5 || a.id === sel.audioId);
  const go = () => actions.start(card, sel);
  // Pressed from the open choices (often far down a long list): fold them and bring the card
  // back, so its progress strip — right under the action row — is in view (plan 054: on a
  // video with 92 sound tracks the strip sat below the list and nothing seemed to happen).
  const confirm = () => {
    go();
    if (open) onToggle();
    setTimeout(() => article.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 230);
  };
  // Something to choose between: more than one quality, sound track, subtitle or mode.
  const hasChoices =
    card.videos.length > 1 ||
    card.audios.length > 1 ||
    card.subtitles.length > 0 ||
    card.modes.length > 1;
  // "Ask me first" (the default, plan 039): Download opens the choices; with nothing to
  // choose it just downloads.
  const asks =
    prefs?.oneClick !== 'best' &&
    card.action === 'download' &&
    hasChoices &&
    // A direct file is saved as it is — unless the site offers it in several qualities
    // (plans 078/079; owner 2026-10-04: no silent pick between 1080p HEVC and 720p H.264).
    (!card.plain || card.videos.length > 1);
  const primary = () => (asks && !open ? onToggle() : go());
  // The quality row: one click saves that quality with the default sound.
  const pick = (videoId: string) =>
    actions.start(card, { ...defaults(card, prefs), mode: 'both', videoId });
  return (
    <article
      ref={article}
      className={`vg-card rounded-lg border p-3 transition-[border-color] duration-200 ${open ? 'border-primary' : 'border-border hover:border-border-strong'}`}
      data-testid="media-card"
      data-action={card.action}
    >
      <div className="flex items-start gap-2" data-part="head">
        <div className="mt-[19px]" data-part="batch">
          <Check
            checked={included}
            onChange={onInclude}
            label="Include in batch"
            disabled={card.action === 'none'}
          />
        </div>
        <Thumb
          card={card}
          {...(actions.play && playable(card) ? { onPlay: () => actions.play?.(card, sel) } : {})}
        />
        <div className="min-w-0 flex-1">
          <h2
            data-part="title"
            className="m-0 line-clamp-2 text-[13.5px] font-semibold leading-[1.3] text-card-foreground"
            title={card.title}
          >
            {card.title}
          </h2>
          <div className="mt-1 flex flex-wrap items-center gap-1" data-part="meta">
            {hiddenBy && (
              <span data-testid="hidden-by">
                <Chip tone="warning">{REASON_LABEL[hiddenBy]}</Chip>
              </span>
            )}
            {card.chips.map((c) => (
              <Chip key={c.label} tone={c.tone}>
                {c.label}
              </Chip>
            ))}
            <span className="truncate text-[11.5px] text-muted-foreground">{card.source}</span>
          </div>
          {card.summary && (
            <p
              className="m-0 mt-1 truncate font-mono text-[11.5px] text-foreground"
              title={card.summary}
              data-testid="summary"
            >
              {card.summary}
            </p>
          )}
        </div>
      </div>

      {card.blocked ? (
        <p className="m-0 mt-2 flex items-center gap-1.5 rounded-md border border-destructive/35 bg-destructive-soft px-2 py-1.5 text-[11.5px] text-destructive-soft-foreground">
          <Icon name="lock" size={13} /> {card.blocked}
        </p>
      ) : (
        <>
          {card.action === 'download' && card.quick.length > 1 && (
            <fieldset
              className="m-0 mt-2 flex min-w-0 items-center gap-1.5 border-0 p-0"
              data-testid="quality-row"
            >
              <legend className="sr-only">Download a quality</legend>
              <span
                aria-hidden="true"
                data-part="quality-label"
                className="w-[54px] shrink-0 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"
              >
                Quality
              </span>
              <div className="flex min-w-0 flex-1 flex-wrap gap-1" data-part="quality-list">
                {card.quick.slice(0, 8).map((v) => (
                  <PickButton
                    key={v.id}
                    label={v.label}
                    {...(v.size
                      ? { aside: `${v.estimated ? '~' : ''}${formatBytes(v.size)}` }
                      : {})}
                    title={`Download ${v.label}${v.detail ? ` — ${v.detail}` : ''}`}
                    aria-label={`Download ${v.label}${v.size ? `, about ${formatBytes(v.size)}` : ''}`}
                    disabled={!!busy}
                    onClick={() => pick(v.id)}
                    data-testid="quality"
                  />
                ))}
              </div>
            </fieldset>
          )}
          <div className="mt-2 flex items-center gap-1.5" data-part="actions">
            <Button
              variant="primary"
              icon={verb.icon}
              onClick={primary}
              disabled={!!busy}
              className="flex-1"
              data-testid="primary"
              {...(asks ? { 'aria-expanded': open } : {})}
            >
              {verb.label}
              {card.action === 'download' &&
                (asks ? (
                  <span className="text-[11.5px] font-normal">· choose first</span>
                ) : (
                  <span className="font-mono text-[11px]">
                    {summary}
                    {formatBytes(size) ? ` · ${formatBytes(size)}` : ''}
                  </span>
                ))}
            </Button>
            <Button
              variant="secondary"
              icon="chevron"
              aria-expanded={open}
              title={
                hasChoices ? 'Quality and codec, sound track, subtitles, file name' : 'File name'
              }
              onClick={onToggle}
              className={
                open
                  ? '[&_svg]:rotate-180 [&_svg]:transition-transform'
                  : '[&_svg]:transition-transform'
              }
              data-testid="expand"
            >
              {open ? 'Fewer options' : hasChoices ? 'All options' : 'Rename'}
            </Button>
          </div>
        </>
      )}

      {card.job && <JobStrip job={card.job} control={actions.control} />}

      <Disclosure open={open && !card.blocked}>
        <div className="mt-2 flex flex-col gap-2 border-t border-border pt-2">
          {card.modes.length > 1 && (
            <Segmented<Mode>
              value={sel.mode}
              onChange={(mode) => setSel({ ...sel, mode })}
              options={[
                { value: 'both', label: 'Video + sound' },
                { value: 'video', label: 'Video only' },
                { value: 'audio', label: 'Audio only' },
              ]}
            />
          )}
          {card.outputs && (
            <section data-testid="save-as">
              <h3 className="m-0 mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Save as
              </h3>
              {sel.mode === 'audio' ? (
                <Segmented<AudioFormat>
                  value={sel.audioFormat}
                  onChange={(audioFormat) => setSel({ ...sel, audioFormat })}
                  options={AUDIO_FORMATS}
                />
              ) : (
                <Segmented<VideoContainer>
                  value={sel.container}
                  onChange={(container) => setSel({ ...sel, container })}
                  options={
                    card.plain
                      ? CONTAINERS.map((c) =>
                          c.value === 'auto'
                            ? {
                                ...c,
                                label: `As it is${card.fileType ? ` (${card.fileType.toUpperCase()})` : ''}`,
                              }
                            : c,
                        )
                      : CONTAINERS
                  }
                />
              )}
            </section>
          )}
          {sel.mode !== 'audio' && card.videos.length > 0 && (
            <section>
              <h3 className="m-0 mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Quality · pick one
              </h3>
              <div className="flex flex-col gap-1" data-part="choices">
                {videos.map((v) => (
                  <Option
                    key={v.id}
                    kind="radio"
                    name={`${card.id}-video`}
                    checked={sel.videoId === v.id}
                    onChange={() => setSel({ ...sel, videoId: v.id })}
                    label={v.label}
                    {...(v.detail ? { detail: v.detail } : {})}
                    {...(v.size
                      ? { aside: `${v.estimated ? '~' : ''}${formatBytes(v.size)}` }
                      : {})}
                  />
                ))}
                {card.videos.length > 6 && (
                  <Button size="sm" variant="ghost" onClick={() => setShowAll(!showAll)}>
                    {showAll ? 'Fewer' : `All ${card.videos.length} qualities`}
                  </Button>
                )}
              </div>
            </section>
          )}
          {sel.mode !== 'video' && card.audios.length > 0 && (
            <section>
              <h3 className="m-0 mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Sound track · pick one
              </h3>
              <div className="flex flex-col gap-1" data-part="choices">
                {audios.map((a) => (
                  <Option
                    key={a.id}
                    kind="radio"
                    name={`${card.id}-audio`}
                    checked={sel.audioId === a.id}
                    onChange={() => setSel({ ...sel, audioId: a.id })}
                    label={a.label}
                    {...(a.detail ? { detail: a.detail } : {})}
                  />
                ))}
                {card.audios.length > 5 && (
                  <Button size="sm" variant="ghost" onClick={() => setAllAudio(!allAudio)}>
                    {allAudio ? 'Fewer' : `All ${card.audios.length} sound tracks`}
                  </Button>
                )}
              </div>
            </section>
          )}
          {card.subtitles.length > 0 && (
            <section>
              <h3 className="m-0 mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Subtitles · saved beside the video
              </h3>
              <div className="flex flex-col gap-1" data-part="choices">
                {card.subtitles.map((s) => {
                  const on = sel.subtitleIds.includes(s.id);
                  return (
                    <Option
                      key={s.id}
                      kind="checkbox"
                      checked={on}
                      onChange={() =>
                        setSel({
                          ...sel,
                          subtitleIds: on
                            ? sel.subtitleIds.filter((x) => x !== s.id)
                            : [...sel.subtitleIds, s.id],
                        })
                      }
                      label={s.label}
                      {...(s.detail ? { detail: s.detail } : {})}
                    />
                  );
                })}
              </div>
              <div className="mt-1.5 flex items-center gap-2" data-part="subtitle-files">
                <div className="min-w-0 flex-1">
                  <Segmented<'auto' | 'vtt' | 'srt'>
                    value={sel.subtitleFormat ?? 'auto'}
                    onChange={(v) => setSel({ ...sel, subtitleFormat: v })}
                    options={[
                      { value: 'auto', label: 'As sent' },
                      { value: 'srt', label: 'SRT' },
                      { value: 'vtt', label: 'VTT' },
                    ]}
                  />
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  icon="captions"
                  disabled={!sel.subtitleIds.length || card.action !== 'download'}
                  title={
                    sel.subtitleIds.length
                      ? 'Save the checked subtitles as files, without the video'
                      : 'Check one or more subtitles first'
                  }
                  onClick={() => {
                    actions.start(card, { ...sel, subtitlesOnly: true });
                    if (open) onToggle();
                  }}
                  data-testid="subtitles-only"
                >
                  Subtitles only
                </Button>
              </div>
            </section>
          )}
          {card.facts.length > 0 && (
            <section data-testid="facts">
              <h3 className="m-0 mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                About this {card.content === 'subtitle' ? 'file' : (card.content ?? 'video')}
              </h3>
              <Facts items={card.facts} />
            </section>
          )}
          <section data-testid="save-where">
            <Field
              title="Save in folder (inside Downloads)"
              value={sel.folder}
              onChange={(folder) => setSel({ ...sel, folder })}
              onEnter={confirm}
              placeholder="Downloads itself"
              trailing={
                <InfoButton text="Chrome only lets an extension save inside your Downloads folder: name a subfolder here (e.g. Videos/Anime), for this download only. To save anywhere else, tick “Ask me where” and Chrome’s Save As window opens." />
              }
            />
            <div className="mt-1">
              <Option
                kind="checkbox"
                checked={sel.saveAs}
                onChange={() => setSel({ ...sel, saveAs: !sel.saveAs })}
                label="Ask me where to save this one"
                detail="Opens Chrome’s Save As window — any folder"
              />
            </div>
          </section>
          <Field
            title="File name"
            value={sel.name}
            onChange={(name) => setSel({ ...sel, name })}
            onEnter={confirm}
            trailing={
              <span className="font-mono text-[11px] text-muted-foreground">
                .{extFor(card, sel)}
              </span>
            }
          />
          {/* Always on screen while the choices scroll: the one thing the choices are for. */}
          <div className="sticky bottom-0 z-[1] -mx-3 flex border-t border-border bg-card px-3 py-2">
            <Button
              variant="primary"
              icon={verb.icon}
              onClick={confirm}
              disabled={!!busy}
              className="flex-1"
              data-testid="confirm"
            >
              {verb.label}
              {card.action === 'download' && (
                <>
                  {' '}
                  {sel.mode === 'audio' ? 'audio' : summary}
                  {formatBytes(size) ? ` · ${formatBytes(size)}` : ''}
                </>
              )}
              <span className="font-mono text-[11px]">.{extFor(card, sel)}</span>
            </Button>
          </div>
        </div>
      </Disclosure>
    </article>
  );
}

/** Paste a link, or (while showing one) where these videos come from and the way back. */
const TYPE_LABEL: Record<ContentType, string> = {
  video: 'Video',
  audio: 'Audio',
  image: 'Image',
  subtitle: 'Subtitle',
};
const SIZES = [0, 100, 1024, 10240];
const sizeLabel = (kb: number) =>
  kb === 0 ? 'Any size' : kb < 1024 ? `≥ ${kb} KB` : `≥ ${kb / 1024} MB`;
export const REASON_LABEL: Record<HideReason, string> = {
  ad: 'From an ad server',
  host: 'From a hidden site',
  type: 'Kind hidden',
  extension: 'File type hidden',
  size: 'Small file',
  elsewhere: 'Elsewhere on the page',
  earlier: 'From the page before',
};

/**
 * The filter bar (plans 057, 058): one chip per kind on the page, the minimum size, and what
 * the filters hide — shown only when there is something to choose or something hidden.
 */
function FilterBar({ state, actions }: { state: PopupState; actions: PopupActions }) {
  const f = state.filter;
  if (!f || f.off || !actions.setFilter) return null;
  const kinds = (Object.keys(f.counts) as ContentType[]).filter(
    (k) => f.counts[k] > 0 || f.hideTypes.includes(k),
  );
  if (kinds.length < 2 && f.hidden === 0 && !f.differs && !f.showHidden) return null;
  const set = actions.setFilter;
  const sizes = SIZES.includes(f.minSizeKb) ? SIZES : [...SIZES, f.minSizeKb].sort((a, b) => a - b);
  return (
    <div
      className="flex flex-wrap items-center gap-1.5 border-b border-border px-3 py-1.5"
      data-testid="filter-bar"
    >
      {kinds.length > 1 &&
        kinds.map((k) => (
          <FilterChip
            key={k}
            label={TYPE_LABEL[k]}
            count={f.counts[k]}
            pressed={!f.hideTypes.includes(k)}
            testId={`filter-${k}`}
            onToggle={() =>
              set({
                hideTypes: f.hideTypes.includes(k)
                  ? f.hideTypes.filter((x) => x !== k)
                  : [...f.hideTypes, k],
              })
            }
          />
        ))}
      <ChipSelect<string>
        label="Minimum file size"
        testId="filter-size"
        value={String(f.minSizeKb)}
        options={sizes.map((kb) => ({ value: String(kb), label: sizeLabel(kb) }))}
        onChange={(v) => set({ minSizeKb: Number(v) })}
      />
      <span className="flex-1" />
      {(f.hidden > 0 || f.showHidden) && (
        <button
          type="button"
          className="text-[11.5px] font-semibold text-primary hover:underline"
          aria-pressed={f.showHidden}
          title={f.showHidden ? 'Hide them again' : 'Show what the filters hide'}
          data-testid="filter-hidden"
          onClick={() => set({ showHidden: !f.showHidden })}
        >
          {f.showHidden ? 'Hide again' : `${f.hidden} hidden`}
        </button>
      )}
      {f.differs && actions.saveFilter && (
        <button
          type="button"
          className="text-[11.5px] font-semibold text-muted-foreground hover:text-foreground hover:underline"
          data-testid="filter-save"
          title="Save these filters as the default for every page"
          onClick={actions.saveFilter}
        >
          Set default
        </button>
      )}
    </div>
  );
}

function LinkBar({ state, actions }: { state: PopupState; actions: PopupActions }) {
  const [url, setUrl] = useState('');
  if (state.link) {
    let host = state.link.url;
    try {
      host = new URL(state.link.url).hostname.replace(/^www\./, '');
    } catch {}
    return (
      <div
        className="flex items-center gap-2 border-b border-border bg-primary-soft px-3 py-1.5 text-[12px] text-primary-soft-foreground"
        data-testid="link-banner"
      >
        <Icon name="link" size={14} />
        <span className="min-w-0 flex-1 truncate" title={state.link.url}>
          From a link · <b>{host}</b> · opened in the background
        </span>
        <Button size="sm" variant="ghost" onClick={actions.closeLink}>
          Back
        </Button>
      </div>
    );
  }
  const go = () => {
    if (url.trim()) actions.openLink(url.trim());
  };
  return (
    <div className="border-b border-border px-3 py-2">
      <Field
        title="Download from a link"
        value={url}
        onChange={setUrl}
        onEnter={go}
        placeholder="Paste a video page link (YouTube, …)"
        trailing={
          <Button
            size="sm"
            variant="secondary"
            icon="link"
            onClick={go}
            disabled={!url.trim()}
            data-testid="open-link"
          >
            Find
          </Button>
        }
      />
    </div>
  );
}

export function PopupView({ state, actions }: { state: PopupState; actions: PopupActions }) {
  const [open, setOpenState] = useState<string[]>(state.memory?.open ?? state.expanded ?? []);
  // The remembered view, kept current without re-rendering anything.
  const memory = useRef<ViewMemory>(state.memory ?? { open, sels: {}, scroll: 0 });
  const remember = (patch: Partial<ViewMemory>) => {
    memory.current = { ...memory.current, ...patch };
    actions.remember?.(memory.current);
  };
  const setOpen = (next: string[]) => {
    setOpenState(next);
    remember({ open: next });
  };
  // The remembered view arrives a moment after the popup is drawn (one storage read): it is
  // taken in once, without remounting anything — a link being typed must not be wiped.
  const taken = useRef(!!state.memory);
  useEffect(() => {
    if (!state.memory || taken.current) return;
    taken.current = true;
    memory.current = state.memory;
    setOpenState(state.memory.open);
  }, [state.memory]);
  const list = useRef<HTMLElement>(null);
  const restored = useRef(false);
  const hasCards = state.cards.length > 0;
  useEffect(() => {
    // Once the cards are there, the list goes back to where it was scrolled.
    if (!hasCards || restored.current) return;
    restored.current = true;
    if (list.current && state.memory?.scroll) list.current.scrollTop = state.memory.scroll;
  }, [hasCards, state.memory?.scroll]);
  const [included, setIncluded] = useState<string[]>([]);
  const savable = useMemo(() => state.cards.filter((c) => c.action !== 'none'), [state.cards]);
  const toggle = (list: string[], id: string) =>
    list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  const picked = state.cards.filter((c) => included.includes(c.id));
  // Download all (plan 045): what downloads without anyone watching — not recordings, and
  // not what is already running or saved.
  const all = state.cards.filter(
    (c) =>
      c.action === 'download' &&
      !(c.job && ['running', 'queued', 'paused', 'done'].includes(c.job.state)),
  );
  const [limitsOpen, setLimitsOpen] = useState(false);
  const speed = state.prefs?.speedLimitKb ?? 0;
  const connections = state.prefs?.connections ?? 4;
  return (
    <div
      data-look={state.look ?? 'refined'}
      className="vg-ground vg-popup relative flex max-h-[600px] min-h-[220px] w-[420px] flex-col overflow-hidden text-foreground"
    >
      <header className="flex flex-wrap items-center gap-x-1 gap-y-1 border-b border-border bg-card px-3 py-2">
        <span className="vg-fill-primary grid h-7 w-7 place-items-center rounded-md text-[13px] font-black text-primary-foreground">
          V
        </span>
        <p className="m-0 min-w-0 flex-1 truncate text-[13.5px] font-semibold leading-tight">
          {state.appName}
        </p>
        {!state.link && (
          <Button
            size="sm"
            variant="ghost"
            className="px-1.5"
            icon="record"
            title="Record this tab (picture and sound)"
            onClick={actions.recordTab}
            data-testid="record-tab"
          >
            Record
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="px-1.5"
          icon="list"
          onClick={actions.openManager}
        >
          Downloads
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="px-1.5"
          icon="settings"
          onClick={actions.openSettings}
        >
          Settings
        </Button>
        <div className="flex basis-full items-center gap-2">
          <p
            className="m-0 min-w-0 flex-1 truncate text-[12px] text-muted-foreground"
            data-testid="where"
          >
            {savable.length
              ? `${countLabel(savable)} · ${state.host ?? 'this page'}`
              : (state.host ?? '')}
          </p>
          {/* Plan 094: with cards on show the empty state's "Scan again" is gone — it lives here,
              on the count's own line, so the name and «Dev» above keep their room. */}
          {!state.link && actions.rescan && (hasCards || !!state.filter?.hidden) && (
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-1.5 text-[12px]"
              icon="search"
              title="Read the page again for videos the watcher missed"
              onClick={actions.rescan}
              data-testid="rescan-header"
            >
              Scan again
            </Button>
          )}
        </div>
      </header>

      <LinkBar state={state} actions={actions} />

      <FilterBar state={state} actions={actions} />

      {all.length > 1 && (
        <div className="flex items-center gap-2 border-b border-border px-3 py-1.5">
          <span className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground">
            {all.length} can be downloaded · best quality each
          </span>
          <Button
            size="sm"
            variant="secondary"
            icon="download"
            onClick={() => actions.batch(all)}
            data-testid="download-all"
          >
            Download all {all.length}
          </Button>
        </div>
      )}

      <main
        ref={list}
        className="flex-1 overflow-y-auto px-3 pt-3"
        onScroll={(e) => remember({ scroll: e.currentTarget.scrollTop })}
      >
        {state.cards.length === 0 && state.filter?.hidden && actions.setFilter ? (
          <EmptyState icon="info" title={`${state.filter.hidden} hidden by your filters`}>
            {state.filter.hideTypes.length
              ? `${state.filter.hideTypes.map((t) => t[0]?.toUpperCase() + t.slice(1)).join(', ')} switched off above; small files and ad servers are hidden too.`
              : 'Small files and ad servers are hidden.'}{' '}
            Show them to see everything found here.
            <div className="mt-3">
              <Button
                variant="secondary"
                onClick={() => actions.setFilter?.({ showHidden: true })}
                data-testid="show-hidden"
              >
                Show hidden
              </Button>
            </div>
          </EmptyState>
        ) : state.cards.length === 0 ? (
          state.link ? (
            Date.now() - state.link.since < 30_000 ? (
              <EmptyState icon="link" title="Opening the link…">
                Looking for videos on the page in a background tab.
              </EmptyState>
            ) : (
              <EmptyState icon="info" title="Nothing found at this link">
                The page loaded but showed no video. Open it yourself and press play.
              </EmptyState>
            )
          ) : (
            <EmptyState icon="play" title="Nothing found on this page yet">
              Press play on the video: streams appear as soon as the player loads them. Or paste a
              link above.
              <div className="mt-3 flex flex-wrap justify-center gap-2">
                {actions.rescan && (
                  <Button
                    variant="secondary"
                    icon="search"
                    onClick={actions.rescan}
                    data-testid="rescan"
                  >
                    Scan again
                  </Button>
                )}
                <Button variant="secondary" icon="record" onClick={actions.recordTab}>
                  Record this tab instead
                </Button>
              </div>
            </EmptyState>
          )
        ) : (
          <div className="flex flex-col gap-2 pb-3">
            {state.cards.map((c) => (
              <MediaCard
                key={c.id}
                card={c}
                actions={actions}
                open={open.includes(c.id)}
                onToggle={() => {
                  setLimitsOpen(false);
                  setOpen(toggle(open, c.id));
                }}
                included={included.includes(c.id)}
                onInclude={() => setIncluded(toggle(included, c.id))}
                {...(state.prefs ? { prefs: state.prefs } : {})}
                {...((memory.current.sels[c.id] ?? state.memory?.sels[c.id])
                  ? {
                      remembered: (memory.current.sels[c.id] ??
                        state.memory?.sels[c.id]) as Selection,
                    }
                  : {})}
                onSel={(sel) => remember({ sels: { ...memory.current.sels, [c.id]: sel } })}
                {...(state.filter?.reasons[c.id] ? { hiddenBy: state.filter.reasons[c.id] } : {})}
              />
            ))}
          </div>
        )}

        {/* Plan 126: a job whose tab is gone keeps its row here, whatever this page found. */}
        {!!state.others?.length && (
          <section
            className="mt-3 border-t border-border pt-3 pb-3"
            data-testid="elsewhere"
            aria-label="Downloads from other tabs"
          >
            <p className="m-0 mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Downloads from other tabs
            </p>
            <div className="flex flex-col gap-2">
              {state.others.map((j) => (
                <JobRow key={j.id} job={j} control={actions.control} />
              ))}
            </div>
          </section>
        )}
      </main>

      {state.prefs && (
        <footer className="border-t border-border bg-card px-3 py-2" data-testid="limits">
          <button
            type="button"
            aria-expanded={limitsOpen}
            onClick={() => setLimitsOpen(!limitsOpen)}
            className="flex w-full items-center gap-1.5 rounded-md border border-border-strong bg-card px-2 py-1 text-left text-[12px] text-foreground hover:bg-surface-2"
            data-testid="limits-toggle"
          >
            <Icon name="wave" size={14} />
            <span className="flex-1">
              Speed: <b>{speedLabel(speed)}</b> · <b>{connections}</b> connections
            </span>
            <Icon
              name="chevron"
              size={13}
              className={`transition-transform ${limitsOpen ? 'rotate-180' : ''}`}
            />
          </button>
          <Disclosure open={limitsOpen}>
            <div className="flex flex-col gap-1.5 pt-1.5">
              <fieldset className="m-0 border-0 p-0">
                <legend className="mb-1 p-0 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Speed limit
                </legend>
                <Segmented<string>
                  value={String(SPEEDS.includes(speed) ? speed : 0)}
                  onChange={(v) => actions.setLimits({ speedLimitKb: Number(v) })}
                  options={SPEEDS.map((kb) => ({ value: String(kb), label: speedLabel(kb) }))}
                />
              </fieldset>
              <fieldset className="m-0 border-0 p-0">
                <legend className="mb-1 p-0 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Connections per file
                </legend>
                <Segmented<string>
                  value={String(connections)}
                  onChange={(v) => actions.setLimits({ connections: Number(v) })}
                  options={[...new Set([1, 2, 4, 8, 16, connections])]
                    .sort((a, b) => a - b)
                    .map((n) => ({ value: String(n), label: String(n) }))}
                />
              </fieldset>
            </div>
          </Disclosure>
        </footer>
      )}

      {picked.length > 0 && (
        <footer className="flex items-center gap-2 border-t border-border bg-card px-3 py-2">
          <span className="flex-1 text-[12px] text-muted-foreground">
            {picked.length} selected · best quality
          </span>
          <Button size="sm" variant="ghost" onClick={() => setIncluded([])}>
            Clear
          </Button>
          <Button size="sm" variant="primary" icon="download" onClick={() => actions.batch(picked)}>
            Save {picked.length}
          </Button>
        </footer>
      )}
    </div>
  );
}
