import { describe, expect, it } from "vitest";
import { chooseVoice, pickVoice, rememberVoice, rememberedVoice, speedRate } from "./voice";

const v = (name: string, lang = "en-US", localService = true) => ({ name, lang, localService, default: false, voiceURI: name }) as SpeechSynthesisVoice;
const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, x: string) => void m.set(k, x) };
};

describe("pickVoice: the most natural voice for the language", () => {
  const all = [
    v("Microsoft David - English (United States)"),
    v("Google US English", "en-US", false),
    v("Google UK English Female", "en-GB", false),
    v("Microsoft Aria Online (Natural) - English (United States)", "en-US", false),
    v("Microsoft Guy Neural - English", "en-US", false),
    v("Microsoft Jenny Online - English", "en-US", false),
  ];
  it("ranks Natural, then Online, then Neural, then Google UK English Female, then Google US English", () => {
    expect(pickVoice(all, "en")?.name).toContain("Natural");
    expect(pickVoice(all.filter((x) => !/Natural/.test(x.name)), "en")?.name).toBe("Microsoft Jenny Online - English");
    expect(pickVoice(all.filter((x) => !/Natural|Online/.test(x.name)), "en")?.name).toBe("Microsoft Guy Neural - English");
    expect(pickVoice(all.filter((x) => !/Natural|Online|Neural/.test(x.name)), "en")?.name).toBe("Google UK English Female");
    expect(pickVoice(all.filter((x) => !/Natural|Online|Neural|UK/.test(x.name)), "en")?.name).toBe("Google US English");
  });
  it("then any voice of the language, and nothing when there is none", () => {
    expect(pickVoice([v("Microsoft Zira - English (United States)"), v("Hortense", "fr-FR")], "en")?.name).toContain("Zira");
    expect(pickVoice([v("Hortense", "fr-FR")], "en")).toBeUndefined();
    expect(pickVoice([], "en")).toBeUndefined();
  });
  it("follows the current language", () => {
    const fr = [v("Microsoft Denise Online (Natural) - French", "fr-FR", false), v("Hortense", "fr-FR"), v("Microsoft Aria Online (Natural)", "en-US", false)];
    expect(pickVoice(fr, "fr")?.name).toContain("Denise");
    expect(pickVoice([v("Hortense", "fr-FR"), v("Zira", "en-US")], "fr")?.name).toBe("Hortense");
    expect(pickVoice([v("Zira", "en-US")], "yo")).toBeUndefined();
  });
});

describe("remembering the choice", () => {
  it("stores the voice name per language and finds it again, only if still installed", () => {
    const s = mem();
    rememberVoice(s, "en", "Google UK English Female");
    expect(rememberedVoice(s, "en", [v("Google UK English Female", "en-GB"), v("Other")])?.name).toBe("Google UK English Female");
    expect(rememberedVoice(s, "en", [v("Other")])).toBeUndefined();
    expect(rememberedVoice(s, "fr", [v("Google UK English Female", "en-GB")])).toBeUndefined();
  });
  it("chooseVoice uses the remembered voice, else picks and remembers", () => {
    const s = mem();
    const voices = [v("Microsoft David - English (United States)"), v("Google US English", "en-US", false)];
    expect(chooseVoice(voices, "en", s)?.name).toBe("Google US English");
    // the same voice list: the remembered voice is kept
    expect(chooseVoice([v("Google US English", "en-US", false), v("Microsoft David - English (United States)")], "en", s)?.name).toBe("Google US English");
    // a better voice that installs later wins and is remembered
    expect(chooseVoice([v("Microsoft Aria Online (Natural)", "en-US", false), v("Google US English", "en-US", false)], "en", s)?.name).toContain("Natural");
    expect(s.getItem("payalone_voice_en")).toContain("Natural");
  });
  it("does not remember when there is no voice yet (the list loads late)", () => {
    const s = mem();
    expect(chooseVoice([], "en", s)).toBeUndefined();
    expect(s.getItem("payalone_voice_en")).toBeNull();
  });
  it("works without storage", () => {
    expect(chooseVoice([v("Google US English", "en-US")], "en", undefined)?.name).toBe("Google US English");
  });
});

describe("speedRate", () => {
  it("maps the three speeds, normal being the old 0.95", () => {
    expect(speedRate("normal")).toBe(0.95);
    expect(speedRate("slow")).toBeLessThan(0.95);
    expect(speedRate("fast")).toBeGreaterThan(0.95);
  });
});
