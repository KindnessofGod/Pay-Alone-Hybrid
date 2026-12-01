// The agent page (same origin) saves what it prepared; Pay Alone's own approval screen picks it up once.
// localStorage is same-origin, so another site cannot forge this. It holds NO PIN and NO approval:
// the person still approves with fingerprint or PIN, and the server re-checks everything.
import type { Contact } from "../hybrid/crosscheck";

export interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}
export const HANDOFF_KEY = "payalone.agentHandoff";
export const HANDOFF_TTL_MS = 2 * 60_000;

export function writeHandoff(kv: KV, h: { payeeId: string; amountMinor: string }, nowMs: number): void {
  kv.setItem(HANDOFF_KEY, JSON.stringify({ payeeId: h.payeeId, amountMinor: h.amountMinor, at: nowMs }));
}

export function consumeHandoff(kv: KV, contacts: Contact[], nowMs: number): { payeeId: string; amountMinor: string } | null {
  const raw = kv.getItem(HANDOFF_KEY);
  kv.removeItem(HANDOFF_KEY); // one use, whatever happens next
  if (!raw) return null;
  try {
    const h = JSON.parse(raw) as Record<string, unknown>;
    if (typeof h.at !== "number" || nowMs - h.at > HANDOFF_TTL_MS || nowMs < h.at) return null;
    if (typeof h.payeeId !== "string" || !contacts.some((c) => c.id === h.payeeId)) return null;
    if (typeof h.amountMinor !== "string" || !/^[1-9]\d{0,14}$/.test(h.amountMinor)) return null;
    return { payeeId: h.payeeId, amountMinor: h.amountMinor };
  } catch {
    return null;
  }
}
