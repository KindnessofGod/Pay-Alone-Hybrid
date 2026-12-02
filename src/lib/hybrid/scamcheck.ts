// Scam check, on the device. When the person says something that sounds like a scam situation, the app warns them
// in fixed words. Gemini Nano (on this device, no internet needed) may classify the sentence into ONE category word;
// plain rules do the same when Nano is missing, busy, slow or answers anything else. The warning is always one of our
// own sentences (scamWarning), never model text, and nothing here can approve or move money.
//   1. The spoken-secret tripwire runs first. If it trips, nothing happens here: the existing tripwire answers.
//   2. Nano gets the sentence (ONLY_ON_DEVICE, the cloud is never used) and must reply with one category word.
//   3. Anything else, or no answer within SCAM_CHECK_MS: the rules decide.
//   4. If Nano says "none" but the rules clearly see a scam, the rules win: a missed scam costs more than a false alarm.
import { spokenSecret } from "./tripwire";
import { orAfter } from "./timeout";

export const SCAM_CATEGORIES = ["secret_request", "impersonation", "pressure", "prize_fee", "helper_takeover", "none"] as const;
export type ScamCategory = (typeof SCAM_CATEGORIES)[number];
export type ScamResult = { category: ScamCategory; source: "on_device" | "rules" };

export const SCAM_CHECK_MS = 2_500;
export const SCAM_WARN_GAP_MS = 60_000;

const THIRD =
  /\b(someone|somebody|they|he|she|caller|man|woman|stranger|agent|officer|person|nephew|niece|uncle|aunty|auntie|neighbou?r|official|message|sms|text|email|called|phoned|said|says|told|tells)\b/i;
