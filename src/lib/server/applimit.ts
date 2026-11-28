// The app's own weekly spending limit, kept on the SERVER per person. It is a second, lower fence inside the wallet's
// grant: it can be lower than or equal to the wallet limit, never higher.
//   - Changing it needs the same server-verified approval as a payment (Windows Hello passkey or PIN): the browser
//     asks, only this code says yes. A spoken or tapped "yes" is never approval. The model that proposed it
//     (Live) has no say.
//   - The server enforces it on pay/start (and again when the payment is approved): a payment that would pass the
//     limit is refused with the reason over_app_limit. The amount compared is the QUOTE's debit, fees included.
//   - The wallet limit is in the wallet's currency (USD on the test wallet); the person says naira. The naira is
//     converted with the CBN rate in integer maths (money.ts), rounded down.
// Stored in the Firestore collection "app_limits" through the Admin SDK only; the Firestore rules stay deny-all.
import { challengeStoreOf, pinStoreOf, type PayDeps } from "./payflow";
import { issueChallenge, type ApprovalSubject } from "../approval";
import { limitReadBack } from "../hybrid/limitview";
import { mondayStartMs, periodStartMs } from "../ui/summary";
import { nairaKoboToWalletMinor, sameAsset, type Amount } from "../money";
import { randomToken } from "../secret";
import { approvePayment } from "../security/approve";
import type { Store } from "../store";
import { audit, type AuditFields } from "./audit";
import { saveCounter } from "./passkeystore";
import { JUDGE_COLL, JUDGE_ID } from "./judge";
import type { Receipt } from "./payflow";

interface LimitDoc {
  limit: Amount;
  nairaKobo: string;
  setAt: string;
}
interface PendingLimit {
  userId: string;
  requestId: string;
  limit: Amount;
  nairaKobo: string;
  createdAt: number;
}

/** A change that is not approved within this time is forgotten. */
export const LIMIT_PENDING_TTL_MS = 10 * 60_000;

const pendingKey = (userId: string, requestId: string) => `${userId}|${requestId}`;
const nowOf = (d: PayDeps) => d.now?.() ?? Date.now();

export async function getAppLimit(store: Store, userId: string): Promise<Amount | null> {
  return (await store.get<LimitDoc>("app_limits", userId))?.limit ?? null;
}

/** The wallet grant's weekly limit, or (simulated rail, no wallet) the app's voice limit in naira. */
async function walletCapOf(d: PayDeps, userId: string): Promise<Amount | null> {
  const g = await d.store.get<{ cap?: Amount }>("grants", userId);
  if (g?.cap) return g.cap;
  // Real rail, no wallet of their own: the shared judge wallet pays, so its limit is the ceiling.
  const j = g || !d.walletReady ? null : await d.store.get<{ cap?: Amount }>(JUDGE_COLL, JUDGE_ID);
  if (j?.cap) return j.cap;
  if (d.walletReady) return null; // the real rail without a grant: no wallet yet
  return { value: String(d.limitMinor), assetCode: "NGN", assetScale: 2 };
}

export async function appLimitStatus(d: PayDeps, userId: string): Promise<{ ok: true; appLimit: Amount | null; walletCap: Amount | null }> {
  return { ok: true, appLimit: await getAppLimit(d.store, userId), walletCap: await walletCapOf(d, userId) };
}

type StartFail = "no_pin_set" | "wallet_not_connected" | "bad_amount" | "over_wallet_limit" | "unsupported_asset";

/** naira (integer kobo) -> the limit in the wallet's currency, checked against the wallet's own limit. */
function limitFor(nairaKobo: unknown, cap: Amount): { ok: true; limit: Amount; nairaKobo: string } | { ok: false; reason: "bad_amount" | "over_wallet_limit" | "unsupported_asset" } {
  if (typeof nairaKobo !== "string" || !/^\d{1,15}$/.test(nairaKobo) || BigInt(nairaKobo) <= BigInt(0)) return { ok: false, reason: "bad_amount" };
  if (cap.assetCode !== "USD" && cap.assetCode !== "NGN") return { ok: false, reason: "unsupported_asset" };
  const minor = nairaKoboToWalletMinor(nairaKobo, cap);
  if (!minor) return { ok: false, reason: "bad_amount" };
  if (BigInt(minor) > BigInt(cap.value)) return { ok: false, reason: "over_wallet_limit" };
  return { ok: true, limit: { value: minor, assetCode: cap.assetCode, assetScale: cap.assetScale }, nairaKobo };
}

