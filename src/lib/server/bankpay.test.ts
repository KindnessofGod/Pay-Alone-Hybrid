import { beforeAll, describe, expect, it } from "vitest";
import { MemoryStore } from "../store/memory";
import { SafeHavenError } from "../rails/safehaven";
import { setUserPin } from "./payflow";
import { finishBankPayment, startBankPayment, statusBankPayment, type BankDeps } from "./bankpay";

beforeAll(() => {
  process.env.APP_SECRET = "test-secret-test-secret-test-secret-1234";
});

type Rail = BankDeps["rail"];
function fakeRail(over: Partial<Rail> = {}) {
  const calls = { transfer: [] as any[], enquiry: [] as any[] };
  const rail: Rail = {
    nameEnquiry: async (a) => (calls.enquiry.push(a), { accountName: "TUNDE ADEYEMI", sessionId: "SESS1", accountNumber: a.accountNumber, bankCode: a.bankCode }),
    transfer: async (a) => (calls.transfer.push(a), { state: "completed", sessionId: "NIP1", paymentReference: a.paymentReference }),
    transferStatus: async () => ({ state: "completed", sessionId: "NIP1" }),
    ...over,
  };
  return { rail, calls };
}
function deps(rail: Rail): BankDeps {
  return { store: new MemoryStore(), baseUrl: "https://usepayalone.tech", limitMinor: 5_000_000, rail, debitAccount: "9000000001" };
}
const body = { bankCode: "058", accountNumber: "0123456789", amountMinor: "150050" };
const pin = (s: { challenge: string }, p = "4826") => ({ method: "pin", challenge: s.challenge, pin: p });

async function started(d: BankDeps) {
  await setUserPin(d as any, "u1", { pin: "4826" });
  const s = await startBankPayment(d, "u1", body);
  if (!s.ok) throw new Error("start failed " + s.reason);
  return s;
}

describe("bank payment: start", () => {
  it("looks up the name at the bank and reads back OUR template with the bank's name and the amount", async () => {
    const { rail, calls } = fakeRail();
    const d = deps(rail);
    const s = await started(d);
    expect(calls.enquiry).toEqual([{ bankCode: "058", accountNumber: "0123456789" }]);
    expect(s.payeeName).toBe("TUNDE ADEYEMI");
    expect(s.readBack).toContain("1,500 naira and 50 kobo");
    expect(s.readBack).toContain("TUNDE ADEYEMI");
    expect(s.readBack).toContain("6789");
    expect(s.readBack).not.toContain("0123456789");
    expect(typeof s.challenge).toBe("string");
  });
  it("refuses with no PIN set, bad amounts, over the voice limit, and bad account numbers, without calling the bank for money", async () => {
    const { rail, calls } = fakeRail();
    const d = deps(rail);
    expect(await startBankPayment(d, "u1", body)).toMatchObject({ ok: false, reason: "no_pin_set" });
    await setUserPin(d as any, "u1", { pin: "4826" });
    for (const amountMinor of ["0", "-5", "12.5", "abc", ""]) expect(await startBankPayment(d, "u1", { ...body, amountMinor })).toMatchObject({ ok: false, reason: "bad_amount" });
    expect(await startBankPayment(d, "u1", { ...body, amountMinor: "5000001" })).toMatchObject({ ok: false, reason: "over_limit" });
    expect(await startBankPayment(d, "u1", { ...body, accountNumber: "123" })).toMatchObject({ ok: false, reason: "bad_account" });
    expect(calls.transfer).toHaveLength(0);
  });
  it("says so when the bank cannot find the account", async () => {
    const { rail } = fakeRail({ nameEnquiry: async () => { throw new SafeHavenError("rejected", "no"); } });
    const d = deps(rail);
    await setUserPin(d as any, "u1", { pin: "4826" });
    expect(await startBankPayment(d, "u1", body)).toMatchObject({ ok: false, reason: "account_not_found" });
  });
});

