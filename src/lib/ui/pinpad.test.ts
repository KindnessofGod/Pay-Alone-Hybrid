import { describe, expect, it } from "vitest";
import { pinAnnouncement, pinKey, pinPress, PIN_COUNT_DELAY_MS, PIN_REPROMPT_MS } from "./pinpad";

describe("PIN pad", () => {
  it("takes digits up to six, with backspace and clear", () => {
    let p = "";
    for (const k of ["4", "8", "2", "6", "1", "3", "9"]) p = pinPress(p, k);
    expect(p).toBe("482613");
    expect(pinPress(p, "back")).toBe("48261");
    expect(pinPress(p, "clear")).toBe("");
    expect(pinPress("12", "x")).toBe("12");
  });
  it("tells a screen reader how many digits, never which digits", () => {
    expect(pinAnnouncement("4826")).toBe("four digits typed");
    expect(pinAnnouncement("4")).toBe("one digit typed");
    expect(pinAnnouncement("")).toBe("no digits typed");
    for (const pin of ["4826", "1", "999999"]) expect(pinAnnouncement(pin)).not.toMatch(/\d/);
  });
});

describe("pinCountDelayMs: the count is said once, after the person stops typing", () => {
  it("waits long enough that a quick 4-digit PIN gets one announcement", () => {
    expect(PIN_COUNT_DELAY_MS).toBeGreaterThanOrEqual(1000);
  });
});

describe("pinKey: keys reach the PIN box even when focus has wandered off it", () => {
  const off = { typing: true, inPin: false, onControl: false };
  it("leaves keys alone when the PIN box has focus (the form handles them)", () => {
    expect(pinKey("5", { ...off, inPin: true })).toBeNull();
    expect(pinKey("Enter", { ...off, inPin: true })).toBeNull();
  });
  it("routes digits and Backspace typed anywhere else into the PIN", () => {
    expect(pinKey("5", off)).toBe("digit");
    expect(pinKey("Backspace", off)).toBe("back");
    expect(pinKey("7", { ...off, onControl: true })).toBe("digit"); // never into the chat box or a button
  });
  it("Enter with focus on nothing in particular submits the PIN", () => {
    expect(pinKey("Enter", off)).toBe("submit");
  });
  it("Enter on a button keeps doing what that button says", () => {
    expect(pinKey("Enter", { ...off, onControl: true })).toBeNull();
  });
  it("does nothing when no PIN is being typed", () => {
    expect(pinKey("5", { ...off, typing: false })).toBeNull();
    expect(pinKey("Enter", { ...off, typing: false })).toBeNull();
  });
  it("ignores other keys", () => {
    expect(pinKey("a", off)).toBeNull();
    expect(pinKey("Escape", off)).toBeNull();
  });
});

describe("PIN reminder", () => {
  it("reminds after a quiet pause, not while someone is still finding the keys", () => {
    expect(PIN_REPROMPT_MS).toBeGreaterThanOrEqual(10000);
    expect(PIN_REPROMPT_MS).toBeLessThanOrEqual(20000);
  });
});
