// Airtime, data, TV and electricity from the customer's own account: same approval, limits and templates.
import { beforeAll, describe, expect, it } from "vitest";
import { MemoryStore } from "../store/memory";
import { SafeHavenError } from "../rails/safehaven";
import { setUserPin } from "./payflow";
import { finishBill, startBill, statusBill, type BillDeps } from "./billpay";
import { reserveSpend } from "./moneylimits";

beforeAll(() => {
  process.env.APP_SECRET = "test-secret-test-secret-test-secret-1234";
});

function fakeVas(over: Partial<BillDeps["vas"]> = {}) {
  const calls = { purchase: [] as any[], verify: [] as any[] };
  const vas: BillDeps["vas"] = {
    vasServices: async () => [
      { id: "sA", name: "Mobile Recharge", identifier: "AIRTIME" },
      { id: "sD", name: "DATA PURCHASE", identifier: "DATA" },
      { id: "sT", name: "CABLE TV", identifier: "CABLETV" },
      { id: "sU", name: "UTILITY", identifier: "UTILITY" },
    ],
    vasCategories: async (sid) =>
      ({
        sA: [{ id: "cMTN", name: "MTN", identifier: "MTN", fixedAmount: false }],
        sD: [{ id: "cMTND", name: "MTN", identifier: "MTN", fixedAmount: true }],
        sT: [{ id: "cGO", name: "GOTV", identifier: "GOTV", fixedAmount: true }],
        sU: [{ id: "cIK", name: "Ikeja Electric", identifier: "IKEDC", fixedAmount: false }],
      })[sid] ?? [],
    vasProducts: async (cid) => (cid === "cMTND" ? [{ name: "1GB 1 day", bundleCode: "d1", amountKobo: 30_000n, duration: "1 day", fixedAmount: true }] : [{ name: "Gotv Max", bundleCode: "gb3", amountKobo: 720_000n, duration: "1 month", fixedAmount: true }]),
    vasVerify: async (a) => (calls.verify.push(a), { name: "JOHN DOE", vendType: "PREPAID", minKobo: 50_000n, maxKobo: 100_000_000n }),
    vasPurchase: async (p) => (calls.purchase.push(p), { state: "completed", vasId: "v1", ...(p.kind === "utility" ? { token: "12345678901234567890" } : {}) }),
    vasStatus: async () => ({ state: "completed", vasId: "v1" }),
    ...over,
  };
  return { vas, calls };
}
async function deps(vas: BillDeps["vas"], over: Partial<BillDeps> = {}): Promise<BillDeps> {
  const store = new MemoryStore();
  await store.put("bank_customers", "live|u1", { userId: "u1", mode: "live", accountId: "acc1", accountNumber: "0123456780" });
  await setUserPin({ store } as any, "u1", { pin: "4826" });
  return { store, baseUrl: "https://usepayalone.tech", limitMinor: 5_000_000, rail: {} as any, mode: "live", env: { VOICE_LIMIT_MINOR: "2000000" }, gate: async () => ({ ok: true, mode: "live" }), vas, ...over };
}
const pin = (s: { challenge: string }) => ({ method: "pin", challenge: s.challenge, pin: "4826" });

