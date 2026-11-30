import { describe, expect, it, vi } from "vitest";
import { moneyAnswer, moneyIntent, moneyRules, parseMoneyAnswer, type MoneyDeps, type MoneyReceipt } from "./moneyqa";

const CONTACTS = [{ id: "c1", name: "Mama Ade" }, { id: "c2", name: "Tunde" }, { id: "c3", name: "Chidi Okafor" }];
const ngn = (v: string) => ({ value: v, assetCode: "NGN", assetScale: 2 });
const rec = (id: string, payeeName: string, kobo: string, createdAt: string, simulated = false): MoneyReceipt => ({ id, payeeName, debit: ngn(kobo), createdAt, simulated });
// Wed 25 Nov 2026, midday UTC. The week started Mon 23 Nov.
const NOW = Date.parse("2026-11-25T12:00:00Z");

describe("moneyRules", () => {
  it("reads the four kinds of question", () => {
    expect(moneyRules("what did I spend this week?", CONTACTS)).toEqual({ kind: "spent_week" });
    expect(moneyRules("what did I spend", CONTACTS)).toEqual({ kind: "spent_week" });
    expect(moneyRules("did I pay Tunde?", CONTACTS)).toEqual({ kind: "paid_person", contactId: "c2" });
    expect(moneyRules("when did I last pay Mama Ade", CONTACTS)).toEqual({ kind: "paid_person", contactId: "c1" });
    expect(moneyRules("read my last receipt", CONTACTS)).toEqual({ kind: "last_receipt" });
  });
  it("leaves payments and other things alone", () => {
    for (const t of ["send 2000 naira to Tunde", "pay Tunde 500", "cancel", "how much is left", "hello", "what did I spend last month", "did I pay Emeka"]) expect(moneyRules(t, CONTACTS)).toEqual({ kind: "none" });
  });
});

describe("parseMoneyAnswer: strict", () => {
  it("accepts the listed forms only", () => {
    expect(parseMoneyAnswer("spent_week", CONTACTS)).toEqual({ kind: "spent_week" });
    expect(parseMoneyAnswer(" last_receipt. ", CONTACTS)).toEqual({ kind: "last_receipt" });
    expect(parseMoneyAnswer("paid_person:c2", CONTACTS)).toEqual({ kind: "paid_person", contactId: "c2" });
    expect(parseMoneyAnswer("none", CONTACTS)).toEqual({ kind: "none" });
  });
  it("rejects anything else, including an id that is not a saved contact", () => {
    for (const bad of ["", "paid_person:c9", "paid_person:Tunde", "paid_person", "spent_week please", "send", "paid_person:c2 and c1"]) expect(parseMoneyAnswer(bad, CONTACTS)).toBeNull();
  });
});

const dev = (onDevice: MoneyDeps["onDevice"], over: Partial<MoneyDeps> = {}): MoneyDeps => ({ contacts: CONTACTS, deviceAvailable: true, onDevice, ...over });

describe("moneyIntent", () => {
  it("tripwire first: no model call when a PIN is said", async () => {
    const onDevice = vi.fn(async () => "spent_week");
    expect(await moneyIntent("what did I spend, my pin is 1 2 3 4", dev(onDevice))).toEqual({ intent: { kind: "none" }, source: "rules" });
    expect(onDevice).not.toHaveBeenCalled();
  });
  it("uses Nano's valid answer", async () => {
    expect(await moneyIntent("how much money went out lately", dev(async () => "spent_week"))).toEqual({ intent: { kind: "spent_week" }, source: "on_device" });
    expect(await moneyIntent("did the money reach tunde", dev(async () => "paid_person:c2"))).toEqual({ intent: { kind: "paid_person", contactId: "c2" }, source: "on_device" });
  });
  it("Nano says none: none, unless the rules read a clear question", async () => {
    expect(await moneyIntent("what is my money doing", dev(async () => "none"))).toEqual({ intent: { kind: "none" }, source: "on_device" });
    expect(await moneyIntent("what did I spend this week", dev(async () => "none"))).toEqual({ intent: { kind: "spent_week" }, source: "rules" });
  });
  it("a payment command, or a sentence with no money words, skips Nano", async () => {
    const onDevice = vi.fn(async () => "spent_week");
    expect(await moneyIntent("send 2000 naira to Tunde", dev(onDevice))).toEqual({ intent: { kind: "none" }, source: "rules" });
    expect(await moneyIntent("good morning", dev(onDevice))).toEqual({ intent: { kind: "none" }, source: "rules" });
    expect(onDevice).not.toHaveBeenCalled();
  });
  it("garbage, a throw, a timeout, unavailable or busy: rules", async () => {
    expect(await moneyIntent("did I pay Tunde", dev(async () => "I think they paid"))).toEqual({ intent: { kind: "paid_person", contactId: "c2" }, source: "rules" });
    expect(await moneyIntent("read my last receipt", dev(async () => { throw new Error("x"); }))).toEqual({ intent: { kind: "last_receipt" }, source: "rules" });
    expect(await moneyIntent("read my last receipt", dev(() => new Promise(() => undefined), { timeoutMs: 20 }))).toEqual({ intent: { kind: "last_receipt" }, source: "rules" });
    const never = vi.fn(async () => "none");
    expect(await moneyIntent("what did I spend", dev(never, { deviceAvailable: false }))).toEqual({ intent: { kind: "spent_week" }, source: "rules" });
    expect(await moneyIntent("what did I spend", dev(never, { onDeviceBusy: () => true }))).toEqual({ intent: { kind: "spent_week" }, source: "rules" });
    expect(never).not.toHaveBeenCalled();
  });
  it("the prompt lists saved contact ids and names, and asks for one answer", async () => {
    const onDevice = vi.fn(async () => "none");
    await moneyIntent("how much money went out lately", dev(onDevice));
    const p = (onDevice.mock.calls[0] as unknown as [string])[0];
    expect(p).toContain("c2");
    expect(p).toContain("Tunde");
    expect(p).toMatch(/one answer/i);
  });
});

