// The shared judge wallet against the Firestore emulator: owner setup key and lock, own wallet preferred,
// judge wallet used when there is none, abuse limits. Fake wallets, no real money.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as setupRoute } from "@/app/judge-setup/route";
import { FirestoreStore } from "@/lib/store/firestore";
import type { Amount } from "@/lib/money";
import type { PaymentsGateway, WalletInfo } from "@/lib/op/types";
import { opPayDeps } from "@/lib/server/opdeps";
import { finishPayment, setUserPin, startPayment, type PayDeps } from "@/lib/server/payflow";
import { saveGrant } from "@/lib/server/walletgrant";
import { JUDGE_COLL, JUDGE_ID, judgeRecord, saveJudgeGrant } from "@/lib/server/judge";

const store = new FirestoreStore();
const usd = (c: number): Amount => ({ value: String(c), assetCode: "USD", assetScale: 2 });
const wallet: WalletInfo = { id: "https://w.test/payer", assetCode: "USD", assetScale: 2, authServer: "a", resourceServer: "r" };
const J = { accessToken: "JUDGE-TOK", manageUrl: "m", continueUri: "c", continueToken: "ct", cap: usd(1000), interval: `R/${new Date(Date.now() - 3_600_000).toISOString().replace(/\.\d{3}Z$/, "Z")}/P1W` };
const get = (q: string) => setupRoute(new Request(`https://pay-alone-hybrid.vercel.app/judge-setup${q}`));

beforeAll(() => {
  process.env.APP_SECRET = "test-secret-test-secret-test-secret-1234";
  vi.spyOn(console, "info").mockImplementation(() => {});
});
beforeEach(async () => {
  await store.delete(JUDGE_COLL, JUDGE_ID);
});

describe("judge setup route", () => {
  it("needs the key: disabled without JUDGE_SETUP_KEY, 403 for a wrong or missing key", async () => {
    delete process.env.JUDGE_SETUP_KEY;
    expect((await get("?key=x")).status).toBe(404);
    process.env.JUDGE_SETUP_KEY = "right-key-123";
    expect((await get("")).status).toBe(403);
    expect((await get("?key=wrong")).status).toBe(403);
  });
  it("is locked once a judge wallet is saved, until the doc is deleted", async () => {
    process.env.JUDGE_SETUP_KEY = "right-key-123";
    await saveJudgeGrant(store, J, Date.now());
    const r = await get("?key=right-key-123&go=1");
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("locked");
    expect(await saveJudgeGrant(store, { ...J, accessToken: "OTHER" }, Date.now())).toBe(false);
    await store.delete(JUDGE_COLL, JUDGE_ID);
    expect(await saveJudgeGrant(store, J, Date.now())).toBe(true);
  });
  it("with the key and nothing saved, MOCK_OP says the real rail is not ready (no wallet contacted)", async () => {
    process.env.JUDGE_SETUP_KEY = "right-key-123";
    expect((await get("?key=right-key-123")).status).toBe(503);
  });
});

function gw() {
  const tokens: string[] = [];
  const g = {
    simulated: false,
    getWallet: async () => wallet,
    createQuote: async () => ({ id: "q1", debitAmount: usd(150), receiveAmount: usd(148) }),
    createOutgoingPayment: async (a: { accessToken: string }) => (tokens.push(a.accessToken), { id: "op1", failed: false, sentAmount: usd(148) }),
    getOutgoingPayment: async () => ({ id: "op1", failed: false, sentAmount: usd(148) }),
  } as unknown as PaymentsGateway;
  const merchant = { simulated: false, getWallet: async () => wallet, createIncomingPayment: async () => ({ id: "ip1" }) } as unknown as PaymentsGateway;
  return { g, merchant, tokens };
}

describe("paying from the judge wallet (emulator)", () => {
  const mk = (userId: string, debit = 150) => {
    const f = gw();
    const o = opPayDeps({ store, merchant: f.merchant, wallet: f.g, receiverUrl: "https://w.test/receiver", payerUrl: wallet.id, sleep: async () => {} });
    const d: PayDeps = { store, baseUrl: "https://pay-alone-hybrid.vercel.app", limitMinor: 5_000_000, contacts: async () => [{ id: "c1", name: "Tunde" }], ...o, quote: async () => ({ quoteId: "q1", debit: usd(debit), simulated: false }) };
    void userId;
    return { d, f };
  };
  const pay = async (d: PayDeps, u: string) => {
    const s = await startPayment(d, u, { payeeId: "c1", amountMinor: "100000" });
    if (!s.ok) return s;
    return finishPayment(d, u, { requestId: s.requestId, proof: { method: "pin", challenge: s.challenge, pin: "4826" } });
  };
  const uid = () => `judgeuser${Math.random().toString(36).slice(2, 10)}`;

  it("a user without a wallet pays from the judge wallet; the receipt says so", async () => {
    await saveJudgeGrant(store, J, Date.now());
    const u = uid();
    const { d, f } = mk(u);
    await setUserPin(d, u, { pin: "4826" });
    const r = await pay(d, u);
    expect(r.ok && r.receipt.source).toBe("judge_wallet");
    expect(f.tokens).toEqual(["JUDGE-TOK"]);
  });
  it("a user with their own wallet pays from it", async () => {
    await saveJudgeGrant(store, J, Date.now());
    const u = uid();
    await saveGrant(store, u, { ...J, accessToken: "OWN-TOK" });
    const { d, f } = mk(u);
    await setUserPin(d, u, { pin: "4826" });
    const r = await pay(d, u);
    expect(r.ok && r.receipt.source).toBeUndefined();
    expect(f.tokens).toEqual(["OWN-TOK"]);
  });
  it("enforces $20 per payment, 5 per user per day, and the weekly limit", async () => {
    await saveJudgeGrant(store, J, Date.now());
    const u = uid();
    const big = mk(u, 2001);
    await setUserPin(big.d, u, { pin: "4826" });
    expect(await startPayment(big.d, u, { payeeId: "c1", amountMinor: "100000" })).toMatchObject({ ok: false, reason: "judge_over_payment" });
    const { d } = mk(u, 10);
    for (let i = 0; i < 5; i++) expect((await pay(d, u)).ok).toBe(true);
    expect(await startPayment(d, u, { payeeId: "c1", amountMinor: "100000" })).toMatchObject({ ok: false, reason: "judge_user_day" });
    // the shared week: fill the rest of the $10 cap with other people's payments
    for (let i = 0; i < 4; i++) await judgeRecord(store, uid(), usd(237), Date.now());
    const u2 = uid();
    await setUserPin(d, u2, { pin: "4826" });
    expect(await startPayment(d, u2, { payeeId: "c1", amountMinor: "100000" })).toMatchObject({ ok: false, reason: "judge_week" });
  });
});
