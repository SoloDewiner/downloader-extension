// The one place the player's spec and its remembered size are named (plan 125): the worker
// writes them, the player window reads them.
import type { PlaySpec } from '@downloader-extension/core';

export const specKey = (mediaId: string) => `player:${mediaId}`;
export const WINDOW_KEY = 'player:window';
/** Narrowest a player window may be: a film still reads, the controls still fit. */
export const MIN_SIZE = { width: 420, height: 260 };

export async function readSpec(key: string): Promise<PlaySpec | undefined> {
  const got = await browser.storage.session.get(key);
  return got[key] as PlaySpec | undefined;
}

export async function saveWindowSize(width: number, height: number): Promise<void> {
  await browser.storage.local.set({ [WINDOW_KEY]: { width, height } });
}

/** The videos played lately (newest first), each with the spec that reopens it. */
export const RECENT_KEY = 'player:recent';
export const RECENT_KEEP = 10;
export interface Recent {
  id: string;
  title: string;
  at: number;
  spec: PlaySpec;
}

export async function readRecent(): Promise<Recent[]> {
  try {
    return (
      ((await browser.storage.local.get(RECENT_KEY))[RECENT_KEY] as Recent[] | undefined) ?? []
    );
  } catch {
    return [];
  }
}

export async function rememberRecent(spec: PlaySpec): Promise<void> {
  const rest = (await readRecent()).filter((r) => r.id !== spec.id);
  const next = [{ id: spec.id, title: spec.title, at: Date.now(), spec }, ...rest].slice(
    0,
    RECENT_KEEP,
  );
  try {
    await browser.storage.local.set({ [RECENT_KEY]: next });
  } catch {}
}