describe("moneyAnswer (template sentences from the saved receipts)", () => {
  const receipts = [
    rec("r1", "Tunde", "200000", "2026-11-24T09:00:00Z"), // Tue, this week
    rec("r2", "Mama Ade", "150050", "2026-11-23T09:00:00Z"), // Mon, this week
    rec("r3", "Tunde", "500000", "2026-11-16T09:00:00Z"), // last week
  ];
  it("spent_week sums integer minor units for this week only", () => {
    const a = moneyAnswer({ kind: "spent_week" }, receipts, NOW, CONTACTS);
    expect(a.text).toBe("This week you paid 3,500 naira and 50 kobo, in 2 payments.");
  });
  it("spent_week with no payment this week, and with nothing saved", () => {
    expect(moneyAnswer({ kind: "spent_week" }, [receipts[2]], NOW, CONTACTS).text).toBe("You have not paid anyone this week.");
    expect(moneyAnswer({ kind: "spent_week" }, [], NOW, CONTACTS).text).toBe("There are no payments saved on this device yet.");
  });
  it("spent_week keeps currencies apart and labels simulated payments", () => {
    const mixed = [rec("a", "Tunde", "100000", "2026-11-24T09:00:00Z", true), { ...rec("b", "Tunde", "500", "2026-11-24T10:00:00Z", true), debit: { value: "500", assetCode: "USD", assetScale: 2 } }];
    const a = moneyAnswer({ kind: "spent_week" }, mixed, NOW, CONTACTS);
    expect(a.text).toContain("1,000 naira");
    expect(a.text).toContain("5 dollars");
    expect(a.text).toContain("These were simulated payments, no real money moved.");
  });
  it("some simulated, some real", () => {
    const a = moneyAnswer({ kind: "spent_week" }, [rec("a", "Tunde", "100000", "2026-11-24T09:00:00Z", true), rec("b", "Tunde", "100000", "2026-11-24T10:00:00Z", false)], NOW, CONTACTS);
    expect(a.text).toContain("Some of these were simulated, with no real money moved.");
  });
  it("paid_person: the newest payment to that person", () => {
    const a = moneyAnswer({ kind: "paid_person", contactId: "c2" }, receipts, NOW, CONTACTS);
    expect(a.text).toMatch(/^Yes\. Your last payment to Tunde was 2,000 naira on \w+day 24 November\.$/);
    expect(a.names).toEqual(["Tunde"]);
  });
  it("paid_person: none found, and an unknown person", () => {
    expect(moneyAnswer({ kind: "paid_person", contactId: "c3" }, receipts, NOW, CONTACTS).text).toBe("I do not see a payment to Chidi Okafor on this device.");
    expect(moneyAnswer({ kind: "paid_person", contactId: "c9" }, receipts, NOW, CONTACTS).text).toBe("I do not know that person.");
    expect(moneyAnswer({ kind: "paid_person", contactId: "c2" }, [], NOW, CONTACTS).text).toBe("There are no payments saved on this device yet.");
  });
  it("last_receipt: the newest by date, simulated labelled", () => {
    const a = moneyAnswer({ kind: "last_receipt" }, [receipts[2], receipts[0], receipts[1]], NOW, CONTACTS);
    expect(a.text).toMatch(/^Your last payment was 2,000 naira to Tunde, on \w+day 24 November\.$/);
    expect(a.text).not.toContain("It was a simulated");
    const s = moneyAnswer({ kind: "last_receipt" }, [rec("s", "Tunde", "100000", "2026-11-24T09:00:00Z", true)], NOW, CONTACTS);
    expect(s.text).toContain("It was a simulated payment, no real money moved.");
    expect(moneyAnswer({ kind: "last_receipt" }, [], NOW, CONTACTS).text).toBe("There are no payments saved on this device yet.");
  });
  it("none gives no answer", () => {
    expect(moneyAnswer({ kind: "none" }, receipts, NOW, CONTACTS).text).toBe("");
  });
  it("never uses floats: a huge sum stays exact", () => {
    const big = [rec("a", "Tunde", "900719925474099300", "2026-11-24T09:00:00Z"), rec("b", "Tunde", "1", "2026-11-24T09:00:00Z")];
    expect(moneyAnswer({ kind: "spent_week" }, big, NOW, CONTACTS).text).toContain("9,007,199,254,740,993 naira and 1 kobo");
  });
});
