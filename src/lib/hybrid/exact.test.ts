import { describe, expect, it } from "vitest";
import { exactInstruction, matchesTemplate, normalizeSpoken, numbersIn, stillOnTrack, type NameRules } from "./exact";

const CONTACTS = ["Mama Ade", "Tunde", "Chidi Okafor"];
const rules = (names: string[] = []): NameRules => ({ names, contacts: CONTACTS });
const T = "Please check this payment. 500 naira to Tunde. Approve with Windows Hello, or press Escape to cancel.";

describe("normalizeSpoken / numbersIn", () => {
  it("lowercases, drops punctuation, joins thousands commas", () => {
    expect(normalizeSpoken("You are paying Tunde 3,000 naira!")).toEqual(["you", "are", "paying", "tunde", "3000", "naira"]);
  });
  it("reads number words, hyphenated or not", () => {
    expect(numbersIn("two thousand five hundred naira")).toEqual(["2500"]);
    expect(numbersIn("reference thirty-one")).toEqual(["31"]);
    expect(numbersIn("reference thirty one")).toEqual(["31"]);
  });
  it("reads every money format as the same number", () => {
    for (const s of ["2,000", "2000", "₦2,000.00", "NGN 2000", "2 000 naira", "two thousand", "2000.00 naira"]) expect(numbersIn(s), s).toEqual(["2000"]);
  });
  it("keeps real decimals", () => {
    expect(numbersIn("about 14.77 dollars")).toEqual(["14.77"]);
  });
  it("keeps accented letters", () => {
    expect(normalizeSpoken("Vous payez Tunde, élevé")).toEqual(["vous", "payez", "tunde", "élevé"]);
  });
});

describe("matchesTemplate: harmless differences pass", () => {
  const ok = (said: string, r = rules(["Tunde"])) => expect(matchesTemplate(T, said, r)).toEqual({ ok: true });
  it("the exact words", () => ok(T));
  it("number words for digits", () => ok("Please check this payment. Five hundred naira to Tunde. Approve with Windows Hello or press Escape to cancel."));
  it("the naira sign and other formats", () => ok("Please check this payment: ₦500.00 to Tunde. Approve with Windows Hello, or press escape to cancel."));
  it("punctuation, case, contractions, a dropped please", () => ok("check this payment... 500 NAIRA to TUNDE, approve with windows hello or press escape to cancel"));
  it("extra friendly words", () => ok("Okay, so, please check this payment. 500 naira to Tunde. You can approve with Windows Hello, or just press Escape to cancel."));
  it("a transcription spelling of the name, one letter off", () => ok("Please check this payment. 500 naira to Tundé. Approve with Windows Hello, or press Escape to cancel."));
  it("diacritics and case in the name", () => {
    expect(matchesTemplate("Pay Tundé 500 naira.", "pay TUNDE five hundred naira", rules(["Tundé"]))).toEqual({ ok: true });
  });
  it("one letter slip in a name of 4+ letters", () => {
    expect(matchesTemplate("Pay Tunde 500 naira.", "Pay Tundi 500 naira", rules(["Tunde"]))).toEqual({ ok: true });
  });
  it("a reference in words", () => {
    expect(matchesTemplate("Paid Corner Shop, reference 31. 2,000 naira.", "Paid Corner Shop, reference thirty-one. Two thousand naira.", rules(["Corner Shop"]))).toEqual({ ok: true });
  });
  it("contractions and a changed sentence order around the facts", () => {
    expect(matchesTemplate("You have 2,000 naira left to spend this week.", "This week you've got two thousand naira left.", rules())).toEqual({ ok: true });
  });
  it("a template with no money facts accepts any non-empty read", () => {
    expect(matchesTemplate("Okay, cancelled. Nothing was sent.", "Okay, cancelled, nothing was sent.", rules())).toEqual({ ok: true });
  });
  it("a spoken 'one moment' or 'no one' is not an extra amount", () => ok("One moment. Please check this payment. 500 naira to Tunde. Approve with Windows Hello, or press Escape to cancel."));
  it("decimals said as dollars and cents", () => {
    expect(matchesTemplate("Your limit is about 13.70 dollars.", "Your limit is about thirteen dollars and seventy cents.", rules())).toEqual({ ok: true });
  });
  it("multi-word names", () => {
    expect(matchesTemplate("Pay Mama Ade 500 naira.", "Pay mama ade five hundred naira.", rules(["Mama Ade"]))).toEqual({ ok: true });
  });
});

