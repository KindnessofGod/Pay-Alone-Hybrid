import { describe, expect, it } from "vitest";
import { ALL_REASONS, bankMessage, hasMessage } from "./bankmessages";

const LISTED = [
  // account start
  "consent_needed", "already_open", "being_checked", "bad_id_type", "bad_id_number", "bad_phone", "bad_email", "email_needed",
  "identity_in_use", "too_many_checks", "identity_not_found", "bank_unreachable", "support_number_missing", "paused", "real_money_off", "app_check_off",
  // account finish
  "start_again", "bad_code", "wrong_code", "outcome_unknown", "bank_refused",
  // arrivals, pay, bills
  "no_account", "wrong", "bad_passkey", "locked", "confirm_new_payee", "not_found", "bad_challenge", "payment_failed", "over_limit", "over_payment_limit",
  "bad_amount", "bad_account", "account_not_found", "no_pin_set", "failed", "reversed", "unreachable", "signed_out", "server_not_set_up", "bank_rail_not_set_up",
];

describe("spoken messages for every bank reason", () => {
  it("has a specific message for every listed reason", () => {
    for (const r of LISTED) expect(hasMessage(r), r).toBe(true);
    for (const r of ALL_REASONS) expect(bankMessage(r).length).toBeGreaterThan(10);
  });

  it("each message says which key to press or what to type", () => {
    for (const r of ALL_REASONS) expect(bankMessage(r, { triesLeft: 2 }), r).toMatch(/\b(press|Press)\b/);
    expect(bankMessage("something_new_and_unknown")).toMatch(/Press Enter/);
  });

  it("never carries a long number (identity numbers, codes, accounts, PINs)", () => {
    for (const r of [...ALL_REASONS, "http_500", "x"]) expect(bankMessage(r, { triesLeft: 2 }), r).not.toMatch(/\d{3,}/);
  });

  it("says the tries left when the server gives them, and not otherwise", () => {
    expect(bankMessage("wrong_code", { triesLeft: 2 })).toContain("2 tries left");
    expect(bankMessage("wrong_code", { triesLeft: 1 })).toContain("1 try left");
    expect(bankMessage("wrong", { triesLeft: 3 })).toContain("3 tries left");
    expect(bankMessage("wrong_code", { triesLeft: 0 })).toMatch(/no tries left|No tries left/);
    expect(bankMessage("wrong_code")).not.toMatch(/tries left/);
  });

  it("is honest when the bank outcome is unknown", () => {
    expect(bankMessage("outcome_unknown")).toMatch(/do not/i);
  });
});
