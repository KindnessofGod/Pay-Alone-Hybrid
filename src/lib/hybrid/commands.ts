// Voice commands for the whole app. The Live model only PROPOSES one (the app_command tool); plain code in this
// file validates it and the page runs it. Typed words and on-device speech use the same commands through
// parseInstantCommand, so everything also works without Live.
//
// What a command may do:
//  - read-only ones (what is left, last receipt, pay code, help, open a screen) run at once;
//  - set_language and set_speed change a setting on this device and confirm aloud;
//  - set_app_limit changes a MONEY SETTING: the amount must be in OUR transcript of what the person said (like a
//    payment), may not be higher than the wallet's own limit, and the server only applies it after the person
//    approves it with Windows Hello or the PIN (src/lib/server/applimit.ts). Saying "yes" approves nothing.
import { nairaKoboToWalletMinor, type Amount } from "../money";
import { parseBareAmount } from "./dialog";
import { LANGS, langByCode, type LangCode } from "./languages";
import { nairaToKobo, transcriptHasAmount } from "./livepay";
import { spokenSecret } from "./tripwire";
export { COMMANDS_INSTRUCTION } from "./commandtext";
import { SPEEDS, type Speed } from "./voice";

export const APP_COMMANDS = ["what_is_left", "read_last_receipt", "say_pay_code", "set_language", "set_speed", "set_app_limit", "help", "open_history", "open_settings"] as const;
export type AppCommand = (typeof APP_COMMANDS)[number];

export type CommandCheck =
  | { ok: true; command: Exclude<AppCommand, "set_language" | "set_speed" | "set_app_limit"> }
  | { ok: true; command: "set_language"; lang: LangCode }
  | { ok: true; command: "set_speed"; speed: Speed }
  | { ok: true; command: "set_app_limit"; nairaKobo: string }
  | { ok: false; reason: "unknown_command" | "bad_value" | "amount_not_heard" | "over_wallet_limit" | "secret" };

export interface CommandContext {
  /** The wallet grant's weekly limit, when known. The app limit may be lower than or equal to it, never higher. */
  walletCap?: Amount | null;
}

/** The amount in a spoken or typed value ("20000", "₦20,000 a week", "twenty thousand naira") as integer kobo, or null. */
function koboFrom(value: unknown): string | null {
  if (typeof value === "number") return Number.isFinite(value) ? nairaToKobo(value) : null;
  if (typeof value !== "string" || /-\s*\d/.test(value)) return null;
  const plain = nairaToKobo(value.replace(/[,₦\s]/g, ""));
  if (plain) return plain;
  const r = parseBareAmount(value);
  return r && /^\d+$/.test(r) && BigInt(r) > BigInt(0) ? r : null;
}

const langOf = (v: unknown): LangCode | null => {
  if (typeof v !== "string") return null;
  const t = v.trim().toLowerCase();
  return LANGS.find((l) => l.code === t || l.name.toLowerCase() === t || l.label.toLowerCase() === t)?.code ?? null;
};

/** The model's proposal against our own transcript. Nothing here runs anything. */
export function validateCommand(args: unknown, said: string, ctx: CommandContext = {}): CommandCheck {
  const a = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
  const command = (APP_COMMANDS as readonly string[]).includes(a.command as string) ? (a.command as AppCommand) : null;
  if (!command) return { ok: false, reason: "unknown_command" };
  if (spokenSecret(said).tripped) return { ok: false, reason: "secret" };
  switch (command) {
    case "set_speed": {
      const v = typeof a.value === "string" ? a.value.trim().toLowerCase() : "";
      return (SPEEDS as string[]).includes(v) ? { ok: true, command, speed: v as Speed } : { ok: false, reason: "bad_value" };
    }
    case "set_language": {
      const lang = langOf(a.value);
      return lang ? { ok: true, command, lang } : { ok: false, reason: "bad_value" };
    }
    case "set_app_limit": {
      const kobo = koboFrom(a.value);
      if (!kobo) return { ok: false, reason: "bad_value" };
      if (!transcriptHasAmount(said, kobo)) return { ok: false, reason: "amount_not_heard" };
      const cap = ctx.walletCap;
      if (cap) {
        const minor = nairaKoboToWalletMinor(kobo, cap);
        if (!minor) return { ok: false, reason: "bad_value" };
        if (BigInt(minor) > BigInt(cap.value)) return { ok: false, reason: "over_wallet_limit" };
      }
      return { ok: true, command, nairaKobo: kobo };
    }
    default:
      return { ok: true, command };
  }
}

// ---- typed words and on-device speech ----------------------------------------------------------

export type InstantCommand = { command: Exclude<AppCommand, "set_language" | "set_speed" | "set_app_limit"> } | { command: "set_language"; value: LangCode } | { command: "set_speed"; value: Speed } | { command: "set_app_limit"; value: string };

