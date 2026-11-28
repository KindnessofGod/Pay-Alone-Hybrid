// "Read this exactly" support for the one natural voice. Our money sentences (read-back, approval prompts,
// receipts) are OUR templates. While a Live session is open the Live voice speaks them, so the person hears one
// voice instead of switching to the robotic browser voice.
//
// A model may say harmless things differently ("five hundred naira" for "500 naira", "₦", contractions, a dropped
// "please"). So we do NOT compare word for word. We compare only what can hurt: the MONEY-CRITICAL facts.
//   1. every amount or number in the template is said (digits or number words, any format),
//   2. the payee or shop name is said (case and accents ignored, one letter of slack on names of 4+ letters),
//   3. NO other amount is said, and NO other saved contact name is said.
// Everything else may differ. Only a failed fact makes the page cut Live and speak the template itself.
// Pure functions: tested in exact.test.ts.
import { numberWordsToDigits } from "../money";
import { editDistance } from "./livepay";

export const EXACT_PREFIX = "Read this exactly, word for word, nothing else:";

/** The text sent to the model as a client turn. */
export const exactInstruction = (template: string): string => `${EXACT_PREFIX} ${template}`;

/** Names the template is about. `names` must be said; `contacts` (all saved names) must NOT be said unless they are in the template. */
export interface NameRules {
  names?: string[];
  contacts?: string[];
}

const SPACES = "[,   ]"; // comma, no-break spaces, space
const JOIN = new RegExp(`(\\d)${SPACES}(?=\\d{3}\\b)`, "g");

/** Lowercase tokens: punctuation removed, "3,000" and "3 000" joined, number words as digits, naira sign as "naira". */
export function normalizeSpoken(text: string): string[] {
  let t = text.normalize("NFKC").toLowerCase().replace(/₦/g, " naira ").replace(/\bngn\b/g, " naira ");
  t = t.replace(JOIN, "$1").replace(/[.,;:!?]+(?=\s|$)/g, " | "); // "thirty-one." is a number word too
  t = numberWordsToDigits(t);
  t = t.replace(JOIN, "$1");
  return t.split(/[^\p{L}\p{M}\p{N}.]+/u).map((w) => w.replace(/^\.+|\.+$/g, "")).filter(Boolean);
}

const NUM = /^\d+(\.\d+)?$/;
/** "2000.00" and "2000" are the same number; "14.70" and "14.7" too. */
const canon = (n: string): string => (n.includes(".") ? n.replace(/\.?0+$/, "") || "0" : n);
const numTokens = (text: string): string[] => normalizeSpoken(text).filter((w) => NUM.test(w));

/** Every number in the text, in any format, as a canonical digit string. */
export const numbersIn = (text: string): string[] => numTokens(text).map(canon);

/** What the template needs said, and everything that may be said. A decimal such as 13.70 may also be said as "13 dollars 70". */
function numberFacts(template: string): { needs: string[][]; allowed: Set<string> } {
  const needs: string[][] = [];
  const allowed = new Set<string>();
  for (const raw of numTokens(template)) {
    const c = canon(raw);
    if (raw.includes(".")) {
      const [whole, frac] = raw.split(".");
      const fracs = new Set([frac, frac.replace(/^0+/, "") || "0", frac.replace(/0+$/, "") || "0"]);
      needs.push([c, `${whole}|${[...fracs].join(",")}`]);
      allowed.add(c);
      allowed.add(canon(whole));
      for (const f of fracs) allowed.add(f);
    } else {
      needs.push([c]);
      allowed.add(c);
    }
  }
  return { needs, allowed };
}

const fold = (text: string): string[] =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^a-z]+/).filter(Boolean);

/** One word said, with a letter of slack on words of `min` letters or more. */
const wordIn = (w: string, said: string[], min: number): boolean => said.some((s) => s === w || (w.length >= min && s.length >= min && editDistance(s, w) <= 1));
const nameIn = (name: string, said: string[], min: number): boolean => {
  const ws = fold(name);
  return ws.length > 0 && ws.every((w) => wordIn(w, said, min));
};

