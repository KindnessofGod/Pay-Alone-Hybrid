// Real-money rules for bank payments: the customer's own account, limits, the kill switch, new-payee check.
import { beforeAll, describe, expect, it } from "vitest";
import { MemoryStore } from "../store/memory";
import { setUserPin } from "./payflow";
import { finishBankPayment, startBankPayment, statusBankPayment, type BankDeps } from "./bankpay";
import { reserveSpend } from "./moneylimits";

beforeAll(() => {
  process.env.APP_SECRET = "test-secret-test-secret-test-secret-1234";
});

type Rail = BankDeps["rail"];
function fakeRail(over: Partial<Rail> = {}) {
  const calls = { transfer: [] as any[], status: [] as any[] };
  const rail: Rail = {
    nameEnquiry: async (a) => ({ accountName: "TUNDE ADEYEMI", sessionId: "SESS1", accountNumber: a.accountNumber, bankCode: a.bankCode }),
    transfer: async (a) => (calls.transfer.push(a), { state: "completed", sessionId: "NIP1", paymentReference: a.paymentReference }),
    transferStatus: async (a) => (calls.status.push(a), { state: "completed", sessionId: "NIP1" }),
    ...over,
  };
  return { rail, calls };
}
async function liveDeps(rail: Rail, over: Partial<BankDeps> = {}): Promise<BankDeps> {
  const store = new MemoryStore();
  await store.put("bank_customers", "live|u1", { userId: "u1", mode: "live", accountId: "acc1", accountNumber: "0123456780", accountName: "X / ADA OBI", idType: "BVN", idLast4: "5678", verificationId: "v", consentVersion: "x", createdAt: "x" });
  await setUserPin({ store } as any, "u1", { pin: "4826" });
  return { store, baseUrl: "https://usepayalone.tech", limitMinor: 5_000_000, rail, mode: "live", env: { VOICE_LIMIT_MINOR: "2000000" }, gate: async () => ({ ok: true, mode: "live" }), ...over };
}
const body = { bankCode: "058", accountNumber: "0123456789", amountMinor: "150050" };
const pin = (s: { challenge: string }) => ({ method: "pin", challenge: s.challenge, pin: "4826" });

async function pay(d: BankDeps, b = body) {
  const s = await startBankPayment(d, "u1", b);
  if (!s.ok) return s;
  return finishBankPayment(d, "u1", { requestId: s.requestId, proof: pin(s), newPayeeConfirmed: true });
}

describe("live mode: money leaves the customer's OWN account, never ours", () => {
  it("refuses a customer with no live account", async () => {
    const { rail } = fakeRail();
    const d = await liveDeps(rail);
    await d.store.delete("bank_customers", "live|u1");
    expect(await startBankPayment(d, "u1", body)).toMatchObject({ ok: false, reason: "no_account" });
  });
  it("debits the customer's sub-account and marks the receipt REAL", async () => {
    const { rail, calls } = fakeRail();
    const d = await liveDeps(rail, { debitAccount: "9999999999" });
    const r = await pay(d);
    expect(calls.transfer[0].debitAccountNumber).toBe("0123456780");
    expect(r).toMatchObject({ ok: true, receipt: { real: true, sandbox: false, mode: "live", debitAccountId: "acc1" } });
    if (r.ok && "spoken" in r) {
      expect(r.spoken).toContain("real money");
      expect(r.spoken).not.toContain("sandbox");
    }
  });
  it("the sandbox still works as before, from the shared sandbox account when the user has none, and stays labelled", async () => {
    const { rail, calls } = fakeRail();
    const d = await liveDeps(rail, { mode: "sandbox", debitAccount: "9000000001", gate: async () => ({ ok: true, mode: "sandbox" }) });
    const r = await pay(d);
    expect(calls.transfer[0].debitAccountNumber).toBe("9000000001");
    expect(r).toMatchObject({ ok: true, receipt: { real: false, sandbox: true } });
  });
});

