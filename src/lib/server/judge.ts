// The shared JUDGE test wallet: one Open Payments grant, saved on the server by the owner once, that any
// signed-in person without their own connected wallet pays from. TEST money only.
// The grant lives in Firestore doc config/judgeWallet (rules deny all client access). Tokens are sealed,
// never sent to a browser and never logged. After the first save the setup is LOCKED: the doc existing is
// the lock, and only deleting the doc (a manual reset) opens it again.
import { createHash, timingSafeEqual } from "node:crypto";
import type { Amount } from "../money";
import { open, randomToken, seal } from "../secret";
import type { Store } from "../store";
import { periodEnd } from "../interval";
import { periodStartMs } from "../ui/summary";
import { audit } from "./audit";
import type { GrantInput, GrantRecord } from "./walletgrant";

export const JUDGE_COLL = "config";
export const JUDGE_ID = "judgeWallet";
/** The owner asks the wallet for this weekly cap on the consent page: $1,000.00 on a USD wallet with 2 decimals. */
export const JUDGE_CAP_MINOR = 100000;

export const JUDGE_LIMITS = { maxPaymentCents: BigInt(2000), perUserPerDay: 5, perHour: 30 } as const;

export type JudgeReason = "judge_over_payment" | "judge_user_day" | "judge_hour" | "judge_week";
export type WalletSource = "own" | "judge";

interface JudgeDoc extends GrantRecord {
  locked: true;
  savedAt: number;
}
interface UsageRow {
  userId: string;
  at: number;
  value: string;
  assetCode: string;
  assetScale: number;
}

const pad = (n: number) => String(Math.max(0, Math.floor(n))).padStart(13, "0");
const DAY = 86_400_000;
const HOUR = 3_600_000;

