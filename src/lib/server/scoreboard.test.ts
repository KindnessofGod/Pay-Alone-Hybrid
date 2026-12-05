import { describe, expect, it } from "vitest";
import { MemoryStore } from "../store/memory";
import type { StatementEntry } from "../rails/safehaven";
import { buildScoreboard, ownerMarkAccount, scoreboardCsv, type ScoreDeps } from "./scoreboard";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const e = (o: Partial<StatementEntry>): StatementEntry => ({ id: "x", direction: "debit", amountKobo: 100_000n, service: "Transfer", narration: "", reference: "", at: "2026-12-20T10:00:00Z", reversal: false, ...o });

async function setup(statements: Record<string, StatementEntry[]>) {
  const store = new MemoryStore();
  const cust = (u: string, acc: string) => store.put("bank_customers", `live|${u}`, { userId: u, mode: "live", accountId: acc, accountNumber: "0000000000", createdAt: "2026-12-10T10:00:00Z" });
  await cust("u1", "a1");
  await cust("u2", "a2");
  await cust("u3", "a3");
  await store.put("bank_customers", "sandbox|u9", { userId: "u9", mode: "sandbox", accountId: "s9" });
  const calls: string[] = [];
  const d: ScoreDeps = {
    store,
    from: "2026-12-10",
    rail: { statement: async (a) => (calls.push(`${a.accountId}:${a.page}`), { items: a.page === 0 ? (statements[a.accountId] ?? []) : [], pages: 1 }) },
    now: () => NOW,
  };
  return { d, calls, store };
}

describe("owner scoreboard: from Safe Haven's own statements, each payment once, no test money", () => {
  it("counts outgoing payments and bills from customer accounts, today and total", async () => {
    const { d } = await setup({
      a1: [e({ id: "1", amountKobo: 500_000n }), e({ id: "2", amountKobo: 200_000n, service: "VAS", at: "2026-12-15T10:00:00Z" })],
      a2: [e({ id: "3", amountKobo: 300_000n, at: "2026-12-11T10:00:00Z" })],
    });
    const s = await buildScoreboard(d);
    expect(s.today).toMatchObject({ volumeKobo: "500000", payments: 1 });
    expect(s.total).toMatchObject({ volumeKobo: "1000000", payments: 3 });
    expect(s.customers).toMatchObject({ opened: 3, paidAtLeastOnce: 2, activeLast7Days: 1 });
  });
  it("skips fees, VAT, stamp duty and reversed payments (both lines)", async () => {
    const { d } = await setup({
      a1: [
        e({ id: "1", amountKobo: 500_000n, reference: "R1" }),
        e({ id: "f", amountKobo: 1_000n, service: "Fee", narration: "Transfer fee" }),
        e({ id: "v", amountKobo: 75n, narration: "VAT on fee" }),
        e({ id: "s", amountKobo: 5_000n, narration: "Stamp Duty" }),
        e({ id: "2", amountKobo: 300_000n, reference: "R2" }),
        e({ id: "2r", direction: "credit", amountKobo: 300_000n, reference: "R2", reversal: true }),
      ],
    });
    expect((await buildScoreboard(d)).total).toMatchObject({ volumeKobo: "500000", payments: 1 });
  });
  it("incoming money counts only for accounts the owner marked as traders; test accounts are left out entirely", async () => {
    const { d, store } = await setup({
      a1: [e({ id: "c1", direction: "credit", amountKobo: 1_000_000n })],
      a2: [e({ id: "c2", direction: "credit", amountKobo: 2_000_000n })],
      a3: [e({ id: "d3", amountKobo: 9_000_000n })],
    });
    const key = "o".repeat(32);
    expect((await ownerMarkAccount(store, { key, expected: key, userId: "u2", trader: true })).status).toBe(200);
    expect((await ownerMarkAccount(store, { key, expected: key, userId: "u3", test: true })).status).toBe(200);
    expect((await ownerMarkAccount(store, { key: "bad".repeat(11), expected: key, userId: "u3", test: false })).status).toBe(403);
    const s = await buildScoreboard(d);
    expect(s.total).toMatchObject({ volumeKobo: "2000000", payments: 1, incomingKobo: "2000000" });
    expect(s.customers.opened).toBe(2);
  });
  it("the same entry seen twice (overlapping pages) is counted once; sandbox accounts are never read", async () => {
    const { d, calls } = await setup({ a1: [e({ id: "1" }), e({ id: "1" })] });
    expect((await buildScoreboard(d)).total.payments).toBe(1);
    expect(calls.some((c) => c.startsWith("s9"))).toBe(false);
  });
  it("entries before the launch date are not counted", async () => {
    const { d } = await setup({ a1: [e({ id: "old", at: "2026-12-09T22:00:00Z" })] });
    expect((await buildScoreboard(d)).total.payments).toBe(0);
  });
  it("reconciliation: compares today's REAL receipts with the bank's debits", async () => {
    const { d, store } = await setup({ a1: [e({ id: "1", reference: "req_A", amountKobo: 500_000n })] });
    await store.put("bank_receipts", "u1|req_A", { userId: "u1", requestId: "req_A", amount: { value: "500000" }, state: "completed", real: true, createdAt: "2026-12-20T10:00:00Z" });
    await store.put("bill_receipts", "u1|req_B", { userId: "u1", requestId: "req_B", amount: { value: "20000" }, state: "completed", real: true, createdAt: "2026-12-20T10:00:00Z" });
    const s = await buildScoreboard(d);
    expect(s.reconciliation).toMatchObject({ ourReceipts: 2, ourKobo: "520000", bankDebits: 1, bankKobo: "500000", matched: 1, onlyOurs: ["req_B"] });
    expect(s.reconciliation.line).toBe("2026-12-20: our receipts 2 (5,200 naira), bank debits 1 (5,000 naira), matched 1, only in ours 1, only at the bank 0.");
  });
  it("CSV export: one row per counted entry, no account numbers or names", async () => {
    const { d } = await setup({ a1: [e({ id: "1", amountKobo: 500_000n, narration: "TO TUNDE 0123456789" })] });
    const csv = scoreboardCsv(await buildScoreboard(d));
    expect(csv.split("\n")[0]).toBe("date,customer,kind,amount_kobo,entry_id");
    expect(csv).toContain("2026-12-20,u1,out,500000,1");
    expect(csv).not.toContain("0123456789");
    expect(csv).not.toContain("TUNDE");
  });
});
