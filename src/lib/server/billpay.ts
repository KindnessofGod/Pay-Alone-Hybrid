// Airtime, data, cable TV and electricity, bought from the customer's OWN account through Safe Haven (VAS).
// Same rules as bank payments (bankpay.ts): the browser proposes, this code decides.
//   startBill   finds the provider in the bank's own list; for data and TV takes the price from the bank's product
//               list (never from the browser); for TV and electricity checks the card or meter with the provider
//               and reads back the name it has. Our template read-back; a one-time approval challenge.
//   finishBill  kill switch, server-checked PIN or passkey, daily/hourly limit reserved, then ONE purchase.
//   statusBill  asks the bank again for a purchase that was processing.
// The AI is not involved. A lost answer is never bought again.
import { issueChallenge, type ApprovalChallenge, type ApprovalSubject } from "../approval";
import { speakPlain, type Amount } from "../money";
import type { SafeHaven, VasPurchase } from "../rails/safehaven";
import { SafeHavenError } from "../rails/safehaven";
import { randomToken } from "../secret";
import { approvePayment } from "../security/approve";
import { audit, type AuditFields } from "./audit";
import type { BankDeps } from "./bankpay";
import { customerAccountOf, spellDigits } from "./customeraccount";
import { limitsFor, releaseSpend, reserveSpend } from "./moneylimits";
import { saveCounter } from "./passkeystore";
import { challengeStoreOf, pinStoreOf, PENDING_TTL_MS } from "./payflow";

export interface BillDeps extends BankDeps {
  vas: Pick<SafeHaven, "vasServices" | "vasCategories" | "vasProducts" | "vasVerify" | "vasPurchase" | "vasStatus">;
}

type Kind = "airtime" | "data" | "cabletv" | "utility";
const SERVICE: Record<Kind, string> = { airtime: "AIRTIME", data: "DATA", cabletv: "CABLETV", utility: "UTILITY" };

type Stored<P> = P extends VasPurchase ? Omit<P, "amountKobo"> & { amountKobo: string } : never;
type StoredPurchase = Stored<VasPurchase>;

interface BillPending {
  userId: string;
  requestId: string;
  mode: "sandbox" | "live";
  purchase: StoredPurchase;
  label: string;
  createdAt: number;
}

export interface BillReceipt {
  id: string;
  userId: string;
  requestId: string;
  kind: Kind;
  label: string;
  amount: Amount;
  method: "pin" | "passkey";
  state: "completed" | "processing" | "unknown";
  vasId?: string;
  token?: string;
  sandbox: boolean;
  real: boolean;
  mode: "sandbox" | "live";
  debitAccountId: string;
  simulated: false;
  createdAt: string;
}

const pkey = (u: string, r: string) => `${u}|${r}`;
const ngn = (value: string): Amount => ({ value, assetCode: "NGN", assetScale: 2 });
const subjectOf = (p: BillPending): ApprovalSubject => ({ requestId: p.requestId, quoteId: `bill_${p.requestId}`, debitValue: p.purchase.amountKobo, assetCode: "NGN", assetScale: 2 });
const modeOf = (d: BillDeps) => d.mode ?? "sandbox";
const fail = (reason: string) => ({ ok: false as const, reason });

async function newChallenge(d: BillDeps, p: BillPending): Promise<string> {
  const c: ApprovalChallenge = issueChallenge(subjectOf(p), d.now?.() ?? Date.now());
  await challengeStoreOf(d.store).put(p.userId, subjectOf(p), c);
  return c.challenge;
}

function spokenFor(r: BillReceipt): string {
  const note = r.real ? "This was real money." : "This is the Safe Haven sandbox, so no real money moved.";
  if (r.state === "completed") {
    const tok = r.token ? ` Your electricity token is ${spellDigits(r.token.replace(/\D/g, ""))}. I will say it again: ${spellDigits(r.token.replace(/\D/g, ""))}.` : "";
    return `Done. ${r.label}. ${note}${tok} Receipt saved.`;
  }
  if (r.state === "processing") return `Not confirmed yet. The bank is still processing: ${r.label}. ${note} Ask again in a minute before you pay again.`;
  return `Not confirmed. The answer from the bank was lost for: ${r.label}. ${note} Do not pay again. Check the status first.`;
}