/** Constant-time comparison of the setup key. Never true when no key is configured. */
export function setupKeyOk(given: string | null | undefined, expected: string | undefined): boolean {
  if (!expected || typeof given !== "string") return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export async function judgeSaved(store: Store): Promise<boolean> {
  return (await store.get(JUDGE_COLL, JUDGE_ID)) !== null;
}

/** Saves the judge grant only if none is saved yet (one atomic step). False = already locked, nothing changed. */
export async function saveJudgeGrant(store: Store, g: GrantInput, now: number): Promise<boolean> {
  const rec: JudgeDoc = { ...g, accessToken: seal(g.accessToken), continueToken: seal(g.continueToken), locked: true, savedAt: now };
  return store.update<JudgeDoc, boolean>(JUDGE_COLL, JUDGE_ID, (cur) => (cur ? { doc: cur, result: false } : { doc: rec, result: true }));
}

export async function loadJudgeGrant(store: Store): Promise<(GrantRecord & { token: string }) | null> {
  const g = await store.get<JudgeDoc>(JUDGE_COLL, JUDGE_ID);
  return g ? { ...g, token: open(g.accessToken) } : null;
}

/** After the wallet rotated the access token: swap the token fields in one step, keeping the lock and the cap. */
export async function updateJudgeTokens(store: Store, t: Pick<GrantInput, "accessToken" | "manageUrl" | "expiresAt">): Promise<void> {
  await store.update<JudgeDoc, null>(JUDGE_COLL, JUDGE_ID, (cur) =>
    cur ? { doc: { ...cur, accessToken: seal(t.accessToken), manageUrl: t.manageUrl, expiresAt: t.expiresAt }, result: null } : { doc: null, result: null },
  );
}

/** Whose wallet pays: the person's own grant if they connected one, else the judge wallet if it is set up. */
export async function walletSource(store: Store, userId: string): Promise<WalletSource | null> {
  if ((await store.get("grants", userId)) !== null) return "own";
  return (await judgeSaved(store)) ? "judge" : null;
}

function resetDay(interval: string | undefined, now: number): string | undefined {
  const end = periodEnd(interval, now);
  return end ? new Date(end).toLocaleDateString("en-US", { weekday: "long", timeZone: "Africa/Lagos" }) : undefined;
}

function centsOf(a: Amount): bigint | null {
  if (a.assetCode !== "USD") return null;
  const v = BigInt(a.value);
  return a.assetScale >= 2 ? (v + BigInt(10) ** BigInt(a.assetScale - 2) - BigInt(1)) / BigInt(10) ** BigInt(a.assetScale - 2) : v * BigInt(10) ** BigInt(2 - a.assetScale);
}

async function spentThisWeek(store: Store, cap: Amount, interval: string | undefined, now: number): Promise<bigint> {
  const from = periodStartMs(interval, now) ?? now - 7 * DAY;
  const rows = await store.list<UsageRow>("judge_payments", { newestFirst: true, limit: 2000 });
  let s = BigInt(0);
  for (const r of rows) if (r.at >= from && r.at <= now && r.assetCode === cap.assetCode && r.assetScale === cap.assetScale) s += BigInt(r.value);
  return s;
}

export type JudgeCheck = { ok: true } | { ok: false; reason: JudgeReason; resetsOn?: string };

/** Server-side abuse limits for a payment from the judge wallet. `debit` comes from the quote. */
export async function judgeCheck(store: Store, userId: string, debit: Amount, now: number): Promise<JudgeCheck> {
  const cents = centsOf(debit);
  if (cents === null || cents > JUDGE_LIMITS.maxPaymentCents) return { ok: false, reason: "judge_over_payment" };
  const mine = await store.list<UsageRow>("judge_by_user", { prefix: `${userId}|`, newestFirst: true, limit: JUDGE_LIMITS.perUserPerDay });
  if (mine.filter((r) => r.at > now - DAY).length >= JUDGE_LIMITS.perUserPerDay) return { ok: false, reason: "judge_user_day" };
  const all = await store.list<UsageRow>("judge_payments", { newestFirst: true, limit: JUDGE_LIMITS.perHour });
  if (all.filter((r) => r.at > now - HOUR).length >= JUDGE_LIMITS.perHour) return { ok: false, reason: "judge_hour" };
  const g = await store.get<JudgeDoc>(JUDGE_COLL, JUDGE_ID);
  if (g?.cap && g.cap.assetCode === debit.assetCode && g.cap.assetScale === debit.assetScale) {
    const spent = await spentThisWeek(store, g.cap, g.interval, now);
    if (spent + BigInt(debit.value) > BigInt(g.cap.value)) return { ok: false, reason: "judge_week", resetsOn: resetDay(g.interval, now) };
  }
  return { ok: true };
}

/** Called once money has moved. Two rows: the shared list (hour, week) and the person's list (day). */
export async function judgeRecord(store: Store, userId: string, debit: Amount, now: number): Promise<void> {
  const row: UsageRow = { userId, at: now, value: debit.value, assetCode: debit.assetCode, assetScale: debit.assetScale };
  const tail = `${pad(now)}|${randomToken(4)}`;
  await store.put("judge_payments", tail, row);
  await store.put("judge_by_user", `${userId}|${tail}`, row);
}

/** For the wallet card: the judge limit, this week's judge-wallet total from our server, and when it resets. */
export async function judgeStatus(store: Store, now: number): Promise<{ cap: Amount; interval?: string; spent: Amount; resetsOn?: string } | null> {
  const g = await store.get<JudgeDoc>(JUDGE_COLL, JUDGE_ID);
  if (!g) return null;
  const spent = await spentThisWeek(store, g.cap, g.interval, now);
  return { cap: g.cap, ...(g.interval ? { interval: g.interval } : {}), spent: { ...g.cap, value: spent.toString() }, ...(resetDay(g.interval, now) ? { resetsOn: resetDay(g.interval, now) } : {}) };
}

/** Audit event with fixed words only (no names, amounts or tokens). */
export const auditJudge = (store: Store, userId: string, ok: boolean, reason?: JudgeReason) => audit(store, userId, "judge_wallet_used", { ok, ...(reason ? { reason } : {}) });
