// The switches that decide whether any bank call may happen, and whether it is real money. Server side only.
// - sandbox: SAFEHAVEN_BASE_URL is the Safe Haven sandbox. Play money, labelled as such.
// - live:    SAFEHAVEN_BASE_URL is exactly the production address AND REAL_MONEY_ENABLED is exactly "true".
// - off:     anything else. No bank calls at all.
// On top of that, a kill switch stored in the database (config/realmoney) stops every bank call within
// seconds, in every mode. If the switch cannot be read, it counts as ON (fail closed).
import { timingSafeEqual } from "node:crypto";
import type { Store } from "../store";
import { audit } from "./audit";

export const SANDBOX_URL = "https://api.sandbox.safehavenmfb.com";
export const LIVE_URL = "https://api.safehavenmfb.com";

export type MoneyMode = "off" | "sandbox" | "live";
type Env = Record<string, string | undefined>;

export function moneyModeFromEnv(env: Env): MoneyMode {
  if (env.SAFEHAVEN_BASE_URL === SANDBOX_URL) return "sandbox";
  if (env.SAFEHAVEN_BASE_URL === LIVE_URL && env.REAL_MONEY_ENABLED === "true") return "live";
  return "off";
}

interface SwitchDoc {
  paused: boolean;
  at: string;
}

export async function isPaused(store: Store): Promise<boolean> {
  try {
    const d = await store.get<SwitchDoc>("config", "realmoney");
    return d?.paused === true;
  } catch {
    return true;
  }
}

export type Gate = { ok: true; mode: "sandbox" | "live" } | { ok: false; reason: "real_money_off" | "paused" | "app_check_off" };

export async function moneyGate(env: Env, store: Store): Promise<Gate> {
  const mode = moneyModeFromEnv(env);
  if (mode === "off") return { ok: false, reason: "real_money_off" };
  // Real money never runs with App Check switched off (it may be off only for local development).
  if (mode === "live" && env.APPCHECK_ENFORCE === "0") return { ok: false, reason: "app_check_off" };
  if (await isPaused(store)) return { ok: false, reason: "paused" };
  return { ok: true, mode };
}

/** A key shorter than this is treated as not set, so a weak key cannot open owner actions. */
export const MIN_OWNER_KEY = 24;

export function ownerKeyOk(given: string | null | undefined, expected: string | undefined): "unset" | "bad" | "ok" {
  if (!expected || expected.length < MIN_OWNER_KEY) return "unset";
  if (typeof given !== "string") return "bad";
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b) ? "ok" : "bad";
}

export async function ownerSetPause(store: Store, a: { key: string | null; expected: string | undefined; paused: unknown }): Promise<{ status: number; body: object }> {
  const k = ownerKeyOk(a.key, a.expected);
  if (k === "unset") return { status: 404, body: { ok: false } };
  if (k === "bad") return { status: 403, body: { ok: false } };
  if (typeof a.paused !== "boolean") return { status: 400, body: { ok: false, reason: "paused must be true or false" } };
  await store.put<SwitchDoc>("config", "realmoney", { paused: a.paused, at: new Date().toISOString() });
  await audit(store, null, a.paused ? "money_paused" : "money_resumed", { outcome: "ok" });
  return { status: 200, body: { ok: true, paused: a.paused } };
}
