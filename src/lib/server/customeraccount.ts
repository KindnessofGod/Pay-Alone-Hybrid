// Opening a customer's bank account, in the customer's OWN name, at Safe Haven Microfinance Bank.
// Pay Alone never holds or pools money: each customer gets a sub-account with autoSweep off.
//   startOpenAccount   consent first; identity number (typed on the keypad, never spoken to a model) is checked
//                      by the bank, which sends a code to the customer's phone. The fee is paid from our
//                      business account.
//   finishOpenAccount  the code is checked by the bank, then the account is opened and its number read back
//                      from OUR template.
// Stored: account id and number, last 4 digits of the identity number, verification id, mode. The full identity
// number and the code are never stored or logged; the phone and email are only kept sealed until the account
// is open. An HMAC of the identity number (keyed with APP_SECRET) stops one number opening two Pay Alone accounts.
import type { SafeHaven } from "../rails/safehaven";
import { SafeHavenError } from "../rails/safehaven";
import { open, randomToken, seal, sign } from "../secret";
import type { Store } from "../store";
import { audit, type AuditFields } from "./audit";
import { lagosDay } from "./moneylimits";

export const CONSENT_VERSION = "2026-12-05";
export const PENDING_MS = 15 * 60_000;
export const MAX_CHECKS_PER_DAY = 3;
export const MAX_CODE_TRIES = 5;

export interface AccountDeps {
  store: Store;
  rail: Pick<SafeHaven, "initiateVerification" | "validateVerification" | "createSubAccount">;
  mode: "sandbox" | "live";
  /** Our business account at Safe Haven: pays the identity-check fee. Never a customer's money. */
  businessAccount: string;
  baseUrl: string;
  /** Where Safe Haven sends this account's credit alerts. Unset = the dashboard webhook. */
  callbackUrl?: string;
  /** Only after Safe Haven agrees: a domain with no inbox, used when a customer has no email address. */
  noEmailDomain?: string;
  now?: () => number;
}

export interface CustomerAccount {
  userId: string;
  mode: "sandbox" | "live";
  accountId: string;
  accountNumber: string;
  accountName: string;
  idType: "BVN" | "NIN";
  idLast4: string;
  verificationId: string;
  consentVersion: string;
  createdAt: string;
}

interface Pending {
  userId: string;
  mode: "sandbox" | "live";
  idType: "BVN" | "NIN";
  idMac: string;
  idLast4: string;
  verificationId: string;
  phoneSealed: string;
  emailSealed: string;
  tries: number;
  state: "code_sent" | "outcome_unknown";
  createdAt: number;
}

const ckey = (mode: string, userId: string) => `${mode}|${userId}`;
const idMacOf = (mode: string, idType: string, n: string) => sign(`identity|${mode}|${idType}|${n}`);

/** Spoken and shown before anything starts. The customer presses 1 to agree. */
export function consentText(a: { supportNumber: string }): string {
  return [
    "Before we open your account, please listen.",
    "Your money will be held by Safe Haven Microfinance Bank, a licensed bank, in an account in your own name.",
    "Pay Alone never holds your money. Pay Alone only sends the instructions you approve.",
    "You can spend up to 50,000 naira a day at first.",
    "We will check your Bank Verification Number or National Identification Number with the bank, and the bank will send a code to your phone.",
    "We keep only the last 4 digits of that number.",
    `For help, call or WhatsApp ${a.supportNumber}.`,
    "Press 1 to agree, or 2 to stop.",
  ].join(" ");
}

export const spellDigits = (s: string) => s.split("").join(" ");

export async function customerAccountOf(store: Store, userId: string, mode: "sandbox" | "live" = "sandbox"): Promise<CustomerAccount | null> {
  return store.get<CustomerAccount>("bank_customers", ckey(mode, userId));
}

type StartResult = { ok: true; spoken: string } | { ok: false; reason: string };

