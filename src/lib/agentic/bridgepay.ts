// The write another site's agent can make on Pay Alone's network (shared through the action bridge, in a window
// on OUR origin): "this shop asks you to pay". It only creates a pending request on the server, the same
// request the /shop flow makes. The person then approves it on Pay Alone's own screen with fingerprint or PIN.
// Nothing here pays, and the result never says money moved. SIMULATED test money (demo shop side, see demo.ts).
import { parsePaymentRequest, type PaymentRequest, type RequestReason } from "./payrequest";

type ApiResult = { ok: boolean; reason?: string; [k: string]: unknown };

export interface BridgePayDeps {
  now: () => number;
  /** Shows the request in the window, speaks it, and returns true only when the person chooses to continue. */
  confirm: (r: PaymentRequest) => Promise<boolean>;
  api: (path: string, body: unknown) => Promise<ApiResult>;
}

export type BridgePayResult =
  | { ok: true; requestId: string; ref: string; status: "waiting_for_approval" }
  | { ok: false; reason: RequestReason | "cancelled" | "network" | "unknown_code" | string };

const NAME = /^[\p{L}\p{N} .,'&-]{1,40}$/u; // the server's own rule for a shop name (seller.ts)
const REQUEST_TTL_MS = 5 * 60_000;

export async function requestPayment(deps: BridgePayDeps, raw: unknown): Promise<BridgePayResult> {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  if (r.currency !== undefined && r.currency !== "NGN") return { ok: false, reason: "bad_currency" };
  const parsed = parsePaymentRequest({ ...r, currency: "NGN", expiresAt: deps.now() + REQUEST_TTL_MS }, deps.now());
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  if (!NAME.test(parsed.request.payee)) return { ok: false, reason: "bad_payee" };

  if (!(await deps.confirm(parsed.request))) return { ok: false, reason: "cancelled" };

  try {
    const pc = await deps.api("/api/paycode", {});
    if (!pc.ok || typeof pc.code !== "string") return { ok: false, reason: pc.reason ?? "unknown_code" };
    const ask = await deps.api("/api/shop/ask", { code: pc.code, amountMinor: parsed.request.amountMinor, shopName: parsed.request.payee, note: `Order ${parsed.request.reference}`, demo: true });
    const req = ask.request as { id?: unknown; ref?: unknown } | undefined;
    if (!ask.ok || !req || typeof req.id !== "string" || typeof req.ref !== "string") return { ok: false, reason: ask.reason ?? "network" };
    return { ok: true, requestId: req.id, ref: req.ref, status: "waiting_for_approval" };
  } catch (e) {
    // Detailed logging for debugging: the error text only, never the request, pay code or amount.
    console.error("[pay-alone agent] request_payment failed:", e instanceof Error ? e.message : String(e));
    return { ok: false, reason: "network" };
  }
}
