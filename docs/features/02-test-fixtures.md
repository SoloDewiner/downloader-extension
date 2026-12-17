# 02 — Test fixtures (developer surface)

Not a user feature: the pages every detection/download leaf in `01-extension.md` is verified against (learnings/004). Axes: role `developer` · device `CLI` + headless Chromium · mode/scenario as stated.

- Media generation — `pnpm --filter @downloader-extension/fixtures fixtures generate` — ✓ built · `packages/fixtures/src/media.ts` · self-test `server.test.ts`
- Fixture server — `fixtures serve`, 127.0.0.1 random port, `*.dlext.test` via host rules — ✓ built · `src/server.ts` · e2e `global-setup.ts`
- Protections (scenario: protected site) — ✓ built · `src/protect.ts` · self-test › protections refuse and allow; e2e › protections in the browser
  - Referer required — ✓ · self-test › referer; e2e › referer+cookie
  - Origin required (media on the other host) — ✓ · self-test › origin; e2e › origin-checked media plays via CORS
  - Cookie session (`/login`) — ✓ · self-test › cookie; e2e › referer+cookie, AES-128 key behind cookie+signed
  - Signed expiring URL — ✓ · self-test › signed; e2e › expired signed URL fails
  - Rate limit (4 in flight → 429) — ✓ · self-test › ratelimit
  - Mobile UA only — ✓ · self-test › mobile
  - Slow (512 KB/s cap, for mid-transfer tests) — ✓ · self-test › slow caps the transfer rate
- Fixture pages — every page loads headless with its media playing — e2e `fixtures.spec.ts` › `<row> <id>` › page serves and its media loads

## Verification matrix (docs/research/04 §A)

Fixture = page + media proven; detect / download = the extension, filled in by the owning plan. Download column as of plan 008 (e2e `segments.spec.ts`). Detect column as of plans 004 + 006 + 005 (network, manifest parsing, page hooks, DOM/config scan — e2e `detection.spec.ts`).

| Row | Fixture ids | Fixture | Detect | Download | Owner |
|---|---|---|---|---|---|
| D1 | d1 (mp4, webm, mov, mkv, flv, mp3, m4a, ogg) | ✓ | ✓ 8/8 (mkv/flv via links) | ✓ both methods, probed | 004 / 007 |
| D1 | d1-mirrors (site-name title, `<h1>`, `<source>` mirrors, first dead) | ✓ | ✓ one Media, 2 sources | ✓ via the live mirror, named by the h1 | 031 |
| D2 | d2 (php?id, .jpg, .bin, no type) | ✓ | ✓ probe | ✓ probed | 004 / 007 |
| D3 | d3-ts, d3-fmp4, d3-api (text/plain, no extension) | ✓ | ✓ (d3-api via hook body sniff) | ✓ all three, probed | 006 / 008 |
| D4 | d4 (3 renditions, en/fa audio, en/fa subs) | ✓ | ✓ one Media, 3-rung ladder, en/fa audio + subs | ✓ best + chosen 720p/fa + en.vtt sidecar + audio-only | 006 / 008 |
| D5 | d5 (AES-128) | ✓ | ✓ | ✓ open + referer/cookie/signed/origin | 006 / 008 |
| D6 | d6-skd (DRM) · d6-sample-aes (real sample encryption, 0xdb/0xcf) | ✓ · ✓ | ✓ DRM flagged (manifest) | n/a (DRM) · ✓ decoded hash = source | 005 / 023 |
| D7 | d7 (.png segments with PNG prefix) | ✓ | ✓ | ✓ prefix stripped | 006 / 008 |
| D8 | d8 (byte-range) | ✓ | ✓ | ✓ | 006 / 008 |
| D9 | d9 (live, `?endAfter` / page `?endAt=<ms>`) | ✓ | ✓ + live flag | ✓ recorded (stop at 30 s → 30 s; auto-stop at ENDLIST) | 006 / 009 |
| D10 | d10 (ad + discontinuity + DATERANGE) | ✓ | ✓ | ✓ 24 s incl. ad | 006 / 008 |
| D11 | d11-number, -time, -list, -ranges, -base, -multiperiod | ✓ | ✓ all six, one Media each, ladder + en/fa | ✓ all six + chosen 360p/fa | 006 / 008 |
| D12 | d12 (CENC + Widevine, EME call) | ✓ | ✓ DRM flagged (manifest + EME hook) | n/a (DRM) | 005 |
| D13 | d13 (Smooth ISM) | ✓ | ✓ + ladder | ✓ best + chosen 360p (decoded hash = source) | 006 / 026 |
| D14 | — | ✗ cut-candidate (dead tech, research/04) | — | — | — |
| D15 | d15-fetch, d15-ws, d15-switch (init re-appended) | ✓ | ✓ MSE session (blob:, bytes) | ✓ recorded, probed (all three) | 005 / 010 |
| D16 | — (YouTube: real site, `real.spec.ts`, DLEXT_REAL) | real site | ✓ title, qualities, tracks | ✓ recorded (MSE, 2×) | 015 |
| D17 | d17 (canvas + WebAudio) | ✓ | ✓ canvas player | ✓ captured (picture + sound) | 011 |
| D18 | d18 (WebRTC loopback) | ✓ | ✓ (+ its source canvas) | ✓ captured (picture + sound) | 005 / 011 |
| D19 | any page (tab capture) | ✓ (reuses all) | ✗ | ✗ | 011 |
| D20 | d20 (cross-origin iframe, about:blank, open/closed shadow, lazy) | ✓ | ✓ 5 (lazy one found in page script before the click) | ✗ | 005 |
| D21 | d21 (og:video, ld+json, JW setup, video.js, `__NEXT_DATA__`) | ✓ | ✓ 4, no play, manifests parsed | ✗ | 005 |
