import { describe, expect, it } from "vitest";
import { OFFLINE_SAY, BACK_ONLINE_SAY } from "./handoff";
import { createOfflineQueue, queuedSay, RESUME_SAY } from "./offlinequeue";

describe("offline handoff lines say what still works, and how to get the online voice back without seeing", () => {
  it("offline names Gemini Nano on this laptop and the things it can still do", () => {
    expect(OFFLINE_SAY).toMatch(/Gemini Nano/);
    expect(OFFLINE_SAY).toMatch(/scam/i);
    expect(OFFLINE_SAY).toMatch(/ready/i);
  });
  it("back online needs no screen: a key, not a tap", () => {
    expect(BACK_ONLINE_SAY).not.toMatch(/\btap\b/i);
    expect(BACK_ONLINE_SAY).toMatch(/space bar/i);
  });
});

describe("a payment asked for offline is kept, then brought back for approval when online", () => {
  it("queues one payment; a newer one replaces it; take() empties it", () => {
    const q = createOfflineQueue<{ payeeId: string; amountMinor: string }>();
    expect(q.peek()).toBeNull();
    q.put({ payeeId: "c1", amountMinor: "100000" });
    q.put({ payeeId: "c2", amountMinor: "200000" });
    expect(q.take()).toEqual({ payeeId: "c2", amountMinor: "200000" });
    expect(q.take()).toBeNull();
  });
  it("the saved line names the person, never an amount (amounts come from the wallet's quote), and says nothing was sent", () => {
    const s = queuedSay("Tunde");
    expect(s).toMatch(/Tunde/);
    expect(s).not.toMatch(/\d/);
    expect(s).toMatch(/nothing has been sent/i);
    expect(RESUME_SAY).toMatch(/back online/i);
  });
});
