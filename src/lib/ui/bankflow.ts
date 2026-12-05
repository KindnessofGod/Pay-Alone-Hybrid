// The bank card as a pure state machine. Nothing here touches the network, the screen or the voice: the card feeds in
// keys and server answers, and gets back the next state, the sentence to speak, and (sometimes) one thing to ask the
// server. The identity number, the one-time code and the PIN are never stored here: for those steps the card passes
// only how many characters were typed, and keeps the characters itself in a ref until the server call is made.
import { parseMajor, toMajorString } from "@/lib/money";
import { bankMessage } from "./bankmessages";

export type Step =
  | "home" | "consent" | "idType" | "idNumber" | "phone" | "email" | "waiting" | "code" | "opened"
  | "arrivals" | "loading" | "bankChoice" | "bankName" | "bankPick" | "acct" | "amount" | "sending" | "newPayee" | "approve" | "result"
  | "billKind" | "provider" | "bundle" | "billTarget" | "billAmount";

/** The step names the browser may report as `stage` (clientaudit.ts / audit.ts accept exactly these). */
export const BANK_STAGES: readonly Step[] = [
  "home", "consent", "idType", "idNumber", "phone", "email", "waiting", "code", "opened", "arrivals", "loading", "bankChoice", "bankName", "bankPick",
  "acct", "amount", "sending", "newPayee", "approve", "result", "billKind", "provider", "bundle", "billTarget", "billAmount",
];

export type BillKind = "airtime" | "data" | "cabletv" | "utility";
export interface Bank { name: string; code: string }
export interface Bundle { bundleCode: string; name: string; amountMinor: string; duration: string }
export interface Provider { id: string; name: string; bundles: Bundle[] }
export interface Quote { requestId: string; challenge: string; readBack: string; newPayee: boolean; hasPasskey: boolean }

export interface BankState {
  step: Step;
  mode: "sandbox" | "live";
  hasAccount: boolean;
  consentVersion: string;
  consentText: string | null;
  flow: "open" | "arrivals" | "send" | "bills" | null;
  idType?: "BVN" | "NIN";
  phone: string;
  email: string;
  emailRequired: boolean;
  banks: Bank[];
  matches: Bank[];
  bankCode: string;
  accountNumber: string;
  amountMinor: string;
  billKind?: BillKind;
  providers: Provider[];
  provider?: Provider;
  bundle?: Bundle;
  target: string;
  quote: Quote | null;
  newPayeeOk: boolean;
  canCheck: boolean;
  /** A line from the server or from bankmessages that the current step speaks and shows. */
  message: string;
}

export type ResultOf = "openStart" | "openFinish" | "arrivals" | "banks" | "sendStart" | "providers" | "billStart" | "pay" | "check";
export interface Res { ok: boolean; reason?: string; triesLeft?: number; challenge?: string; spoken?: string; [k: string]: unknown }
export type Ev =
  | { type: "key"; key: string }
  | { type: "enter"; len: number; text?: string }
  | { type: "escape" }
  | { type: "result"; of: ResultOf; res: Res }
  | { type: "fingerprintFailed" };
export type Effect =
  | { kind: "openStart" } | { kind: "openFinish" } | { kind: "arrivals" } | { kind: "banks" } | { kind: "sendStart" }
  | { kind: "providers"; billKind: BillKind } | { kind: "billStart" } | { kind: "pay"; method: "pin" | "passkey" } | { kind: "check" } | { kind: "close" };
export interface Out { state: BankState; say: string; effect?: Effect }

export function initialState(s: { mode: "sandbox" | "live"; hasAccount: boolean; consentVersion: string; consentText: string | null }): BankState {
  return {
    step: "home", mode: s.mode, hasAccount: s.hasAccount, consentVersion: s.consentVersion, consentText: s.consentText, flow: null,
    phone: "", email: "", emailRequired: false, banks: [], matches: [], bankCode: "", accountNumber: "", amountMinor: "", providers: [], target: "",
    quote: null, newPayeeOk: false, canCheck: false, message: "",
  };
}

