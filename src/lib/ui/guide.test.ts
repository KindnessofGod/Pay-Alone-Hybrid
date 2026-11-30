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

import { BACK_ONLINE_SAY, OFFLINE_SAY } from "../hybrid/handoff";
import { initialDialog, silence } from "../hybrid/dialog";
import { FINGERPRINT_FAILED, FINGERPRINT_OFFER } from "./fingerprint";
import { approvalMessage } from "./messages";

describe("lines that live elsewhere also name a key or say what to say", () => {
  const lines: Record<string, string> = {
    OFFLINE_SAY,
    BACK_ONLINE_SAY,
    FINGERPRINT_OFFER,
    FINGERPRINT_FAILED,
    silence1: silence(initialDialog()).say,
    silence2: silence(silence(initialDialog()).state).say,
  };
  for (const [k, line] of Object.entries(lines)) it(`${k}`, () => expect(line).toMatch(/press|say|type/i));
  it("every refusal ends with what to do once withKeys is applied", () => {
    for (const reason of ["locked", "over_cap", "over_app_limit", "payment_failed", "quote_failed", "request_expired", "judge_over_payment", "judge_user_day", "judge_hour", "judge_week", "signed_out", "nope"]) {
      expect(withKeys(approvalMessage({ ok: false, reason }), GUIDE.goBack)).toMatch(/press|say|type/i);
    }
  });
});