const subjectOf = (p: PendingLimit): ApprovalSubject => ({ requestId: p.requestId, quoteId: "applimit", debitValue: p.limit.value, assetCode: p.limit.assetCode, assetScale: p.limit.assetScale });

async function newChallenge(d: PayDeps, p: PendingLimit): Promise<string> {
  const c = issueChallenge(subjectOf(p), nowOf(d));
  await challengeStoreOf(d.store).put(p.userId, subjectOf(p), c);
  return c.challenge;
}

async function startInner(d: PayDeps, userId: string, body: { nairaKobo?: unknown }) {
  if (!(await pinStoreOf(d.store).get(userId))) return { ok: false as const, reason: "no_pin_set" as StartFail };
  if (d.walletReady && !(await d.walletReady(userId))) return { ok: false as const, reason: "wallet_not_connected" as StartFail };
  const cap = await walletCapOf(d, userId);
  if (!cap) return { ok: false as const, reason: "wallet_not_connected" as StartFail };
  const l = limitFor(body.nairaKobo, cap);
  if (!l.ok) return l;
  const pending: PendingLimit = { userId, requestId: `req_${randomToken(12)}`, limit: l.limit, nairaKobo: l.nairaKobo, createdAt: nowOf(d) };
  await d.store.put("limit_pending", pendingKey(userId, pending.requestId), pending);
  const hasPasskey = ((await d.passkeys?.(userId)) ?? []).length > 0;
  return {
    ok: true as const,
    requestId: pending.requestId,
    challenge: await newChallenge(d, pending),
    limit: l.limit,
    nairaKobo: l.nairaKobo,
    hasPasskey,
    readBack: limitReadBack({ nairaKobo: l.nairaKobo, limit: l.limit, hasPasskey }),
  };
}

async function finishInner(d: PayDeps, userId: string, body: { requestId?: unknown; proof?: unknown }): Promise<{ ok: true; limit: Amount; nairaKobo: string } | { ok: false; reason: string; triesLeft?: number; challenge?: string }> {
  if (typeof body.requestId !== "string") return { ok: false, reason: "not_found" };
  const key = pendingKey(userId, body.requestId);
  const pending = await d.store.get<PendingLimit>("limit_pending", key);
  if (!pending || pending.userId !== userId) return { ok: false, reason: "not_found" };
  if (nowOf(d) - pending.createdAt > LIMIT_PENDING_TTL_MS) {
    await cancelInner(d, userId, { requestId: body.requestId });
    return { ok: false, reason: "not_found" };
  }
  // The wallet's limit may have gone down since the person asked: the fence is only ever inside the wallet's.
  const cap = await walletCapOf(d, userId);
  if (!cap || !sameAsset(cap, pending.limit) || BigInt(pending.limit.value) > BigInt(cap.value)) return { ok: false, reason: "over_wallet_limit" };

  const a = await approvePayment({
    userId,
    subject: subjectOf(pending),
    proof: body.proof,
    pins: pinStoreOf(d.store),
    challenges: challengeStoreOf(d.store),
    passkeys: (await d.passkeys?.(userId)) ?? [],
    baseUrl: d.baseUrl,
    now: d.now?.(),
  });
  if (!a.ok) {
    if (a.reason === "wrong" || a.reason === "bad_passkey") return { ok: false, reason: a.reason, triesLeft: a.triesLeft, challenge: await newChallenge(d, pending) };
    return { ok: false, reason: a.reason };
  }
  if (a.method === "passkey" && a.passkeyId && typeof a.newCounter === "number") await saveCounter(d.store, userId, a.passkeyId, a.newCounter);
  const mine = await d.store.take<PendingLimit>("limit_pending", key);
  if (!mine) return { ok: false, reason: "not_found" };
  await d.store.put<LimitDoc>("app_limits", userId, { limit: mine.limit, nairaKobo: mine.nairaKobo, setAt: new Date(nowOf(d)).toISOString() });
  return { ok: true, limit: mine.limit, nairaKobo: mine.nairaKobo };
}

