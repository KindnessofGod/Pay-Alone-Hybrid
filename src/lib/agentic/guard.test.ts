import { describe, expect, it } from "vitest";
import { guardUserMessage } from "./guard";

const names = ["Tunde", "Mama Ade"];

describe("guardUserMessage (runs before any agent or network call)", () => {
  it("stops a spoken PIN and returns nothing a model could see", () => {
    const r = guardUserMessage("my pin is 4 8 2 9", names);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.secret).toBe("pin");
      expect(JSON.stringify(r)).not.toMatch(/4 8 2 9|4829/);
    }
  });

  it("stops a card number", () => {
    const r = guardUserMessage("card 4111 1111 1111 1111", names);
    expect(r.ok).toBe(false);
  });

  it("hides names and amounts from the model", () => {
    const r = guardUserMessage("send 2000 naira to Tunde", names);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.forModel).not.toMatch(/Tunde|2000/);
      expect(r.forModel).toMatch(/\[AMOUNT\]/);
      expect(r.forModel).toMatch(/\[CONTACT_1\]/);
      expect(r.contacts).toEqual(["Tunde"]);
    }
  });

  it("the text for the model never holds the amount or a name; the saved name list is for page code only", () => {
    const r = guardUserMessage("pay Mama Ade 1500", names);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.forModel).not.toMatch(/1500|Mama|Ade/);
      expect(JSON.stringify(r)).not.toMatch(/1500/);
    }
  });

  it("passes a plain question through unchanged", () => {
    const r = guardUserMessage("how much is left this week", names);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.forModel).toBe("how much is left this week");
  });
});