async function startInner(d: BillDeps, userId: string, b: Record<string, unknown>) {
  if (d.gate) {
    const g = await d.gate();
    if (!g.ok) return fail(g.reason);
  }
  const kind = b.kind as Kind;
  if (!(kind in SERVICE)) return fail("bad_kind");
  if (!(await pinStoreOf(d.store).get(userId))) return fail("no_pin_set");
  const acct = await customerAccountOf(d.store, userId, modeOf(d));
  if (!acct) return fail("no_account");
  if (typeof b.categoryId !== "string") return fail("unknown_provider");

  let provider: { id: string; name: string } | undefined;
  try {
    const svc = (await d.vas.vasServices()).find((s) => s.identifier === SERVICE[kind]);
    if (svc) provider = (await d.vas.vasCategories(svc.id)).find((c) => c.id === b.categoryId);
  } catch (e) {
    if (e instanceof SafeHavenError) return fail("bank_unreachable");
    throw e;
  }
  if (!provider) return fail("unknown_provider");

  let amount: bigint | null = typeof b.amountMinor === "string" && /^\d{1,15}$/.test(b.amountMinor) ? BigInt(b.amountMinor) : null;
  let bundle: { name: string; bundleCode: string } | undefined;
  if (kind === "data" || kind === "cabletv") {
    try {
      const p = (await d.vas.vasProducts(provider.id)).find((x) => x.bundleCode === b.bundleCode);
      if (!p) return fail("unknown_bundle");
      bundle = p;
      amount = p.amountKobo; // the bank's price, never the browser's
    } catch (e) {
      if (e instanceof SafeHavenError) return fail("bank_unreachable");
      throw e;
    }
  }
  if (amount === null || amount <= 0n) return fail("bad_amount");
  const env = d.env ?? {};
  if (amount > (await limitsFor(d.store, env, userId)).perPaymentKobo) return fail("over_payment_limit");

  const requestId = `req_${randomToken(12)}`;
  const base = { categoryId: provider.id, debitAccountNumber: acct.accountNumber, externalReference: requestId, amountKobo: amount.toString() };
  const money = speakPlain(ngn(amount.toString()));
  let purchase: BillPending["purchase"];
  let label: string;
  if (kind === "airtime" || kind === "data") {
    if (typeof b.phone !== "string" || !/^0[789]\d{9}$/.test(b.phone)) return fail("bad_phone");
    purchase = kind === "airtime" ? { kind, ...base, phoneNumber: b.phone } : { kind, ...base, bundleCode: bundle!.bundleCode, phoneNumber: b.phone };
    label = kind === "airtime" ? `${money} of ${provider.name} airtime for ${spellDigits(b.phone)}` : `${provider.name} data bundle, ${bundle!.name}, for ${money}, for ${spellDigits(b.phone)}`;
  } else {
    const num = kind === "utility" ? b.meterNumber : b.cardNumber;
    if (typeof num !== "string" || !/^\d{6,20}$/.test(num)) return fail(kind === "utility" ? "bad_meter" : "bad_card");
    let who;
    try {
      who = await d.vas.vasVerify({ categoryId: provider.id, entityNumber: num });
    } catch (e) {
      if (e instanceof SafeHavenError) return fail(e.kind === "rejected" ? "number_not_found" : "bank_unreachable");
      throw e;
    }
    if (who.minKobo !== undefined && amount < who.minKobo) return fail("below_minimum");
    if (who.maxKobo !== undefined && amount > who.maxKobo) return fail("above_maximum");
    const holder = who.name ? `, in the name ${who.name}` : "";
    if (kind === "utility") {
      purchase = { kind, ...base, meterNumber: num, vendType: who.vendType || "PREPAID" };
      label = `${money} of ${provider.name} electricity for meter ending ${num.slice(-4)}${holder}`;
    } else {
      purchase = { kind, ...base, bundleCode: bundle!.bundleCode, cardNumber: num };
      label = `${provider.name} ${bundle!.name} for ${money} for card ending ${num.slice(-4)}${holder}`;
    }
  }
  const pending: BillPending = { userId, requestId, mode: modeOf(d), purchase, label, createdAt: d.now?.() ?? Date.now() };
  await d.store.put("bill_pending", pkey(userId, requestId), pending);
  return {
    ok: true as const,
    requestId,
    challenge: await newChallenge(d, pending),
    readBack: `You want to buy ${label}. To approve, use your fingerprint or type your PIN. Say no to cancel.`,
    debit: ngn(amount.toString()),
    sandbox: modeOf(d) === "sandbox",
    real: modeOf(d) === "live",
    hasPasskey: ((await d.passkeys?.(userId)) ?? []).length > 0,
  };
}

