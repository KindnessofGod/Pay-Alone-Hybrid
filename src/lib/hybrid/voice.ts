// The browser's own voices differ a lot. The old Windows voices (David, Zira) sound robotic; neural ("Natural",
// "Online", "Neural") voices and Chrome's Google voices sound much closer to a person. The browser voice is only
// used when the Live voice is not connected, so when it does speak it should be the best one installed.
import { langByCode, type LangCode } from "./languages";

export type Speed = "slow" | "normal" | "fast";
export const SPEEDS: Speed[] = ["slow", "normal", "fast"];
/** speechSynthesis rate. Normal is the long-standing 0.95. */
export const speedRate = (s: Speed): number => (s === "slow" ? 0.75 : s === "fast" ? 1.2 : 0.95);

const RANKS: RegExp[] = [/natural/i, /online/i, /neural/i, /google uk english female/i, /google us english/i, /google uk english male/i, /google/i, /zira|aria|jenny|samantha/i];

const primary = (tag: string) => tag.toLowerCase().split(/[-_]/)[0];

/** The best installed voice for this language, or undefined when it has none. */
export function pickVoice(voices: SpeechSynthesisVoice[], lang: LangCode = "en"): SpeechSynthesisVoice | undefined {
  const want = primary(langByCode(lang).bcp47);
  const mine = voices.filter((x) => primary(x.lang) === want);
  for (const r of RANKS) {
    const hit = mine.find((x) => r.test(x.name));
    if (hit) return hit;
  }
  return mine[0];
}

type Store = { getItem(k: string): string | null; setItem(k: string, v: string): void };
const key = (lang: LangCode) => `payalone_voice_${lang}`;

export function rememberVoice(s: Pick<Store, "setItem"> | undefined, lang: LangCode, name: string): void {
  try {
    s?.setItem(key(lang), name);
  } catch {
    /* not remembered: the best voice is picked again next time */
  }
}

/** The remembered voice for this language, if it is still installed. */
export function rememberedVoice(s: Pick<Store, "getItem"> | undefined, lang: LangCode, voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | undefined {
  let name: string | null = null;
  try {
    name = s?.getItem(key(lang)) ?? null;
  } catch {
    name = null;
  }
  return name ? voices.find((x) => x.name === name && primary(x.lang) === primary(langByCode(lang).bcp47)) : undefined;
}

const rankOf = (x: SpeechSynthesisVoice): number => {
  const i = RANKS.findIndex((r) => r.test(x.name));
  return i < 0 ? RANKS.length : i;
};

/** The remembered voice, else the best one (remembered from now on). Nothing is remembered while the list is still empty. */
export function chooseVoice(voices: SpeechSynthesisVoice[], lang: LangCode, s?: Store): SpeechSynthesisVoice | undefined {
  const known = rememberedVoice(s, lang, voices);
  const best = pickVoice(voices, lang);
  // Chrome adds its online voices a little after page load: a better voice that appears later replaces the remembered one.
  if (known && (!best || rankOf(known) <= rankOf(best))) return known;
  if (best) rememberVoice(s, lang, best.name);
  return best;
}