// ---- who is on the card ----
const TOP: { label: string; re: RegExp }[] = [
  { label: "Access", re: /^access bank/i },
  { label: "GTBank (Guaranty Trust)", re: /guaranty trust|^gtbank|^gtb\b/i },
  { label: "First Bank", re: /^first bank/i },
  { label: "UBA", re: /united bank for africa|^uba\b/i },
  { label: "Zenith", re: /^zenith/i },
  { label: "Opay", re: /opay/i },
  { label: "Moniepoint", re: /moniepoint/i },
  { label: "Palmpay", re: /palmpay/i },
];
export function topBanks(banks: Bank[]): { label: string; code: string }[] {
  const out: { label: string; code: string }[] = [];
  for (const t of TOP) {
    const b = banks.find((x) => t.re.test(x.name));
    if (b) out.push({ label: t.label, code: b.code });
  }
  return out;
}

export type EntryKind = "none" | "digits" | "amount" | "text";
export function entryKind(step: Step): EntryKind {
  if (step === "idNumber" || step === "phone" || step === "code" || step === "acct" || step === "billTarget" || step === "approve") return "digits";
  if (step === "amount" || step === "billAmount") return "amount";
  if (step === "bankName" || step === "email") return "text";
  return "none";
}
/** Steps whose characters the card keeps in a ref and passes on as a count only. */
export function isSecret(step: Step): boolean {
  return step === "idNumber" || step === "code" || step === "approve";
}
export function keepsIdNumber(step: Step): boolean {
  return step === "phone" || step === "email" || step === "waiting" || step === "code";
}
const isWait = (s: Step) => s === "waiting" || s === "loading" || s === "sending";

// ---- what each step shows and says ----
export interface Option { key: string; label: string }
export interface StepView { title: string; prompt: string; options: Option[]; main: string | null; back: boolean; entry: EntryKind; secret: boolean; badge: string }

const KIND_LABEL: Record<BillKind, string> = { airtime: "Airtime", data: "Data", cabletv: "Cable TV", utility: "Electricity" };
const KINDS: BillKind[] = ["airtime", "data", "cabletv", "utility"];
const nairaWords = (kobo: string) => toMajorString(kobo, 2).replace(/\.00$/, "");
const bundleLabel = (b: Bundle) => `${b.name}, ${nairaWords(b.amountMinor)} naira, ${b.duration}`;
const BACK = { key: "0", label: "Back" };
const ID_LABEL = (s: BankState) => s.idType ?? "identity number";

function targetWord(s: BankState): string {
  return s.billKind === "cabletv" ? "card number" : s.billKind === "utility" ? "meter number" : "phone number";
}

