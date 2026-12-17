// MSE recording (plan 010) plumbing between the content script, the hidden recorder frame and
// the service worker. Internal, not capabilities: downloads.record / downloads.stop are.
import type { CaptureEvent, CaptureTarget } from '../hook/protocol.ts';

/** What the worker tells a frame of a tab that is being recorded. */
export interface RecordingTicket {
  jobId: string;
  /** Proves to the recorder frame that the port comes from our content script, not the page. */
  token: string;
  speed: number;
  /** Real-time capture (plan 011) of this target; absent = MSE append recording (plan 010). */
  target?: CaptureTarget;
  /** MSE recording on a known site (plan 015): the player is held at this height. */
  quality?: number;
  site?: string;
  /** Known sites: switch the player to this audio language (dubs) before recording. */
  audioLang?: string;
  /** Plan 073: capture in place by stepping the paused player through its timeline. */
  walk?: boolean;
}

export type RecorderMessage =
  /** content script → worker: is this tab being recorded? → RecordingTicket | null */
  | { recorder: 'query' }
  /** recorder frame → worker: is this token current for my tab? → { jobId } | null */
  | { recorder: 'verify'; token: string }
  /** recorder frame → worker: everything is on disk (ended, or stopped). */
  | { recorder: 'done'; jobId: string; bytes: number }
  /** worker → content scripts of the tab: finish now (user stop) or throw away (cancel). */
  | { recorder: 'stop'; jobId: string; discard?: boolean }
  /** worker → content scripts: start a real-time capture now (no reload). */
  | { recorder: 'begin'; ticket: RecordingTicket };

export const isRecorderMessage = (m: unknown): m is RecorderMessage =>
  typeof m === 'object' && m !== null && 'recorder' in m;

/** Over the MessagePort, content script → recorder frame. */
export type PortMessage =
  | { type: 'hello'; token: string; jobId: string }
  | CaptureEvent
  | { type: 'stop'; discard?: boolean };

/** Spool file names of one recorded SourceBuffer. */
export const recordedData = (sb: string) => `rec-${sb}.bin`;
export const recordedIndex = (sb: string) => `rec-${sb}.json`;

/** The index written beside each buffer's bytes. */
export interface RecordedIndex {
  sb: string;
  mime: string;
  appends: { offset: number; length: number }[];
  complete: boolean;
}
