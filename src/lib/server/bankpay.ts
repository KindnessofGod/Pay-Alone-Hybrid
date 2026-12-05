// Pay a Nigerian bank account through the bank rail (Safe Haven MFB: sandbox, or live real money from the
// customer's OWN sub-account; see realmoney.ts for the switches). The browser proposes;
// this code decides, the same as payflow.ts:
//   startBankPayment   checks amount and account, asks the bank WHO owns the account, issues a one-time approval
//                      challenge, and returns OUR template read-back with the bank's name.
//   finishBankPayment  checks the PIN or passkey on the server (approve.ts), then sends exactly the pending amount
//                      once. "Sent" is said only when the bank says completed.
//   statusBankPayment  asks the bank again for a payment that was processing or unknown.
// The AI is not involved. A lost answer is never resent. Nothing here stores or returns a PIN.
import { issueChallenge, type ApprovalChallenge, type ApprovalSubject } from "../approval";
import { speakPlain, type Amount } from "../money";
import type { StoredPasskey } from "../passkey";
import type { SafeHaven } from "../rails/safehaven";
import { SafeHavenError } from "../rails/safehaven";
import { randomToken } from "../secret";
import { approvePayment } from "../security/approve";
import type { Store } from "../store";
import { audit, type AuditFields } from "./audit";
import { customerAccountOf } from "./customeraccount";
import { limitsFor, releaseSpend, reserveSpend } from "./moneylimits";
import { saveCounter } from "./passkeystore";
import type { Gate } from "./realmoney";
import { challengeStoreOf, pinStoreOf, PENDING_TTL_MS } from "./payflow";

export interface BankDeps {
  store: Store;
  baseUrl: string;
  limitMinor: number;
  rail: Pick<SafeHaven, "nameEnquiry" | "transfer" | "transferStatus">;
  /** "live" = real money from the customer's own account. Default sandbox. */
  mode?: "sandbox" | "live";
  /** Sandbox only: the shared play-money account used when the customer has no sandbox account. Never used live. */
  debitAccount?: string;
  /** Env for the limits (VOICE_LIMIT_MINOR). */
  env?: Record<string, string | undefined>;
  /** The money switches and kill switch, checked at start and again right before the bank is asked. */
  gate?: () => Promise<Gate>;
  passkeys?(userId: string): Promise<StoredPasskey[]>;
  now?(): number;
}

interface BankPending {
  userId: string;
  requestId: string;
  bankCode: string;
  accountNumber: string;
  accountName: string;
  nameEnquiryReference: string;
  amountMinor: string;
  createdAt: number;
  mode: "sandbox" | "live";
  debitAccountNumber: string;
  debitAccountId?: string;
  newPayee: boolean;
}

export type BankState = "completed" | "processing" | "unknown";

export interface BankReceipt {
  id: string;
  userId: string;
  requestId: string;
  payeeName: string;
  accountLast4: string;
  bankCode: string;
  amount: Amount;
  method: "pin" | "passkey";
  state: BankState;
  /** sandbox = play money at the Safe Haven sandbox. real = real naira (live mode). Never both. */
  sandbox: boolean;
  real: boolean;
  mode: "sandbox" | "live";
  debitAccountId?: string;
  simulated: false;
  sessionId?: string;
  createdAt: string;
}

const pkey = (u: string, r: string) => `${u}|${r}`;
const ngn = (value: string): Amount => ({ value, assetCode: "NGN", assetScale: 2 });
const subjectOf = (p: BankPending): ApprovalSubject => ({ requestId: p.requestId, quoteId: p.nameEnquiryReference, debitValue: p.amountMinor, assetCode: "NGN", assetScale: 2 });

async function newChallenge(d: BankDeps, p: BankPending): Promise<string> {
  const c: ApprovalChallenge = issueChallenge(subjectOf(p), d.now?.() ?? Date.now());
  await challengeStoreOf(d.store).put(p.userId, subjectOf(p), c);
  return c.challenge;
}

const modeOf = (d: BankDeps) => d.mode ?? "sandbox";
const payeeKey = (mode: string, userId: string, bankCode: string, acct: string) => `${mode}|${userId}|${bankCode}|${acct}`;

function spokenFor(r: BankReceipt): string {
  const note = r.real ? "This was real money." : "This is the Safe Haven sandbox, so no real money moved.";
  const what = `${speakPlain(r.amount)} to ${r.payeeName}, account ending ${r.accountLast4}. ${note}`;
  if (r.state === "completed") return `Sent. ${what} Receipt saved.`;
  if (r.state === "processing") return `Not confirmed yet. The bank is still processing ${what} Ask again in a minute before you pay again.`;
  return `Not confirmed. The answer from the bank was lost for ${what} Do not pay again. Check the status first.`;
}