export function describeStep(s: BankState): StepView {
  const badge = s.mode === "live" ? "REAL MONEY" : "SANDBOX: play money";
  const v = (title: string, prompt: string, o: Partial<Pick<StepView, "options" | "main" | "back">> = {}): StepView => ({
    title, prompt, options: o.options ?? [], main: o.main ?? null, back: o.back ?? false, entry: entryKind(s.step), secret: isSecret(s.step), badge,
  });
  switch (s.step) {
    case "home": {
      const options: Option[] = [];
      if (!s.hasAccount) options.push({ key: "1", label: "Open my account" });
      options.push({ key: "2", label: "Did my money arrive" }, { key: "3", label: "Send to a bank account" }, { key: "4", label: "Airtime, data, TV or electricity" }, BACK);
      return v("Bank account", s.hasAccount ? "Bank account." : "Bank account. You do not have an account yet.", { options });
    }
    case "consent":
      return v("Before we start", s.consentText ?? "Opening an account is not ready yet.", { main: "I agree", back: true });
    case "idType":
      return v("Which number", "Which number will you use to open it?", { options: [{ key: "1", label: "BVN" }, { key: "2", label: "NIN" }, BACK] });
    case "idNumber":
      return v(`Type your ${ID_LABEL(s)}`, `Type your ${ID_LABEL(s)} on the keys. It has 11 digits. Never say it out loud.`, { main: "Continue", back: true });
    case "phone":
      return v("Your phone number", "Type your phone number on the keys. It starts with 0 and has 11 digits.", { main: "Continue", back: true });
    case "email":
      return v("Your email", s.emailRequired ? "The bank needs your email address. Type it, then continue." : "Type your email address, or skip it.", { main: s.emailRequired ? "Continue" : "Continue or skip", back: true });
    case "waiting":
      return v("Please wait", "One moment, I'm checking with the bank.");
    case "code":
      return v("Your code", s.message || "Type the code the bank sent you on the keys. Never say it out loud.", { main: "Continue", back: true });
    case "opened":
      return v("Account open", s.message || "Your account is open.", { main: "Done" });
    case "arrivals":
      return v("Did my money arrive", s.message || "Here is what the bank says.", { main: "Done" });
    case "loading":
      return v("Please wait", "One moment, I'm checking with the bank.");
    case "sending":
      return v("Please wait", "One moment, I'm checking with the server.");
    case "bankChoice": {
      const options: Option[] = topBanks(s.banks).map((b, i) => ({ key: String(i + 1), label: b.label }));
      options.push({ key: "9", label: "Type the bank's name" }, BACK);
      return v("Which bank", "Which bank is the account in?", { options });
    }
    case "bankName":
      return v("Bank name", "Type part of the bank's name, then continue.", { main: "Find bank", back: true });
    case "bankPick":
      return v("Pick the bank", "Which of these banks?", { options: [...s.matches.slice(0, 9).map((b, i) => ({ key: String(i + 1), label: b.name })), BACK] });
    case "acct":
      return v("Account number", "Type the 10 digit account number on the keys.", { main: "Continue", back: true });
    case "amount":
      return v("Amount in naira", "Type the amount in naira on the keys. Use a point for kobo.", { main: "Check the name", back: true });
    case "newPayee":
      return v("New person", `${s.quote?.readBack ?? ""} You have not sent to this person before.`.trim(), { options: [{ key: "1", label: "Confirm this new person" }, BACK] });
    case "approve":
      return v("Approve", `${s.quote?.readBack ?? "Please check this payment."} ${s.quote?.hasPasskey ? "Press Enter with nothing typed to use your fingerprint, or type your PIN on the keys." : "Type your PIN on the keys."} Never say it out loud.`.trim(), { main: "Approve", back: true });
    case "result":
      return v("Result", s.message || "That is finished.", { options: s.canCheck ? [{ key: "3", label: "Check again" }] : [], main: "Go back" });
    case "billKind":
      return v("What to buy", "What do you want to buy?", { options: [...KINDS.map((k, i) => ({ key: String(i + 1), label: KIND_LABEL[k] })), BACK] });
    case "provider":
      return v("Which company", "Which company?", { options: [...s.providers.slice(0, 9).map((p, i) => ({ key: String(i + 1), label: p.name })), BACK] });
    case "bundle":
      return v("Which bundle", "Which one?", { options: [...(s.provider?.bundles ?? []).slice(0, 9).map((b, i) => ({ key: String(i + 1), label: bundleLabel(b) })), BACK] });
    case "billTarget":
      return v(`Type the ${targetWord(s)}`, `Type the ${targetWord(s)} on the keys.`, { main: "Continue", back: true });
    case "billAmount":
      return v("Amount in naira", "Type the amount in naira on the keys. Use a point for kobo.", { main: "Continue", back: true });
  }
}

/** The whole sentence for a step: the prompt, then every key, with the same labels as the buttons. */
export function spokenOf(s: BankState): string {
  const d = describeStep(s);
  const parts = [d.prompt];
  for (const o of d.options) parts.push(`Press ${o.key} for ${o.label}.`);
  if (d.main) parts.push(`Press Enter for ${d.main}.`);
  if (d.back) parts.push("Press Escape for Back.");
  if (!d.main && !d.options.length && !isWait(s.step)) parts.push("Press Enter to go on.");
  return parts.join(" ");
}

