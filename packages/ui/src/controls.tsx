// Shared controls (global 1-4-1): every page uses these, never its own copies. Variants go
// through props (design 3-2). Nothing borderless, nothing faded but disabled (design 4-6).
import {
  type ButtonHTMLAttributes,
  type CSSProperties,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Icon, type IconName } from './icons.tsx';

const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(' ');

export type Tone = 'primary' | 'success' | 'warning' | 'info' | 'destructive' | 'muted';

const TONE_SOFT: Record<Tone, string> = {
  primary: 'bg-primary-soft text-primary-soft-foreground border-primary/35',
  success: 'bg-success-soft text-success-soft-foreground border-success/35',
  warning: 'bg-warning-soft text-warning-soft-foreground border-warning/35',
  info: 'bg-info-soft text-info-soft-foreground border-info/35',
  destructive: 'bg-destructive-soft text-destructive-soft-foreground border-destructive/35',
  muted: 'bg-surface-3 text-muted-foreground border-border-strong',
};

export function Chip({ tone = 'muted', children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span
      className={cx(
        'inline-flex h-[18px] items-center rounded-sm border px-1.5 text-[10.5px] font-semibold uppercase tracking-wide',
        TONE_SOFT[tone],
      )}
    >
      {children}
    </span>
  );
}

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

const VARIANT: Record<ButtonVariant, string> = {
  primary:
    'vg-fill-primary text-primary-foreground border-primary hover:brightness-110 active:brightness-95',
  secondary: 'bg-card text-foreground border-border-strong hover:bg-surface-2',
  ghost: 'bg-transparent text-foreground border-border-strong hover:bg-surface-2',
  danger:
    'bg-destructive-soft text-destructive-soft-foreground border-destructive/40 hover:brightness-110',
};

export function Button({
  variant = 'secondary',
  size = 'md',
  icon,
  children,
  className,
  ...rest
}: {
  variant?: ButtonVariant;
  size?: 'sm' | 'md';
  icon?: IconName;
  children?: ReactNode;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={cx(
        'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border font-medium transition-[filter,background-color,transform] duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'h-7 px-2 text-[12.5px]' : 'h-9 px-3 text-[13px]',
        !children && (size === 'sm' ? 'w-7 px-0' : 'w-9 px-0'),
        VARIANT[variant],
        className,
      )}
      {...rest}
    >
      {icon && <Icon name={icon} size={size === 'sm' ? 15 : 17} />}
      {children}
    </button>
  );
}

