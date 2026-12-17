// One inline icon set (1.6px strokes, 16px grid) for every extension page.
import type { SVGProps } from 'react';

const paths = {
  download: 'M8 2.5v8m0 0L4.8 7.3M8 10.5l3.2-3.2M3 13.5h10',
  chevron: 'M3.5 6 8 10.5 12.5 6',
  play: 'M5.5 3.8v8.4L12 8 5.5 3.8Z',
  pause: 'M5.5 3.5v9M10.5 3.5v9',
  stop: 'M4.5 4.5h7v7h-7z',
  x: 'M4.5 4.5l7 7m0-7-7 7',
  check: 'M3.5 8.5 6.5 11.5 12.5 4.5',
  search: 'M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9ZM10.3 10.3l3.2 3.2',
  filter: 'M2.5 3.5h11L9.2 8.6v3.9l-2.4 1V8.6z',
  image: 'M2.5 3.5h11v9h-11zM2.5 10.5l3-3 3 3 2-2 3 3M10.3 6.3h.01',
  film: 'M3 3.5h10v9H3zM5.5 3.5v9M10.5 3.5v9M3 6h2.5M3 10h2.5M10.5 6H13M10.5 10H13',
  music:
    'M6 11.5V4l6-1.5v7.5M6 11.5a1.8 1.8 0 1 1-3.6 0 1.8 1.8 0 0 1 3.6 0Zm6-1.5a1.8 1.8 0 1 1-3.6 0 1.8 1.8 0 0 1 3.6 0Z',
  captions: 'M2.5 4h11v8h-11zM6.8 7.2a1.4 1.4 0 1 0 0 1.6M10.8 7.2a1.4 1.4 0 1 0 0 1.6',
  record: 'M8 12.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Z',
  link: 'M7 9a2.5 2.5 0 0 0 3.5 0l2-2a2.5 2.5 0 0 0-3.5-3.5l-.6.6M9 7a2.5 2.5 0 0 0-3.5 0l-2 2A2.5 2.5 0 0 0 7 12.5l.6-.6',
  settings:
    'M8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm5.2-2a5 5 0 0 0-.1-1l1.3-1-1.2-2.1-1.6.6a5.2 5.2 0 0 0-1.7-1L9.6 2H7.2l-.3 1.6a5.2 5.2 0 0 0-1.7 1l-1.6-.6-1.2 2.1 1.3 1a5 5 0 0 0 0 2l-1.3 1 1.2 2.1 1.6-.6c.5.4 1.1.8 1.7 1l.3 1.6h2.4l.3-1.6c.6-.2 1.2-.6 1.7-1l1.6.6 1.2-2.1-1.3-1c.1-.3.1-.7.1-1Z',
  list: 'M5.5 4.5h8M5.5 8h8M5.5 11.5h8M2.5 4.5h.01M2.5 8h.01M2.5 11.5h.01',
  lock: 'M4 7.5h8v6H4zM5.5 7.5V5.5a2.5 2.5 0 0 1 5 0v2',
  info: 'M8 13.5a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11ZM8 7.5V11M8 5h.01',
  external: 'M9.5 2.5h4v4M13.5 2.5 8 8M6.5 3.5h-3v9h9v-3',
  pencil: 'M10.5 3 13 5.5 6 12.5H3.5V10L10.5 3Z',
  retry: 'M3 8a5 5 0 0 1 8.6-3.5L13 6M13 3v3h-3M13 8a5 5 0 0 1-8.6 3.5L3 10M3 13v-3h3',
  folder: 'M2.5 4.5h4l1.5 1.5h5.5v6.5h-11z',
  wave: 'M2 8h1.5M5 5v6M8 3v10M11 5.5v5M14 8h-1',
  sparkle:
    'M8 2.5v3M8 10.5v3M2.5 8h3M10.5 8h3M4.2 4.2l1.6 1.6M10.2 10.2l1.6 1.6M11.8 4.2l-1.6 1.6M5.8 10.2l-1.6 1.6',
} as const;

export type IconName = keyof typeof paths;

export function Icon({
  name,
  size = 16,
  ...rest
}: { name: IconName; size?: number } & Omit<SVGProps<SVGSVGElement>, 'name'>) {
  const filled = name === 'play' || name === 'record' || name === 'stop';
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      <path d={paths[name]} />
    </svg>
  );
}
