import { describe, expect, it } from "vitest";
import { approvalMessage } from "./messages";

describe("what the app says after an approval try", () => {
  it("wrong PIN says the tries left", () => {
    expect(approvalMessage({ ok: false, reason: "wrong", triesLeft: 3 })).toBe("That PIN is not right. You have 3 tries left. Type it again, or say no to cancel.");
  });
  it("lockout, tap-only and unknown reasons", () => {
    expect(approvalMessage({ ok: false, reason: "locked" })).toBe("Too many wrong tries. Payments are locked for 15 minutes. Nothing was sent.");
    expect(approvalMessage({ ok: false, reason: "tap_not_enough" })).toBe("A tap is not enough. Type your PIN to approve.");
    expect(approvalMessage({ ok: false, reason: "server_not_set_up" })).toBe("The approval server is not set up yet. Nothing was sent.");
    expect(approvalMessage({ ok: false, reason: "zzz" })).toBe("Something went wrong. Nothing was sent.");
  });
  it("success speaks the server's sentence, never model text", () => {
    expect(approvalMessage({ ok: true, spoken: "Simulated payment, no real money moved. 5 naira to Tunde. Receipt saved." })).toBe("Simulated payment, no real money moved. 5 naira to Tunde. Receipt saved.");
  });
  it("a failed fingerprint says so and points to the PIN", () => {
    expect(approvalMessage({ ok: false, reason: "bad_passkey" })).toBe("Fingerprint did not work. You can try again or type your PIN.");
    expect(approvalMessage({ ok: false, reason: "no_pending" })).toContain("Nothing was changed");
  });
});

describe("shop request messages", () => {
  it("each request refusal has its own plain sentence", () => {
    for (const reason of ["request_gone", "request_expired", "request_closed"]) {
      expect(approvalMessage({ ok: false, reason })).not.toMatch(/Something went wrong/);
    }
  });
});

describe("app limit messages", () => {
  it("each refusal has its own plain sentence", () => {
    for (const reason of ["over_app_limit", "over_wallet_limit", "unsupported_asset", "bad_amount"]) expect(approvalMessage({ ok: false, reason })).not.toMatch(/Something went wrong/);
    expect(approvalMessage({ ok: false, reason: "over_app_limit" })).toContain("Nothing was sent");
  });
});

describe("judge wallet messages", () => {
  it("says why, in plain words", () => {
    expect(approvalMessage({ ok: false, reason: "judge_over_payment" })).toBe("The judge wallet allows up to $20 per payment. Nothing was sent.");
    expect(approvalMessage({ ok: false, reason: "judge_user_day" })).toContain("5 payments a day");
    expect(approvalMessage({ ok: false, reason: "judge_hour" })).toContain("busy");
    expect(approvalMessage({ ok: false, reason: "judge_week", resetsOn: "Friday" })).toBe("The shared judge wallet has used its weekly limit. It resets on Friday. Nothing was sent.");
    expect(approvalMessage({ ok: false, reason: "judge_week" })).toContain("used its weekly limit");
  });
});
