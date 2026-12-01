import { describe, expect, it } from "vitest";
import { parsePaymentRequest } from "./payrequest";

const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);
const good = { amountMinor: "200000", currency: "NGN", payee: "Mama Ade Shop", reference: "order-41", expiresAt: NOW + 5 * 60_000 };

describe("parsePaymentRequest (a shop asks; nothing here pays)", () => {
  it("accepts a well-formed request", () => {
    const r = parsePaymentRequest(good, NOW);
    expect(r).toEqual({ ok: true, request: { ...good } });
  });
  it("rejects a float or number amount: money is a string of integer minor units", () => {
    expect(parsePaymentRequest({ ...good, amountMinor: 2000.5 }, NOW)).toEqual({ ok: false, reason: "bad_amount" });
    expect(parsePaymentRequest({ ...good, amountMinor: 200000 }, NOW)).toEqual({ ok: false, reason: "bad_amount" });
    expect(parsePaymentRequest({ ...good, amountMinor: "20.5" }, NOW)).toEqual({ ok: false, reason: "bad_amount" });
  });
  it("rejects zero and negative amounts", () => {
    expect(parsePaymentRequest({ ...good, amountMinor: "0" }, NOW).ok).toBe(false);
    expect(parsePaymentRequest({ ...good, amountMinor: "-5" }, NOW).ok).toBe(false);
  });
  it("rejects an expired request", () => {
    expect(parsePaymentRequest({ ...good, expiresAt: NOW - 1 }, NOW)).toEqual({ ok: false, reason: "expired" });
  });
  it("rejects a request that expires too far ahead", () => {
    expect(parsePaymentRequest({ ...good, expiresAt: NOW + 3 * 3600_000 }, NOW)).toEqual({ ok: false, reason: "expiry_too_far" });
  });
  it("rejects unknown currency, empty payee, odd reference", () => {
    expect(parsePaymentRequest({ ...good, currency: "BTC" }, NOW)).toEqual({ ok: false, reason: "bad_currency" });
    expect(parsePaymentRequest({ ...good, payee: "  " }, NOW)).toEqual({ ok: false, reason: "bad_payee" });
    expect(parsePaymentRequest({ ...good, reference: "<script>" }, NOW)).toEqual({ ok: false, reason: "bad_reference" });
  });
  it("ignores extra fields, so a request cannot smuggle a PIN or approval flag", () => {
    const r = parsePaymentRequest({ ...good, approved: true, pin: "1234" }, NOW);
    expect(r.ok).toBe(true);
    if (r.ok) expect(JSON.stringify(r.request)).not.toMatch(/approved|pin|1234/);
  });
  it("rejects non-objects", () => {
    expect(parsePaymentRequest(null, NOW).ok).toBe(false);
    expect(parsePaymentRequest("pay me", NOW).ok).toBe(false);
  });
});
