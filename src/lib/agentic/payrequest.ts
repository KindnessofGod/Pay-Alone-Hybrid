// A shop (another agentic site) asks Pay Alone for a payment, in the spirit of an HTTP 402 "payment
// required" challenge. This only checks the shape of the ask. It cannot approve or pay: approval is the
// person's own passkey or PIN, verified on the server. Money is a string of integer minor units.
export interface PaymentRequest {
  amountMinor: string;
  currency: "NGN" | "USD";
  payee: string;
  reference: string;
  expiresAt: number;
}

export type RequestReason = "not_an_object" | "bad_amount" | "bad_currency" | "bad_payee" | "bad_reference" | "bad_expiry" | "expired" | "expiry_too_far";
export type ParsedRequest = { ok: true; request: PaymentRequest } | { ok: false; reason: RequestReason };

export const MAX_EXPIRY_MS = 60 * 60 * 1000;
const CURRENCIES = ["NGN", "USD"];

export function parsePaymentRequest(raw: unknown, nowMs: number): ParsedRequest {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, reason: "not_an_object" };
  const r = raw as Record<string, unknown>;
  if (typeof r.amountMinor !== "string" || !/^[1-9]\d{0,14}$/.test(r.amountMinor)) return { ok: false, reason: "bad_amount" };
  if (typeof r.currency !== "string" || !CURRENCIES.includes(r.currency)) return { ok: false, reason: "bad_currency" };
  if (typeof r.payee !== "string" || r.payee.trim().length === 0 || r.payee.length > 80) return { ok: false, reason: "bad_payee" };
  if (typeof r.reference !== "string" || !/^[A-Za-z0-9._-]{1,40}$/.test(r.reference)) return { ok: false, reason: "bad_reference" };
  if (typeof r.expiresAt !== "number" || !Number.isFinite(r.expiresAt)) return { ok: false, reason: "bad_expiry" };
  if (r.expiresAt <= nowMs) return { ok: false, reason: "expired" };
  if (r.expiresAt - nowMs > MAX_EXPIRY_MS) return { ok: false, reason: "expiry_too_far" };
  return {
    ok: true,
    request: { amountMinor: r.amountMinor, currency: r.currency as "NGN" | "USD", payee: r.payee.trim(), reference: r.reference, expiresAt: r.expiresAt },
  };
}
