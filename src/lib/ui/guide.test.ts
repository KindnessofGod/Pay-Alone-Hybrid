import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { endCloseMs, GUIDE, REPROMPT_MS, SLOW_MS, WAITS, whenSlow, withKeys } from "./guide";

describe("GUIDE: every screen says what to press or say next", () => {
  for (const [k, line] of Object.entries(GUIDE)) {
    it(`${k} names a key or says what to say or type`, () => {
      expect(line).toMatch(/press|say|type/i);
    });
    it(`${k} has no digit run that the voice guard would refuse`, () => {
      expect(line).not.toMatch(/\d{3,}/);
    });
  }
});

describe("WAITS: a wait longer than a moment says so once", () => {
  for (const [k, line] of Object.entries(WAITS)) {
    it(`${k} says one moment`, () => expect(line).toMatch(/one moment/i));
  }
});

describe("withKeys", () => {
  it("adds the keys after a line that lacks them, once", () => {
    expect(withKeys("Cancelled. Nothing was sent.", "Press Enter to go back.")).toBe("Cancelled. Nothing was sent. Press Enter to go back.");
  });
  it("does not add them twice or when the line already names a key", () => {
    expect(withKeys("Fine. Press Enter to go.", "Press Enter to go back.")).toBe("Fine. Press Enter to go.");
  });
});

describe("endCloseMs: end states close by themselves after speaking", () => {
  it("is short for a plain end and longer where there is an error to take in, never forever", () => {
    expect(endCloseMs("info")).toBeGreaterThan(0);
    expect(endCloseMs("error")).toBeGreaterThan(endCloseMs("info"));
    expect(endCloseMs("error")).toBeLessThanOrEqual(10000);
  });
  it("silence re-prompt is about 15 s, a slow wait notice about 3 s", () => {
    expect(REPROMPT_MS).toBe(15000);
    expect(SLOW_MS).toBe(3000);
  });
});

describe("whenSlow", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  it("speaks once if the work takes longer than the limit", () => {
    const f = vi.fn();
    whenSlow(f, 3000);
    vi.advanceTimersByTime(2999);
    expect(f).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5000);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("says nothing when the work finishes first", () => {
    const f = vi.fn();
    const done = whenSlow(f, 3000);
    vi.advanceTimersByTime(1000);
    done();
    vi.advanceTimersByTime(10000);
    expect(f).not.toHaveBeenCalled();
  });
});