// ---- request bodies (the card calls these; secrets are passed in by the card) ----
export function openBody(s: BankState, idNumber: string): Record<string, string> {
  return { consent: s.consentVersion, idType: s.idType ?? "BVN", idNumber, phone: s.phone, ...(s.email ? { email: s.email } : {}) };
}
export function sendBody(s: BankState): { bankCode: string; accountNumber: string; amountMinor: string } {
  return { bankCode: s.bankCode, accountNumber: s.accountNumber, amountMinor: s.amountMinor };
}
export function billBody(s: BankState): Record<string, string> {
  const kind = s.billKind ?? "airtime";
  const b: Record<string, string> = { kind, categoryId: s.provider?.id ?? "" };
  if (s.bundle) b.bundleCode = s.bundle.bundleCode;
  if (kind === "cabletv") b.cardNumber = s.target;
  else if (kind === "utility") b.meterNumber = s.target;
  else b.phone = s.target;
  if (!s.bundle && s.amountMinor) b.amountMinor = s.amountMinor;
  return b;
}

// ---- transitions ----
const go = (s: BankState, step: Step, patch: Partial<BankState> = {}): Out => {
  const state = { ...s, ...patch, step };
  return { state, say: spokenOf(state) };
};
const stay = (s: BankState, say: string): Out => ({ state: s, say });
const reset = (s: BankState): BankState => ({ ...s, flow: null, idType: undefined, phone: "", email: "", emailRequired: false, banks: [], matches: [], bankCode: "", accountNumber: "", amountMinor: "", billKind: undefined, providers: [], provider: undefined, bundle: undefined, target: "", quote: null, newPayeeOk: false, canCheck: false, message: "" });
const home = (s: BankState, say?: string): Out => {
  const state = { ...reset(s), step: "home" as Step };
  return { state, say: say ? `${say} ${spokenOf(state)}` : spokenOf(state) };
};
const endWith = (s: BankState, line: string, canCheck = false): Out => {
  const state = { ...s, step: "result" as Step, message: line, canCheck, quote: null };
  return { state, say: line };
};
const WAIT_SAY = (s: BankState) => `One moment please. ${isWait(s.step) ? "I am still working on it." : ""}`.trim();

function back(s: BankState): Out {
  switch (s.step) {
    case "home": return { state: s, say: "Closing the bank card.", effect: { kind: "close" } };
    case "consent": case "arrivals": case "opened": case "result": case "bankChoice": case "billKind": case "newPayee": case "approve": return home(s);
    case "code": return home(s, "Okay. I stopped before opening anything.");
    case "idType": return go(s, "consent");
    case "idNumber": return go(s, "idType");
    case "phone": return go(s, "idNumber");
    case "email": return go(s, "phone");
    case "bankName": return go(s, "bankChoice");
    case "bankPick": return go(s, "bankName");
    case "acct": return go(s, "bankChoice");
    case "amount": return go(s, "acct");
    case "provider": return go(s, "billKind");
    case "bundle": return go(s, "provider");
    case "billTarget": return go(s, s.billKind === "data" || s.billKind === "cabletv" ? "bundle" : "provider");
    case "billAmount": return go(s, "billTarget");
    default: return stay(s, WAIT_SAY(s));
  }
}

const NUMBER_ONLY = /^\d+$/;
const phoneOk = (t: string) => /^0\d{10}$/.test(t);
const emailOk = (t: string) => t.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t);
const nudge = (s: BankState) => stay(s, `That key does nothing here. ${spokenOf(s)}`);

