// "Your money, offline": questions about the person's own receipts, answered from the copy kept on this device.
// Gemini Nano (on this device) only picks WHICH question was asked, as one constrained answer:
//   spent_week | paid_person:<contact id> | last_receipt | none
// Plain rules do the same when Nano is missing, busy, slow or answers anything else. The ANSWER is always a template
// built by code from the saved receipts (integer minor units, spoken-amount helpers); model text never reaches it.
import { speakPlain, sameAsset, type Amount } from "../money";
import { mondayStartMs } from "../ui/summary";
import { spokenSecret } from "./tripwire";
import { isPlainPaymentCommand } from "./scamcheck";
import { orAfter } from "./timeout";
import type { Contact } from "./crosscheck";

export type MoneyIntent = { kind: "spent_week" } | { kind: "paid_person"; contactId: string } | { kind: "last_receipt" } | { kind: "none" };
export interface MoneyReceipt {
  id: string;
  payeeName: string;
  debit: Amount;
  createdAt: string;
  simulated: boolean;
}

export const MONEY_QA_MS = 2_500;
const NOT_THIS_WEEK = /\b(last week|last month|this month|month|year|today|yesterday|last year)\b/i;
const MONEYISH = /\b(spen[dt]|spending|paid|pay|receipts?|payments?|week|last|latest|did|have i|how much|money|sent)\b/i;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Plain rules. A payment command ("send 2000 naira to Tunde") is never a money question. */
export function moneyRules(text: string, contacts: Contact[]): MoneyIntent {
  const t = text.normalize("NFKC");
  if (/\b(send|transfer|abeg)\b/i.test(t) || /\bpay\s+(?:[\d₦]|\w+\s+\d)/i.test(t)) return { kind: "none" };
  const named = contacts.filter((c) => new RegExp(`\\b${esc(c.name)}\\b`, "i").test(t));
  if (named.length === 1 && /\b(did i|have i|when did i|did we|last (?:paid|pay|sent))\b[^]*\b(pay|paid|send|sent|give|gave)\b|\blast (?:paid|pay|sent)\b/i.test(t)) return { kind: "paid_person", contactId: named[0].id };
  if (/\b(last|latest|recent|previous)\s+(receipt|payment)\b|\bread\b.*\breceipt\b/i.test(t)) return { kind: "last_receipt" };
  if (/\b(spen[dt]|spending|paid out)\b/i.test(t) && !NOT_THIS_WEEK.test(t) && /\b(did i|have i|i)\b/i.test(t)) return { kind: "spent_week" };
  return { kind: "none" };
}

/** Strict: exactly one of the listed answers; a person id must be a saved contact. Anything else is null. */
export function parseMoneyAnswer(raw: string, contacts: Contact[]): MoneyIntent | null {
  const w = String(raw).trim().replace(/^["'`]+|["'`.!]+$/g, "").trim();
  if (w === "spent_week" || w === "last_receipt" || w === "none") return { kind: w };
  const m = /^paid_person:([A-Za-z0-9_-]{1,20})$/.exec(w);
  return m && contacts.some((c) => c.id === m[1]) ? { kind: "paid_person", contactId: m[1] } : null;
}

export function moneyPrompt(said: string, contacts: Contact[]): string {
  const people = contacts.map((c) => `${c.id} = ${c.name}`).join("; ");
  return (
    "You help a person with their own payment history in a payment app. Decide which question the sentence asks. " +
    "Give one answer, exactly one of these, and nothing else: " +
    "spent_week (how much they spent or paid this week), " +
    "paid_person:<id> (whether or when they paid one saved person; use that person's id), " +
    "last_receipt (read their last receipt or last payment), " +
    "none (anything else, including sending money).\n" +
    `Saved people: ${people}\nSentence: ${said}\nAnswer:`
  );
}

export interface MoneyDeps {
  contacts: Contact[];
  deviceAvailable: boolean;
  onDevice: (prompt: string) => Promise<string>;
  onDeviceBusy?: () => boolean;
  timeoutMs?: number;
}
export type MoneyReading = { intent: MoneyIntent; source: "on_device" | "rules" };

export async function moneyIntent(said: string, d: MoneyDeps): Promise<MoneyReading> {
  if (spokenSecret(said).tripped) return { intent: { kind: "none" }, source: "rules" }; // no model sees it
  const rules = moneyRules(said, d.contacts);
  // Nano is asked only about sentences that could be a history question: it is one slow call we do not spend on payments or small talk.
  if (!d.deviceAvailable || d.onDeviceBusy?.() || (rules.kind === "none" && (isPlainPaymentCommand(said) || !MONEYISH.test(said)))) return { intent: rules, source: "rules" };
  const raw = await orAfter<string | null>(d.onDevice(moneyPrompt(said, d.contacts)), d.timeoutMs ?? MONEY_QA_MS, null);
  const nano = raw === null ? null : parseMoneyAnswer(raw, d.contacts);
  if (!nano) return { intent: rules, source: "rules" };
  if (nano.kind === "none" && rules.kind !== "none") return { intent: rules, source: "rules" };
  return { intent: nano, source: "on_device" };
}

const NOTHING = "There are no payments saved on this device yet.";
const byNewest = (r: MoneyReceipt[]) => [...r].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
const dateWords = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
const simNote = (r: MoneyReceipt[]) => (r.every((x) => x.simulated) ? " These were simulated payments, no real money moved." : r.some((x) => x.simulated) ? " Some of these were simulated, with no real money moved." : "");

/** The sentence to say, built from our own data. `names` are the people it mentions (for the voice's name check). */
export function moneyAnswer(intent: MoneyIntent, receipts: MoneyReceipt[], now: number, contacts: Contact[]): { text: string; names: string[] } {
  if (intent.kind === "none") return { text: "", names: [] };
  if (receipts.length === 0) return { text: NOTHING, names: [] };
  const sorted = byNewest(receipts);

  if (intent.kind === "spent_week") {
    const from = mondayStartMs(now);
    const week = sorted.filter((r) => {
      const t = Date.parse(r.createdAt);
      return !Number.isNaN(t) && t >= from && t <= now;
    });
    if (week.length === 0) return { text: "You have not paid anyone this week.", names: [] };
    const sums: Amount[] = [];
    for (const r of week) {
      const s = sums.find((x) => sameAsset(x, r.debit));
      if (s) s.value = (BigInt(s.value) + BigInt(r.debit.value)).toString();
      else sums.push({ ...r.debit });
    }
    const n = week.length;
    return { text: `This week you paid ${sums.map(speakPlain).join(" and ")}, in ${n} payment${n === 1 ? "" : "s"}.${simNote(week)}`, names: [] };
  }

  if (intent.kind === "paid_person") {
    const who = contacts.find((c) => c.id === intent.contactId);
    if (!who) return { text: "I do not know that person.", names: [] };
    const hit = sorted.find((r) => r.payeeName.trim().toLowerCase() === who.name.toLowerCase());
    if (!hit) return { text: `I do not see a payment to ${who.name} on this device.`, names: [who.name] };
    return { text: `Yes. Your last payment to ${who.name} was ${speakPlain(hit.debit)} on ${dateWords(hit.createdAt)}.${hit.simulated ? " It was a simulated payment, no real money moved." : ""}`, names: [who.name] };
  }

  const last = sorted[0];
  return { text: `Your last payment was ${speakPlain(last.debit)} to ${last.payeeName}, on ${dateWords(last.createdAt)}.${last.simulated ? " It was a simulated payment, no real money moved." : ""}`, names: [last.payeeName] };
}