describe("kill switch", () => {
  it("refuses at start and again at finish, so a switch flipped mid-payment still stops it", async () => {
    const { rail, calls } = fakeRail();
    let paused = false;
    const d = await liveDeps(rail, { gate: async () => (paused ? { ok: false, reason: "paused" } : { ok: true, mode: "live" }) });
    const s = await startBankPayment(d, "u1", body);
    expect(s.ok).toBe(true);
    paused = true;
    if (s.ok) expect(await finishBankPayment(d, "u1", { requestId: s.requestId, proof: pin(s), newPayeeConfirmed: true })).toMatchObject({ ok: false, reason: "paused" });
    expect(await startBankPayment(d, "u1", body)).toMatchObject({ ok: false, reason: "paused" });
    expect(calls.transfer).toHaveLength(0);
  });
});

describe("limits", () => {
  it("per-payment limit at start", async () => {
    const { rail } = fakeRail();
    const d = await liveDeps(rail);
    expect(await startBankPayment(d, "u1", { ...body, amountMinor: "2000001" })).toMatchObject({ ok: false, reason: "over_payment_limit" });
  });
  it("daily limit is enforced at finish, before the bank is asked", async () => {
    const { rail, calls } = fakeRail();
    const d = await liveDeps(rail);
    await reserveSpend(d.store, { VOICE_LIMIT_MINOR: "5000000" }, "u1", "earlier", 4_900_000n);
    const r = await pay(d);
    expect(r).toMatchObject({ ok: false, reason: "over_daily_limit" });
    expect(calls.transfer).toHaveLength(0);
  });
  it("a refused transfer gives the amount back to today's limit", async () => {
    const { rail } = fakeRail({ transfer: async () => ({ state: "failed" }) });
    const d = await liveDeps(rail);
    await reserveSpend(d.store, { VOICE_LIMIT_MINOR: "5000000" }, "u1", "earlier", 4_800_000n);
    expect(await pay(d)).toMatchObject({ ok: false, reason: "payment_failed" });
    const after = await reserveSpend(d.store, { VOICE_LIMIT_MINOR: "5000000" }, "u1", "next", 200_000n);
    expect(after.ok).toBe(true);
  });
});

describe("first payment to a new person: extra read-back and confirm", () => {
  it("the read-back says it is a new person; finish refuses until the customer confirms, without using up the approval", async () => {
    const { rail, calls } = fakeRail();
    const d = await liveDeps(rail);
    const s = await startBankPayment(d, "u1", body);
    if (!s.ok) throw new Error("start");
    expect(s.newPayee).toBe(true);
    expect(s.readBack).toMatch(/first time/i);
    expect(await finishBankPayment(d, "u1", { requestId: s.requestId, proof: pin(s) })).toMatchObject({ ok: false, reason: "confirm_new_payee" });
    expect(calls.transfer).toHaveLength(0);
    expect(await finishBankPayment(d, "u1", { requestId: s.requestId, proof: pin(s), newPayeeConfirmed: true })).toMatchObject({ ok: true });
  });
  it("after one completed payment, the same account is no longer new", async () => {
    const { rail } = fakeRail();
    const d = await liveDeps(rail);
    await pay(d);
    const s = await startBankPayment(d, "u1", body);
    expect(s).toMatchObject({ ok: true, newPayee: false });
  });
});

describe("processing (statusCode 202): poll, and settle the limit when the bank decides", () => {
  it("a reversed payment found by status releases the limit and deletes the receipt", async () => {
    const { rail } = fakeRail({ transfer: async (a) => ({ state: "processing", paymentReference: a.paymentReference }), transferStatus: async () => ({ state: "reversed" }) });
    const d = await liveDeps(rail, { env: { VOICE_LIMIT_MINOR: "5000000" } });
    const r = await pay(d, { ...body, amountMinor: "5000000" });
    if (!r.ok || !("receipt" in r)) throw new Error("pay");
    expect(r.receipt.state).toBe("processing");
    expect(await statusBankPayment(d, "u1", { requestId: r.receipt.requestId })).toMatchObject({ ok: false, reason: "reversed" });
    expect((await reserveSpend(d.store, { VOICE_LIMIT_MINOR: "5000000" }, "u1", "again", 5_000_000n)).ok).toBe(true);
  });
});