describe("start: read-back built from the bank's own names and prices", () => {
  it("airtime: provider and phone read back; amount from the customer", async () => {
    const { vas } = fakeVas();
    const s = await startBill(await deps(vas), "u1", { kind: "airtime", categoryId: "cMTN", amountMinor: "50000", phone: "08031234567" });
    expect(s).toMatchObject({ ok: true });
    if (s.ok) expect(s.readBack).toBe("You want to buy 500 naira of MTN airtime for 0 8 0 3 1 2 3 4 5 6 7. To approve, use your fingerprint or type your PIN. Say no to cancel.");
  });
  it("data: the price comes from the bank's product list, never from the browser", async () => {
    const { vas } = fakeVas();
    const s = await startBill(await deps(vas), "u1", { kind: "data", categoryId: "cMTND", bundleCode: "d1", amountMinor: "1", phone: "08031234567" });
    if (!s.ok) throw new Error(s.reason);
    expect(s.debit.value).toBe("30000");
    expect(s.readBack).toContain("MTN data bundle, 1GB 1 day, for 300 naira");
  });
  it("electricity: the meter is checked first and the provider's name for it is read back", async () => {
    const { vas, calls } = fakeVas();
    const s = await startBill(await deps(vas), "u1", { kind: "utility", categoryId: "cIK", amountMinor: "200000", meterNumber: "01234567891" });
    expect(calls.verify[0]).toEqual({ categoryId: "cIK", entityNumber: "01234567891" });
    if (s.ok) expect(s.readBack).toContain("2,000 naira of Ikeja Electric electricity for meter ending 7891, in the name JOHN DOE");
  });
  it("electricity below the provider's minimum is refused", async () => {
    const { vas } = fakeVas();
    expect(await startBill(await deps(vas), "u1", { kind: "utility", categoryId: "cIK", amountMinor: "10000", meterNumber: "01234567891" })).toMatchObject({ ok: false, reason: "below_minimum" });
  });
  it("TV: card checked, bundle price from the bank", async () => {
    const { vas } = fakeVas();
    const s = await startBill(await deps(vas), "u1", { kind: "cabletv", categoryId: "cGO", bundleCode: "gb3", cardNumber: "1234567890" });
    if (s.ok) expect(s.readBack).toContain("GOTV Gotv Max for 7,200 naira for card ending 7890, in the name JOHN DOE");
  });
  it("refuses unknown providers, kinds, bundles and bad numbers", async () => {
    const { vas } = fakeVas();
    const d = await deps(vas);
    expect(await startBill(d, "u1", { kind: "airtime", categoryId: "cNOPE", amountMinor: "100", phone: "08031234567" })).toMatchObject({ ok: false, reason: "unknown_provider" });
    expect(await startBill(d, "u1", { kind: "loan", categoryId: "cMTN", amountMinor: "100", phone: "08031234567" })).toMatchObject({ ok: false, reason: "bad_kind" });
    expect(await startBill(d, "u1", { kind: "data", categoryId: "cMTND", bundleCode: "zzz", phone: "08031234567" })).toMatchObject({ ok: false, reason: "unknown_bundle" });
    expect(await startBill(d, "u1", { kind: "airtime", categoryId: "cMTN", amountMinor: "100", phone: "123" })).toMatchObject({ ok: false, reason: "bad_phone" });
  });
  it("no account, kill switch, per-payment limit", async () => {
    const { vas } = fakeVas();
    const d = await deps(vas);
    expect(await startBill(d, "u9", { kind: "airtime", categoryId: "cMTN", amountMinor: "100", phone: "08031234567" })).toMatchObject({ ok: false });
    expect(await startBill(await deps(vas, { gate: async () => ({ ok: false, reason: "paused" }) }), "u1", { kind: "airtime", categoryId: "cMTN", amountMinor: "100", phone: "08031234567" })).toMatchObject({ ok: false, reason: "paused" });
    expect(await startBill(d, "u1", { kind: "airtime", categoryId: "cMTN", amountMinor: "2000001", phone: "08031234567" })).toMatchObject({ ok: false, reason: "over_payment_limit" });
  });
});