const tidy = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[’']/g, "'").replace(/[.!?,;:]+/g, " ").replace(/\s+/g, " ").trim();
const PLEASE = "(?:please )?";
const SUFFIX = "(?: please)?";

/** A clean, whole-sentence command read by plain code. Anything else (a payment, small talk) is null and goes the normal way. */
export function parseInstantCommand(said: string): InstantCommand | null {
  const t = tidy(said);
  if (!t) return null;
  if (new RegExp(`^${PLEASE}(?:what's|what is|how much(?: is| do i have| have i got)?) (?:left|remaining)(?: to spend)?(?: this week)?${SUFFIX}$`).test(t)) return { command: "what_is_left" };
  if (new RegExp(`^${PLEASE}(?:read|say|play|tell me)(?: me)? (?:my|the) (?:last|latest|recent) receipt${SUFFIX}$`).test(t)) return { command: "read_last_receipt" };
  if (new RegExp(`^${PLEASE}(?:say|read|tell me|what is|what's)(?: me)? (?:my )?pay code${SUFFIX}$`).test(t)) return { command: "say_pay_code" };
  const sp = new RegExp(`^${PLEASE}(?:(?:speak|talk|read|go)(?: a bit| a little| more)? (faster|slower|slowly|quickly)|(slow down)|(speed up)|(?:speak |talk )?(?:at )?(normal) (?:speed|pace|voice)|(?:speak|talk) (normally))${SUFFIX}$`).exec(t);
  if (sp) return { command: "set_speed", value: sp[1] === "faster" || sp[1] === "quickly" || sp[3] ? "fast" : sp[4] || sp[5] ? "normal" : "slow" };
  const lim = /^(?:please )?(?:set|change|make|put|update)(?: my| the)?(?: (?:app|pay alone|spending|weekly))* limit (?:to|at|as) (.+)$/i.exec(said.normalize("NFKC").trim().replace(/[.!?]+$/, ""));
  if (lim) return { command: "set_app_limit", value: lim[1].trim() };
  const lg = new RegExp(`^${PLEASE}(?:speak|talk|switch|change|use|set)(?: the)?(?: my)?(?: language)?(?: to| in)? (\\p{L}+)${SUFFIX}$`, "u").exec(t);
  const lang = lg ? langOf(lg[1]) : null;
  if (lang) return { command: "set_language", value: lang };
  if (new RegExp(`^${PLEASE}(?:help|what can (?:i|you) (?:say|do)|(?:list )?commands?)${SUFFIX}$`).test(t)) return { command: "help" };
  if (new RegExp(`^${PLEASE}(?:open|show|go to)(?: me)?(?: my| the)? (?:history|payments|receipts|activity)${SUFFIX}$`).test(t)) return { command: "open_history" };
  if (new RegExp(`^${PLEASE}(?:open|show|go to)(?: me)?(?: my| the)? settings${SUFFIX}$`).test(t)) return { command: "open_settings" };
  return null;
}

// ---- what the model is told ------------------------------------------------------------------

/** The tool as plain JSON (the Firebase file builds the same shape with its Schema helpers). */
export function appCommandDeclaration() {
  return {
    name: "app_command",
    description:
      "Call when the person asks the app itself to do something, not to pay: what is left to spend, read the last receipt, say the pay code, change the language, speak slower or faster, set the app's weekly limit, help, open the history, open the settings. The app does it and speaks the answer. Never use it to pay.",
    parameters: {
      type: "object" as const,
      properties: {
        command: { type: "string" as const, enum: [...APP_COMMANDS], description: "Which command." },
        value: { type: "string" as const, description: "set_language: the language code (en, fr, es, pt, ar, hi, yo, ha). set_speed: slow, normal or fast. set_app_limit: the amount in naira as the person said it. Otherwise leave out." },
      },
      required: ["command"],
    },
  };
}

/** What "help" says. Fixed text; it carries no amount. */
export const COMMAND_HELP =
  "You can say: what is left, to hear what you can still spend this week. Read my last receipt. Say my pay code. Speak slower or faster. Change language to French, Yoruba or Hausa. Set my limit to an amount, which you then approve. Open history. Open settings. Or say send an amount to a saved name to pay someone.";

/** Why a command was not run. Fixed sentences; nothing was changed. */
export function commandRefusal(reason: Exclude<CommandCheck, { ok: true }>["reason"]): string {
  switch (reason) {
    case "amount_not_heard":
    case "bad_value":
      return "I could not read that. Nothing was changed. Please say the amount in numbers, for example, set my limit to 20,000 naira.";
    case "over_wallet_limit":
      return "That is more than the weekly limit in your wallet, so I cannot set it. Nothing was changed.";
    case "secret":
      return "Stop. Never say your PIN or card number out loud. Nothing was changed.";
    default:
      return "I did not understand that command. Nothing was changed. Say help to hear what you can ask.";
  }
}

/** Spoken after the speed changed. The Live voice speaks at its own pace, so the first time we say so. */
export function speedLine(speed: Speed, first: boolean): string {
  const base = speed === "fast" ? "Okay, speaking faster." : speed === "slow" ? "Okay, speaking slower." : "Okay, speaking at the normal speed.";
  return first ? `${base} The live voice keeps its own pace; this changes my backup voice.` : base;
}

export const languageLine = (lang: LangCode): string => `Okay, now speaking ${langByCode(lang).name}.`;