function afterProvider(s: BankState, p: Provider): Out {
  if (s.billKind === "data" || s.billKind === "cabletv") {
    if (!p.bundles.length) return endWith({ ...s, provider: p }, "That company has nothing to buy right now. Nothing was sent. Press Enter to go back.");
    return go(s, "bundle", { provider: p, bundle: undefined });
  }
  return go(s, "billTarget", { provider: p, bundle: undefined, target: "" });
}

function quoted(s: BankState, res: Res): Out {
  const q: Quote = {
    requestId: String(res.requestId ?? ""), challenge: String(res.challenge ?? ""), readBack: String(res.readBack ?? ""),
    newPayee: res.newPayee === true, hasPasskey: res.hasPasskey === true,
  };
  return go(s, q.newPayee && s.flow === "send" ? "newPayee" : "approve", { quote: q, newPayeeOk: false });
}

function receiptDone(s: BankState, res: Res): Out {
  const state = ((res.receipt as { state?: string } | undefined)?.state ?? "completed");
  const spoken = typeof res.spoken === "string" ? res.spoken : "It is done.";
  if (state === "completed") return endWith(s, `${spoken} Press Enter to go back.`);
  return endWith(s, `${spoken} Press 3 to check again, or press Enter to go back.`, true);
}

function result(s: BankState, of: ResultOf, res: Res): Out {
  const waitingFor: Partial<Record<ResultOf, Step[]>> = {
    openStart: ["waiting"], openFinish: ["waiting"], arrivals: ["loading"], banks: ["loading"], providers: ["loading"], check: ["loading"], sendStart: ["sending"], billStart: ["sending"], pay: ["sending"],
  };
  if (!waitingFor[of]?.includes(s.step)) return { state: s, say: "" };
  const fail = (reason: string) => res.reason ?? reason;
  switch (of) {
    case "openStart": {
      if (res.ok) return go(s, "code", { message: `${typeof res.spoken === "string" ? res.spoken : "A code was sent."} Type the code on the keys. Never say it out loud.` });
      const r = fail("bank_unreachable");
      const say = bankMessage(r);
      if (r === "bad_id_number" || r === "identity_not_found") return { state: { ...s, step: "idNumber" }, say };
      if (r === "bad_phone") return { state: { ...s, step: "phone" }, say };
      if (r === "bad_email") return { state: { ...s, step: "email" }, say };
      if (r === "email_needed") return { state: { ...s, step: "email", emailRequired: true }, say };
      if (r === "consent_needed") return { state: { ...s, step: "consent" }, say };
      return endWith(s, say);
    }
    case "openFinish": {
      if (res.ok) {
        const line = typeof res.spoken === "string" ? res.spoken : "Your account is open.";
        return go(s, "opened", { hasAccount: true, message: line });
      }
      const r = fail("bank_unreachable");
      if (r === "wrong_code" && (res.triesLeft ?? 1) > 0) return { state: { ...s, step: "code" }, say: bankMessage(r, { triesLeft: res.triesLeft }) };
      if (r === "bad_code") return { state: { ...s, step: "code" }, say: bankMessage(r) };
      return endWith(s, bankMessage(r, { triesLeft: res.triesLeft }));
    }
    case "arrivals": {
      if (res.ok) {
        const line = typeof res.spoken === "string" ? res.spoken : "I have nothing new to tell you.";
        return go(s, "arrivals", { message: line });
      }
      return endWith(s, bankMessage(fail("bank_unreachable")));
    }
    case "banks": {
      const banks = Array.isArray(res.banks) ? (res.banks as Bank[]) : [];
      if (res.ok && banks.length) return go(s, "bankChoice", { banks });
      return endWith(s, bankMessage(fail("bank_unreachable")));
    }
    case "providers": {
      const providers = Array.isArray(res.providers) ? (res.providers as Provider[]) : [];
      if (res.ok && providers.length) return go(s, "provider", { providers });
      if (res.ok) return endWith(s, "Nothing is on offer here right now. Nothing was sent. Press Enter to go back.");
      return endWith(s, bankMessage(fail("bank_unreachable")));
    }
    case "sendStart": case "billStart":
      return res.ok ? quoted(s, res) : endWith(s, bankMessage(fail("bank_unreachable")));
    case "pay": case "check": {
      if (res.ok) return receiptDone(s, res);
      const r = fail("bank_unreachable");
      if (of === "pay" && (r === "wrong" || r === "bad_passkey") && res.challenge && s.quote) {
        return { state: { ...s, step: "approve", quote: { ...s.quote, challenge: res.challenge } }, say: bankMessage(r, { triesLeft: res.triesLeft }) };
      }
      if (r === "confirm_new_payee") return { state: { ...s, step: "newPayee", newPayeeOk: false }, say: bankMessage(r) };
      return endWith(s, bankMessage(r, { triesLeft: res.triesLeft }));
    }
  }
}

