// Money coming IN to a customer's own account.
// Safe Haven's webhooks are not signed, so a webhook is only a hint: before anything is announced, the payment
// is found again in the bank's own transfer list for that account, and the BANK's amount and sender name are
// used, never the payload's. Each payment (bank sessionId) is recorded once, so a repeated event is ignored.
// "Did my money arrive?" asks the bank directly, not our database.
import { speakPlain } from "../money";
import type { BankTransfer, SafeHaven } from "../rails/safehaven";
import type { Store } from "../store";
import { audit } from "./audit";
import { customerAccountOf } from "./customeraccount";
import { lagosDay } from "./moneylimits";

export interface IncomingDeps {
  store: Store;
  mode: "sandbox" | "live";
  rail: Pick<SafeHaven, "listTransfers" | "getAccount">;
  now?: () => number;
}

export interface Credit {
  userId: string;
  mode: "sandbox" | "live";
  accountId: string;
  sessionId: string;
  amountKobo: string;
  fromName: string;
  bankTime: string;
  recordedAt: string;
}

const SID = /^[A-Za-z0-9-]{1,64}$/;
const AID = /^[A-Za-z0-9_-]{1,64}$/;
const DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(13, "0");
const naira = (kobo: bigint | string) => speakPlain({ value: String(kobo), assetCode: "NGN", assetScale: 2 });

export const alertText = (c: { amountKobo: string; fromName: string }) => `${naira(c.amountKobo)} has arrived from ${c.fromName || "someone"}. The bank has confirmed it.`;

/** Records a bank-confirmed credit once. Returns false when it was already recorded. */
async function recordCredit(d: IncomingDeps, userId: string, t: BankTransfer): Promise<boolean> {
  const now = d.now?.() ?? Date.now();
  const c: Credit = { userId, mode: d.mode, accountId: t.accountId, sessionId: t.sessionId, amountKobo: t.amountKobo.toString(), fromName: t.counterpartyName.slice(0, 80), bankTime: t.createdAt, recordedAt: new Date(now).toISOString() };
  const fresh = await d.store.update<Credit, boolean>("bank_credits", `${d.mode}|${t.sessionId}`, (cur) => (cur ? { doc: cur, result: false } : { doc: c, result: true }));
  if (fresh) {
    await d.store.put("bank_alerts", `${userId}|${pad(now)}|${t.sessionId}`, c);
    await audit(d.store, userId, "money_in", { outcome: "ok", money: d.mode, amountMinor: c.amountKobo });
  }
  return fresh;
}

function window(now: number) {
  return { fromDate: lagosDay(now - DAY), toDate: lagosDay(now + DAY) };
}

export type HookResult = { ok: true; result: "recorded" | "duplicate" | "not_confirmed" | "ignored" };

export async function receiveWebhook(d: IncomingDeps, payload: unknown): Promise<HookResult> {
  const ignored = { ok: true as const, result: "ignored" as const };
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return ignored;
  const p = payload as { eventType?: unknown; data?: { account?: unknown; sessionId?: unknown } };
  if (p.eventType !== "account.credit" || !p.data || typeof p.data !== "object") return ignored;
  const accountId = p.data.account;
  const sessionId = p.data.sessionId;
  if (typeof accountId !== "string" || !AID.test(accountId) || typeof sessionId !== "string" || !SID.test(sessionId)) return ignored;
  const owner = await d.store.get<{ userId: string }>("bank_accounts_by_id", `${d.mode}|${accountId}`);
  if (!owner) return ignored;
  if (await d.store.get("bank_credits", `${d.mode}|${sessionId}`)) return { ok: true, result: "duplicate" };

  const now = d.now?.() ?? Date.now();
  const list = await d.rail.listTransfers({ accountId, type: "Inwards", ...window(now), page: 0 });
  const t = list.items.find((i) => i.sessionId === sessionId && i.accountId === accountId && i.direction === "in");
  if (!t || t.state !== "completed" || t.amountKobo <= 0n) return { ok: true, result: "not_confirmed" };
  return { ok: true, result: (await recordCredit(d, owner.userId, t)) ? "recorded" : "duplicate" };
}

/** New bank-confirmed arrivals for this person, each returned once, with the spoken alert. */
export async function takeAlerts(d: IncomingDeps, userId: string): Promise<{ amountKobo: string; fromName: string; spoken: string }[]> {
  const rows = await d.store.list<Credit>("bank_alerts", { prefix: `${userId}|`, limit: 10 });
  const out = [];
  for (const r of rows) {
    if (r.userId !== userId) continue;
    const took = await d.store.take<Credit>("bank_alerts", `${userId}|${pad(Date.parse(r.recordedAt))}|${r.sessionId}`);
    if (took) out.push({ amountKobo: took.amountKobo, fromName: took.fromName, spoken: alertText(took) });
  }
  return out;
}

export async function checkArrivals(d: IncomingDeps, userId: string) {
  const acct = await customerAccountOf(d.store, userId, d.mode);
  if (!acct) return { ok: false as const, reason: "no_account" as const };
  const now = d.now?.() ?? Date.now();
  const today = lagosDay(now);
  let items: BankTransfer[];
  let balance: bigint;
  try {
    items = (await d.rail.listTransfers({ accountId: acct.accountId, type: "Inwards", ...window(now), page: 0 })).items;
    balance = (await d.rail.getAccount(acct.accountId)).balanceKobo;
  } catch {
    return { ok: false as const, reason: "bank_unreachable" as const };
  }
  const arrived = items
    .filter((t) => t.direction === "in" && t.state === "completed" && t.accountId === acct.accountId && t.amountKobo > 0n && lagosDay(Date.parse(t.createdAt)) === today)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  for (const t of arrived) await recordCredit(d, userId, t);
  const said = arrived.slice(0, 3).map((t) => `${naira(t.amountKobo)} from ${t.counterpartyName || "someone"}.`);
  const head = arrived.length === 0 ? "The bank says no money has arrived today." : `The bank says ${arrived.length === 1 ? "1 payment" : `${arrived.length} payments`} arrived today.`;
  const spoken = [head, ...said, `Your balance is ${naira(balance)}.`].join(" ");
  return { ok: true as const, spoken, arrivals: arrived.map((t) => ({ amountKobo: t.amountKobo.toString(), fromName: t.counterpartyName, at: t.createdAt })), balanceKobo: balance.toString() };
}

export async function takeAlertsResult(d: IncomingDeps, userId: string) {
  return { ok: true as const, alerts: await takeAlerts(d, userId) };
}
