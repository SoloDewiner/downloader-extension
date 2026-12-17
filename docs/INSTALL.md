# Install Downloader Extension in Chrome

Build the extension from source (requires Node.js ≥ 24 and pnpm 11):

```bash
pnpm install
pnpm build
```

The unpacked extension is written to `apps/extension/.output/chrome-mv3`.

1. Open `chrome://extensions` in your normal Chrome profile.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose `apps/extension/.output/chrome-mv3`.
4. Pin **Downloader Extension** from the puzzle-piece menu so its icon stays on the toolbar.

To update after a new build, click the reload icon on the extension card in `chrome://extensions`.

## First things to try

| Try | How | Expect |
|---|---|---|
| YouTube | Open any video, click the toolbar icon | Cards with quality options; **Download** saves the chosen quality, **Download · choose first** opens codec, sound, subtitles, format and file name choices. |
| HLS/DASH stream | Open a page whose player streams video, press play, click the icon | The stream is listed; downloading saves the whole video. |
| A link | Paste a video URL into **Download from a link** in the popup | The page opens in a muted background tab; its videos appear and the tab closes after the download finishes. |
| Live stream | Press play, click the icon, choose **Record live** | The live stream is captured until you stop it. |
| Nothing found | Click **Record** in the popup | The tab is recorded, picture and sound, until **Stop & save**. |
| Several videos | **Download all N** under the link field | Every downloadable video starts at best quality. |
| Finished download | **Open file** / **Show in folder** | The file or its folder opens. |
| Speed limit | **Speed · connections** at the bottom of the popup | A limit slows running downloads at once. |
| Downloads & diagnostics | **Downloads** in the popup | Active/saved/failed downloads and the local Diagnostics tab. |

## Feedback

Open the Downloads page → Diagnostics → **Export JSON** to attach a local diagnostic report (site,
method and result per download; never video addresses or cookies).
