// Conversation log (owner-requested test-version feature): what the person and the app said, saved server-side so
// the owner can read it and improve the app. Firestore collection "conversations", server only (rules deny every browser).
// A deliberate exception to "no sentences in logs", with limits: a PIN or secret never gets in.
//  - every text first goes through the spoken-PIN tripwire; a trip stores a fixed sentence instead
//  - any run of 4+ digits is hidden unless an amount word follows it (naira, dollars, k, kobo, cents)
//  - long token-like strings are hidden, text is cut at 500 characters, 200 turns per session at most
// Never printed to the console. Sent only by the signed-in app through /api/convlog (App Check gate); read through
// /api/admin/conversations with the owner's ADMIN_READ_KEY.
import type { Store } from "../store";
import { spokenSecret } from "../hybrid/tripwire";
import { setupKeyOk } from "./judge";

export const CONV_COLL = "conversations";
export const HIDDEN_SECRET = "[hidden: sounded like a PIN or secret]";
export const HIDDEN_DIGITS = "[digits hidden]";
export const MAX_TEXT = 500;
export const MAX_TURNS_PER_SESSION = 200;
export const MAX_TURNS_PER_CALL = 20;

export type ConvWho = "you" | "assistant" | "app";
export type ConvSource = "live" | "local";
export interface ConvTurn {
  sid: string;
  who: ConvWho;
  text: string;
  at: string;
  source: ConvSource;
}
export interface ConvSession {
  userId: string;
  sid: string;
  startedAt: string;
  updatedAt: string;
  turns: ConvTurn[];
}

const WHO: readonly string[] = ["you", "assistant", "app"];
const SOURCE: readonly string[] = ["live", "local"];
const SECRET_WORD = /\b(pin|password|passcode|pass code|otp|one[- ]time code|code|cvv|cvc|token)\b/i;
const AMOUNT_AFTER = /^\s*(naira|dollars?|k|kobo|cents?)\b/i;

/** The text as it may be stored. Empty string = nothing to store. */
export function cleanTurnText(text: unknown): string {
  if (typeof text !== "string") return "";
  const t = text.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (!t) return "";
  if (spokenSecret(t).tripped) return HIDDEN_SECRET;
  if (SECRET_WORD.test(t) && /\d{4,}/.test(t)) return HIDDEN_SECRET; // "my password is 5555 naira": an amount word does not excuse it
  const noTokens = t.replace(/[A-Za-z0-9_-]{24,}/g, (m) => (/\d/.test(m) ? "[hidden]" : m));
  const out = noTokens.replace(/\d{4,}/g, (m, off: number, all: string) => (AMOUNT_AFTER.test(all.slice(off + m.length)) ? m : HIDDEN_DIGITS));
  return out.slice(0, MAX_TEXT);
}

const docId = (userId: string, sid: string) => `${userId}|${sid}`;

/** Saves turns of one session (appended in order). Returns how many were kept. */
export async function recordTurns(store: Store, userId: string, sid: string, turns: unknown, now: number = Date.now()): Promise<{ stored: number }> {
  if (typeof sid !== "string" || !/^[a-z]{8}$/.test(sid) || !Array.isArray(turns)) return { stored: 0 };
  const at = new Date(now).toISOString();
  const good: ConvTurn[] = [];
  for (const raw of turns.slice(0, MAX_TURNS_PER_CALL)) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    if (typeof r.who !== "string" || !WHO.includes(r.who) || typeof r.source !== "string" || !SOURCE.includes(r.source)) continue;
    const text = cleanTurnText(r.text);
    if (!text) continue;
    good.push({ sid, who: r.who as ConvWho, text, at, source: r.source as ConvSource });
  }
  if (!good.length) return { stored: 0 };
  return store.update<ConvSession, { stored: number }>(CONV_COLL, docId(userId, sid), (cur) => {
    const base: ConvSession = cur ?? { userId, sid, startedAt: at, updatedAt: at, turns: [] };
    const room = Math.max(0, MAX_TURNS_PER_SESSION - base.turns.length);
    const add = good.slice(0, room);
    if (!add.length) return { doc: cur, result: { stored: 0 } };
    return { doc: { ...base, updatedAt: at, turns: [...base.turns, ...add] }, result: { stored: add.length } };
  });
}

/** The most recently active sessions, newest first. Owner-only (see adminRead). */
export async function readConversations(store: Store, limit: number): Promise<ConvSession[]> {
  const all = await store.list<ConvSession>(CONV_COLL);
  return all.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0)).slice(0, Math.max(1, Math.min(50, limit)));
}

/** The owner's reader: 404 when no key is configured, 403 for a wrong key (constant-time compare), else the sessions. The key is never logged or echoed. */
export async function adminRead(store: Store, given: string | null, expected: string | undefined, limit: number): Promise<{ status: number; body: unknown }> {
  if (!expected) return { status: 404, body: { ok: false } };
  if (!setupKeyOk(given, expected)) return { status: 403, body: { ok: false } };
  const n = Number.isFinite(limit) ? Math.floor(limit) : 20;
  return { status: 200, body: { ok: true, sessions: await readConversations(store, n) } };
}