/** A dense label → value list ("About this video"): two columns, values wrap. */
export function Facts({ items }: { items: { label: string; value: string }[] }) {
  return (
    <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md border border-border bg-card px-2.5 py-2 text-[12px]">
      {items.map((f) => (
        <div key={f.label} className="contents">
          <dt className="font-semibold text-muted-foreground">{f.label}</dt>
          <dd className="m-0 min-w-0 break-words text-foreground">{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * A two-line pick: what it is on top, a fact about it (size) underneath. One click acts on it
 * — the quality row of a card (plan 039).
 */
export function PickButton({
  label,
  aside,
  className,
  ...rest
}: { label: ReactNode; aside?: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={cx(
        'inline-flex h-9 min-w-[58px] shrink-0 flex-col items-center justify-center rounded-md border border-primary/40 bg-primary-soft px-2 leading-none text-primary-soft-foreground transition-[filter,background-color,border-color,transform] duration-150 hover:border-primary hover:brightness-110 active:scale-[0.96] disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...rest}
    >
      <span className="text-[12.5px] font-semibold">{label}</span>
      {aside && <span className="mt-[3px] font-mono text-[10.5px]">{aside}</span>}
    </button>
  );
}

/**
 * An on/off chip with a count: a filter that shows or hides one kind (popup filters, plan 058).
 * Pressed = shown. `aria-pressed` carries the state.
 */
export function FilterChip({
  pressed,
  onToggle,
  label,
  count,
  testId,
}: {
  pressed: boolean;
  onToggle: () => void;
  label: string;
  count?: number;
  testId?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onToggle}
      data-testid={testId}
      className={cx(
        'inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-[11.5px] font-semibold transition-[background-color,border-color,transform] duration-150 active:scale-[0.96]',
        pressed
          ? 'border-primary/50 bg-primary-soft text-primary-soft-foreground'
          : 'border-border-strong bg-card text-muted-foreground line-through decoration-1 hover:bg-surface-2',
      )}
    >
      {label}
      {count !== undefined && <span className="font-mono text-[10.5px] opacity-80">{count}</span>}
    </button>
  );
}

/** A compact native select shaped like a chip (one choice among a few, e.g. minimum size). */
export function ChipSelect<T extends string>({
  value,
  options,
  onChange,
  label,
  testId,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
  testId?: string;
}) {
  return (
    <label className="relative inline-flex h-6 shrink-0 items-center rounded-full border border-border-strong bg-card pr-5 pl-2 text-[11.5px] font-semibold text-foreground focus-within:border-primary hover:bg-surface-2">
      <select
        aria-label={label}
        data-testid={testId}
        value={value}
        onChange={(e) => onChange(e.currentTarget.value as T)}
        className="cursor-pointer appearance-none bg-transparent outline-none"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <Icon name="chevron" size={11} className="pointer-events-none absolute right-1.5" />
    </label>
  );
}

/**
 * Expands and collapses with an animated height (design 6-5): both ways, content below moves
 * continuously, and the opened content scrolls into view (at least its first rows).
 */
export function Disclosure({ open, children }: { open: boolean; children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null);
  const outer = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | 'auto'>(open ? 'auto' : 0);
  const first = useRef(true);
  useLayoutEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const h = inner.current?.scrollHeight ?? 0;
    if (open) {
      setHeight(h);
      const t = setTimeout(() => {
        setHeight('auto');
        outer.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }, 200);
      return () => clearTimeout(t);
    }
    setHeight(h);
    const r = requestAnimationFrame(() => setHeight(0));
    return () => cancelAnimationFrame(r);
  }, [open]);
  return (
    <div
      ref={outer}
      aria-hidden={!open}
      style={{
        height,
        opacity: open ? 1 : 0,
        overflow: height === 'auto' ? 'visible' : 'hidden',
        // Closed content can't be seen, focused or read by assistive tech once collapsed.
        visibility: open ? 'visible' : 'hidden',
        transition: open
          ? 'height 200ms cubic-bezier(0.2,0.8,0.2,1), opacity 200ms ease-out'
          : 'height 200ms cubic-bezier(0.2,0.8,0.2,1), opacity 200ms ease-out, visibility 0s linear 200ms',
      }}
    >
      <div ref={inner}>{children}</div>
    </div>
  );
}

export function Progress({
  ratio,
  tone = 'primary',
}: {
  ratio?: number;
  tone?: 'primary' | 'success' | 'destructive';
}) {
  const bar =
    tone === 'success' ? 'bg-success' : tone === 'destructive' ? 'bg-destructive' : 'bg-primary';
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full border border-border bg-surface-3">
      {ratio === undefined ? (
        <div
          className={cx('h-full w-1/3 animate-[vg-indeterminate_1.2s_ease-in-out_infinite]', bar)}
        />
      ) : (
        <div
          className={cx('h-full transition-[width] duration-300 ease-out', bar)}
          style={{ width: `${Math.max(2, Math.round(ratio * 100))}%` }}
        />
      )}
    </div>
  );
}

/**
 * A dense selectable row: radio (one of) or checkbox (any of), a native input underneath.
 * The label is `relative` so the hidden input stays inside it (plan 051: left in the page's
 * flow, hidden inputs made a popup's document taller than the popup, and clicking one
 * scrolled the popup into blank space). Same on every control here with a hidden input.
 */
export function Option({
  kind,
  checked,
  onChange,
  label,
  detail,
  aside,
  disabled,
  name,
}: {
  kind: 'radio' | 'checkbox';
  checked: boolean;
  onChange: () => void;
  label: ReactNode;
  detail?: ReactNode;
  aside?: ReactNode;
  disabled?: boolean;
  /** Radio group name. */
  name?: string;
}) {
  return (
    <label
      className={cx(
        'relative flex w-full cursor-pointer items-center gap-2 rounded-md border px-2 py-1.5 text-left transition-colors duration-150 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring',
        checked
          ? 'border-primary bg-primary-soft'
          : 'border-border bg-card hover:border-border-strong',
        disabled && 'cursor-not-allowed opacity-50',
      )}
    >
      <input
        type={kind}
        className="sr-only"
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        {...(name ? { name } : {})}
      />
      <span
        aria-hidden="true"
        className={cx(
          'grid h-3.5 w-3.5 shrink-0 place-items-center border',
          kind === 'radio' ? 'rounded-full' : 'rounded-[4px]',
          checked
            ? 'border-primary vg-fill-primary text-primary-foreground'
            : 'border-border-strong bg-input',
        )}
      >
        {checked &&
          (kind === 'radio' ? (
            <span className="h-1.5 w-1.5 rounded-full bg-primary-foreground" />
          ) : (
            <Icon name="check" size={10} />
          ))}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12.5px] font-medium text-foreground">{label}</span>
        {detail && (
          <span className="block truncate text-[11px] text-muted-foreground">{detail}</span>
        )}
      </span>
      {aside && (
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{aside}</span>
      )}
    </label>
  );
}

/** One-of choice as a row of segments (native radios underneath). */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string; icon?: IconName }[];
  onChange: (v: T) => void;
}) {
  const name = useId();
  return (
    <fieldset className="m-0 grid auto-cols-fr grid-flow-col gap-1 rounded-md border-0 bg-surface-3 p-1">
      {options.map((o) => (
        <label
          key={o.value}
          className={cx(
            'relative flex h-7 min-w-0 cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-[5px] border px-1.5 text-[12px] font-semibold transition-[background-color,color,box-shadow] duration-150 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring',
            // The chosen one is a lifted pill in plain ink — never a filled colour (plan 049).
            o.value === value
              ? 'border-border-strong bg-pill text-foreground shadow-[0_1px_3px_hsl(var(--foreground)/0.16)]'
              : 'border-transparent bg-transparent text-muted-foreground hover:text-foreground',
          )}
        >
          <input
            type="radio"
            className="sr-only"
            name={name}
            checked={o.value === value}
            onChange={() => onChange(o.value)}
          />
          {o.icon && <Icon name={o.icon} size={13} />}
          {o.label}
        </label>
      ))}
    </fieldset>
  );
}

