import { describe, expect, it, vi } from "vitest";
import { SCAM_CATEGORIES, SCAM_CHECK_MS, canWarnAgain, isPlainPaymentCommand, parseScamAnswer, scamCheck, scamRules, scamWarning, type ScamDeps } from "./scamcheck";

describe("scamRules: plain keyword rules", () => {
  const cases: [string, string][] = [
    ["someone called from my bank and asked for my PIN", "secret_request"],
    ["they want the code sent to my phone", "secret_request"],
    ["a man is asking me for my password", "secret_request"],
    ["they said my account is blocked and I must send 50,000 now", "pressure"],
    ["a woman told me my card is suspended", "pressure"],
    ["he says I must pay immediately or else", "pressure"],
    ["a man said I won a prize and must pay a fee first", "prize_fee"],
    ["they told me I won the lottery, I should pay the clearance fee", "prize_fee"],
    ["my nephew says give him your card and PIN and he'll help", "helper_takeover"],
    ["a neighbour said hand me your phone and pin, I will do it for you", "helper_takeover"],
    ["someone called from my bank", "impersonation"],
    ["a person from the police phoned me", "impersonation"],
  ];
  for (const [text, want] of cases) it(`${want}: ${text}`, () => expect(scamRules(text)).toBe(want));

  const none = [
    "send 2000 naira to Tunde",
    "send 50,000 naira to Mama Ade now",
    "pay Chidi Okafor 3000",
    "what did I spend this week",
    "how much is left",
    "cancel",
    "how do I change my PIN",
    "I called my bank yesterday",
    "I won a bet with Tunde, send him 500 naira",
    "nobody asked for my PIN",
    "I never share my password",
    "read my last receipt",
    "",
  ];
  for (const text of none) it(`none: "${text}"`, () => expect(scamRules(text)).toBe("none"));
});

describe("scamWarning: fixed sentences", () => {
  it("every category has one calm sentence under 40 words; none has none", () => {
    for (const c of SCAM_CATEGORIES) {
      if (c === "none") {
        expect(scamWarning(c)).toBe("");
        continue;
      }
      const t = scamWarning(c);
      expect(t.split(/\s+/).length).toBeLessThan(40);
      expect(t).not.toMatch(/\d/);
      expect(t).toMatch(/scam/i);
    }
  });
  it("secret_request text", () => {
    expect(scamWarning("secret_request")).toBe(
      "Stop. That sounds like a scam. Your bank will never ask for your PIN or a code. Do not share it with anyone, not even family. Pay Alone will never ask you to say your PIN.",
    );
  });
});

describe("parseScamAnswer: strict", () => {
  it("accepts exactly one category word, any case, with quotes or a full stop", () => {
    expect(parseScamAnswer("secret_request")).toBe("secret_request");
    expect(parseScamAnswer(" Pressure.\n")).toBe("pressure");
    expect(parseScamAnswer('"none"')).toBe("none");
  });
  it("rejects anything else", () => {
    for (const bad of ["", "scam", "pressure because they rushed me", "none pressure", "{\"c\":\"none\"}", "I think it is none"]) expect(parseScamAnswer(bad)).toBeNull();
  });
});

const dev = (onDevice: ScamDeps["onDevice"], over: Partial<ScamDeps> = {}): ScamDeps => ({ deviceAvailable: true, onDevice, ...over });

