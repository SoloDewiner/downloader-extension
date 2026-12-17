# The loading model — one set of rules for every path

Owner 2026-11-17/18 (plans 172–178): the blue on the bar, the loader, the look-ahead and the
"why did it load again" questions were answered by four different owners (Chrome for a plain file,
hls.js, dash.js, our download engine), each with its own idea of "loaded". This file is the single
statement of what the player does, and the code follows it.

## 1. What "loaded" means

**Loaded = bytes the player itself holds and can play with the network cut.**

| Path | Who holds the bytes | What `video.buffered` is |
|---|---|---|
| plain MP4/MOV | the player (`MediaSource`, vidplayer ≥ 0.6.0) | exactly what we appended |
| HLS | hls.js (`MediaSource`) | exactly what hls.js appended |
| DASH | dash.js (`MediaSource`) | exactly what dash.js appended |
| hover preview / previews | the browser (`video.src`) | not painted as loaded |

The bar paints `video.buffered`, and nothing else. No range is painted that the film cannot play
from, and every held range is painted. A hole inside a painted stretch cannot exist by construction
on the owned paths: pieces are appended contiguously from the playhead.

## 2. Pieces

- A **window** is the unit of fetching: five seconds of film (`PIECE_SECONDS`) starting at the
  keyframe at or before the playhead, and ending at the first keyframe at or after the look-ahead
  top-up. The film's own packets are pumped through the muxer, which cuts a fragment at a keyframe,
  so the held stretch grows one GOP at a time as the read proceeds.
- **A window's last keyframe is asked for by timestamp only** (`metadataOnly`; owner 2026-12-02,
  plan 183). Downloading that keyframe's bytes before muxing anything left the bar empty for 9 s
  after a seek on his link and then landed the film in one lump.
- A **seek** cancels the window in flight (`Conversion.cancel()` / `output.cancel()`), and the
  cancelled window does not hold up the new one waiting for its queued appends: the new place is
  fetched now, not after the old one's tail arrives.
- A continued window starts at the keyframe **at or before** the held end, never after it (owner
  2026-12-03, plan 184). A window that stopped inside a GOP (a cancel, a lookup that failed) used to
  make the next one start a whole GOP later: the film between the two places was never fetched, the
  bar showed a hole with a stretch beyond it, and the loop then asked for that far stretch for ever
  (his log: 334 windows in 5 s). The partial GOP is taken back (`sb.remove`) and appended again, so
  no window ever overlaps film Chrome already holds.
- A place the windows cannot advance past is asked for **once**, kept for half a second and dropped:
  a film whose own data ends there must not turn into an endless re-fetch.

- Held data survives a seek: an island from an earlier place stays on the bar, faint.

## 3. Look-ahead

- The player keeps **at least one minute** of film ahead of the playhead by default
  (`prefetch.seconds`, default 60; `percent` and `unlimited` are per-site settings, plan 139).
- A jump of a few seconds inside the held stretch is therefore always instant, with no loader.
- The look-ahead is capped by memory (`bufferMaxMB`), and the plain engine drops what is far behind
  the playhead only when the buffer is full.

## 4. Percent

- The loader number is the **window held ahead of the playhead** (5 s by default,
  `loadpercent.windowSec`). 100 % means a full window of film ahead — never one short piece
  (plan 163).
- It never falls inside one wait, and it starts at 0 for each new wait.
- With the owned paths it climbs with real appended data (0.5 s fragments on the plain path), so it
  cannot sit at one value while bytes arrive (plan 099).

## 5. Loading state

One state machine, shared:

- **playing** — the picture moves; no loader, ever (plan 164).
- **waiting** — the film wants data it does not hold (`video.waiting`). The loader shows, and the
  film is *held* (paused under the hood, still reported as playing) until a full window is held or
  the hold is released after 3 s without growth (plan 168).
- **outage** — a request died without an error: the player probes, then resumes from the same place;
  held data is never dropped (plan 137/165).
- **stall** — a request moved no byte for 15 s (plan 180): it is aborted, so it *fails*, and the
  engine's own retry runs; the film carries on by itself when the link is back. A hung request is
  never left running, because mediabunny retries only what throws. A genuinely offline machine is a
  wait in the download engine too, not a spent retry.
- **frozen** — the picture is not moving over held data for 3 s: the playhead is nudged, then the
  engine reopens (plan 159/161).
- **picture held** — the playhead keeps moving and the sound plays, but no frame reaches the screen
  (`requestVideoFrameCallback`) for 0.5 s while the decoder still makes frames: the playhead is
  nudged 0.05 s forward, once a second, three times (plan 179/184). `totalVideoFrames` alone reads
  healthy through this, which is why three rounds of fixes could not see it. A hidden page shows no
  frames by design, so `document.visibilityState` is part of the test and `vis` is in the log.

## 6. The bar


- The stretch under the playhead is painted **solid** (0.9); every other held range is an island
  (**faint**, 0.3). Owner 2026-11-17: the solid part is the promise, the faint parts are "held, may
  be a jump away from a hole".
- Gaps under 0.25 s are merged (a seam too short to stop the film); anything larger is drawn as a
  real gap.
- The played part is painted over the held part, up to the playhead.

## 7. What the player does NOT do

- It does not paint "what the browser might have cached"; for the plain path there is no such thing
  any more.
- It does not skip a hole: it fills it or waits for it.
- It does not show a loader over a moving picture, or for a jump into a place it holds (with a full
  window ahead).
- It does not fall back to a second implementation per format: the per-format code is only the
  transport adapter (hls.js, dash.js, our own `plain.ts`).

## 8. Fallbacks (and why they are honest)

A plain film that cannot be owned — no `MediaSource`, a codec the browser refuses, a file that is
not ISO BMFF, or `plain: 'direct'` — is played by the browser itself. Then `video.buffered` is
Chrome's own claim and the bar paints that; the log says which path is in use
(`video.dataset.plainPieces` is absent on the browser path).
