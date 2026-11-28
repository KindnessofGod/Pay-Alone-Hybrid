import { describe, expect, it } from "vitest";
import { limitDoneLine, dollarsShown, limitReadBack, limitShown, nairaSpoken } from "./limitview";

const usd = { value: "1477", assetCode: "USD", assetScale: 2 };
const ngn = { value: "2000000", assetCode: "NGN", assetScale: 2 };

describe("limitview", () => {
  it("says naira from integer kobo", () => {
    expect(nairaSpoken("2000000")).toBe("20,000 naira");
    expect(nairaSpoken("2000050")).toBe("20,000 naira and 50 kobo");
    expect(nairaSpoken("100")).toBe("1 naira");
  });
  it("shows dollars", () => expect(dollarsShown(usd)).toBe("$14.77"));
  it("shows both on the card", () => {
    expect(limitShown("2000000", usd)).toBe("₦20,000 a week, about $14.77");
    expect(limitShown("2000000", ngn)).toBe("₦20,000 a week");
  });
  it("the read-back names both currencies and how to approve", () => {
    expect(limitReadBack({ nairaKobo: "2000000", limit: usd, hasPasskey: true })).toBe("Set your Pay Alone limit to 20,000 naira a week, about 14 dollars and 77 cents? Approve with Windows Hello, or press Escape to cancel.");
    expect(limitReadBack({ nairaKobo: "2000000", limit: ngn, hasPasskey: false })).toBe("Set your Pay Alone limit to 20,000 naira a week? Type your PIN to approve, or press Escape to cancel.");
  });
  it("says it is saved", () => expect(limitDoneLine("2000000")).toBe("Done. Your Pay Alone limit is now 20,000 naira a week."));
});
