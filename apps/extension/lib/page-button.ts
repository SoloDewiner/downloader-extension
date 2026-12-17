// The optional on-player button (plan 034): one button per frame, in a shadow root, placed
// over the video under the pointer; a click opens the toolbar popup. Plain DOM — it runs in
// the content script on every page, so no UI runtime and nothing added to the page's layout.
// The design board mounts the same element (`createPageButton`).

export const PAGE_BUTTON_ATTR = 'data-downloader-extension-button';
const MIN_WIDTH = 160;
const MIN_HEIGHT = 90;
const LABEL = 'Download';
const HELP = 'Click the Downloader Extension icon in the toolbar';

const CSS = `
:host { all: initial; }
button {
  all: initial; display: inline-flex; align-items: center; gap: 6px; height: 28px;
  padding: 0 10px 0 8px; border-radius: 999px; cursor: pointer; white-space: nowrap;
  font: 600 12px/1 system-ui, -apple-system, 'Segoe UI', sans-serif;
  color: hsl(0 0% 100%); background: hsl(212 88% 44%);
  box-shadow: 0 1px 2px hsl(240 30% 4% / 0.5), 0 4px 12px hsl(215 60% 10% / 0.35);
  transition: filter 120ms ease-out, transform 120ms ease-out;
}
button:hover { filter: brightness(1.12); }
button:active { transform: scale(0.97); }
button:focus-visible { outline: 2px solid hsl(0 0% 100%); outline-offset: 2px; }
svg { width: 14px; height: 14px; flex: none; }
`;
const ICON =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.5v8M4.5 7.5 8 11l3.5-3.5M3 13.5h10"/></svg>';

/** The button in its shadow host; `setLabel` swaps the text (the help line after a refusal). */
export function createPageButton(): {
  host: HTMLElement;
  button: HTMLButtonElement;
  setLabel: (help: boolean) => void;
} {
  const host = document.createElement('div');
  host.setAttribute(PAGE_BUTTON_ATTR, '');
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = CSS;
  const button = document.createElement('button');
  button.type = 'button';
  const text = document.createElement('span');
  button.innerHTML = ICON;
  button.append(text);
  const setLabel = (help: boolean) => {
    text.textContent = help ? HELP : LABEL;
    button.title = help ? HELP : 'Download this video with Downloader Extension';
  };
  setLabel(false);
  shadow.append(style, button);
  return { host, button, setLabel };
}

/** The video with its own box under a point, through whatever the player lays over it. */
function videoAt(x: number, y: number): HTMLVideoElement | undefined {
  for (const el of document.elementsFromPoint(x, y)) {
    const video =
      el instanceof HTMLVideoElement
        ? el
        : (el.shadowRoot
            ?.elementsFromPoint(x, y)
            .find((e): e is HTMLVideoElement => e instanceof HTMLVideoElement) ?? undefined);
    if (!video) continue;
    const r = video.getBoundingClientRect();
    if (r.width >= MIN_WIDTH && r.height >= MIN_HEIGHT) return video;
  }
  return undefined;
}

/**
 * Starts following the pointer; returns the function that removes everything again.
 * `open` resolves false when Chrome refused to open the popup.
 */
export function mountPageButton(open: () => Promise<boolean>): () => void {
  const { host, button, setLabel } = createPageButton();
  host.style.cssText = 'position:fixed;z-index:2147483647;top:0;left:0;display:none';
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  let last = 0;

  const hide = () => {
    host.style.display = 'none';
    host.removeAttribute('data-state');
    setLabel(false);
  };
  const place = (video: HTMLVideoElement) => {
    if (!host.isConnected) (document.documentElement ?? document).append(host);
    host.style.display = 'block';
    const r = video.getBoundingClientRect();
    const w = host.getBoundingClientRect().width;
    host.style.top = `${Math.max(8, r.top + 8)}px`;
    host.style.left = `${Math.max(8, Math.min(window.innerWidth, r.right) - w - 8)}px`;
  };
  const onMove = (e: PointerEvent) => {
    const now = performance.now();
    if (now - last < 120) return;
    last = now;
    if (e.composedPath().includes(host)) return clearTimeout(hideTimer);
    const video = videoAt(e.clientX, e.clientY);
    clearTimeout(hideTimer);
    if (video) place(video);
    else if (host.style.display !== 'none') hideTimer = setTimeout(hide, 500);
  };
  const onScroll = () => {
    if (host.style.display !== 'none') hide();
  };
  button.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    void open().then((ok) => {
      host.setAttribute('data-state', ok ? 'opened' : 'help');
      setLabel(!ok);
      if (!ok) {
        // The help line is wider: keep the button's right edge where it was.
        const right = Number.parseFloat(host.style.left) + host.getBoundingClientRect().width;
        requestAnimationFrame(() => {
          host.style.left = `${Math.max(8, right - host.getBoundingClientRect().width)}px`;
        });
      }
    });
  });
  document.addEventListener('pointermove', onMove, { capture: true, passive: true });
  window.addEventListener('scroll', onScroll, { capture: true, passive: true });
  return () => {
    clearTimeout(hideTimer);
    document.removeEventListener('pointermove', onMove, { capture: true });
    window.removeEventListener('scroll', onScroll, { capture: true });
    host.remove();
  };
}
