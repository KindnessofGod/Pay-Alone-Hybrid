import { describe, expect, it } from "vitest";
import { DEMO_CONTACTS, accountLine, maskAccount, voiceLine } from "./contacts";

describe("demo contacts carry bank details, clearly marked as demo", () => {
  it("every contact has a bank, a 10-digit account number and a demo flag", () => {
    for (const c of DEMO_CONTACTS) {
      expect(c.bank.length).toBeGreaterThan(0);
      expect(c.account).toMatch(/^\d{10}$/);
      expect(c.demo).toBe(true);
    }
  });
  it("masks an account to its last four digits", () => {
    expect(maskAccount("0000004521")).toBe("••••4521");
  });
  it("the screen line shows bank, masked account and the demo label", () => {
    const t = DEMO_CONTACTS.find((c) => c.name === "Tunde")!;
    expect(accountLine(t)).toBe(`${t.bank} ${maskAccount(t.account)} (demo, not a real account)`);
  });
  it("the voice line is short: name and last four digits only", () => {
    const t = DEMO_CONTACTS.find((c) => c.name === "Tunde")!;
    expect(voiceLine(t)).toBe(`Tunde, ending ${t.account.slice(-4)}`);
  });
});