async function cancelInner(d: PayDeps, userId: string, body: { requestId?: unknown }): Promise<{ ok: true }> {
  if (typeof body.requestId === "string") {
    await d.store.delete("limit_pending", pendingKey(userId, body.requestId));
    await d.store.delete("challenges", pendingKey(userId, body.requestId));
  }
  return { ok: true };
}

const failFields = (reason: string): AuditFields => ({ outcome: "fail", reason: /^[a-z_]{1,40}$/.test(reason) ? reason : "unknown" });

async function audited<R>(d: PayDeps, userId: string, event: string, run: () => Promise<R>, describe: (r: R) => AuditFields): Promise<R> {
  const t0 = Date.now();
  let r: R;
  try {
    r = await run();
  } catch (e) {
    await audit(d.store, userId, event, { ...failFields("server_error"), ms: Date.now() - t0 });
    throw e;
  }
  await audit(d.store, userId, event, { ...describe(r), ms: Date.now() - t0 });
  return r;
}

export const startLimitChange = (d: PayDeps, userId: string, body: { nairaKobo?: unknown }) =>
  audited(d, userId, "limit_start", () => startInner(d, userId, body), (r) => (r.ok ? { outcome: "ok", requestId: r.requestId, asset: r.limit.assetCode } : failFields(r.reason)));

export const finishLimitChange = (d: PayDeps, userId: string, body: { requestId?: unknown; proof?: unknown }) =>
  audited(d, userId, "limit_finish", () => finishInner(d, userId, body), (r) => (r.ok ? { outcome: "ok", asset: r.limit.assetCode, ...(typeof body.requestId === "string" && /^req_/.test(body.requestId) ? { requestId: body.requestId } : {}) } : failFields(r.reason)));

export const cancelLimitChange = (d: PayDeps, userId: string, body: { requestId?: unknown }) => cancelInner(d, userId, body);

// ---- enforcement ---------------------------------------------------------------------------------

/** What this person has paid in this period (the wallet grant's repeat interval, else Monday to Sunday), in the limit's currency. */
async function spentThisPeriod(d: PayDeps, userId: string, like: Amount): Promise<bigint> {
  const g = await d.store.get<{ interval?: string }>("grants", userId);
  const now = nowOf(d);
  const from = periodStartMs(g?.interval, now) ?? mondayStartMs(now);
  const rows = await d.store.list<Receipt>("receipts_by_user", { prefix: `${userId}|`, newestFirst: true, limit: 500 });
  let spent = BigInt(0);
  for (const r of rows) {
    const at = Date.parse(r.createdAt);
    if (r.userId !== userId || Number.isNaN(at) || at < from || at > now || !sameAsset(r.debit, like)) continue;
    spent += BigInt(r.debit.value);
  }
  return spent;
}

/**
 * Called by pay/start and again by pay/finish with the quote's debit. Refuses, with the reason over_app_limit, a payment
 * that would take this period's spending past the app limit. With no app limit, or a limit in another currency than
 * the payment, nothing is compared (we never invent a conversion for a fence).
 */
export async function checkAppLimit(d: PayDeps, userId: string, debit: Amount): Promise<{ ok: true } | { ok: false; reason: "over_app_limit" }> {
  const limit = await getAppLimit(d.store, userId);
  if (!limit || !sameAsset(limit, debit)) return { ok: true };
  const spent = await spentThisPeriod(d, userId, limit);
  return spent + BigInt(debit.value) > BigInt(limit.value) ? { ok: false, reason: "over_app_limit" } : { ok: true };
}
