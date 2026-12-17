// Header replay for our own requests (research/04 §B): a session DNR rule per job sets the
// page's Referer/Origin on requests to the job's hosts that come from no tab (= us: offscreen
// fetches and chrome.downloads). Segmented jobs widen it as they meet new hosts (CDNs, key
// servers). Removed when the job ends.
import type { SourceHeaders } from '@downloader-extension/core';

const BASE_ID = 1000;

function rule(
  id: number,
  hosts: string[],
  headers: SourceHeaders,
): Browser.declarativeNetRequest.Rule | undefined {
  const set: Browser.declarativeNetRequest.ModifyHeaderInfo[] = [];
  const op = 'set' as Browser.declarativeNetRequest.HeaderOperation;
  if (headers.referer) set.push({ header: 'referer', operation: op, value: headers.referer });
  if (headers.origin) set.push({ header: 'origin', operation: op, value: headers.origin });
  if (!set.length) return undefined;
  return {
    id,
    priority: 1,
    action: {
      type: 'modifyHeaders' as Browser.declarativeNetRequest.RuleActionType,
      requestHeaders: set,
    },
    condition: { requestDomains: [...new Set(hosts)], tabIds: [-1] },
  };
}

let lastId: number | undefined;

/** Next free rule id; concurrent callers never get the same one. */
async function nextId(): Promise<number> {
  if (lastId === undefined) {
    const existing = await browser.declarativeNetRequest.getSessionRules();
    lastId ??= Math.max(BASE_ID, ...existing.map((r) => r.id));
  }
  lastId += 1;
  return lastId;
}

export async function addHeaderRule(
  url: string,
  headers: SourceHeaders,
): Promise<number | undefined> {
  if (!headers.referer && !headers.origin) return undefined;
  const id = await nextId();
  const r = rule(id, [new URL(url).hostname], headers);
  if (!r) return undefined;
  await browser.declarativeNetRequest.updateSessionRules({ addRules: [r] });
  return id;
}

/** Runs `fn` (the worker's own fetches to `url`'s host) with the page's headers replayed. */
export async function withHeaders<T>(
  url: string,
  headers: SourceHeaders | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const id = headers ? await addHeaderRule(url, headers) : undefined;
  try {
    return await fn();
  } finally {
    await removeHeaderRule(id);
  }
}

/** Replaces the job's rule so it covers `hosts`. */
export async function widenHeaderRule(
  id: number | undefined,
  hosts: string[],
  headers: SourceHeaders,
): Promise<void> {
  if (id === undefined) return;
  const r = rule(id, hosts, headers);
  if (r)
    await browser.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id], addRules: [r] });
}

/**
 * The same replay for the extension's own player window (plan 125). A player window IS a tab,
 * so `tabIds: [-1]` would miss it: the rule matches every request our extension starts, and
 * the player's segments come from CDNs the job never listed.
 */
export async function addPlayerHeaderRule(
  headers: SourceHeaders,
  hosts: string[] = [],
): Promise<number[]> {
  const set: Browser.declarativeNetRequest.ModifyHeaderInfo[] = [];
  const op = 'set' as Browser.declarativeNetRequest.HeaderOperation;
  if (headers.referer) set.push({ header: 'referer', operation: op, value: headers.referer });
  if (headers.origin) set.push({ header: 'origin', operation: op, value: headers.origin });
  // Hotlink protection by request context (plan 128): animeheaven answers 400 to any media
  // request that carries `Sec-Fetch-Site: cross-site`, and every request an extension page
  // starts is cross-site — the <video> got an HTML error page and reported "Format error".
  // The site's own player asks from its own origin, so that is what we claim. Always set, even
  // with no Referer/Origin to replay: this alone is what makes the file play.
  set.push({ header: 'sec-fetch-site', operation: op, value: 'same-origin' });
  const action = {
    type: 'modifyHeaders' as Browser.declarativeNetRequest.RuleActionType,
    requestHeaders: set,
    // The same server also answers `Cross-Origin-Resource-Policy: same-site`, and Chrome blocks
    // a cross-site read of such a resource with `ERR_BLOCKED_BY_RESPONSE.NotSameSite` — the
    // second wall, and the one the request header alone cannot pass (plan 129). The person
    // asked for this file; the player is allowed to read it.
    responseHeaders: [
      {
        header: 'cross-origin-resource-policy',
        operation: 'remove' as Browser.declarativeNetRequest.HeaderOperation,
      },
    ],
  };
  // Two rules with the same headers: one matches every request our extension starts (covers
  // CDNs the job never named), the other the media's own hosts — an extension page is a tab,
  // and `initiatorDomains` does not always name it (plan 128: an anime site refused without it).
  const conditions: Browser.declarativeNetRequest.RuleCondition[] = [
    { initiatorDomains: [browser.runtime.id] },
    ...(hosts.length ? [{ requestDomains: [...new Set(hosts)] }] : []),
  ];
  const ids: number[] = [];
  for (const condition of conditions) {
    const id = await nextId();
    await browser.declarativeNetRequest.updateSessionRules({
      addRules: [{ id, priority: 1, action, condition }],
    });
    ids.push(id);
  }
  return ids;
}

export async function removeHeaderRule(id: number | undefined): Promise<void> {
  if (id !== undefined)
    await browser.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id] });
}
