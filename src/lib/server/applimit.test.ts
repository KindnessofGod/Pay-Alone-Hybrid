import { beforeAll, describe, expect, it } from "vitest";
import { MemoryStore } from "../store/memory";
import { cancelLimitChange, appLimitStatus, finishLimitChange, startLimitChange } from "./applimit";
import { finishPayment, setUserPin, startPayment, type PayDeps } from "./payflow";

beforeAll(() => {
  process.env.APP_SECRET = "test-secret-test-secret-test-secret-1234";
});

const WED = Date.parse("2026-11-25T12:00:00Z");
function deps(over: Partial<PayDeps> = {}): PayDeps {
  let n = 0;
  return {
    store: new MemoryStore(),
    baseUrl: "https://pay-alone-hybrid.vercel.app",
    limitMinor: 5_000_000,
    contacts: async () => [{ id: "c1", name: "Mama Ade" }, { id: "c2", name: "Tunde" }],
    quote: async (_u, _p, amountMinor) => ({ quoteId: `q${++n}`, debit: { value: amountMinor, assetCode: "NGN", assetScale: 2 }, simulated: true }),
    pay: async (_u, quoteId) => ({ paymentId: `p-${quoteId}`, simulated: true }),
    now: () => WED,
    ...over,
  };
}
const grant = (d: PayDeps, cap: { value: string; assetCode: string; assetScale: number }, interval = "R/2026-11-23T00:00:00Z/P1W") => d.store.put("grants", "u1", { cap, interval });
const ready = async (d = deps()) => (await setUserPin(d, "u1", { pin: "4826" }), d);
const pinProof = (c: string, pin = "4826") => ({ method: "pin", challenge: c, pin });

async function setLimit(d: PayDeps, nairaKobo: string, pin = "4826") {
  const s = await startLimitChange(d, "u1", { nairaKobo });
  if (!s.ok) throw new Error(`start failed: ${s.reason}`);
  return finishLimitChange(d, "u1", { requestId: s.requestId, proof: pinProof(s.challenge, pin) });
}
async function pay(d: PayDeps, amountMinor: string) {
  const s = await startPayment(d, "u1", { payeeId: "c2", amountMinor });
  if (!s.ok) return s;
  return finishPayment(d, "u1", { requestId: s.requestId, proof: pinProof(s.challenge) });
}

describe("app limit: the status", () => {
  it("no app limit yet, and the wallet's own limit is shown", async () => {
    const d = deps();
    await grant(d, { value: "5000", assetCode: "USD", assetScale: 2 });
    expect(await appLimitStatus(d, "u1")).toEqual({ ok: true, appLimit: null, walletCap: { value: "5000", assetCode: "USD", assetScale: 2 } });
  });
  it("without a wallet grant (the simulated rail) the voice limit is the ceiling, in naira", async () => {
    expect(await appLimitStatus(deps(), "u1")).toEqual({ ok: true, appLimit: null, walletCap: { value: "5000000", assetCode: "NGN", assetScale: 2 } });
  });
});