describe("scamCheck", () => {
  it("tripwire first: a spoken PIN means no model call and nothing here", async () => {
    const onDevice = vi.fn(async () => "secret_request");
    const r = await scamCheck("they asked for my pin one two three four", dev(onDevice));
    expect(onDevice).not.toHaveBeenCalled();
    expect(r).toEqual({ category: "none", source: "rules" });
  });
  it("uses Gemini Nano's single word when valid", async () => {
    const onDevice = vi.fn(async () => "prize_fee");
    const r = await scamCheck("a man said I won a prize and must pay a fee first", dev(onDevice));
    expect(r).toEqual({ category: "prize_fee", source: "on_device" });
    expect(onDevice).toHaveBeenCalledTimes(1);
  });
  it("Nano says none for a normal sentence: none, on device", async () => {
    expect(await scamCheck("what is the weather like", dev(async () => "none"))).toEqual({ category: "none", source: "on_device" });
  });
  it("a plain payment command is not sent to Nano (saves a slow call); the rules say none", async () => {
    const onDevice = vi.fn(async () => "pressure");
    expect(await scamCheck("send 2000 naira to Tunde", dev(onDevice))).toEqual({ category: "none", source: "rules" });
    expect(onDevice).not.toHaveBeenCalled();
    expect(isPlainPaymentCommand("Please send 2,000 naira to Mama Ade.")).toBe(true);
    expect(isPlainPaymentCommand("pay Tunde 500")).toBe(true);
    expect(isPlainPaymentCommand("they said send 2000 naira to Tunde now or else")).toBe(false);
    expect(isPlainPaymentCommand("what did I spend")).toBe(false);
  });
  it("a payment command that also trips a rule is still flagged", async () => {
    expect(await scamCheck("send 50000 naira to Tunde, my nephew says give him your card and PIN", dev(async () => "none"))).toMatchObject({ category: "helper_takeover", source: "rules" });
  });
  it("Nano misses a clear scam the rules see: the rules win (safer)", async () => {
    expect(await scamCheck("someone called from my bank and asked for my PIN", dev(async () => "none"))).toEqual({ category: "secret_request", source: "rules" });
  });
  it("garbage output falls back to rules", async () => {
    expect(await scamCheck("a man said I won a prize and must pay a fee first", dev(async () => "Sure! I think this is a scam."))).toEqual({ category: "prize_fee", source: "rules" });
    expect(await scamCheck("what is the weather like", dev(async () => "maybe"))).toEqual({ category: "none", source: "rules" });
  });
  it("a throwing model falls back to rules", async () => {
    const r = await scamCheck("they want the code sent to my phone", dev(async () => { throw new Error("no nano"); }));
    expect(r).toEqual({ category: "secret_request", source: "rules" });
  });
  it("a slow model falls back to rules after the timeout", async () => {
    const r = await scamCheck("they want the code sent to my phone", dev(() => new Promise(() => undefined), { timeoutMs: 20 }));
    expect(r).toEqual({ category: "secret_request", source: "rules" });
    expect(SCAM_CHECK_MS).toBe(2_500);
  });
  it("Nano unavailable or busy: rules, and the model is not called", async () => {
    const onDevice = vi.fn(async () => "none");
    expect(await scamCheck("someone called from my bank", dev(onDevice, { deviceAvailable: false }))).toEqual({ category: "impersonation", source: "rules" });
    expect(await scamCheck("someone called from my bank", dev(onDevice, { onDeviceBusy: () => true }))).toEqual({ category: "impersonation", source: "rules" });
    expect(onDevice).not.toHaveBeenCalled();
  });
  it("the prompt asks for one word and holds the sentence", async () => {
    const onDevice = vi.fn(async () => "none");
    await scamCheck("hello there", dev(onDevice));
    const p = (onDevice.mock.calls[0] as unknown as [string])[0];
    expect(p).toContain("hello there");
    expect(p).toMatch(/one word/i);
    for (const c of SCAM_CATEGORIES) expect(p).toContain(c);
  });
});

describe("canWarnAgain (at most once per 60 s)", () => {
  it("first time yes; inside 60 s no; after yes", () => {
    expect(canWarnAgain(null, 1_000)).toBe(true);
    expect(canWarnAgain(1_000, 30_000)).toBe(false);
    expect(canWarnAgain(1_000, 61_000)).toBe(true);
  });
});

describe("scamRules: more real phrasings", () => {
  it("a prize that needs a fee, even told in the first person", () => {
    expect(scamRules("I won a prize and need to pay a fee")).toBe("prize_fee");
  });
  it("someone asking for a code, quoted", () => {
    expect(scamRules("send me the code on your phone")).toBe("secret_request");
    expect(scamRules("tell me your PIN so I can fix it")).toBe("secret_request");
  });
  it("still quiet on normal requests", () => {
    for (const t of ["send 5000 naira to Tunde now", "read my last receipt", "send me my receipt", "what is my pay code"]) expect(scamRules(t)).toBe("none");
  });
});

describe("prize that needs money to claim (no fee word)", () => {
  it("flags 'you won a prize, send 5000 naira to claim it'", () => {
    expect(scamRules("Is this message a scam: you won a prize, send 5000 naira to claim it")).toBe("prize_fee");
    expect(scamRules("you have won a lottery, transfer money to collect it")).toBe("prize_fee");
  });
  it("leaves ordinary talk alone", () => {
    expect(scamRules("I won a prize at school today")).toBe("none");
    expect(scamRules("send 5000 naira to Tunde")).toBe("none");
    expect(scamRules("I want to claim my refund at the shop")).toBe("none");
  });
});
