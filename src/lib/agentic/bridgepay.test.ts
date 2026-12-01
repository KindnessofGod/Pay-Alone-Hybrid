import { describe, expect, it, vi } from "vitest";
import { requestPayment, type BridgePayDeps } from "./bridgepay";

const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);
const args = { amountMinor: "200000", payee: "Harbor Shop", reference: "order-41" };

function make(over: Partial<BridgePayDeps> = {}) {
  const calls: { path: string; body: unknown }[] = [];
  const deps: BridgePayDeps = {
    now: () => NOW,
    confirm: vi.fn(async () => true),
    api: vi.fn(async (path: string, body: unknown) => {
      calls.push({ path, body });
      if (path === "/api/paycode") return { ok: true, code: "123456" };
      if (path === "/api/shop/ask") return { ok: true, request: { id: "sr_abc", ref: "42", expiresAt: NOW + 300000 } };
      return { ok: false, reason: "nope" };
    }),
    ...over,
  };
  return { deps, calls };
}

describe("requestPayment (a shop agent asks; the person approves later on Pay Alone's own screen)", () => {
  it("asks the person first, then makes the request on the server, marked as an agent request", async () => {
    const { deps, calls } = make();
    const r = await requestPayment(deps, args);
    expect(deps.confirm).toHaveBeenCalledWith(expect.objectContaining({ amountMinor: "200000", payee: "Harbor Shop", reference: "order-41" }));
    expect(calls.map((c) => c.path)).toEqual(["/api/paycode", "/api/shop/ask"]);
    expect(calls[1].body).toEqual({ code: "123456", amountMinor: "200000", shopName: "Harbor Shop", note: "Order order-41", demo: true });
    expect(r).toEqual({ ok: true, requestId: "sr_abc", ref: "42", status: "waiting_for_approval" });
  });
  it("never returns the pay code and never claims money moved", async () => {
    const { deps } = make();
    const r = await requestPayment(deps, args);
    expect(JSON.stringify(r)).not.toMatch(/123456|paid|approved/);
  });
  it("a cancel in the window sends nothing to the server", async () => {
    const { deps, calls } = make({ confirm: vi.fn(async () => false) });
    expect(await requestPayment(deps, args)).toEqual({ ok: false, reason: "cancelled" });
    expect(calls).toHaveLength(0);
  });
  it("a malformed request is refused before the window opens", async () => {
    const { deps, calls } = make();
    for (const bad of [{ ...args, amountMinor: "20.5" }, { ...args, amountMinor: 200000 }, { ...args, payee: " " }, { ...args, reference: "<b>" }, null]) {
      expect(await requestPayment(deps, bad)).toMatchObject({ ok: false });
    }
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });
  it("a payee name the server would refuse is refused up front with a plain reason", async () => {
    const { deps } = make();
    expect(await requestPayment(deps, { ...args, payee: "Shop <script>" })).toEqual({ ok: false, reason: "bad_payee" });
  });
  it("server refusals come back as reasons, not throws", async () => {
    const { deps } = make({ api: async (p) => (p === "/api/paycode" ? { ok: true, code: "123456" } : { ok: false, reason: "over_limit" }) });
    expect(await requestPayment(deps, args)).toEqual({ ok: false, reason: "over_limit" });
    const dead = make({ api: async () => { throw new Error("offline"); } });
    expect(await requestPayment(dead.deps, args)).toEqual({ ok: false, reason: "network" });
  });
  it("only naira, whatever the shop says, because the request is stored in naira", async () => {
    const { deps } = make();
    expect(await requestPayment(deps, { ...args, currency: "USD" })).toEqual({ ok: false, reason: "bad_currency" });
  });
});