describe("app limit: starting a change", () => {
  it("needs a PIN to exist first", async () => {
    expect(await startLimitChange(deps(), "u1", { nairaKobo: "2000000" })).toEqual({ ok: false, reason: "no_pin_set" });
  });
  it("converts naira to the wallet's currency with integer maths and builds the read-back itself", async () => {
    const d = await ready();
    await grant(d, { value: "5000", assetCode: "USD", assetScale: 2 });
    const s = await startLimitChange(d, "u1", { nairaKobo: "2000000" });
    expect(s).toMatchObject({ ok: true, limit: { value: "1477", assetCode: "USD", assetScale: 2 }, nairaKobo: "2000000", hasPasskey: false });
    if (!s.ok) return;
    expect(s.readBack).toBe("Set your Pay Alone limit to 20,000 naira a week, about 14 dollars and 77 cents? Type your PIN to approve, or press Escape to cancel.");
    expect(typeof s.challenge).toBe("string");
  });
  it("the read-back offers Windows Hello when a passkey exists", async () => {
    const d = await ready(deps({ passkeys: async () => [{ id: "k", publicKey: "x", counter: 0 } as never] }));
    await grant(d, { value: "5000", assetCode: "USD", assetScale: 2 });
    const s = await startLimitChange(d, "u1", { nairaKobo: "2000000" });
    if (!s.ok) throw new Error("start failed");
    expect(s.readBack).toBe("Set your Pay Alone limit to 20,000 naira a week, about 14 dollars and 77 cents? Approve with Windows Hello, or press Escape to cancel.");
  });
  it("a naira wallet needs no conversion", async () => {
    const d = await ready();
    const s = await startLimitChange(d, "u1", { nairaKobo: "2000000" });
    expect(s).toMatchObject({ ok: true, limit: { value: "2000000", assetCode: "NGN", assetScale: 2 } });
    if (s.ok) expect(s.readBack).toBe("Set your Pay Alone limit to 20,000 naira a week? Type your PIN to approve, or press Escape to cancel.");
  });
  it("can only be lower than or equal to the wallet's limit", async () => {
    const d = await ready();
    await grant(d, { value: "1477", assetCode: "USD", assetScale: 2 });
    expect(await startLimitChange(d, "u1", { nairaKobo: "2000000" })).toMatchObject({ ok: true }); // exactly equal
    expect(await startLimitChange(d, "u1", { nairaKobo: "2010000" })).toEqual({ ok: false, reason: "over_wallet_limit" });
  });
  it("refuses bad amounts and unsupported wallet currencies", async () => {
    const d = await ready();
    for (const nairaKobo of ["0", "-5", "12.5", "abc", "", 5 as unknown as string, "99999999999999999"]) expect(await startLimitChange(d, "u1", { nairaKobo }), String(nairaKobo)).toMatchObject({ ok: false });
    await grant(d, { value: "5000", assetCode: "EUR", assetScale: 2 });
    expect(await startLimitChange(d, "u1", { nairaKobo: "2000000" })).toEqual({ ok: false, reason: "unsupported_asset" });
  });
  it("the real rail needs a connected wallet", async () => {
    const d = await ready(deps({ walletReady: async () => false }));
    expect(await startLimitChange(d, "u1", { nairaKobo: "2000000" })).toEqual({ ok: false, reason: "wallet_not_connected" });
  });
});