describe("matchesTemplate: money dangers fail", () => {
  const bad = (said: string, reason: string, r = rules(["Tunde"])) => {
    const v = matchesTemplate(T, said, r);
    expect(v.ok).toBe(false);
    expect(v.reason).toBe(reason);
  };
  it("5,000 instead of 500", () => bad("Please check this payment. 5,000 naira to Tunde. Approve with Windows Hello, or press Escape to cancel.", "number"));
  it("five thousand in words", () => bad("Please check this payment. Five thousand naira to Tunde.", "number"));
  it("50 instead of 500", () => bad("Please check this payment. 50 naira to Tunde.", "number"));
  it("the amount is missing", () => bad("Please check this payment to Tunde. Approve with Windows Hello.", "number"));
  it("an extra amount", () => bad("Please check this payment. 500 naira to Tunde. That leaves 9,500 naira.", "extra_number"));
  it("Mama Ade instead of Tunde", () => bad("Please check this payment. 500 naira to Mama Ade.", "name"));
  it("a different name, not near", () => bad("Please check this payment. 500 naira to Chidi.", "name"));
  it("the right name AND another saved name", () => bad("Please check this payment. 500 naira to Tunde and Mama Ade.", "other_name"));
  it("the name is missing", () => bad("Please check this payment. 500 naira.", "name"));
  it("an empty transcript", () => bad("", "empty"));
  it("a different amount that sounds alike in digits grouping", () => bad("Please check this payment. 500,000 naira to Tunde.", "number"));
  it("a decimal that is not the template's", () => {
    expect(matchesTemplate("Your limit is about 14.77 dollars.", "Your limit is about 41.77 dollars.", rules()).ok).toBe(false);
  });
  it("other languages: a different amount fails", () => {
    const fr = "Vous payez Tunde 3 000 nairas.";
    expect(matchesTemplate(fr, "Vous payez Tunde 3 000 nairas.", rules(["Tunde"])).ok).toBe(true);
    expect(matchesTemplate(fr, "Vous payez Tunde 4 000 nairas.", rules(["Tunde"])).ok).toBe(false);
  });
});

describe("stillOnTrack (checked while the model is still talking)", () => {
  it("true for nothing yet, and for a correct start", () => {
    expect(stillOnTrack(T, "", rules(["Tunde"])).ok).toBe(true);
    expect(stillOnTrack(T, "Please check this payment. Five hundred", rules(["Tunde"])).ok).toBe(true);
  });
  it("does not cut while a number is still being spoken", () => {
    const t = "Pay Tunde 2,500 naira.";
    expect(stillOnTrack(t, "Pay Tunde two thousand five ", rules(["Tunde"])).ok).toBe(true);
    expect(stillOnTrack(t, "Pay Tunde two thousand five hundred naira", rules(["Tunde"])).ok).toBe(true);
    expect(stillOnTrack(t, "Pay Tunde 2,", rules(["Tunde"])).ok).toBe(true);
  });
  it("cuts at once on a wrong finished number", () => {
    expect(stillOnTrack(T, "Please check this payment. 5,000 naira", rules(["Tunde"])).ok).toBe(false);
    expect(stillOnTrack(T, "Please check this payment. five thousand naira", rules(["Tunde"])).ok).toBe(false);
  });
  it("cuts at once on another saved name", () => {
    const v = stillOnTrack(T, "Please check this payment. 500 naira to Mama Ade ", rules(["Tunde"]));
    expect(v.ok).toBe(false);
    expect(v.reason).toBe("other_name");
  });
  it("does not cut on harmless extra words", () => {
    expect(stillOnTrack(T, "Sure thing! I will read it for you now. Please check", rules(["Tunde"])).ok).toBe(true);
  });
  it("does not judge a half-finished last word", () => {
    expect(stillOnTrack(T, "Please check this payment. 500 naira to Mam", rules(["Tunde"])).ok).toBe(true);
  });
});

describe("exactInstruction", () => {
  it("wraps the template word for word", () => {
    const s = exactInstruction("Hello there.");
    expect(s).toContain("Read this exactly, word for word, nothing else:");
    expect(s).toContain("Hello there.");
  });
});
