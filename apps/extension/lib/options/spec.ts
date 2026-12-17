// Every setting on the options page as data (plan 014, global 1-3-3): tab → group → row, each
// group with its Advanced fold. One list, rendered by one view; search reads it too.
import type { IconName } from '@downloader-extension/ui';

export type Control =
  | { type: 'choice'; options: { value: string; label: string }[]; numeric?: boolean }
  /** A set: several at once (global 1-3-2), stored as the list of checked values. */
  | { type: 'checks'; options: { value: string; label: string }[]; inverted?: boolean }
  /** A list of strings, one per line (hosts, extensions). */
  | { type: 'list'; placeholder?: string }
  | { type: 'toggle' }
  | { type: 'number'; min: number; max: number }
  | { type: 'text'; placeholder?: string; mono?: boolean };

export interface Row {
  /** "group.key" in Settings. */
  path: string;
  title: string;
  /** Behind the ⓘ; search matches it. */
  info: string;
  control: Control;
  /** In the group's Advanced fold (design 1-3-3 criterion). */
  advanced?: boolean;
}

export interface Group {
  title: string;
  rows: Row[];
}

export type TabId =
  | 'downloads'
  | 'detection'
  | 'youtube'
  | 'recording'
  | 'player'
  | 'links'
  | 'appearance'
  | 'about';

export interface Tab {
  id: TabId;
  label: string;
  icon: IconName;
  hue: string;
  groups: Group[];
}

const choice = (...o: [string, string][]): Control => ({
  type: 'choice',
  options: o.map(([value, label]) => ({ value, label })),
});