/** A small square checkbox (native input underneath), e.g. "include in batch". */
export function Check({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: () => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <label
      className={cx(
        'relative grid h-4 w-4 shrink-0 cursor-pointer place-items-center',
        disabled && 'cursor-not-allowed opacity-40',
      )}
    >
      <input
        type="checkbox"
        className="peer sr-only"
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
      <span
        aria-hidden="true"
        className={cx(
          'grid h-4 w-4 place-items-center rounded-[4px] border peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-ring',
          checked
            ? 'border-primary vg-fill-primary text-primary-foreground'
            : 'border-border-strong bg-input',
        )}
      >
        {checked && <Icon name="check" size={11} />}
      </span>
    </label>
  );
}

/** A text field with its title inside its own box (design 6-6); the focused one turns violet. */
export function Field({
  title,
  value,
  onChange,
  placeholder,
  trailing,
  mono,
  onEnter,
}: {
  title: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  trailing?: ReactNode;
  mono?: boolean;
  onEnter?: () => void;
}) {
  const id = useId();
  return (
    <label
      htmlFor={id}
      className="flex items-stretch rounded-md border border-transparent border-b-2 border-b-edge bg-input transition-[border-color,box-shadow] focus-within:border-primary focus-within:border-b-primary focus-within:shadow-[0_0_0_1px_hsl(var(--primary))]"
    >
      <span className="min-w-0 flex-1 px-2 pt-1 pb-1">
        <span className="block text-[12px] font-semibold leading-[1.4] text-muted-foreground">
          {title}
        </span>
        <input
          id={id}
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && onEnter?.()}
          className={cx(
            'w-full bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground focus-visible:outline-none',
            mono && 'font-mono',
          )}
        />
      </span>
      {trailing && <span className="flex items-center gap-1 px-1.5">{trailing}</span>}
    </label>
  );
}

/**
 * A list of short strings, one per line, in the same filled box as Field (design 6-6): hosts,
 * extensions. The value is the list; blank lines are dropped on the way out.
 */
