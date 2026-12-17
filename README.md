# Downloader Extension

A Chrome extension (Manifest V3) that finds videos, streams and large images on web pages and saves
them: direct files, HLS and DASH streams, live recordings, YouTube, and many site-specific players.
It also includes its own built-in player powered by [vidplayer](https://github.com/SoloDewiner/vidplayer).

> Formerly named **vidgrab**. The IndexedDB database name `vidgrab` is kept for compatibility with
> existing saved downloads.

## Features

- **Detection** — network sniffing, page hooks, DOM/config scans, manifest parsing (HLS, DASH, Smooth),
  JSON API answers, feeds, player families, large images and metadata-only videos. Known sites get
  dedicated readers; everything else is handled by the generic detector.
- **Downloads** — direct files (browser download or parallel ranged fetch), segmented HLS/DASH/Smooth
  downloads remuxed locally, stream-to-disk spooling for large files, subtitles (as sent / SRT / VTT),
  video-only or audio-only saves, MP3/Opus conversion, recording of streams that cannot be fetched
  (the video has to play while its packets are captured; no re-encoding), and tab recording.
- **Library** — active and finished downloads, pause/resume/cancel/retry, per-site speed limits and
  connection counts, local diagnostics log.
- **Player** — open a detected video in the extension's own player window or the popup, with quality,
  audio and subtitle tracks.
- **Popup & Settings** — compact toolbar popup with quality buttons, download-all, link downloads,
  search and filters; settings for save folder/name, YouTube route, themes, per-site rules and more.

Feature details and the capability catalog live in `docs/features/` and `docs/capabilities/`.

## Requirements

- Node.js ≥ 24
- pnpm 11 (`corepack enable`)

## Build and install

```bash
pnpm install          # installs dependencies and runs wxt prepare
pnpm build            # unpacked extension in apps/extension/.output/chrome-mv3
```

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select `apps/extension/.output/chrome-mv3`.
4. Pin **Downloader Extension** from the puzzle-piece menu.

### Other commands

| Command | What it does |
|---|---|
| `pnpm typecheck` | TypeScript checks across workspace packages |
| `pnpm lint` | Biome checks plus capability-docs drift check |
| `pnpm test` | Vitest unit tests |
| `pnpm e2e` | Builds and runs Playwright end-to-end tests on bundled Chromium |
| `pnpm capabilities` | Regenerates `docs/capabilities/` from `packages/core/src/capabilities.ts` |

End-to-end tests use local test fixtures and do not need an account on any real site.

## Project layout

```
apps/extension/       WXT extension entrypoints, background worker, popup/options/manager pages
packages/core/        detection, manifests, download engines, remux, settings, view models
packages/ui/          shared UI primitives and styles
packages/fixtures/    local test media/fixture server used by e2e tests
docs/                 features, capabilities, design boards, architecture notes
patches/              pnpm dependency patches
```

## Privacy

The extension works locally: no analytics, no accounts, no remote server. Diagnostics and download
history are stored in your browser's local storage and never leave the machine.

## License

MIT — see [`LICENSE`](./LICENSE). Security reports: see [`SECURITY.md`](./SECURITY.md).
