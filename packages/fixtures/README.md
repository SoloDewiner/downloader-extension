# @downloader-extension/fixtures

Generated media + a local server with one page per delivery type in `docs/research/04` §A. Every detector and engine is measured against these (learnings/004). Plan 003.

- `src/media.ts` — ffmpeg recipes; output cached in `.media/` (gitignored, ~100 MB, ~20 s to build). Bump `RECIPE` after changing a recipe.
- `src/catalog.ts` — `FIXTURES`: id, row, what the page exposes (`via`), what a correct download probes as (`expect`), owning plan, known `gap`.
- `src/server.ts` — 127.0.0.1 on a free port; the test browser reaches it as `a.dlext.test` / `b.dlext.test` through `HOST_RULES` (two origins for cross-origin cases).
- `src/probe.ts` — `probe()` (ffprobe file/URL) and `mismatches()` against a catalog `expect`.

## URLs
- `/` index · `/p/<id>` fixture page · `/login` (POST sets `vg_session`) · `/logout`
- `/m/<protections>/<path>` media; `<protections>` is `open` or `+`-joined: `referer`, `origin` (media then comes from the other host), `cookie`, `signed.<exp>.<sig>`, `ratelimit` (4 in flight), `mobile` (UA). Pages take `?protect=a,b` and `&ttl=<s>` for signed URLs.
- Generated manifests: `api/playlist?id=3` (D3 playlist as text/plain, no extension — only a body sniff finds it), `d4/master.m3u8`, `d6/skd.m3u8`, `d6/sample-aes.m3u8`, `d9/live.m3u8?endAfter=N`, `d10/index.m3u8`, `d11/{list,multiperiod}/manifest.mpd`, `d12/manifest.mpd`.
- D15 transports: `/api/d15/chunk?n=init|<i>` (base64 XOR 0x5a JSON), `ws://…/ws/d15` (send `frag:init` / `frag:<i>`).

Pages set `<body data-state>` to `ready`, `lazy-ready` (D20 after clicking Play) or `error`; specs wait on it.

## Commands
- `pnpm --filter @downloader-extension/fixtures test` — self-test: every item probes as catalogued, every protection refuses.
- `pnpm --filter @downloader-extension/fixtures fixtures generate|serve` — build media / run the server in the foreground (Ctrl-C). Never opens a browser.
- `pnpm e2e` starts and stops the server itself (`apps/extension/e2e/global-setup.ts`).

## Known gaps
- D6 SAMPLE-AES: playlist is real, segments are clear — real sample encryption lands with its decryptor (plan 008).
- Homebrew ffmpeg has no DASH demuxer: DASH is checked structurally in the self-test and by real MSE playback in e2e.