export function reduce(s: BankState, ev: Ev): Out {
  if (ev.type === "result") return result(s, ev.of, ev.res);
  if (ev.type === "fingerprintFailed") {
    return s.step === "approve" || s.step === "sending" ? { state: { ...s, step: "approve" }, say: "The fingerprint did not work. Type your PIN on the keys, then press Enter." } : { state: s, say: "" };
  }
  if (ev.type === "escape") return back(s);
  if (isWait(s.step)) return stay(s, WAIT_SAY(s));
  if (ev.type === "key") return onKey(s, ev.key);
  return onEnter(s, ev.len, ev.text ?? "");
}

function onKey(s: BankState, k: string): Out {
  if (entryKind(s.step) !== "none") return stay(s, `That is not a menu. ${spokenOf(s)}`);
  const n = /^[0-9]$/.test(k) ? Number(k) : -1;
  if (n === 0) return back(s);
  switch (s.step) {
    case "home":
      if (n === 1 && !s.hasAccount) {
        if (!s.consentText) return endWith({ ...s, flow: "open" }, bankMessage("support_number_missing"));
        return go(s, "consent", { flow: "open", message: "" });
      }
      if (n === 2) return { state: { ...s, step: "loading", flow: "arrivals" }, say: "One moment, I'm checking with the bank.", effect: { kind: "arrivals" } };
      if (n === 3) return { state: { ...s, step: "loading", flow: "send" }, say: "One moment, I'm getting the list of banks.", effect: { kind: "banks" } };
      if (n === 4) return go(s, "billKind", { flow: "bills" });
      return nudge(s);
    case "consent":
      return n === 1 ? go(s, "idType") : nudge(s);
    case "idType":
      return n === 1 || n === 2 ? go(s, "idNumber", { idType: n === 1 ? "BVN" : "NIN" }) : nudge(s);
    case "bankChoice": {
      const top = topBanks(s.banks);
      if (n >= 1 && n <= top.length) return go(s, "acct", { bankCode: top[n - 1].code });
      if (n === 9) return go(s, "bankName");
      return nudge(s);
    }
    case "bankPick": {
      const m = s.matches.slice(0, 9)[n - 1];
      return m ? go(s, "acct", { bankCode: m.code }) : nudge(s);
    }
    case "newPayee":
      return n === 1 ? go(s, "approve", { newPayeeOk: true }) : nudge(s);
    case "result":
      if (n === 3 && s.canCheck) return { state: { ...s, step: "loading" }, say: "One moment, I'm checking with the bank.", effect: { kind: "check" } };
      return nudge(s);
    case "billKind": {
      const kind = KINDS[n - 1];
      if (!kind) return nudge(s);
      return { state: { ...s, step: "loading", billKind: kind, provider: undefined, bundle: undefined, amountMinor: "", target: "" }, say: "One moment, I'm getting the list.", effect: { kind: "providers", billKind: kind } };
    }
    case "provider": {
      const p = s.providers.slice(0, 9)[n - 1];
      return p ? afterProvider(s, p) : nudge(s);
    }
    case "bundle": {
      const b = (s.provider?.bundles ?? []).slice(0, 9)[n - 1];
      return b ? go(s, "billTarget", { bundle: b, target: "" }) : nudge(s);
    }
    default:
      return nudge(s);
  }
}