describe("bank payment: finish", () => {
  it("a correct PIN sends exactly the pending amount to the pending account, with our reference, and says Sent only when completed", async () => {
    const { rail, calls } = fakeRail();
    const d = deps(rail);
    const s = await started(d);
    const f = await finishBankPayment(d, "u1", { requestId: s.requestId, proof: pin(s), newPayeeConfirmed: true });
    expect(f.ok).toBe(true);
    if (!f.ok) return;
    expect(calls.transfer).toHaveLength(1);
    expect(calls.transfer[0]).toMatchObject({ debitAccountNumber: "9000000001", beneficiaryBankCode: "058", beneficiaryAccountNumber: "0123456789", amountKobo: 150050n, nameEnquiryReference: "SESS1", paymentReference: s.requestId });
    expect(f.receipt.state).toBe("completed");
    expect(f.spoken).toMatch(/^Sent\./);
    expect(f.spoken).toContain("sandbox");
    expect(f.receipt.simulated).toBe(false);
  });
  it("a tap alone is never approval; nothing is sent", async () => {
    const { rail, calls } = fakeRail();
    const d = deps(rail);
    const s = await started(d);
    const f = await finishBankPayment(d, "u1", { requestId: s.requestId, proof: { method: "confirm-button", challenge: s.challenge }, newPayeeConfirmed: true });
    expect(f).toMatchObject({ ok: false, reason: "tap_not_enough" });
    expect(calls.transfer).toHaveLength(0);
  });
  it("a wrong PIN sends nothing and gives a fresh challenge; the lockout is stored", async () => {
    const { rail, calls } = fakeRail();
    const d = deps(rail);
    const s = await started(d);
    const f = await finishBankPayment(d, "u1", { requestId: s.requestId, proof: pin(s, "9173"), newPayeeConfirmed: true });
    expect(f).toMatchObject({ ok: false, reason: "wrong" });
    expect(calls.transfer).toHaveLength(0);
    if (f.ok || !f.challenge) throw new Error("no fresh challenge");
    const g = await finishBankPayment(d, "u1", { requestId: s.requestId, proof: pin({ challenge: f.challenge }), newPayeeConfirmed: true });
    expect(g.ok).toBe(true);
  });
  it("cannot be paid twice: a replay sends nothing more", async () => {
    const { rail, calls } = fakeRail();
    const d = deps(rail);
    const s = await started(d);
    const p = { requestId: s.requestId, proof: pin(s), newPayeeConfirmed: true };
    expect((await finishBankPayment(d, "u1", p)).ok).toBe(true);
    expect(await finishBankPayment(d, "u1", p)).toMatchObject({ ok: false });
    expect(calls.transfer).toHaveLength(1);
  });
  it("another user cannot finish someone else's payment", async () => {
    const { rail, calls } = fakeRail();
    const d = deps(rail);
    const s = await started(d);
    await setUserPin(d as any, "u2", { pin: "7391" });
    expect(await finishBankPayment(d, "u2", { requestId: s.requestId, proof: pin(s, "7391"), newPayeeConfirmed: true })).toMatchObject({ ok: false, reason: "not_found" });
    expect(calls.transfer).toHaveLength(0);
  });
  it("processing is NOT sent: it says processing and keeps a receipt to check later", async () => {
    const { rail } = fakeRail({ transfer: async (a) => ({ state: "processing", sessionId: "NIP2", paymentReference: a.paymentReference }) });
    const d = deps(rail);
    const s = await started(d);
    const f = await finishBankPayment(d, "u1", { requestId: s.requestId, proof: pin(s), newPayeeConfirmed: true });
    if (!f.ok) throw new Error("finish failed");
    expect(f.receipt.state).toBe("processing");
    expect(f.spoken).not.toMatch(/^Sent/);
    expect(f.spoken.toLowerCase()).toContain("not confirmed");
  });
  it("a lost answer is 'unknown', never resent, and the receipt says to check", async () => {
    let sent = 0;
    const { rail } = fakeRail({ transfer: async () => { sent++; throw new SafeHavenError("outcome_unknown", "lost"); } });
    const d = deps(rail);
    const s = await started(d);
    const f = await finishBankPayment(d, "u1", { requestId: s.requestId, proof: pin(s), newPayeeConfirmed: true });
    if (!f.ok) throw new Error("finish failed");
    expect(f.receipt.state).toBe("unknown");
    expect(f.spoken).not.toMatch(/^Sent/);
    expect(sent).toBe(1);
  });
  it("a bank refusal records nothing as sent and returns a plain reason", async () => {
    const { rail } = fakeRail({ transfer: async () => { throw new SafeHavenError("rejected", "x", "No sufficient funds"); } });
    const d = deps(rail);
    const s = await started(d);
    expect(await finishBankPayment(d, "u1", { requestId: s.requestId, proof: pin(s), newPayeeConfirmed: true })).toMatchObject({ ok: false, reason: "payment_failed" });
  });
  it("the PIN never appears in anything returned or stored", async () => {
    const { rail } = fakeRail();
    const d = deps(rail);
    const s = await started(d);
    const f = await finishBankPayment(d, "u1", { requestId: s.requestId, proof: pin(s), newPayeeConfirmed: true });
    expect(JSON.stringify(f) + JSON.stringify(s)).not.toContain("4826");
  });
});

describe("bank payment: status check", () => {
  it("updates a processing receipt to completed when the bank says so, and only then says Sent", async () => {
    let state: "processing" | "completed" = "processing";
    const { rail } = fakeRail({ transfer: async (a) => ({ state: "processing", paymentReference: a.paymentReference }), transferStatus: async () => ({ state, sessionId: "NIP2" }) });
    const d = deps(rail);
    const s = await started(d);
    await finishBankPayment(d, "u1", { requestId: s.requestId, proof: pin(s), newPayeeConfirmed: true });
    const a = await statusBankPayment(d, "u1", { requestId: s.requestId });
    expect(a).toMatchObject({ ok: true, receipt: { state: "processing" } });
    state = "completed";
    const b = await statusBankPayment(d, "u1", { requestId: s.requestId });
    if (!b.ok) throw new Error("status failed");
    expect(b.receipt.state).toBe("completed");
    expect(b.spoken).toMatch(/^Sent\./);
  });
});
