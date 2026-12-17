// A content script outlives its extension: after a reload or update, tabs already open keep
// the old copy, whose every extension call throws "Extension context invalidated" — Chrome
// lists each one under the extension's Errors (plan 088). Calls go through here instead.

/** False once this copy's extension was reloaded, updated or removed. */
export function extensionAlive(): boolean {
  try {
    return !!browser.runtime?.id;
  } catch {
    return false;
  }
}

/** runtime.sendMessage that rejects instead of throwing, and stays quiet when orphaned. */
export function sendSafe<T = unknown>(msg: unknown): Promise<T> {
  if (!extensionAlive()) return Promise.reject(new Error('extension reloaded'));
  try {
    return browser.runtime.sendMessage(msg) as Promise<T>;
  } catch (e) {
    return Promise.reject(e);
  }
}