async function finishInner(d: BillDeps, userId: string, b: Record<string, unknown>) {
  if (typeof b.requestId !== "string") return fail("not_found");
  const key = pkey(userId, b.requestId);
  const pending = await d.store.get<BillPending>("bill_pending", key);
  if (!pending || pending.userId !== userId) return fail("not_found");
  const now = d.now?.() ?? Date.now();
  if (now - pending.createdAt > PENDING_TTL_MS) {
    await d.store.delete("bill_pending", key);
    return fail("not_found");
  }
  if (d.gate) {
    const g = await d.gate();
    if (!g.ok) return fail(g.reason);
  }
  const a = await approvePayment({
    userId,
    subject: subjectOf(pending),
    proof: b.proof,
    pins: pinStoreOf(d.store),
    challenges: challengeStoreOf(d.store),
    passkeys: (await d.passkeys?.(userId)) ?? [],
    baseUrl: d.baseUrl,
    now,
  });
  if (!a.ok) {
    if (a.reason === "wrong" || a.reason === "bad_passkey") return { ok: false as const, reason: a.reason as string, triesLeft: a.triesLeft, challenge: await newChallenge(d, pending) };
    return fail(a.reason);
  }
  if (a.method === "passkey" && a.passkeyId && typeof a.newCounter === "number") await saveCounter(d.store, userId, a.passkeyId, a.newCounter);

  const mine = await d.store.take<BillPending>("bill_pending", key);
  if (!mine) return fail("not_found");
  const amountKobo = BigInt(mine.purchase.amountKobo);
  const lim = await reserveSpend(d.store, d.env ?? {}, userId, mine.requestId, amountKobo, now);
  if (!lim.ok) return fail(lim.reason);
  const acct = await customerAccountOf(d.store, userId, mine.mode);
  if (!acct || acct.accountNumber !== mine.purchase.debitAccountNumber) {
    await releaseSpend(d.store, userId, mine.requestId);
    return fail("no_account");
  }

  let state: BillReceipt["state"];
  let vasId: string | undefined;
  let token: string | undefined;
  try {
    const r = await d.vas.vasPurchase({ ...mine.purchase, amountKobo } as VasPurchase);
    state = r.state === "completed" ? "completed" : "processing";
    vasId = r.vasId || undefined;
    token = r.token;
  } catch (e) {
    if (e instanceof SafeHavenError && e.kind === "outcome_unknown") state = "unknown";
    else if (e instanceof SafeHavenError) {
      await releaseSpend(d.store, userId, mine.requestId);
      return fail("payment_failed");
    } else throw e;
  }
  const receipt: BillReceipt = {
    id: `rcpt_${randomToken(12)}`,
    userId,
    requestId: mine.requestId,
    kind: mine.purchase.kind,
    label: mine.label,
    amount: ngn(mine.purchase.amountKobo),
    method: a.method,
    state,
    ...(vasId ? { vasId } : {}),
    ...(token ? { token } : {}),
    sandbox: mine.mode === "sandbox",
    real: mine.mode === "live",
    mode: mine.mode,
    debitAccountId: acct.accountId,
    simulated: false,
    createdAt: new Date(now).toISOString(),
  };
  await d.store.put("bill_receipts", key, receipt);
  return { ok: true as const, receipt, spoken: spokenFor(receipt) };
}