async function startInner(d: AccountDeps, userId: string, b: Record<string, unknown>): Promise<StartResult> {
  const now = d.now?.() ?? Date.now();
  if (b.consent !== CONSENT_VERSION) return { ok: false, reason: "consent_needed" };
  if (await customerAccountOf(d.store, userId, d.mode)) return { ok: false, reason: "already_open" };
  const old = await d.store.get<Pending>("bank_onboarding", ckey(d.mode, userId));
  if (old?.state === "outcome_unknown") return { ok: false, reason: "being_checked" };

  const { idType, idNumber, phone } = b;
  if (idType !== "BVN" && idType !== "NIN") return { ok: false, reason: "bad_id_type" };
  if (typeof idNumber !== "string" || !/^\d{11}$/.test(idNumber)) return { ok: false, reason: "bad_id_number" };
  if (typeof phone !== "string" || !/^0[789]\d{9}$/.test(phone)) return { ok: false, reason: "bad_phone" };
  let email = typeof b.email === "string" ? b.email.trim() : "";
  if (email && !/^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i.test(email)) return { ok: false, reason: "bad_email" };
  if (!email) {
    if (!d.noEmailDomain) return { ok: false, reason: "email_needed" };
    email = `c-${randomToken(8).toLowerCase().replace(/[^a-z0-9]/g, "")}@${d.noEmailDomain}`;
  }

  const idMac = idMacOf(d.mode, idType, idNumber);
  const owner = await d.store.get<{ userId: string }>("bank_ids", idMac);
  if (owner && owner.userId !== userId) return { ok: false, reason: "identity_in_use" };

  const day = lagosDay(now);
  const allowed = await d.store.update<{ day: string; count: number }, boolean>("bank_idchecks", ckey(d.mode, userId), (cur) => {
    const count = cur && cur.day === day ? cur.count : 0;
    if (count >= MAX_CHECKS_PER_DAY) return { doc: cur, result: false };
    return { doc: { day, count: count + 1 }, result: true };
  });
  if (!allowed) return { ok: false, reason: "too_many_checks" };

  let verificationId: string;
  try {
    ({ verificationId } = await d.rail.initiateVerification({ type: idType, number: idNumber, debitAccountNumber: d.businessAccount }));
  } catch (e) {
    if (e instanceof SafeHavenError) return { ok: false, reason: e.kind === "rejected" ? "identity_not_found" : "bank_unreachable" };
    throw e;
  }
  const p: Pending = {
    userId,
    mode: d.mode,
    idType,
    idMac,
    idLast4: idNumber.slice(-4),
    verificationId,
    phoneSealed: seal(`+234${phone.slice(1)}`),
    emailSealed: seal(email),
    tries: 0,
    state: "code_sent",
    createdAt: now,
  };
  await d.store.put("bank_onboarding", ckey(d.mode, userId), p);
  return { ok: true, spoken: "The bank has sent a code to the phone number linked to your identity number. Type the code on the keypad, then press Enter." };
}

type FinishResult =
  | { ok: true; accountNumber: string; accountName: string; spoken: string }
  | { ok: false; reason: string; triesLeft?: number };

