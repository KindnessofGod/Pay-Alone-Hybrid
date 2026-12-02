import { describe, expect, it, vi } from "vitest";
import { PayAlonePage, type PageDeps } from "./page";

const contacts = [
  { id: "c1", name: "Mama Ade" },
  { id: "c2", name: "Tunde" },
];

function make(over: Partial<PageDeps> = {}) {
  const said: string[] = [];
  const handoffs: unknown[] = [];
  const deps: PageDeps = {
    api: vi.fn(async (path: string) => {
      if (path === "/api/limit/status") return { ok: true, appLimit: { value: "5000", assetCode: "USD", assetScale: 2 } };
      if (path === "/api/history")
        return { ok: true, receipts: [{ id: "r1", payeeName: "Tunde", debit: { value: "148", assetCode: "USD", assetScale: 2 }, method: "pin", simulated: false, createdAt: "2026-11-27T16:14:00.000Z" }], events: [] };
      return { ok: false, reason: "nope" };
    }),
    contacts,
    limitMinor: async () => "10000000",
    say: (t) => void said.push(t),
    writeHandoff: (h) => void handoffs.push(h),
    openApproval: vi.fn(),
    ...over,
  };
  return { page: new PayAlonePage(deps), deps, said, handoffs };
}

describe("hearing the person", () => {
  it("a spoken PIN is dropped: nothing is kept, the person is told, the model gets nothing", () => {
    const { page, said } = make();
    const g = page.hear("my pin is 4829");
    expect(g.ok).toBe(false);
    expect(said.join(" ")).toMatch(/never say|don't say|not say/i);
    expect(JSON.stringify(page.getState())).not.toMatch(/4829/);
  });
  it("returns only redacted text for the runtime", () => {
    const { page } = make();
    const g = page.hear("send 2000 naira to Tunde");
    expect(g.ok && g.forModel).toBe("send [AMOUNT] naira to [CONTACT_1]");
  });
});

describe("tool results never carry names, amounts or balances (the cloud model sees them)", () => {
  it("state shows no names or numbers", () => {
    const { page } = make();
    page.hear("send 2000 naira to Tunde");
    expect(JSON.stringify(page.getState())).not.toMatch(/Tunde|2000|Mama/);
  });
  it("limit: the page says it, the model only learns it was delivered", async () => {
    const { page, said } = make();
    const r = await page.getLimit();
    expect(r).toEqual({ ok: true, delivered: "shown_and_spoken" });
    expect(said.join(" ")).toMatch(/USD 50\.00/);
  });
  it("last receipt: our own sentence is spoken, the model gets no details", async () => {
    const { page, said } = make();
    const r = await page.lastReceipt();
    expect(JSON.stringify(r)).not.toMatch(/Tunde|1\.48/);
    expect(said.join(" ")).toMatch(/Tunde/);
  });
  it("no receipts yet is said plainly", async () => {
    const { page, said } = make({ api: async () => ({ ok: true, receipts: [], events: [] }) as never });
    await page.lastReceipt();
    expect(said.join(" ")).toMatch(/no payments yet/i);
  });
  it("an API failure is reported as a refusal, not thrown", async () => {
    const { page } = make({ api: async () => ({ ok: false, reason: "signed_out" }) as never });
    expect(await page.getLimit()).toEqual({ ok: false, reason: "could_not_read" });
  });
});

describe("saved contacts: the page shows and says them, the model never gets them", () => {
  const detailed = [
    { id: "c1", name: "Mama Ade", bank: "Demo Bank", account: "0000004521", demo: true },
    { id: "c2", name: "Tunde", bank: "Demo Bank", account: "0000008830", demo: true },
  ];
  it("shows every contact with bank and masked account on screen, says a short line, returns no names", () => {
    const shown: string[][] = [];
    const { page, said } = make({ contacts: detailed, showList: (l) => void shown.push(l) });
    const r = page.listContacts();
    expect(r).toEqual({ ok: true, delivered: "shown_and_spoken" });
    expect(JSON.stringify(r)).not.toMatch(/Tunde|Mama|4521/);
    expect(shown[0]).toEqual(["Mama Ade: Demo Bank ••••4521 (demo, not a real account)", "Tunde: Demo Bank ••••8830 (demo, not a real account)"]);
    expect(said.join(" ")).toBe("Your saved contacts are Mama Ade, ending 4521, and Tunde, ending 8830. The full details are on screen. These are demo contacts.");
  });
  it("no contacts is said plainly", () => {
    const { page, said } = make({ contacts: [] });
    page.listContacts();
    expect(said.join(" ")).toMatch(/no saved contacts/i);
  });
});

describe("scam check uses plain rules on the real words, answers with our own sentence", () => {
  it("flags a prize that needs a fee", () => {
    const { page, said } = make();
    page.hear("you won a prize, you must pay a fee first to claim it");
    const r = page.scamCheck();
    expect(r.ok && r.verdict).toBe("stop");
    expect(said.length).toBeGreaterThan(0);
  });
  it("is calm for an ordinary question", () => {
    const { page } = make();
    page.hear("how much is left this week");
    const r = page.scamCheck();
    expect(r.ok && r.verdict).toBe("clear");
  });
});

describe("preparing and approving a payment", () => {
  it("plain code checks name and amount from what the person said, then waits for approval", async () => {
    const { page } = make();
    page.hear("send 2000 naira to Tunde");
    const r = await page.preparePayment({ payee: "[CONTACT_1]" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(JSON.stringify(r)).not.toMatch(/Tunde|2000|200000/);
    expect(page.getState().pending).toBe(true);
  });
  it("refuses a payee the person never said", async () => {
    const { page } = make();
    page.hear("send 2000 naira to Tunde");
    const r = await page.preparePayment({ payee: "Mama Ade" });
    expect(r).toEqual({ ok: false, reason: "payee_not_said" });
    expect(page.getState().pending).toBe(false);
  });
  it("refuses when no amount was said", async () => {
    const { page } = make();
    page.hear("send money to Tunde");
    expect(await page.preparePayment({ payee: "[CONTACT_1]" })).toEqual({ ok: false, reason: "no_amount" });
  });
  it("refuses over the limit", async () => {
    const { page } = make({ limitMinor: async () => "100000" });
    page.hear("send 2000 naira to Tunde");
    expect(await page.preparePayment({ payee: "[CONTACT_1]" })).toEqual({ ok: false, reason: "over_limit" });
  });
  it("a negation is not a request: nothing is prepared after 'no, don't send it'", async () => {
    const { page } = make();
    page.hear("send 2000 naira to Tunde");
    await page.preparePayment({ payee: "[CONTACT_1]" });
    page.hear("no, don't send it");
    expect(page.getState().pending).toBe(false);
  });
  it("request_approval needs a prepared payment and the same version", async () => {
    const { page, handoffs, deps } = make();
    expect(await page.requestApproval({ expectedVersion: 0 })).toEqual({ ok: false, reason: "nothing_prepared" });
    page.hear("send 2000 naira to Tunde");
    await page.preparePayment({ payee: "[CONTACT_1]" });
    const v = page.getState().version;
    expect(await page.requestApproval({ expectedVersion: v + 1 })).toEqual({ ok: false, reason: "stale_version" });
    expect(handoffs).toHaveLength(0);
    const ok = await page.requestApproval({ expectedVersion: v });
    expect(ok).toEqual({ ok: true, opened: "approval_screen" });
    expect(handoffs).toEqual([{ payeeId: "c2", amountMinor: "200000" }]);
    expect(deps.openApproval).toHaveBeenCalledTimes(1);
  });
  it("a prepared payment can be approved only once", async () => {
    const { page } = make();
    page.hear("send 2000 naira to Tunde");
    await page.preparePayment({ payee: "[CONTACT_1]" });
    const v = page.getState().version;
    await page.requestApproval({ expectedVersion: v });
    expect(await page.requestApproval({ expectedVersion: v })).toEqual({ ok: false, reason: "nothing_prepared" });
  });
  it("the PIN never appears in anything the page returned, said or handed off", async () => {
    const { page, said, handoffs } = make();
    page.hear("my pin is 1357");
    page.hear("send 2000 naira to Tunde");
    const r = await page.preparePayment({ payee: "[CONTACT_1]" });
    expect(JSON.stringify([r, said, handoffs, page.getState()])).not.toMatch(/1357/);
  });
});