const SECRET_WORD = /\b(pin|password|passcode|otp|one[- ]time (?:code|password)|cvv|cvc|card number|verification code|security code|bvn|code|token)\b/i;
const NEG = /(?:\bnobody|\bno one|\bnever|\bnot|n['’]t)\s+(?:\w+\s+){0,2}(?:ask|asked|asks|call|called|share|shared|give|gave|tell|told|want|wanted|say|said|send|sent)\b/i;
const HELPER = /\b(?:give|hand|let|lend|bring)\s+(?:(?:him|her|them|me|us)\s+your|(?:him|her|them)\s+(?:my|the))\s+(?:\w+\s+(?:and\s+)?){0,2}(?:card|phone|pin|password|atm)\b/i;
const HELPER_WILL = /\b(?:card|pin|password)\b.*\b(?:he|she|they)(?:'ll|’ll| will| can)\s+(?:help|do it|sort|pay)/i;
// Someone's words quoted: "send me the code", "tell me your PIN"
const ASK_FOR = /\b(?:send|give|tell|share|read|forward)\s+(?:me|us|him|her|them)\s+(?:the\s+|your\s+|that\s+)?(?:\w+\s+){0,2}(?:pin|password|passcode|otp|code|cvv|token|card number|bvn)\b/i;
const PRIZE = /\b(?:won|win|winner|prize|lottery|jackpot|reward|inheritance|grant|gift)\b/i;
const FEE = /\b(?:fee|fees|pay first|first pay|must pay|transfer first|send first|processing|clearance|tax|delivery charge)\b/i;
const CLAIM = /\b(?:claim|collect|receive|release|unlock)\b/i;
const PAY_OUT = /\b(?:send|pay|transfer|deposit)\b/i;
const BLOCKED = /\b(?:blocked|suspended|frozen|locked|closed|deactivated)\b/i;
const MUST = /\b(?:must|have to|has to|need to|or else|otherwise)\b/i;
const URGENT = /\b(?:now|immediately|urgent|urgently|quickly|right away|within \d+ (?:minutes?|hours?))\b/i;
const CONTACTED = /\b(?:call(?:ed|ing|s)?|phone[ds]?|text(?:ed)?|messag(?:ed|e)|email(?:ed)?|visit(?:ed)?)\b/i;
const ORG = /\bfrom\s+(?:my\s+|the\s+|your\s+)?(?:bank|police|efcc|customs|cbn|mtn|glo|airtel|9mobile|tax|government|army|court|nnpc|inec|company|office|hospital|network|insurance)/i;

/** Plain rules. Clauses that say something did NOT happen ("nobody asked for my PIN") are left out first. */
export function scamRules(text: string): ScamCategory {
  const t = text
    .normalize("NFKC")
    .split(/[.,;!?]|\bbut\b/i)
    .filter((c) => !NEG.test(c))
    .join(" . ");
  if (!t.trim()) return "none";
  if (HELPER.test(t) || HELPER_WILL.test(t)) return "helper_takeover";
  if ((SECRET_WORD.test(t) && THIRD.test(t)) || ASK_FOR.test(t)) return "secret_request";
  if (PRIZE.test(t) && (FEE.test(t) || (CLAIM.test(t) && PAY_OUT.test(t)))) return "prize_fee"; // a prize that needs a fee first is a scam, whoever tells it
  if (THIRD.test(t) && ((BLOCKED.test(t) && /\b(account|card|wallet|sim|line)\b/i.test(t)) || (MUST.test(t) && URGENT.test(t)))) return "pressure";
  if (CONTACTED.test(t) && ORG.test(t) && THIRD.test(t)) return "impersonation";
  return "none";
}

const WARNINGS: Record<Exclude<ScamCategory, "none">, string> = {
  secret_request: "Stop. That sounds like a scam. Your bank will never ask for your PIN or a code. Do not share it with anyone, not even family. Pay Alone will never ask you to say your PIN.",
  impersonation: "Careful. That may be a scam. A real bank or office will not rush you over the phone. Hang up, and do not send money. Ask someone you trust, or visit the bank yourself.",
  pressure: "Stop. That sounds like a scam. Real banks do not threaten you or tell you to pay right now. Do not send anything. Take your time, and check with someone you trust.",
  prize_fee: "Stop. That sounds like a scam. A real prize never asks you to pay a fee first. Do not send any money.",
  helper_takeover: "Stop. That sounds like a scam. Never hand your card, phone or PIN to anyone, even family. Pay Alone is made so you can pay alone.",
};

/** The fixed sentence for a category. Empty for "none". English only for now. */
export function scamWarning(category: ScamCategory, _lang?: string): string {
  return category === "none" ? "" : WARNINGS[category];
}

/** Strict: exactly one category word (case, quotes and a final full stop ignored). Anything else is null. */
export function parseScamAnswer(raw: string): ScamCategory | null {
  const w = String(raw).trim().replace(/^["'`]+|["'`.!]+$/g, "").trim().toLowerCase();
  return (SCAM_CATEGORIES as readonly string[]).includes(w) ? (w as ScamCategory) : null;
}

/** "send 2000 naira to Tunde", "pay Tunde 500": a short payment command. Plain code reads these fully elsewhere. */
export function isPlainPaymentCommand(text: string): boolean {
  return /^\s*(?:please\s+)?(?:send|pay|transfer|give|abeg)\s+(?:[\d,.₦]+\s*(?:k|naira|thousand)?\s+(?:naira\s+)?to\s+[\p{L} .'-]{1,40}|[\p{L} .'-]{1,40}?\s+[\d,.₦]+\s*(?:k|naira|thousand)?)\s*[.!]?\s*$/iu.test(text.normalize("NFKC"));
}

export function scamPrompt(said: string): string {
  return (
    "You protect an elderly or blind person who uses a payment app. Read the sentence and decide if it describes a scam situation. " +
    "Reply with exactly one word from this list and nothing else: " +
    "secret_request (someone asks for a PIN, password or code), impersonation (someone pretends to be a bank or an office), " +
    "pressure (threats, urgency, account blocked), prize_fee (a prize that needs a fee first), " +
    "helper_takeover (someone wants the card, phone or PIN to help), none (a normal request, or no scam).\n" +
    `Sentence: ${said}\nOne word:`
  );
}

export interface ScamDeps {
  deviceAvailable: boolean;
  /** Plain text out. Throws if Nano is unavailable. */
  onDevice: (prompt: string) => Promise<string>;
  /** True while an earlier on-device call is still running (it cannot be cancelled). */
  onDeviceBusy?: () => boolean;
  timeoutMs?: number;
}

export async function scamCheck(said: string, d: ScamDeps): Promise<ScamResult> {
  if (spokenSecret(said).tripped) return { category: "none", source: "rules" }; // the existing tripwire handles it; no model sees it
  const rules = scamRules(said);
  if (!d.deviceAvailable || d.onDeviceBusy?.() || (rules === "none" && isPlainPaymentCommand(said))) return { category: rules, source: "rules" };
  const raw = await orAfter<string | null>(d.onDevice(scamPrompt(said)), d.timeoutMs ?? SCAM_CHECK_MS, null);
  const nano = raw === null ? null : parseScamAnswer(raw);
  if (nano === null) return { category: rules, source: "rules" };
  if (nano === "none" && rules !== "none") return { category: rules, source: "rules" };
  return { category: nano, source: "on_device" };
}

/** At most one spoken warning per 60 s from the Live path. */
export function canWarnAgain(lastAt: number | null, now: number): boolean {
  return lastAt === null || now - lastAt >= SCAM_WARN_GAP_MS;
}