export function ListField({
  title,
  value,
  onChange,
  placeholder,
  rows = 4,
}: {
  title: string;
  value: string[];
  onChange: (v: string[]) => void;
  placeholder?: string;
  rows?: number;
}) {
  const id = useId();
  // The text as typed (a trailing newline while typing must not vanish); the list goes out.
  const [text, setText] = useState(value.join('\n'));
  const joined = value.join('\n');
  useEffect(() => {
    setText((t) =>
      t
        .split('\n')
        .map((x) => x.trim())
        .filter(Boolean)
        .join('\n') === joined
        ? t
        : joined,
    );
  }, [joined]);
  return (
    <label
      htmlFor={id}
      className="flex items-stretch rounded-md border border-transparent border-b-2 border-b-edge bg-input transition-[border-color,box-shadow] focus-within:border-primary focus-within:border-b-primary focus-within:shadow-[0_0_0_1px_hsl(var(--primary))]"
    >
      <span className="min-w-0 flex-1 px-2 pt-1 pb-1">
        <span className="block text-[12px] font-semibold leading-[1.4] text-muted-foreground">
          {title} <span className="font-normal">· {value.length}</span>
        </span>
        <textarea
          id={id}
          rows={rows}
          value={text}
          placeholder={placeholder}
          spellCheck={false}
          onChange={(e) => {
            const t = e.currentTarget.value;
            setText(t);
            onChange(
              t
                .split('\n')
                .map((x) => x.trim())
                .filter(Boolean),
            );
          }}
          className="block w-full resize-y bg-transparent font-mono text-[12.5px] leading-[1.5] text-foreground outline-none placeholder:text-muted-foreground"
        />
      </span>
    </label>
  );
}

export function EmptyState({
  icon,
  title,
  children,
}: {
  icon: IconName;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border-strong bg-card px-4 py-7 text-center">
      <span className="grid h-10 w-10 place-items-center rounded-full border border-primary/40 bg-primary-soft text-primary-soft-foreground">
        <Icon name={icon} size={18} />
      </span>
      <p className="m-0 text-[13px] font-semibold text-foreground">{title}</p>
      {children && (
        <div className="text-[12px] leading-relaxed text-muted-foreground">{children}</div>
      )}
    </div>
  );
}

/** Re-renders every `ms` while mounted (live elapsed times, polling hooks). */
export function useTick(ms: number): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setN((x) => x + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
  return n;
}

/**
 * Top tabs (design 6-8): every tab tinted faintly in its hue, the active one filled with it and
 * glowing. One definition for every page.
 */
export function GlowTabs<T extends string>({
  value,
  items,
  onChange,
}: {
  value: T;
  items: { id: T; label: string; icon?: IconName; hue?: string }[];
  onChange: (id: T) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5" role="tablist">
      {items.map((it) => {
        const on = value === it.id;
        const hue = it.hue ?? '--primary';
        return (
          <button
            key={it.id}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange(it.id)}
            className="vg-tab flex h-8 items-center gap-1.5 rounded-md border px-3 text-[12.5px] font-semibold transition-[background-color,box-shadow,color] duration-200"
            style={{ '--h': `var(${hue})` } as CSSProperties}
          >
            {it.icon && <Icon name={it.icon} size={14} />}
            {it.label}
          </button>
        );
      })}
    </div>
  );
}

/** An on/off switch with a native checkbox underneath. */
export function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <label className="relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center">
      <input
        type="checkbox"
        className="peer sr-only"
        aria-label={label}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span
        aria-hidden="true"
        className={cx(
          'absolute inset-0 rounded-full border transition-colors duration-200 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-ring',
          checked ? 'border-primary bg-primary' : 'border-border-strong bg-surface-3',
        )}
      />
      <span
        aria-hidden="true"
        className={cx(
          'absolute top-[3px] h-3.5 w-3.5 rounded-full shadow transition-transform duration-200',
          checked
            ? 'translate-x-[18px] bg-primary-foreground'
            : 'translate-x-[3px] bg-foreground/80',
        )}
      />
    </label>
  );
}

/** ⓘ: the help text, one tap away (design 6-7); closes on the next tap elsewhere or a scroll. */
export function InfoButton({ text, label = 'More about this' }: { text: string; label?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e.type === 'pointerdown' && ref.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', close, true);
    window.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('pointerdown', close, true);
      window.removeEventListener('scroll', close, true);
    };
  }, [open]);
  return (
    <span ref={ref} className="relative inline-flex">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cx(
          'grid h-5 w-5 place-items-center rounded-full border text-muted-foreground transition-colors',
          open
            ? 'border-info bg-info-soft text-info-soft-foreground'
            : 'border-border-strong hover:text-foreground',
        )}
      >
        <Icon name="info" size={12} />
      </button>
      {open && (
        <span
          role="tooltip"
          className="absolute top-6 left-0 z-20 w-72 rounded-md border border-info/40 bg-card px-2.5 py-2 text-[12px] leading-relaxed text-card-foreground shadow-xl"
        >
          {text}
        </span>
      )}
    </span>
  );
}