describe("app limit: changing it needs the same approval as a payment", () => {
  it("a wrong PIN changes nothing, the right PIN stores it for this user only", async () => {
    const d = await ready();
    const s = await startLimitChange(d, "u1", { nairaKobo: "2000000" });
    if (!s.ok) throw new Error("start failed");
    const wrong = await finishLimitChange(d, "u1", { requestId: s.requestId, proof: pinProof(s.challenge, "9173") });
    expect(wrong).toMatchObject({ ok: false, reason: "wrong", triesLeft: 4 });
    expect((await appLimitStatus(d, "u1")).appLimit).toBeNull();
    if (wrong.ok || !wrong.challenge) throw new Error("expected a fresh challenge");
    const ok = await finishLimitChange(d, "u1", { requestId: s.requestId, proof: pinProof(wrong.challenge) });
    expect(ok).toMatchObject({ ok: true, limit: { value: "2000000", assetCode: "NGN", assetScale: 2 } });
    expect((await appLimitStatus(d, "u1")).appLimit).toEqual({ value: "2000000", assetCode: "NGN", assetScale: 2 });
    expect((await appLimitStatus(d, "u2")).appLimit).toBeNull();
  });
  it("a tap or confirm-button is not approval", async () => {
    const d = await ready();
    const s = await startLimitChange(d, "u1", { nairaKobo: "2000000" });
    if (!s.ok) throw new Error("start failed");
    expect(await finishLimitChange(d, "u1", { requestId: s.requestId, proof: { method: "confirm-button", challenge: s.challenge } })).toMatchObject({ ok: false, reason: "tap_not_enough" });
    expect(await finishLimitChange(d, "u1", { requestId: s.requestId, proof: undefined })).toMatchObject({ ok: false });
    expect((await appLimitStatus(d, "u1")).appLimit).toBeNull();
  });
  it("lowering it needs approval too, and it can be raised again up to the wallet limit", async () => {
    const d = await ready();
    expect((await setLimit(d, "2000000")).ok).toBe(true);
    const low = await startLimitChange(d, "u1", { nairaKobo: "500000" });
    if (!low.ok) throw new Error("start failed");
    expect(await finishLimitChange(d, "u1", { requestId: low.requestId, proof: { method: "pin", challenge: low.challenge, pin: "0000" } })).toMatchObject({ ok: false });
    expect((await appLimitStatus(d, "u1")).appLimit?.value).toBe("2000000");
    expect((await setLimit(d, "5000000")).ok).toBe(true);
  });
  it("a payment's challenge cannot approve a limit change, and one limit challenge cannot be used twice", async () => {
    const d = await ready();
    const pay1 = await startPayment(d, "u1", { payeeId: "c2", amountMinor: "100" });
    const s = await startLimitChange(d, "u1", { nairaKobo: "2000000" });
    if (!pay1.ok || !s.ok) throw new Error("start failed");
    expect(await finishLimitChange(d, "u1", { requestId: s.requestId, proof: pinProof(pay1.challenge) })).toMatchObject({ ok: false });
    const f = await finishLimitChange(d, "u1", { requestId: s.requestId, proof: pinProof(s.challenge) });
    expect(f.ok).toBe(false); // the failed try used the challenge up (a fresh one came back)
    const again = await finishLimitChange(d, "u1", { requestId: "req_nope", proof: pinProof(s.challenge) });
    expect(again).toEqual({ ok: false, reason: "not_found" });
  });
  it("another user cannot finish my change", async () => {
    const d = await ready();
    await setUserPin(d, "u2", { pin: "4826" });
    const s = await startLimitChange(d, "u1", { nairaKobo: "2000000" });
    if (!s.ok) throw new Error("start failed");
    expect(await finishLimitChange(d, "u2", { requestId: s.requestId, proof: pinProof(s.challenge) })).toEqual({ ok: false, reason: "not_found" });
  });
  it("cancel forgets it", async () => {
    const d = await ready();
    const s = await startLimitChange(d, "u1", { nairaKobo: "2000000" });
    if (!s.ok) throw new Error("start failed");
    await cancelLimitChange(d, "u1", { requestId: s.requestId });
    expect(await finishLimitChange(d, "u1", { requestId: s.requestId, proof: pinProof(s.challenge) })).toEqual({ ok: false, reason: "not_found" });
  });
  it("the limit is checked against the wallet again when approved (the wallet limit may have gone down)", async () => {
    const d = await ready();
    await grant(d, { value: "5000", assetCode: "USD", assetScale: 2 });
    const s = await startLimitChange(d, "u1", { nairaKobo: "2000000" });
    if (!s.ok) throw new Error("start failed");
    await grant(d, { value: "1000", assetCode: "USD", assetScale: 2 });
    expect(await finishLimitChange(d, "u1", { requestId: s.requestId, proof: pinProof(s.challenge) })).toMatchObject({ ok: false, reason: "over_wallet_limit" });
  });
});

