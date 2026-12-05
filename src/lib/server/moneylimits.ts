// Spending limits per customer, kept on the server (never in Remote Config, which anyone can read).
// - Per payment: VOICE_LIMIT_MINOR (kobo), or the owner's value for that customer.
// - Per Lagos day: ₦50,000 by default, or the owner's value for that customer (verified traders).
// - At most 5 payments in any hour.
// A payment reserves its amount in one atomic step BEFORE the bank is asked, so two payments at the
// same moment cannot both pass. If the bank refuses, the amount is released. Amounts are integer kobo,
// stored as strings (the database has no big integers).
import type { Store } from "../store";
import { audit } from "./audit";
import { ownerKeyOk } from "./realmoney";

export const DEFAULT_DAILY_KOBO = 5_000_000n;
export const HOURLY_MAX = 5;
const HOUR = 3_600_000;
const LAGOS_OFFSET = HOUR; // West Africa Time, UTC+1, no daylight saving

type Env = Record<string, string | undefined>;

interface Spend {
  ref: string;
  kobo: string;
  at: number;
  day: string;
}
interface SpendDoc {
  items: Spend[];
}
interface LimitDoc {
  dailyKobo: string;
  perPaymentKobo: string;
  at: string;
}

export const lagosDay = (t: number) => new Date(t + LAGOS_OFFSET).toISOString().slice(0, 10);

function perPaymentDefault(env: Env): bigint {
  const v = env.VOICE_LIMIT_MINOR;
  return v && /^\d{1,15}$/.test(v) ? BigInt(v) : 5_000_000n;
}

export async function limitsFor(store: Store, env: Env, userId: string): Promise<{ dailyKobo: bigint; perPaymentKobo: bigint }> {
  const o = await store.get<LimitDoc>("limits", userId);
  if (o) return { dailyKobo: BigInt(o.dailyKobo), perPaymentKobo: BigInt(o.perPaymentKobo) };
  return { dailyKobo: DEFAULT_DAILY_KOBO, perPaymentKobo: perPaymentDefault(env) };
}

export type Reserve = { ok: true; spentTodayKobo: bigint } | { ok: false; reason: "over_payment_limit" } | { ok: false; reason: "over_daily_limit"; leftKobo: bigint } | { ok: false; reason: "too_many_payments" };

export async function reserveSpend(store: Store, env: Env, userId: string, ref: string, kobo: bigint, now = Date.now()): Promise<Reserve> {
  const lim = await limitsFor(store, env, userId);
  if (kobo <= 0n || kobo > lim.perPaymentKobo) return { ok: false, reason: "over_payment_limit" };
  const day = lagosDay(now);
  return store.update<SpendDoc, Reserve>("spend", userId, (cur) => {
    const items = (cur?.items ?? []).filter((s) => now - s.at < 25 * HOUR);
    const today = items.filter((s) => s.day === day).reduce((t, s) => t + BigInt(s.kobo), 0n);
    if (items.some((s) => s.ref === ref)) return { doc: { items }, result: { ok: true, spentTodayKobo: today } };
    if (items.filter((s) => now - s.at < HOUR).length >= HOURLY_MAX) return { doc: { items }, result: { ok: false, reason: "too_many_payments" } };
    if (today + kobo > lim.dailyKobo) return { doc: { items }, result: { ok: false, reason: "over_daily_limit", leftKobo: lim.dailyKobo > today ? lim.dailyKobo - today : 0n } };
    return { doc: { items: [...items, { ref, kobo: kobo.toString(), at: now, day }] }, result: { ok: true, spentTodayKobo: today + kobo } };
  });
}

export async function releaseSpend(store: Store, userId: string, ref: string): Promise<void> {
  await store.update<SpendDoc, void>("spend", userId, (cur) => ({ doc: cur ? { items: cur.items.filter((s) => s.ref !== ref) } : null, result: undefined }));
}

export async function ownerSetLimits(
  store: Store,
  a: { key: string | null; expected: string | undefined; userId: unknown; dailyKobo: unknown; perPaymentKobo: unknown },
): Promise<{ status: number; body: object }> {
  const k = ownerKeyOk(a.key, a.expected);
  if (k === "unset") return { status: 404, body: { ok: false } };
  if (k === "bad") return { status: 403, body: { ok: false } };
  const num = (v: unknown) => typeof v === "string" && /^\d{1,15}$/.test(v) && BigInt(v) > 0n;
  if (typeof a.userId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(a.userId) || !num(a.dailyKobo) || !num(a.perPaymentKobo)) return { status: 400, body: { ok: false, reason: "bad_values" } };
  if (BigInt(a.perPaymentKobo as string) > BigInt(a.dailyKobo as string)) return { status: 400, body: { ok: false, reason: "per_payment_above_daily" } };
  await store.put<LimitDoc>("limits", a.userId, { dailyKobo: a.dailyKobo as string, perPaymentKobo: a.perPaymentKobo as string, at: new Date().toISOString() });
  await audit(store, a.userId, "limits_set", { outcome: "ok" });
  return { status: 200, body: { ok: true } };
}