async function statusInner(d: BillDeps, userId: string, b: Record<string, unknown>) {
  if (typeof b.requestId !== "string") return fail("not_found");
  const key = pkey(userId, b.requestId);
  const r = await d.store.get<BillReceipt>("bill_receipts", key);
  if (!r || r.userId !== userId) return fail("not_found");
  if (r.state === "processing" && r.vasId) {
    try {
      const s = await d.vas.vasStatus(r.vasId);
      if (s.state === "failed") {
        await d.store.delete("bill_receipts", key);
        await releaseSpend(d.store, userId, r.requestId);
        return fail("failed");
      }
      if (s.state === "completed") {
        r.state = "completed";
        if (s.token) r.token = s.token;
        await d.store.put("bill_receipts", key, r);
      }
    } catch {
      // The bank did not answer: keep the receipt as it was.
    }
  }
  return { ok: true as const, receipt: r, spoken: spokenFor(r) };
}

const failFields = (reason: string): AuditFields => ({ outcome: "fail", reason: /^[a-z_]{1,40}$/.test(reason) ? reason : "unknown" });

async function audited<R extends { ok: boolean; reason?: string }>(d: BillDeps, userId: string, event: string, run: () => Promise<R>, ok: (r: R) => AuditFields): Promise<R> {
  const t0 = Date.now();
  try {
    const r = await run();
    await audit(d.store, userId, event, { ...(r.ok ? ok(r) : failFields(r.reason ?? "unknown")), money: modeOf(d), ms: Date.now() - t0 });
    return r;
  } catch (e) {
    await audit(d.store, userId, event, { ...failFields("server_error"), ms: Date.now() - t0 });
    throw e;
  }
}

export const startBill = (d: BillDeps, userId: string, body: Record<string, unknown>) =>
  audited(d, userId, "bill_start", () => startInner(d, userId, body), (r: any) => ({ outcome: "ok", requestId: r.requestId, asset: "NGN", amountMinor: r.debit.value }));
export const finishBill = (d: BillDeps, userId: string, body: Record<string, unknown>) =>
  audited(d, userId, "bill_finish", () => finishInner(d, userId, body), (r: any) => ({ outcome: "ok", receiptId: r.receipt.id, method: r.receipt.method, asset: "NGN", amountMinor: r.receipt.amount.value, requestId: r.receipt.requestId, state: r.receipt.state }));
export const statusBill = (d: BillDeps, userId: string, body: Record<string, unknown>) =>
  audited(d, userId, "bill_status", () => statusInner(d, userId, body), (r: any) => ({ outcome: "ok", requestId: r.receipt.requestId }));

/** The bank's providers for one kind (for the screen's list). Names come from the bank. */
export async function billProviders(d: BillDeps, kind: unknown) {
  if (typeof kind !== "string" || !(kind in SERVICE)) return fail("bad_kind");
  try {
    const svc = (await d.vas.vasServices()).find((s) => s.identifier === SERVICE[kind as Kind]);
    if (!svc) return { ok: true as const, providers: [] };
    const providers = await d.vas.vasCategories(svc.id);
    const withBundles = await Promise.all(
      providers.map(async (p) => ({
        id: p.id,
        name: p.name,
        bundles: kind === "data" || kind === "cabletv" ? (await d.vas.vasProducts(p.id)).map((x) => ({ bundleCode: x.bundleCode, name: x.name, amountMinor: x.amountKobo.toString(), duration: x.duration })) : [],
      })),
    );
    return { ok: true as const, providers: withBundles };
  } catch (e) {
    if (e instanceof SafeHavenError) return fail("bank_unreachable");
    throw e;
  }
}

export const billProvidersRoute = (d: BillDeps, _userId: string, body: Record<string, unknown>) => billProviders(d, body.kind);