describe("finish: server approval, then exactly one purchase from the customer's account", () => {
  it("PIN approves; buys once from the customer's account; electricity token read digit by digit; receipt REAL", async () => {
    const { vas, calls } = fakeVas();
    const d = await deps(vas);
    const s = await startBill(d, "u1", { kind: "utility", categoryId: "cIK", amountMinor: "200000", meterNumber: "01234567891" });
    if (!s.ok) throw new Error(s.reason);
    const f = await finishBill(d, "u1", { requestId: s.requestId, proof: pin(s) });
    expect(calls.purchase).toHaveLength(1);
    expect(calls.purchase[0]).toMatchObject({ kind: "utility", debitAccountNumber: "0123456780", amountKobo: 200_000n, meterNumber: "01234567891", vendType: "PREPAID", externalReference: s.requestId });
    expect(f).toMatchObject({ ok: true, receipt: { real: true, state: "completed" } });
    if (f.ok) expect(f.spoken).toContain("1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0");
    expect(await finishBill(d, "u1", { requestId: s.requestId, proof: pin(s) })).toMatchObject({ ok: false });
    expect(calls.purchase).toHaveLength(1);
  });
  it("a tap is not approval; a wrong PIN buys nothing", async () => {
    const { vas, calls } = fakeVas();
    const d = await deps(vas);
    const s = await startBill(d, "u1", { kind: "airtime", categoryId: "cMTN", amountMinor: "50000", phone: "08031234567" });
    if (!s.ok) throw new Error();
    expect(await finishBill(d, "u1", { requestId: s.requestId, proof: { method: "confirm-button", challenge: s.challenge } })).toMatchObject({ ok: false, reason: "tap_not_enough" });
    const s2 = await startBill(d, "u1", { kind: "airtime", categoryId: "cMTN", amountMinor: "50000", phone: "08031234567" });
    if (!s2.ok) throw new Error();
    expect(await finishBill(d, "u1", { requestId: s2.requestId, proof: { ...pin(s2), pin: "9173" } })).toMatchObject({ ok: false, reason: "wrong" });
    expect(calls.purchase).toHaveLength(0);
  });
  it("daily limit at finish; a refused purchase gives the amount back", async () => {
    const { vas } = fakeVas({ vasPurchase: async () => { throw new SafeHavenError("rejected", "Insufficient funds."); } });
    const d = await deps(vas);
    await reserveSpend(d.store, { VOICE_LIMIT_MINOR: "5000000" }, "u1", "x", 4_960_000n);
    const s = await startBill(d, "u1", { kind: "airtime", categoryId: "cMTN", amountMinor: "50000", phone: "08031234567" });
    if (!s.ok) throw new Error();
    expect(await finishBill(d, "u1", { requestId: s.requestId, proof: pin(s) })).toMatchObject({ ok: false, reason: "over_daily_limit" });
    const s2 = await startBill(d, "u1", { kind: "airtime", categoryId: "cMTN", amountMinor: "40000", phone: "08031234567" });
    if (!s2.ok) throw new Error();
    expect(await finishBill(d, "u1", { requestId: s2.requestId, proof: pin(s2) })).toMatchObject({ ok: false, reason: "payment_failed" });
    expect((await reserveSpend(d.store, { VOICE_LIMIT_MINOR: "5000000" }, "u1", "y", 40_000n)).ok).toBe(true);
  });
  it("a lost answer is 'unknown': never bought again; status asks the bank", async () => {
    const { vas, calls } = fakeVas({ vasPurchase: async () => { throw new SafeHavenError("outcome_unknown", "lost"); } });
    const d = await deps(vas);
    const s = await startBill(d, "u1", { kind: "airtime", categoryId: "cMTN", amountMinor: "50000", phone: "08031234567" });
    if (!s.ok) throw new Error();
    const f = await finishBill(d, "u1", { requestId: s.requestId, proof: pin(s) });
    expect(f).toMatchObject({ ok: true, receipt: { state: "unknown" } });
    if (f.ok) expect(f.spoken).toMatch(/do not pay again/i);
    expect(calls.purchase).toHaveLength(0);
    // vasId unknown, so status cannot be asked by id: it stays unknown and says so.
    expect(await statusBill(d, "u1", { requestId: s.requestId })).toMatchObject({ ok: true, receipt: { state: "unknown" } });
  });
});