/** The account the money leaves: the customer's own; in the sandbox, the shared play account if they have none. */
async function debitFor(d: BankDeps, userId: string): Promise<{ number: string; id?: string } | null> {
  const own = await customerAccountOf(d.store, userId, modeOf(d));
  if (own) return { number: own.accountNumber, id: own.accountId };
  if (modeOf(d) === "sandbox" && d.debitAccount) return { number: d.debitAccount };
  return null;
}

async function startInner(d: BankDeps, userId: string, body: { bankCode?: unknown; accountNumber?: unknown; amountMinor?: unknown }) {
  if (d.gate) {
    const g = await d.gate();
    if (!g.ok) return { ok: false as const, reason: g.reason };
  }
  if (!(await pinStoreOf(d.store).get(userId))) return { ok: false as const, reason: "no_pin_set" as const };
  const amount = body.amountMinor;
  if (typeof amount !== "string" || !/^\d{1,15}$/.test(amount) || BigInt(amount) <= 0n) return { ok: false as const, reason: "bad_amount" as const };
  if (d.env) {
    if (BigInt(amount) > (await limitsFor(d.store, d.env, userId)).perPaymentKobo) return { ok: false as const, reason: "over_payment_limit" as const };
  } else if (BigInt(amount) > BigInt(d.limitMinor)) return { ok: false as const, reason: "over_limit" as const };
  const debit = await debitFor(d, userId);
  if (!debit) return { ok: false as const, reason: "no_account" as const };
  const { bankCode, accountNumber } = body;
  if (typeof bankCode !== "string" || typeof accountNumber !== "string" || !/^\d{3,6}$/.test(bankCode) || !/^\d{10}$/.test(accountNumber)) return { ok: false as const, reason: "bad_account" as const };

  let who;
  try {
    who = await d.rail.nameEnquiry({ bankCode, accountNumber });
  } catch (e) {
    if (e instanceof SafeHavenError) return { ok: false as const, reason: e.kind === "unreachable" ? ("bank_unreachable" as const) : ("account_not_found" as const) };
    throw e;
  }
  const mode = modeOf(d);
  const newPayee = !(await d.store.get("bank_payees", payeeKey(mode, userId, bankCode, accountNumber)));
  const pending: BankPending = {
    userId,
    requestId: `req_${randomToken(12)}`,
    bankCode,
    accountNumber,
    accountName: who.accountName,
    nameEnquiryReference: who.sessionId,
    amountMinor: amount,
    createdAt: d.now?.() ?? Date.now(),
    mode,
    debitAccountNumber: debit.number,
    ...(debit.id ? { debitAccountId: debit.id } : {}),
    newPayee,
  };
  await d.store.put("bank_pending", pkey(userId, pending.requestId), pending);
  const last4 = accountNumber.slice(-4);
  return {
    ok: true as const,
    requestId: pending.requestId,
    challenge: await newChallenge(d, pending),
    readBack:
      `You want to send ${speakPlain(ngn(amount))} to ${who.accountName}, account ending ${last4}.` +
      (newPayee ? ` This is the first time you are paying this account. Check the name carefully. If it is right, press 1 to confirm it.` : "") +
      ` To approve, use your fingerprint or type your PIN. Say no to cancel.`,
    payeeName: who.accountName,
    debit: ngn(amount),
    newPayee,
    sandbox: mode === "sandbox",
    real: mode === "live",
    hasPasskey: ((await d.passkeys?.(userId)) ?? []).length > 0,
  };
}

