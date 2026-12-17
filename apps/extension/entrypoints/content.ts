// Isolated-world detector (plan 005), every frame: relays the MAIN-world hook's events and
// scans the DOM — media elements incl. open shadow roots, media links, player configs — on
// load and on every mutation, so lazy players created on click are found too (D20, D21).

import {
  type DeepPartial,
  mergeSettings,
  pageButtonFor,
  type Settings,
} from '@downloader-extension/core/settings';
import { extensionAlive, sendSafe } from '../lib/alive.ts';
import { startDevBridge } from '../lib/dev-bridge.ts';
import {
  CAPTURE_TAG,
  type CaptureControl,
  type CaptureEvent,
  CONTROL_TAG,
  type DetectEvent,
  HOOK_TAG,
  RESOLVE_TAG,
  type ResolveRequest,
  type ResolveResponse,
} from '../lib/hook/protocol.ts';
import {
  pageMeta,
  roots,
  scanConfigs,
  scanElements,
  scanImages,
  scanLinks,
  scanTracks,
} from '../lib/hook/scan.ts';
import { callCapability } from '../lib/messages.ts';
import { mountPageButton } from '../lib/page-button.ts';
import type { PortMessage, RecorderMessage, RecordingTicket } from '../lib/record/protocol.ts';

export default defineContentScript({
  matches: ['<all_urls>'],
  allFrames: true,
  matchAboutBlank: true,
  runAt: 'document_start',
  main() {
    const sent = new Set<string>();
    const send = (e: DetectEvent) => {
      const key = JSON.stringify(e.type === 'media' ? [e.type, e.url, e.via] : e);
      if (e.type !== 'mse' && sent.has(key)) return;
      sent.add(key);
      if (!extensionAlive()) return orphaned();
      sendSafe({ vgEvent: e }).catch(() => {});
    };

    window.addEventListener('message', (m) => {
      if (m.source !== window) return;
      const e = (m.data as Record<string, unknown> | null)?.[HOOK_TAG] as DetectEvent | undefined;
      if (e && typeof e === 'object' && 'type' in e) send(e);
    });

    startRecorder();
    relayResolve();
    startPageButton();
    startDevBridge();

    const base = () => document.baseURI || location.href;
    // Large images on any page (plan 059): only when Settings → Detection says so.
    let pageImages = false;
    const readImages = (stored: unknown) => {
      const on = mergeSettings(stored as DeepPartial<Settings> | undefined).detection.pageImages;
      if (on && !pageImages) schedule();
      pageImages = on;
    };
    browser.storage.local
      .get('settings')
      .then((got) => readImages(got.settings))
      .catch(() => {});
    browser.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.settings) readImages(changes.settings.newValue);
    });
    // An image's size is known once it loads; loads don't mutate the DOM.
    document.addEventListener(
      'load',
      (e) => {
        if (pageImages && e.target instanceof HTMLImageElement) schedule();
      },
      true,
    );
    const watched = new WeakSet<Node>();
    const observer = new MutationObserver(() => schedule());
    // This copy's extension is gone (reloaded): stop watching the page, say nothing more.
    function orphaned(): void {
      observer.disconnect();
    }
    const watch = (root: Document | ShadowRoot) => {
      if (watched.has(root)) return;
      watched.add(root);
      observer.observe(root, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['src', 'href', 'data-setup', 'content'],
      });
    };
    const scan = () => {
      for (const root of roots(document)) {
        // Mutations inside a shadow root don't reach the document observer.
        watch(root);
        for (const e of scanElements(root, base())) send(e);
        for (const e of scanLinks(root, base())) send(e);
        for (const e of scanTracks(root, base())) send(e);
        if (pageImages) for (const e of scanImages(root, base())) send(e);
      }
      for (const e of scanConfigs(document, base())) send(e);
    };

    let pending = false;
    function schedule() {
      if (pending) return;
      if (!extensionAlive()) return orphaned();
      pending = true;
      setTimeout(() => {
        pending = false;
        scan();
      }, 200);
    }

    const start = () => {
      scan();
      if (window === window.top) send(pageMeta(document, base()));
    };
    if (document.readyState === 'loading')
      document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();

    // "Scan again" (plan 063): forget what was already reported and read the page anew.
    browser.runtime.onMessage.addListener((msg: unknown) => {
      if (!(msg as { vgRescan?: boolean } | null)?.vgRescan) return undefined;
      sent.clear();
      start();
      return undefined;
    });
  },
});

/**
 * Recording (plans 010, 011): a ticket comes from the worker — asked for at document_start
 * (MSE recordings reload the tab) or pushed with `begin` (real-time capture, no reload). The
 * hook then copies appends or runs a MediaRecorder; on its first data this frame mounts the
 * hidden recorder frame, hands it a port carrying the worker's token, and forwards everything
 * as transfers. Frames with nothing to record never mount one.
 */
