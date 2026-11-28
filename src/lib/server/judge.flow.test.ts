// The judge wallet through the real flow pieces: owner setup grant, token rotation, paying, limits, receipts.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { open } from "../secret";
import type { Amount } from "../money";
import { interactionHash } from "../op/hash";
import type { PaymentsGateway, WalletInfo } from "../op/types";
import { MemoryStore } from "../store/memory";
import { opPayDeps } from "./opdeps";
import { finishPayment, setUserPin, startPayment, type PayDeps } from "./payflow";
import { finishWalletConnect, startWalletConnect, walletStatus, saveGrant } from "./walletgrant";
import { JUDGE_COLL, JUDGE_ID, judgeRecord, saveJudgeGrant } from "./judge";

const payer: WalletInfo = { id: "https://w.test/payer", assetCode: "USD", assetScale: 2, authServer: "https://auth.w.test", resourceServer: "https://w.test/rs" };
const NOW = Date.parse("2026-11-27T10:00:00.123Z");
const usd = (c: number): Amount => ({ value: String(c), assetCode: "USD", assetScale: 2 });

beforeAll(() => {
  process.env.APP_SECRET = "test-secret-test-secret-test-secret-1234";
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

function walletGw() {
  const seen: { limits?: { debitAmount: Amount }; finishUri?: string; nonce?: string; tokens: string[]; rotated: number } = { tokens: [], rotated: 0 };
  const g = {
    simulated: false,
    getWallet: async () => payer,
    requestOutgoingGrant: async (a: { limits: { debitAmount: Amount }; finishUri: string; nonce: string }) => {
      Object.assign(seen, a);
      return { redirectUrl: "https://w.test/consent", continueUri: "https://auth.w.test/continue/1", continueToken: "RAW-CONT-1", finishNonce: "server-nonce", grantEndpoint: payer.authServer };
    },
    continueGrant: async () => ({ accessToken: "JUDGE-ACC-1", manageUrl: "https://auth.w.test/token/1", expiresIn: 600, continueUri: "https://auth.w.test/continue/2", continueToken: "RAW-CONT-2" }),
    rotateToken: async () => (seen.rotated++, { accessToken: "JUDGE-ACC-2", manageUrl: "https://auth.w.test/token/2", expiresIn: 600 }),
    createQuote: async () => ({ id: "q1", debitAmount: usd(150), receiveAmount: usd(148) }),
    createOutgoingPayment: async (a: { accessToken: string }) => (seen.tokens.push(a.accessToken), { id: "op1", failed: false, debitAmount: usd(150), receiveAmount: usd(148), sentAmount: usd(148) }),
    getOutgoingPayment: async () => ({ id: "op1", failed: false, sentAmount: usd(148) }),
  } as unknown as PaymentsGateway;
  const merchant = {
    simulated: false,
    getWallet: async () => ({ ...payer, id: "https://w.test/receiver" }),
    createIncomingPayment: async () => ({ id: "https://w.test/receiver/incoming-payments/ip1" }),
  } as unknown as PaymentsGateway;
  return { g, merchant, seen };
}

async function ownerSetup(store: MemoryStore, g: PaymentsGateway, seen: ReturnType<typeof walletGw>["seen"]) {
  const r = await startWalletConnect({ store, wallet: g, payerUrl: payer.id, userId: "judge_setup", origin: "https://pay-alone-hybrid.vercel.app", capMinor: 1000, now: () => NOW, target: "judge" });
  expect(r.ok).toBe(true);
  const state = /state=([\w-]+)/.exec(seen.finishUri!)![1];
  const hash = interactionHash(seen.nonce!, "server-nonce", "ref-1", payer.authServer);
  return finishWalletConnect({ store, wallet: g, state, interactRef: "ref-1", hash, now: () => NOW });
}

describe("owner setup", () => {
  it("saves the grant as the judge wallet (not any user's), sealed, then locks", async () => {
    const store = new MemoryStore();
    const { g, seen } = walletGw();
    expect(await ownerSetup(store, g, seen)).toEqual({ ok: true, judge: true });
    const doc = await store.get<{ accessToken: string; locked: boolean; cap: Amount }>(JUDGE_COLL, JUDGE_ID);
    expect(open(doc!.accessToken)).toBe("JUDGE-ACC-1");
    expect(doc).toMatchObject({ locked: true, cap: usd(1000) });
    expect(await store.get("grants", "judge_setup")).toBeNull();
    expect(JSON.stringify(store.dump())).not.toContain("JUDGE-ACC-1");
    // a second setup run cannot overwrite it
    const { g: g2, seen: s2 } = walletGw();
    expect(await ownerSetup(store, g2, s2)).toMatchObject({ ok: false });
    expect(open((await store.get<{ accessToken: string }>(JUDGE_COLL, JUDGE_ID))!.accessToken)).toBe("JUDGE-ACC-1");
  });
});

describe("paying from the judge wallet", () => {
  it("uses the judge token for a user with no own wallet; rotates it when expired and keeps the lock", async () => {
    const store = new MemoryStore();
    const { g, merchant, seen } = walletGw();
    await saveJudgeGrant(store, { accessToken: "JUDGE-OLD", manageUrl: "https://auth.w.test/token/0", continueUri: "c", continueToken: "ct", expiresAt: NOW - 1, cap: usd(1000), interval: "R/2026-11-27T00:00:00Z/P1W" }, NOW);
    const d = opPayDeps({ store, merchant, wallet: g, receiverUrl: "https://w.test/receiver", payerUrl: payer.id, now: () => NOW, sleep: async () => {} });
    expect(await d.walletReady("newbie")).toBe(true);
    expect(await d.walletSource("newbie")).toBe("judge");
    await d.pay("newbie", "q1");
    expect(seen.rotated).toBe(1);
    expect(seen.tokens).toEqual(["JUDGE-ACC-2"]);
    const doc = await store.get<{ accessToken: string; locked: boolean; manageUrl: string }>(JUDGE_COLL, JUDGE_ID);
    expect(open(doc!.accessToken)).toBe("JUDGE-ACC-2");
    expect(doc).toMatchObject({ locked: true, manageUrl: "https://auth.w.test/token/2" });
    expect(await store.get("grants", "newbie")).toBeNull();
  });

  it("a user with an own grant keeps using their own token", async () => {
    const store = new MemoryStore();
    const { g, merchant, seen } = walletGw();
    await saveJudgeGrant(store, { accessToken: "JUDGE-OLD", manageUrl: "m", continueUri: "c", continueToken: "ct", cap: usd(1000) }, NOW);
    await saveGrant(store, "me", { accessToken: "MY-TOKEN", manageUrl: "m", continueUri: "c", continueToken: "ct", cap: usd(5000) });
    const d = opPayDeps({ store, merchant, wallet: g, receiverUrl: "https://w.test/receiver", payerUrl: payer.id, now: () => NOW, sleep: async () => {} });
    expect(await d.walletSource("me")).toBe("own");
    await d.pay("me", "q1");
    expect(seen.tokens).toEqual(["MY-TOKEN"]);
  });
});

describe("wallet status", () => {
  it("shows the judge limit and this week's judge spending for a user without a wallet, own wallet otherwise", async () => {
    const store = new MemoryStore();
    await saveJudgeGrant(store, { accessToken: "a", manageUrl: "m", continueUri: "c", continueToken: "ct", cap: usd(1000), interval: "R/2026-11-27T00:00:00Z/P1W" }, NOW);
    await judgeRecord(store, "x", usd(200), NOW);
    expect(await walletStatus(store, "u1", NOW + 1)).toEqual({ ok: true, connected: true, judge: true, cap: usd(1000), interval: "R/2026-11-27T00:00:00Z/P1W", spent: usd(200), resetsOn: "Friday" });
    await saveGrant(store, "u2", { accessToken: "b", manageUrl: "m", continueUri: "c", continueToken: "ct", cap: usd(5000), interval: "R/2026-11-27T00:00:00Z/P1W" });
    expect(await walletStatus(store, "u2", NOW + 1)).toEqual({ ok: true, connected: true, cap: usd(5000), interval: "R/2026-11-27T00:00:00Z/P1W" });
    expect(await walletStatus(new MemoryStore(), "u1", NOW)).toEqual({ ok: true, connected: false, cap: null });
  });
});

describe("payment flow with the judge wallet", () => {
  function deps(store: MemoryStore, debitCents: number, now: () => number): PayDeps {
    return {
      store,
      baseUrl: "https://pay-alone-hybrid.vercel.app",
      limitMinor: 5_000_000,
      contacts: async () => [{ id: "c1", name: "Tunde" }],
      quote: async () => ({ quoteId: "q1", debit: usd(debitCents), simulated: false }),
      pay: async () => ({ paymentId: "op1", simulated: false }),
      walletReady: async () => true,
      walletSource: async (u) => ((await store.get("grants", u)) ? "own" : "judge"),
      now,
    };
  }
  const judgeStore = async () => {
    const store = new MemoryStore();
    await saveJudgeGrant(store, { accessToken: "a", manageUrl: "m", continueUri: "c", continueToken: "ct", cap: usd(1000), interval: "R/2026-11-27T00:00:00Z/P1W" }, NOW);
    return store;
  };
  const pay = async (d: PayDeps, u: string) => {
    const s = await startPayment(d, u, { payeeId: "c1", amountMinor: "100000" });
    if (!s.ok) return s;
    return finishPayment(d, u, { requestId: s.requestId, proof: { method: "pin", challenge: s.challenge, pin: "4826" } });
  };

  it("marks the receipt source judge_wallet and counts it in the week's sum", async () => {
    const store = await judgeStore();
    const d = deps(store, 150, () => NOW);
    await setUserPin(d, "u1", { pin: "4826" });
    const f = await pay(d, "u1");
    expect(f.ok && f.receipt.source).toBe("judge_wallet");
    expect((await walletStatus(store, "u1", NOW + 1) as { spent: Amount }).spent).toEqual(usd(150));
    const audits = (await store.list<{ event: string; ok?: boolean }>("audit")).filter((a) => a.event === "judge_wallet_used");
    expect(audits).toEqual([expect.objectContaining({ ok: true })]);
  });

  it("an own-wallet payment has no judge source and is not counted", async () => {
    const store = await judgeStore();
    await saveGrant(store, "u1", { accessToken: "b", manageUrl: "m", continueUri: "c", continueToken: "ct", cap: usd(5000) });
    const d = deps(store, 150, () => NOW);
    await setUserPin(d, "u1", { pin: "4826" });
    const f = await pay(d, "u1");
    expect(f.ok && f.receipt.source).toBeUndefined();
    expect(await store.list("judge_payments")).toHaveLength(0);
  });

  it("refuses over $20 per payment at start, with a reason", async () => {
    const store = await judgeStore();
    const d = deps(store, 2001, () => NOW);
    await setUserPin(d, "u1", { pin: "4826" });
    expect(await startPayment(d, "u1", { payeeId: "c1", amountMinor: "100000" })).toMatchObject({ ok: false, reason: "judge_over_payment" });
    const audits = (await store.list<{ event: string; ok?: boolean; reason?: string }>("audit")).filter((a) => a.event === "judge_wallet_used");
    expect(audits).toEqual([expect.objectContaining({ ok: false, reason: "judge_over_payment" })]);
  });

  it("5 payments a day per user, then the sixth is refused at start", async () => {
    const store = await judgeStore();
    let t = NOW;
    const d = deps(store, 10, () => (t += 10));
    await setUserPin(d, "u1", { pin: "4826" });
    for (let i = 0; i < 5; i++) expect((await pay(d, "u1")).ok).toBe(true);
    expect(await startPayment(d, "u1", { payeeId: "c1", amountMinor: "100000" })).toMatchObject({ ok: false, reason: "judge_user_day" });
  });

  it("weekly limit used up: refused with the reset day", async () => {
    const store = await judgeStore();
    for (let i = 0; i < 5; i++) await judgeRecord(store, `o${i}`, usd(200), NOW);
    const d = deps(store, 10, () => NOW + 1000);
    await setUserPin(d, "u1", { pin: "4826" });
    expect(await startPayment(d, "u1", { payeeId: "c1", amountMinor: "100000" })).toMatchObject({ ok: false, reason: "judge_week", resetsOn: "Friday" });
  });

  it("finish re-checks the limits, so two payments started together cannot both pass the day limit", async () => {
    const store = await judgeStore();
    let t = NOW;
    const d = deps(store, 10, () => (t += 10));
    await setUserPin(d, "u1", { pin: "4826" });
    const starts = [];
    for (let i = 0; i < 2; i++) starts.push(await startPayment(d, "u1", { payeeId: "c1", amountMinor: "100000" }));
    for (let i = 0; i < 4; i++) await judgeRecord(store, "u1", usd(10), t); // four done elsewhere
    const [a, b] = starts;
    if (!a.ok || !b.ok) throw new Error("start");
    expect((await finishPayment(d, "u1", { requestId: a.requestId, proof: { method: "pin", challenge: a.challenge, pin: "4826" } })).ok).toBe(true);
    expect(await finishPayment(d, "u1", { requestId: b.requestId, proof: { method: "pin", challenge: b.challenge, pin: "4826" } })).toMatchObject({ ok: false, reason: "judge_user_day" });
  });
});