async function finishInner(d: BankDeps, userId: string, body: { requestId?: unknown; proof?: unknown; newPayeeConfirmed?: unknown }) {
  if (typeof body.requestId !== "string") return { ok: false as const, reason: "not_found" as string };
  const key = pkey(userId, body.requestId);
  const pending = await d.store.get<BankPending>("bank_pending", key);
  if (!pending || pending.userId !== userId) return { ok: false as const, reason: "not_found" as string };
  if ((d.now?.() ?? Date.now()) - pending.createdAt > PENDING_TTL_MS) {
    await d.store.delete("bank_pending", key);
    return { ok: false as const, reason: "not_found" as string };
  }
  if (d.gate) {
    const g = await d.gate();
    if (!g.ok) return { ok: false as const, reason: g.reason as string };
  }
  // Checked before the approval, so the challenge is not used up by a missing confirmation.
  if (pending.newPayee && body.newPayeeConfirmed !== true) return { ok: false as const, reason: "confirm_new_payee" as string };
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
    if (a.reason === "wrong" || a.reason === "bad_passkey") return { ok: false as const, reason: a.reason as string, triesLeft: a.triesLeft, challenge: await newChallenge(d, pending) };
    return { ok: false as const, reason: a.reason as string };
  }
  if (a.method === "passkey" && a.passkeyId && typeof a.newCounter === "number") await saveCounter(d.store, userId, a.passkeyId, a.newCounter);

  // Taken first, so this payment can be sent only once.
  const mine = await d.store.take<BankPending>("bank_pending", key);
  if (!mine) return { ok: false as const, reason: "not_found" as string };
  if (d.env) {
    const lim = await reserveSpend(d.store, d.env, userId, mine.requestId, BigInt(mine.amountMinor), d.now?.() ?? Date.now());
    if (!lim.ok) return { ok: false as const, reason: lim.reason as string };
  }
  const giveBack = async () => {
    if (d.env) await releaseSpend(d.store, userId, mine.requestId);
  };
  let state: BankState;
  let sessionId: string | undefined;
  try {
    const r = await d.rail.transfer({
      debitAccountNumber: mine.debitAccountNumber,
      beneficiaryBankCode: mine.bankCode,
      beneficiaryAccountNumber: mine.accountNumber,
      amountKobo: BigInt(mine.amountMinor),
      nameEnquiryReference: mine.nameEnquiryReference,
      paymentReference: mine.requestId,
      narration: "Pay Alone",
    });
    sessionId = r.sessionId;
    state = r.state === "completed" ? "completed" : "processing";
    if (r.state === "failed" || r.state === "reversed") {
      await giveBack();
      return { ok: false as const, reason: "payment_failed" as string };
    }
  } catch (e) {
    if (e instanceof SafeHavenError && e.kind === "outcome_unknown") state = "unknown";
    else if (e instanceof SafeHavenError) {
      await giveBack();
      return { ok: false as const, reason: "payment_failed" as string };
    } else throw e;
  }
  const receipt: BankReceipt = {
    id: `rcpt_${randomToken(12)}`,
    userId,
    requestId: mine.requestId,
    payeeName: mine.accountName,
    accountLast4: mine.accountNumber.slice(-4),
    bankCode: mine.bankCode,
    amount: ngn(mine.amountMinor),
    method: a.method,
    state,
    sandbox: mine.mode === "sandbox",
    real: mine.mode === "live",
    mode: mine.mode,
    ...(mine.debitAccountId ? { debitAccountId: mine.debitAccountId } : {}),
    simulated: false,
    ...(sessionId ? { sessionId } : {}),
    createdAt: new Date(d.now?.() ?? Date.now()).toISOString(),
  };
  await d.store.put("bank_receipts", pkey(userId, mine.requestId), receipt);
  if (state === "completed") await d.store.put("bank_payees", payeeKey(mine.mode, userId, mine.bankCode, mine.accountNumber), { at: receipt.createdAt });
  return { ok: true as const, receipt, spoken: spokenFor(receipt) };
}

async function statusInner(d: BankDeps, userId: string, body: { requestId?: unknown }) {
  if (typeof body.requestId !== "string") return { ok: false as const, reason: "not_found" as string };
  const key = pkey(userId, body.requestId);
  const r = await d.store.get<BankReceipt>("bank_receipts", key);
  if (!r || r.userId !== userId) return { ok: false as const, reason: "not_found" as string };
  if (r.state !== "completed") {
    try {
      const s = await d.rail.transferStatus({ paymentReference: r.requestId });
      if (s.state === "completed") r.state = "completed";
      else if (s.state === "failed" || s.state === "reversed") {
        await d.store.delete("bank_receipts", key);
        if (d.env) await releaseSpend(d.store, userId, r.requestId);
        return { ok: false as const, reason: s.state as string };
      } else r.state = "processing";
      if (s.sessionId) r.sessionId = s.sessionId;
      await d.store.put("bank_receipts", key, r);
    } catch {
      // The bank did not answer: keep the receipt as it was.
    }
  }
  return { ok: true as const, receipt: r, spoken: spokenFor(r) };
}

const failFields = (reason: string): AuditFields => ({ outcome: "fail", reason: /^[a-z_]{1,40}$/.test(reason) ? reason : "unknown" });

async function audited<R extends { ok: boolean }>(d: BankDeps, userId: string, event: string, run: () => Promise<R>, describe: (r: R) => AuditFields): Promise<R> {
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

export const startBankPayment = (d: BankDeps, userId: string, body: { bankCode?: unknown; accountNumber?: unknown; amountMinor?: unknown }) =>
  audited(d, userId, "bank_start", () => startInner(d, userId, body), (r) => (r.ok ? { outcome: "ok", requestId: r.requestId, asset: "NGN", amountMinor: r.debit.value } : failFields(r.reason)));

export const finishBankPayment = (d: BankDeps, userId: string, body: { requestId?: unknown; proof?: unknown; newPayeeConfirmed?: unknown }) =>
  audited(d, userId, "bank_finish", () => finishInner(d, userId, body), (r) => (r.ok ? { outcome: "ok", receiptId: r.receipt.id, method: r.receipt.method, asset: "NGN", amountMinor: r.receipt.amount.value, requestId: r.receipt.requestId } : failFields(r.reason)));

export const statusBankPayment = (d: BankDeps, userId: string, body: { requestId?: unknown }) =>
  audited(d, userId, "bank_status", () => statusInner(d, userId, body), (r) => (r.ok ? { outcome: "ok", requestId: r.receipt.requestId } : failFields(r.reason)));