export interface Verdict {
  ok: boolean;
  reason?: "empty" | "number" | "extra_number" | "name" | "other_name";
}

function needsMet(needs: string[][], said: Set<string>): boolean {
  return needs.every(([c, dec]) => {
    if (said.has(c)) return true;
    if (!dec) return false;
    const [whole, fracs] = dec.split("|");
    return said.has(canon(whole)) && fracs.split(",").some((f) => said.has(f));
  });
}

/** Other saved names that are said, ignoring names the template itself contains. */
function strayName(template: string, said: string[], r: NameRules): boolean {
  const inTemplate = fold(template);
  return (r.contacts ?? []).some((c) => {
    const ws = fold(c);
    if (!ws.length || ws.every((w) => inTemplate.includes(w))) return false; // it is part of the template
    return nameIn(c, said, 6);
  });
}

function requiredNames(template: string, r: NameRules): string[] {
  const inTemplate = fold(template);
  const fromContacts = (r.contacts ?? []).filter((c) => fold(c).length > 0 && fold(c).every((w) => inTemplate.includes(w)));
  return [...new Set([...(r.names ?? []), ...fromContacts])];
}

/** Numbers said that the template did not allow. A lone "one" ("one moment") is speech, not an amount. */
const strayNumbers = (said: string[], allowed: Set<string>): boolean => said.some((n) => !allowed.has(n) && n !== "1");

/** The whole transcript against the template, once the turn is complete. */
export function matchesTemplate(template: string, said: string, rules: NameRules = {}): Verdict {
  const S = normalizeSpoken(said);
  if (S.length === 0) return { ok: false, reason: "empty" };
  const { needs, allowed } = numberFacts(template);
  const nums = S.filter((w) => NUM.test(w)).map(canon);
  if (!needsMet(needs, new Set(nums))) return { ok: false, reason: "number" };
  if (strayNumbers(nums, allowed)) return { ok: false, reason: "extra_number" };
  const w = fold(said);
  if (!requiredNames(template, rules).every((n) => nameIn(n, w, 4))) return { ok: false, reason: "name" };
  if (strayName(template, w, rules)) return { ok: false, reason: "other_name" };
  return { ok: true };
}

const NUMBERISH = new Set([
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
  "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety", "hundred", "thousand", "million", "and", "a",
]);

const isNumberish = (w: string): boolean => /^[\d.,₦]+$/.test(w) || NUMBERISH.has(w.toLowerCase().replace(/[^a-z-]/g, ""));

/** The text up to the last point where a number cannot still be growing ("two thousand five" may become 2,500). */
function settled(partial: string): string {
  const ended = /[\s.,!?;:。]$/.test(partial);
  let parts = partial.split(/(\s+)/); // words and the spaces between them, kept
  const words = parts.filter((x) => x.trim());
  const tailNumber = words.length > 0 && isNumberish(words[words.length - 1]);
  if (!ended) parts = parts.slice(0, -1); // the last word may be cut in half by the chunk boundary
  if (!tailNumber) return parts.join("");
  while (parts.length) {
    const last = parts[parts.length - 1];
    if (/^\s*$/.test(last) || isNumberish(last)) parts = parts.slice(0, -1);
    else break;
  }
  return parts.join("");
}

/** While the model is still talking: has it said a wrong finished number or another saved name yet? Nothing else can cut it. */
export function stillOnTrack(template: string, partial: string, rules: NameRules = {}): Verdict {
  const text = settled(partial);
  const { allowed } = numberFacts(template);
  if (strayNumbers(numbersIn(text), allowed)) return { ok: false, reason: "number" };
  if (strayName(template, fold(text), rules)) return { ok: false, reason: "other_name" };
  return { ok: true };
}