function onEnter(s: BankState, len: number, text: string): Out {
  const more = (line: string) => stay(s, line);
  switch (s.step) {
    case "home": return stay(s, spokenOf(s));
    case "consent": return go(s, "idType");
    case "idNumber":
      return len === 11 ? go(s, "phone") : more(`The ${ID_LABEL(s)} has 11 digits. Keep typing, then press Enter.`);
    case "phone":
      return phoneOk(text) ? go(s, "email", { phone: text }) : more("A phone number starts with 0 and has 11 digits. Type it again, then press Enter.");
    case "email": {
      const t = text.trim();
      if (!t) {
        if (s.emailRequired) return more("The bank needs an email address. Type it, then press Enter.");
        return { state: { ...s, step: "waiting", email: "" }, say: "One moment, I'm checking with the bank.", effect: { kind: "openStart" } };
      }
      if (!emailOk(t)) return more("That email address does not look right. Type it again, then press Enter. Or clear it and press Enter to skip.");
      return { state: { ...s, step: "waiting", email: t }, say: "One moment, I'm checking with the bank.", effect: { kind: "openStart" } };
    }
    case "code":
      return len >= 4 && len <= 8 ? { state: { ...s, step: "waiting" }, say: "One moment, I'm checking the code with the bank.", effect: { kind: "openFinish" } } : more("Type the code the bank sent you on the keys, then press Enter.");
    case "opened": case "arrivals": case "result": return home(s);
    case "bankName": {
      const q = text.trim().toLowerCase();
      const matches = q ? s.banks.filter((b) => b.name.toLowerCase().includes(q)).slice(0, 9) : [];
      if (!matches.length) return more("No bank has that name. Type part of the name again, then press Enter.");
      return go(s, "bankPick", { matches });
    }
    case "acct":
      return /^\d{10}$/.test(text) ? go(s, "amount", { accountNumber: text }) : more("A bank account number has 10 digits. Type it again, then press Enter.");
    case "amount": case "billAmount": {
      const kobo = NUMBER_ONLY.test(text.replace(/[,.]/g, "")) ? parseMajor(text, 2) : null;
      if (!kobo) return more("I could not use that amount. Type it in naira, like 500 or 1250.50, then press Enter.");
      const state: BankState = { ...s, step: "sending", amountMinor: kobo };
      return { state, say: "One moment, I'm checking with the server.", effect: { kind: s.step === "amount" ? "sendStart" : "billStart" } };
    }
    case "newPayee": return more(`Please confirm first. Press 1 for Confirm this new person, or press 0 for Back.`);
    case "approve": {
      if (len >= 4 && len <= 6) return { state: { ...s, step: "sending" }, say: "One moment, I'm checking with the server.", effect: { kind: "pay", method: "pin" } };
      if (len === 0 && s.quote?.hasPasskey) return { state: { ...s, step: "sending" }, say: "Use your fingerprint or Windows Hello now.", effect: { kind: "pay", method: "passkey" } };
      return more("Type your PIN on the keys, 4 to 6 digits, then press Enter.");
    }
    case "billTarget": {
      const kind = s.billKind;
      const ok = kind === "cabletv" || kind === "utility" ? /^\d{6,20}$/.test(text) : phoneOk(text);
      if (!ok) return more(kind === "cabletv" || kind === "utility" ? `Type the ${targetWord(s)} again on the keys, then press Enter.` : "A phone number starts with 0 and has 11 digits. Type it again, then press Enter.");
      if (kind === "data" || kind === "cabletv") return { state: { ...s, step: "sending", target: text }, say: "One moment, I'm checking with the server.", effect: { kind: "billStart" } };
      return go(s, "billAmount", { target: text });
    }
    default:
      return nudge(s);
  }
}
