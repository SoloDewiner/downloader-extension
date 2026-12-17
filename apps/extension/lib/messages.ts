import type { CapabilityId } from '@downloader-extension/core';
import { sendSafe } from './alive.ts';

/** Runtime message envelope: one capability call. */
export interface CapabilityRequest {
  capability: CapabilityId;
  input?: unknown;
}

export type CapabilityResponse<T = unknown> = { ok: true; data: T } | { ok: false; error: string };

export function callCapability<T>(
  capability: CapabilityId,
  input?: unknown,
): Promise<CapabilityResponse<T>> {
  const req: CapabilityRequest = input === undefined ? { capability } : { capability, input };
  return sendSafe(req);
}