function startRecorder(): void {
  const control = (c: CaptureControl) => window.postMessage({ [CONTROL_TAG]: c }, '*');
  let ticket: RecordingTicket | undefined;
  let port: MessagePort | undefined;
  let mounting = false;
  const pending: [CaptureEvent, Transferable[]][] = [];

  const mount = (t: RecordingTicket) => {
    mounting = true;
    const frame = document.createElement('iframe');
    frame.src = browser.runtime.getURL('/recorder.html');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;width:0;height:0;border:0;opacity:0;pointer-events:none';
    frame.addEventListener('load', () => {
      const channel = new MessageChannel();
      channel.port1.onmessage = (e) => {
        if ((e.data as { type?: string })?.type !== 'ready') return;
        port = channel.port1;
        for (const [ev, tr] of pending.splice(0)) port.postMessage(ev, tr);
      };
      frame.contentWindow?.postMessage(
        { type: 'hello', token: t.token, jobId: t.jobId } satisfies PortMessage,
        '*',
        [channel.port2],
      );
    });
    (document.documentElement ?? document).appendChild(frame);
  };

  window.addEventListener('message', (m) => {
    if (m.source !== window || !ticket) return;
    const e = (m.data as Record<string, unknown> | null)?.[CAPTURE_TAG] as CaptureEvent | undefined;
    if (!e || typeof e !== 'object') return;
    const transfer = e.type === 'append' ? [e.data] : [];
    if (port) port.postMessage(e satisfies PortMessage, transfer);
    else {
      pending.push([e, transfer]);
      if (!mounting) mount(ticket);
    }
  });

  const begin = (t: RecordingTicket) => {
    ticket = t;
    control(
      t.target
        ? { capture: 'on', target: t.target }
        : {
            capture: 'on',
            speed: t.speed,
            ...(t.quality ? { quality: t.quality } : {}),
            ...(t.site ? { site: t.site } : {}),
            ...(t.audioLang ? { audioLang: t.audioLang } : {}),
            ...(t.walk ? { walk: true } : {}),
          },
    );
  };

  browser.runtime.onMessage.addListener((msg: unknown) => {
    const r = msg as RecorderMessage;
    if (r?.recorder === 'begin') begin(r.ticket);
    else if (r?.recorder === 'stop' && ticket?.jobId === r.jobId) {
      // A MediaRecorder flushes its last chunk and ends the stream itself (eos finishes the
      // frame); copied appends just stop here.
      if (!ticket.target || r.discard)
        port?.postMessage({
          type: 'stop',
          ...(r.discard ? { discard: true } : {}),
        } satisfies PortMessage);
      control({ capture: 'off' });
    }
    return undefined;
  });

  void sendSafe<RecordingTicket | null>({
    recorder: 'query',
  } satisfies RecorderMessage)
    .then((t) => (t && !t.target ? begin(t) : control({ capture: 'off' })))
    .catch(() => control({ capture: 'off' }));
}

/** Worker asks the page's own session for a site's direct formats (plan 030); the hook answers. */
function relayResolve(): void {
  const waiting = new Map<string, (r: ResolveResponse) => void>();
  window.addEventListener('message', (m) => {
    if (m.source !== window) return;
    const r = (
      (m.data as Record<string, unknown> | null)?.[RESOLVE_TAG] as
        | { reply?: ResolveResponse }
        | undefined
    )?.reply;
    if (r?.id) waiting.get(r.id)?.(r);
  });
  browser.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse) => {
    const req = (msg as { resolve?: ResolveRequest })?.resolve;
    if (!req) return undefined;
    const done = (r: ResolveResponse) => {
      waiting.delete(req.id);
      clearTimeout(timer);
      sendResponse(r);
    };
    // A SABR answer may wait up to ~12 s for the player's attested request (plan 081).
    const timer = setTimeout(
      () => done({ id: req.id, error: 'the page did not answer' }),
      req.want === 'sabr' ? 25_000 : 15_000,
    );
    waiting.set(req.id, done);
    window.postMessage({ [RESOLVE_TAG]: req }, '*');
    return true;
  });
}

/**
 * The optional on-player button (plan 034): mounted only while the setting (or this site's
 * rule) turns it on; follows settings changes live. Frames use the top page's host for the
 * site rule, so an embedded player obeys the rule of the site it sits on.
 */
function startPageButton(): void {
  const top = location.ancestorOrigins?.[location.ancestorOrigins.length - 1];
  let host = location.hostname;
  try {
    if (top) host = new URL(top).hostname;
  } catch {}
  let unmount: (() => void) | undefined;
  const apply = (stored: unknown) => {
    const on = pageButtonFor(mergeSettings(stored as DeepPartial<Settings> | undefined), host);
    if (on && !unmount)
      unmount = mountPageButton(() =>
        callCapability('system.openPopup').then(
          (r) => r.ok,
          () => false,
        ),
      );
    else if (!on && unmount) {
      unmount();
      unmount = undefined;
    }
  };
  browser.storage.local
    .get('settings')
    .then((got) => apply(got.settings))
    .catch(() => {});
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) apply(changes.settings.newValue);
  });
}