export const TABS: Tab[] = [
  {
    id: 'downloads',
    label: 'Downloads',
    icon: 'download',
    hue: '--primary',
    groups: [
      {
        title: 'One click',
        rows: [
          {
            path: 'download.oneClick',
            title: 'Clicking Download',
            info: 'Ask me opens the card’s choices (quality, audio, subtitles, name) first. Best now saves the best quality straight away. The quality buttons on a card always download that quality at once.',
            control: choice(['ask', 'Ask me first'], ['best', 'Best quality now']),
          },
          {
            path: 'download.defaultMode',
            title: 'Save',
            info: 'What a card starts with: the video with its sound, the picture only, or the sound only (M4A).',
            control: choice(
              ['both', 'Video + sound'],
              ['video', 'Video only'],
              ['audio', 'Audio only'],
            ),
          },
        ],
      },
      {
        title: 'File type',
        rows: [
          {
            path: 'download.container',
            title: 'Videos are saved as',
            info: 'Automatic keeps what fits the video best (MP4, or WebM for VP9). MKV holds anything. MP4 and WebM are used when the video’s format fits them; nothing is re-encoded, so when it doesn’t fit the download says so and saves the nearest type. A card’s “Save as” can change it per download.',
            control: choice(
              ['auto', 'Automatic'],
              ['mp4', 'MP4'],
              ['mkv', 'MKV'],
              ['webm', 'WebM'],
            ),
          },
          {
            path: 'download.audioFormat',
            title: 'Audio only is saved as',
            info: 'Automatic keeps the sound as the site sent it (M4A for AAC, Opus for Opus). MP3 and Opus convert the sound when needed, which takes a little time. M4A needs sound that is already AAC.',
            control: choice(
              ['auto', 'Automatic'],
              ['m4a', 'M4A'],
              ['opus', 'Opus'],
              ['mp3', 'MP3'],
            ),
          },
          {
            path: 'download.mp3Kbps',
            title: 'MP3 quality (kbps)',
            info: 'Bitrate of converted MP3 files (64–320). 192 is transparent for most music; 320 is the largest.',
            control: { type: 'number', min: 64, max: 320 },
            advanced: true,
          },
          {
            path: 'download.subtitleFormat',
            title: 'Subtitles are saved as',
            info: 'As sent keeps the site’s own format (usually WebVTT). SRT works in most players and editors. A card’s subtitle choices can change it per download.',
            control: choice(['auto', 'As sent'], ['srt', 'SRT'], ['vtt', 'VTT']),
          },
        ],
      },
      {
        title: 'Saving',
        rows: [
          {
            path: 'download.folder',
            title: 'Folder inside Downloads',
            info: 'Files go to Chrome’s Downloads folder; name a subfolder (e.g. Videos/Anime) to keep them together. Empty = Downloads itself.',
            control: { type: 'text', placeholder: 'Downloads itself' },
          },
          {
            path: 'download.saveAs',
            title: 'Ask where to save each file',
            info: 'Opens Chrome’s Save As window for every download instead of saving to the folder above.',
            control: { type: 'toggle' },
          },
          {
            path: 'download.filenameTemplate',
            title: 'File name pattern',
            info: 'Tokens: {title} {height} {language} {site} {date} {id}. A known audio language is always added, at the end when the template has no {language}. A part in [ ] or ( ) disappears when its token is empty, e.g. "{title} [{height}p]".',
            control: { type: 'text', mono: true },
            advanced: true,
          },
        ],
      },
      {
        title: 'Engine',
        rows: [
          {
            path: 'download.directMethod',
            title: 'Single files download with',
            info: 'Chrome’s downloader (shows in Chrome’s download list, resumes after a crash) or our parallel downloader (several connections, sends the page’s headers). Sites that refuse Chrome’s downloader switch to parallel automatically.',
            control: choice(['browser', 'Chrome’s downloader'], ['parallel', 'Parallel']),
          },
          {
            path: 'download.speedLimitKb',
            title: 'Speed limit (KB/s)',
            info: '0 = no limit. Applies to everything the extension fetches itself (streams, parallel downloads, YouTube). Chrome’s own downloader can’t be slowed, so while a limit is set single files use the parallel downloader. Also in the popup’s footer.',
            control: { type: 'number', min: 0, max: 1000000 },
          },
          {
            path: 'download.connections',
            title: 'Connections per file',
            info: 'Parallel parts fetched at once for one file or stream (1–16).',
            control: { type: 'number', min: 1, max: 16 },
            advanced: true,
          },
          {
            path: 'download.maxJobs',
            title: 'Downloads at once',
            info: 'More wait in the queue (1–10).',
            control: { type: 'number', min: 1, max: 10 },
            advanced: true,
          },
          {
            path: 'download.perHost',
            title: 'Connections per site',
            info: 'Across all downloads, so a site isn’t flooded (1–16).',
            control: { type: 'number', min: 1, max: 16 },
            advanced: true,
          },
          {
            path: 'download.retries',
            title: 'Retries per part',
            info: 'Before a download fails; waits grow between tries and follow the site’s Retry-After (0–20).',
            control: { type: 'number', min: 0, max: 20 },
            advanced: true,
          },
        ],
      },
    ],
  },
  {
    id: 'detection',
    label: 'Detection',
    icon: 'search',
    hue: '--info',
    groups: [
      {
        title: 'Filters',
        rows: [
          {
            path: 'detection.minSizeKb',
            title: 'Hide files smaller than',
            info: 'Single files under this size (sounds, previews, ad snippets) are hidden from the popup and the toolbar count. Streams are never hidden by size. The popup’s “… hidden” button brings them back, and its size chip changes this for one page.',
            control: {
              type: 'choice',
              numeric: true,
              options: [
                { value: '0', label: 'Show all' },
                { value: '100', label: '100 KB' },
                { value: '1024', label: '1 MB' },
                { value: '10240', label: '10 MB' },
              ],
            },
          },
          {
            path: 'detection.hideTypes',
            title: 'Show these kinds',
            info: 'What the popup lists. Unchecked kinds are hidden (and counted as hidden). The popup’s chips change this for one page.',
            control: {
              type: 'checks',
              inverted: true,
              options: [
                { value: 'video', label: 'Videos' },
                { value: 'audio', label: 'Audio' },
                { value: 'image', label: 'Images' },
                { value: 'subtitle', label: 'Subtitles' },
              ],
            },
          },
          {
            path: 'detection.adHosts',
            title: 'Hide videos from ad servers',
            info: 'Pre-rolls and ads served by known ad networks (DoubleClick, Google IMA, Teads, Yektanet, …) are hidden. The list is under Advanced.',
            control: { type: 'toggle' },
          },
          {
            path: 'detection.hideHosts',
            title: 'Hide files from these sites',
            info: 'One site per line, e.g. cdn.example.com — also hides its subdomains. A path narrows it: example.com/ads.',
            control: { type: 'list', placeholder: 'cdn.example.com' },
          },
          {
            path: 'detection.hideExts',
            title: 'Hide these file types',
            info: 'One extension per line, without the dot: webm, flv, m3u8 (HLS streams), mpd (DASH streams).',
            control: { type: 'list', placeholder: 'webm' },
          },
          {
            path: 'detection.adHostList',
            title: 'Ad servers',
            info: 'The ad servers “Hide videos from ad servers” hides, one per line. Remove one to see its files again; add your own.',
            control: { type: 'list' },
            advanced: true,
          },
        ],
      },
      {
        title: 'Images',
        rows: [
          {
            path: 'detection.pageImages',
            title: 'Find large images on any page',
            info: 'Off: images are listed only where the extension knows the site (Pinterest pins, Instagram posts). On: any picture at least 400 px on its short side (GIFs 150 px), at the biggest size the page offers, plus the page’s share image. Icons and avatars are never listed.',
            control: { type: 'toggle' },
          },
        ],
      },
      {
        title: 'Instagram',
        rows: [
          {
            path: 'detection.instagramProfile',
            title: 'On profile pages',
            info: 'A profile’s grid loads a few clips ahead (picture and sound as separate files). Name them: each is listed with its post’s caption and cover. Hide them: they go under “Elsewhere on the page”. List every post: one card per post in the grid — videos, photos and each item of a carousel — and more join as you scroll.',
            control: choice(
              ['name', 'Name preloaded clips'],
              ['hide', 'Hide them'],
              ['list', 'List every post'],
            ),
          },
        ],
      },
    ],
  },
  {
    id: 'youtube',
    label: 'YouTube',
    icon: 'play',
    hue: '--destructive',
    groups: [
      {
        title: 'YouTube',
        rows: [
          {
            path: 'youtube.route',
            title: 'How YouTube downloads',
            info: 'Automatic asks YouTube for the exact files you chose, and when it refuses, fetches them through YouTube’s own stream protocol (SABR) — never a reload, never played through. Stream protocol only skips the first ask.',
            control: choice(['auto', 'Automatic'], ['sabr', 'Stream protocol only']),
          },
        ],
      },
    ],
  },
  {
    id: 'recording',
    label: 'Recording',
    icon: 'record',
    hue: '--kind-record',
    groups: [
      {
        title: 'Recording players',
        rows: [
          {
            path: 'recording.fromStart',
            title: 'Start from the beginning',
            info: 'Reloads the page when a recording starts, so the whole video is captured, not only what plays from now.',
            control: { type: 'toggle' },
          },
          {
            path: 'recording.speed',
            title: 'Playback speed while recording',
            info: 'Faster playback makes players load ahead faster; muted while recording (1–16×). Some players ignore it.',
            control: { type: 'number', min: 1, max: 16 },
            advanced: true,
          },
        ],
      },
    ],
  },
  {
    id: 'player',
    label: 'Player',
    icon: 'play',
    hue: '--kind-stream',
    groups: [
      {
        title: 'Loading ahead',
        rows: [
          {
            path: 'playback.prefetchUnit',
            title: 'Measure the look-ahead in',
            info: 'How far past the playhead the player keeps loading while you watch: a number of seconds, or a share of the film — on every kind of film, since the player now fetches a plain file too. One minute means a jump of a few seconds is always inside what is already here. Set another amount for one site (or *.example.com) on the Sites tab.',
            control: choice(
              ['seconds', 'Seconds'],
              ['percent', 'Percent of the film'],
              ['unlimited', 'Unlimited'],
            ),
          },
          {
            path: 'playback.prefetch',
            title: 'Load ahead',
            info: 'Seconds (1–3600) or percent (1–100), as chosen above (ignored for Unlimited). The player never loads further ahead than this, playing or paused. More means fewer waits on a bad link and more data used.',
            control: { type: 'number', min: 1, max: 3600 },
          },
          {
            path: 'playback.keepBuffered',
            title: 'Keep what is downloaded',
            info: 'While the player is open, loaded parts stay, so going back or jumping around does not download them again. Uses memory up to the cap below.',
            control: { type: 'toggle' },
          },
          {
            path: 'playback.loaderStyle',
            title: 'Waiting indicator',
            info: 'How the wait before playing is drawn over the picture: a ring that fills, a disc that fills, a square that fills, or nothing.',
            control: choice(
              ['ring', 'Ring fill'],
              ['circle', 'Circle fill'],
              ['square', 'Square fill'],
              ['none', 'None'],
            ),
          },
          {
            path: 'playback.reconnectHint',
            title: 'While the connection is down',
            info: 'A dead link is retried by itself and the film carries on when it is back. This says whether the waiting indicator also writes "Reconnecting…" after a few seconds of no data.',
            control: choice(['hint', 'Write “Reconnecting…”'], ['none', 'Nothing extra']),
          },
          {
            path: 'playback.autoplay',
            title: 'New films play by themselves',
            info: 'When a film is opened in the player it starts playing without the Play button. The same switch sits in the player menu, and both remember the choice.',
            control: { type: 'toggle' },
          },
          {
            path: 'playback.statsPosition',
            title: 'Live speed and traffic on the picture',
            info: 'Download speed right now and what the player has downloaded, in a corner of the picture. HLS shows exact bytes; other files show loaded time.',
            control: choice(
              ['off', 'Off'],
              ['top-left', 'Top left'],
              ['top-right', 'Top right'],
              ['bottom-left', 'Bottom left'],
              ['bottom-right', 'Bottom right'],
            ),
          },
          {
            path: 'playback.chunkSeconds',
            title: 'Piece loaded before playing resumes',
            info: 'Seconds of film that must be loaded after a start or a jump for the waiting indicator to reach 100% (1–60). Smaller starts sooner on a slow link.',
            control: { type: 'number', min: 1, max: 60 },
            advanced: true,
          },
          {
            path: 'playback.bufferMaxMB',
            title: 'Memory cap for the buffer',
            info: 'The most the player may hold, MB (50–2000).',
            control: { type: 'number', min: 50, max: 2000 },
            advanced: true,
          },
        ],
      },
    ],
  },
  {
    id: 'links',
    label: 'Links',
    icon: 'link',
    hue: '--info',
    groups: [
      {
        title: 'Download from a link',
        rows: [
          {
            path: 'links.closeWhenDone',
            title: 'Close the background tab when done',
            info: 'A pasted link opens in a muted background tab; it closes itself once its downloads end.',
            control: { type: 'toggle' },
          },
        ],
      },
    ],
  },
  {
    id: 'appearance',
    label: 'Appearance',
    icon: 'sparkle',
    hue: '--kind-site',
    groups: [
      {
        title: 'Look',
        rows: [
          {
            path: 'appearance.theme',
            title: 'Theme',
            info: 'System follows your computer’s light or dark setting.',
            control: choice(['system', 'System'], ['light', 'Light'], ['dark', 'Dark']),
          },
          {
            path: 'appearance.popupLook',
            title: 'Popup look',
            info: 'Refined: bigger type and an even grid of qualities. Media-first: a wide thumbnail on top of each video. Compact: small thumbnails and one-line rows, the most videos on screen.',
            control: choice(
              ['refined', 'Refined'],
              ['media', 'Media-first'],
              ['compact', 'Compact'],
            ),
          },
          {
            path: 'page.button',
            title: 'Download button on video players',
            info: 'Shows a small Download button on a video while the pointer is over it; clicking it opens this extension’s popup with that page’s videos. A site rule can turn it on or off for one site.',
            control: { type: 'toggle' },
          },
          {
            path: 'detection.showDrm',
            title: 'Show protected (DRM) videos',
            info: 'They are listed with a lock so you know why they can’t be saved. Turn off to hide them.',
            control: { type: 'toggle' },
          },
        ],
      },
    ],
  },
  {
    id: 'about',
    label: 'About & data',
    icon: 'info',
    hue: '--success',
    groups: [
      {
        title: 'Diagnostics',
        rows: [
          {
            path: 'diagnostics.enabled',
            title: 'Keep a local log',
            info: 'What each download did (route, every file Chrome saved, result), what was found on each page and why something was hidden, what was clicked, and any error — for the Diagnostics tab of the Downloads page. Export it there to report a problem. Never leaves this computer, never holds cookies or passwords.',
            control: { type: 'toggle' },
          },
          {
            path: 'diagnostics.traces',
            title: 'Verbose log (traces)',
            info: 'Also every video/audio response seen on a page, downloads Chrome made without this extension, and read-only calls. Turn on while reproducing a problem; it grows fast.',
            control: { type: 'toggle' },
          },
          {
            path: 'diagnostics.maxEvents',
            title: 'Events kept',
            info: 'The newest events kept (1,000–200,000); older ones are deleted.',
            control: { type: 'number', min: 1000, max: 200000 },
            advanced: true,
          },
        ],
      },
    ],
  },
];

export const ALL_ROWS = TABS.flatMap((t) =>
  t.groups.flatMap((g) => g.rows.map((r) => ({ tab: t, group: g, row: r }))),
);

/** Rows whose title, help text or group match the query. */
export function search(query: string): typeof ALL_ROWS {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return ALL_ROWS.filter(({ row, group, tab }) =>
    `${row.title} ${row.info} ${group.title} ${tab.label}`.toLowerCase().includes(q),
  );
}