describe("app limit: the server enforces it on pay/start", () => {
  it("no limit set: nothing changes", async () => {
    const d = await ready();
    expect((await pay(d, "4000000")).ok).toBe(true);
  });
  it("refuses a payment that would pass the limit, with the reason over_app_limit", async () => {
    const d = await ready();
    await setLimit(d, "100000"); // ₦1,000 a week
    const r = await startPayment(d, "u1", { payeeId: "c2", amountMinor: "100001" });
    expect(r).toEqual({ ok: false, reason: "over_app_limit" });
    expect((await startPayment(d, "u1", { payeeId: "c2", amountMinor: "100000" })).ok).toBe(true); // exactly the limit is fine
  });
  it("counts what was already spent this week", async () => {
    const d = await ready();
    await setLimit(d, "100000");
    expect((await pay(d, "60000")).ok).toBe(true);
    expect(await startPayment(d, "u1", { payeeId: "c2", amountMinor: "40001" })).toEqual({ ok: false, reason: "over_app_limit" });
    expect((await startPayment(d, "u1", { payeeId: "c2", amountMinor: "40000" })).ok).toBe(true);
  });
  it("uses the quote's amount (fees included), not the requested one", async () => {
    let n = 0;
    const d = await ready(deps({ quote: async (_u, _p, a) => ({ quoteId: `q${++n}`, debit: { value: String(BigInt(a) + 2000n), assetCode: "NGN", assetScale: 2 }, simulated: true }) }));
    await setLimit(d, "100000");
    expect(await startPayment(d, "u1", { payeeId: "c2", amountMinor: "99000" })).toEqual({ ok: false, reason: "over_app_limit" }); // 99,000 + 2,000 fee
    expect((await startPayment(d, "u1", { payeeId: "c2", amountMinor: "98000" })).ok).toBe(true);
  });
  it("does not count last week's payments", async () => {
    let t = WED - 8 * 86_400_000;
    const d = await ready(deps({ now: () => t }));
    await setLimit(d, "100000");
    expect((await pay(d, "100000")).ok).toBe(true); // last week
    t = WED;
    expect((await startPayment(d, "u1", { payeeId: "c2", amountMinor: "100000" })).ok).toBe(true);
  });
  it("another person's payments do not count", async () => {
    const d = await ready();
    await setUserPin(d, "u2", { pin: "4826" });
    await setLimit(d, "100000");
    const s = await startPayment(d, "u2", { payeeId: "c2", amountMinor: "100000" });
    if (!s.ok) throw new Error("u2 start failed");
    await finishPayment(d, "u2", { requestId: s.requestId, proof: pinProof(s.challenge) });
    expect((await startPayment(d, "u1", { payeeId: "c2", amountMinor: "100000" })).ok).toBe(true);
  });
  it("the same check runs again when approving, so two pending payments cannot both go through", async () => {
    const d = await ready();
    await setLimit(d, "100000");
    const a = await startPayment(d, "u1", { payeeId: "c2", amountMinor: "70000" });
    const b = await startPayment(d, "u1", { payeeId: "c1", amountMinor: "70000" });
    if (!a.ok || !b.ok) throw new Error("start failed");
    expect((await finishPayment(d, "u1", { requestId: a.requestId, proof: pinProof(a.challenge) })).ok).toBe(true);
    expect(await finishPayment(d, "u1", { requestId: b.requestId, proof: pinProof(b.challenge) })).toMatchObject({ ok: false, reason: "over_app_limit" });
  });
  it("a limit in another currency than the quote is not compared (nothing invented)", async () => {
    const d = await ready();
    await grant(d, { value: "5000", assetCode: "USD", assetScale: 2 });
    await setLimit(d, "2000000"); // USD 14.77
    expect((await startPayment(d, "u1", { payeeId: "c2", amountMinor: "5000000" })).ok).toBe(true); // a simulated NGN quote
  });
});

describe("app limit: on the shared judge wallet", () => {
  it("a person with no wallet of their own uses the judge wallet's limit as the ceiling", async () => {
    const d = deps({ walletReady: async () => true });
    await d.store.put("config", "judgeWallet", { cap: { value: "1000", assetCode: "USD", assetScale: 2 }, interval: "R/2026-11-23T00:00:00Z/P1W" });
    expect(await appLimitStatus(d, "u1")).toEqual({ ok: true, appLimit: null, walletCap: { value: "1000", assetCode: "USD", assetScale: 2 } });
  });
});