async function finishInner(d: AccountDeps, userId: string, b: Record<string, unknown>): Promise<FinishResult> {
  const now = d.now?.() ?? Date.now();
  const k = ckey(d.mode, userId);
  const p = await d.store.get<Pending>("bank_onboarding", k);
  if (!p) return { ok: false, reason: "start_again" };
  if (p.state === "outcome_unknown") return { ok: false, reason: "being_checked" };
  if (now - p.createdAt > PENDING_MS) {
    await d.store.delete("bank_onboarding", k);
    return { ok: false, reason: "start_again" };
  }
  const { otp, idNumber } = b;
  if (typeof idNumber !== "string" || idMacOf(d.mode, p.idType, idNumber) !== p.idMac) return { ok: false, reason: "start_again" };
  if (typeof otp !== "string" || !/^\d{4,8}$/.test(otp)) return { ok: false, reason: "bad_code" };

  try {
    await d.rail.validateVerification({ verificationId: p.verificationId, type: p.idType, otp });
  } catch (e) {
    if (!(e instanceof SafeHavenError)) throw e;
    if (e.kind !== "rejected") return { ok: false, reason: "bank_unreachable" };
    const left = await d.store.update<Pending, number>("bank_onboarding", k, (cur) => {
      if (!cur) return { doc: null, result: 0 };
      const tries = cur.tries + 1;
      return tries >= MAX_CODE_TRIES ? { doc: null, result: 0 } : { doc: { ...cur, tries }, result: MAX_CODE_TRIES - tries };
    });
    return left > 0 ? { ok: false, reason: "wrong_code", triesLeft: left } : { ok: false, reason: "start_again" };
  }

  // Claim the identity number for this user before opening, so two users cannot race for it.
  const claimed = await d.store.update<{ userId: string }, boolean>("bank_ids", p.idMac, (cur) => {
    if (cur && cur.userId !== userId) return { doc: cur, result: false };
    return { doc: { userId }, result: true };
  });
  if (!claimed) return { ok: false, reason: "identity_in_use" };

  let acct;
  try {
    acct = await d.rail.createSubAccount({
      phoneNumber: open(p.phoneSealed),
      emailAddress: open(p.emailSealed),
      externalReference: `pa_${d.mode}_${randomToken(9)}`,
      identityType: p.idType,
      identityNumber: idNumber,
      identityId: p.verificationId,
      ...(d.callbackUrl ? { callbackUrl: d.callbackUrl } : {}),
    });
  } catch (e) {
    if (!(e instanceof SafeHavenError)) throw e;
    if (e.kind === "outcome_unknown") {
      await d.store.put("bank_onboarding", k, { ...p, state: "outcome_unknown" as const });
      return { ok: false, reason: "outcome_unknown" };
    }
    return { ok: false, reason: e.kind === "rejected" ? "bank_refused" : "bank_unreachable" };
  }
  const rec: CustomerAccount = {
    userId,
    mode: d.mode,
    accountId: acct.accountId,
    accountNumber: acct.accountNumber,
    accountName: acct.accountName,
    idType: p.idType,
    idLast4: p.idLast4,
    verificationId: p.verificationId,
    consentVersion: CONSENT_VERSION,
    createdAt: new Date(now).toISOString(),
  };
  await d.store.put("bank_customers", k, rec);
  await d.store.put("bank_accounts_by_id", `${d.mode}|${acct.accountId}`, { userId });
  await d.store.delete("bank_onboarding", k);
  const sandbox = d.mode === "sandbox" ? " This is the Safe Haven sandbox, so it is play money only." : "";
  return {
    ok: true,
    accountNumber: acct.accountNumber,
    accountName: acct.accountName,
    spoken: `Your account is open at Safe Haven Microfinance Bank, in your own name. Your account number is ${spellDigits(acct.accountNumber)}. I will say it again: ${spellDigits(acct.accountNumber)}. People can send money to this number.${sandbox} Press Enter to continue.`,
  };
}

const fail = (reason: string): AuditFields => ({ outcome: "fail", reason: /^[a-z_]{1,40}$/.test(reason) ? reason : "unknown" });

async function audited<R extends { ok: boolean; reason?: string }>(d: AccountDeps, userId: string, event: string, run: () => Promise<R>): Promise<R> {
  const t0 = Date.now();
  try {
    const r = await run();
    await audit(d.store, userId, event, { ...(r.ok ? { outcome: "ok" } : fail(r.reason ?? "unknown")), money: d.mode, ms: Date.now() - t0 });
    return r;
  } catch (e) {
    await audit(d.store, userId, event, { ...fail("server_error"), ms: Date.now() - t0 });
    throw e;
  }
}

export const startOpenAccount = (d: AccountDeps, userId: string, body: Record<string, unknown>) => audited(d, userId, "account_open_start", () => startInner(d, userId, body));
export const finishOpenAccount = (d: AccountDeps, userId: string, body: Record<string, unknown>) => audited(d, userId, "account_open_finish", () => finishInner(d, userId, body));
