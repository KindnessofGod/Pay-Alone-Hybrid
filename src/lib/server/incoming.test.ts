import { describe, expect, it } from "vitest";
import { MemoryStore } from "../store/memory";
import type { BankTransfer } from "../rails/safehaven";
import { checkArrivals, receiveWebhook, takeAlerts, type IncomingDeps } from "./incoming";

const NOW = Date.parse("2026-12-09T10:00:00Z");
const tx = (o: Partial<BankTransfer> = {}): BankTransfer => ({ id: "t1", accountId: "acc1", direction: "in", sessionId: "S1", paymentReference: "P1", state: "completed", amountKobo: 500_000n, feeKobo: 0n, counterpartyName: "CHIDI OKAFOR", createdAt: "2026-12-09T09:59:00Z", ...o });

async function deps(items: BankTransfer[] = [tx()], over: Partial<IncomingDeps> = {}) {
  const calls: any[] = [];
  const store = new MemoryStore();
  await store.put("bank_accounts_by_id", "live|acc1", { userId: "u1" });
  await store.put("bank_customers", "live|u1", { userId: "u1", mode: "live", accountId: "acc1", accountNumber: "0123456780" });
  const d: IncomingDeps = {
    store,
    mode: "live",
    rail: {
      listTransfers: async (a) => (calls.push(a), { items: items.filter((i) => !a.accountId || i.accountId === a.accountId), pages: 1 }),
      getAccount: async () => ({ accountId: "acc1", accountNumber: "0123456780", balanceKobo: 1_250_000n, active: true }),
    },
    now: () => NOW,
    ...over,
  };
  return { d, calls };
}
const hook = (o: object = {}) => ({ eventType: "account.credit", type: "transfer", data: { account: "acc1", sessionId: "S1", amount: 999999, debitAccountName: "FAKE NAME", status: "Completed", ...o } });

describe("incoming money webhook: never trust the payload", () => {
  it("re-checks with the bank and records the BANK's amount and name, not the payload's", async () => {
    const { d, calls } = await deps();
    expect(await receiveWebhook(d, hook())).toEqual({ ok: true, result: "recorded" });
    expect(calls[0]).toMatchObject({ accountId: "acc1", type: "Inwards", fromDate: "2026-12-08", toDate: "2026-12-10" });
    const a = await takeAlerts(d, "u1");
    expect(a).toHaveLength(1);
    expect(a[0].spoken).toBe("5,000 naira has arrived from CHIDI OKAFOR. The bank has confirmed it.");
    expect(a[0].spoken).not.toContain("FAKE");
  });
  it("a credit the bank does not confirm is not announced", async () => {
    const { d } = await deps([]);
    expect(await receiveWebhook(d, hook())).toEqual({ ok: true, result: "not_confirmed" });
    expect(await takeAlerts(d, "u1")).toHaveLength(0);
    const p = await deps([tx({ state: "processing" })]);
    expect(await receiveWebhook(p.d, hook())).toEqual({ ok: true, result: "not_confirmed" });
  });
  it("the same event twice is announced once", async () => {
    const { d } = await deps();
    await receiveWebhook(d, hook());
    expect(await receiveWebhook(d, hook())).toEqual({ ok: true, result: "duplicate" });
    expect(await takeAlerts(d, "u1")).toHaveLength(1);
    expect(await takeAlerts(d, "u1")).toHaveLength(0); // taken once
  });
  it("ignores other events, unknown accounts and malformed bodies without calling the bank", async () => {
    const { d, calls } = await deps();
    expect(await receiveWebhook(d, { eventType: "account.debit", data: { account: "acc1", sessionId: "S1" } })).toEqual({ ok: true, result: "ignored" });
    expect(await receiveWebhook(d, hook({ account: "other" }))).toEqual({ ok: true, result: "ignored" });
    for (const b of [null, "x", [], { eventType: "account.credit" }, hook({ sessionId: "../../x" }), hook({ account: { $gt: "" } })]) expect(await receiveWebhook(d, b)).toMatchObject({ ok: true, result: "ignored" });
    expect(calls).toHaveLength(0);
  });
  it("a sandbox account's event is never recorded as live (and the other way round)", async () => {
    const { d } = await deps([tx()], { mode: "sandbox" });
    expect(await receiveWebhook(d, hook())).toEqual({ ok: true, result: "ignored" });
  });
});

describe("'Did my money arrive?' asks the bank, not our database", () => {
  it("reads today's confirmed arrivals and the balance from the bank, newest first, max 3", async () => {
    const items = [tx(), tx({ id: "t2", sessionId: "S2", amountKobo: 100_050n, counterpartyName: "AMAKA ENE", createdAt: "2026-12-09T09:30:00Z" }), tx({ id: "t3", sessionId: "S3", state: "processing" })];
    const { d } = await deps(items);
    const r = await checkArrivals(d, "u1");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.spoken).toBe("The bank says 2 payments arrived today. 5,000 naira from CHIDI OKAFOR. 1,000 naira and 50 kobo from AMAKA ENE. Your balance is 12,500 naira.");
      expect(r.arrivals).toHaveLength(2);
    }
  });
  it("none today", async () => {
    const { d } = await deps([tx({ createdAt: "2026-12-08T10:00:00Z" })]);
    const r = await checkArrivals(d, "u1");
    if (r.ok) expect(r.spoken).toBe("The bank says no money has arrived today. Your balance is 12,500 naira.");
  });
  it("records what it finds, so a later webhook for the same payment is a duplicate", async () => {
    const { d } = await deps();
    await checkArrivals(d, "u1");
    expect(await receiveWebhook(d, hook())).toEqual({ ok: true, result: "duplicate" });
  });
  it("no account, or the bank unreachable, is said plainly", async () => {
    const { d } = await deps();
    expect(await checkArrivals(d, "u2")).toMatchObject({ ok: false, reason: "no_account" });
    const b = await deps([], { rail: { listTransfers: async () => { throw new Error("down"); }, getAccount: async () => { throw new Error("down"); } } as any });
    expect(await checkArrivals(b.d, "u1")).toMatchObject({ ok: false, reason: "bank_unreachable" });
  });
});
