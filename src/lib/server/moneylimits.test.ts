import { describe, expect, it } from "vitest";
import { MemoryStore } from "../store/memory";
import { DEFAULT_DAILY_KOBO, HOURLY_MAX, lagosDay, limitsFor, ownerSetLimits, releaseSpend, reserveSpend } from "./moneylimits";

const T0 = Date.parse("2026-12-09T09:00:00.000Z"); // 10:00 in Lagos
const env = { VOICE_LIMIT_MINOR: "2000000" }; // ₦20,000 per payment

describe("limits per customer, stored on the server", () => {
  it("defaults: ₦50,000 a day, per payment from VOICE_LIMIT_MINOR, 5 payments an hour", async () => {
    const s = new MemoryStore();
    expect(DEFAULT_DAILY_KOBO).toBe(5_000_000n);
    expect(HOURLY_MAX).toBe(5);
    expect(await limitsFor(s, env, "u1")).toEqual({ dailyKobo: 5_000_000n, perPaymentKobo: 2_000_000n });
  });
  it("refuses one payment over the per-payment cap", async () => {
    const s = new MemoryStore();
    expect(await reserveSpend(s, env, "u1", "r1", 2_000_001n, T0)).toEqual({ ok: false, reason: "over_payment_limit" });
    expect(await reserveSpend(s, env, "u1", "r1", 2_000_000n, T0)).toMatchObject({ ok: true });
  });
  it("refuses once the day's total would pass the daily limit, and says how much is left", async () => {
    const s = new MemoryStore();
    for (let i = 0; i < 2; i++) expect(await reserveSpend(s, env, "u1", `r${i}`, 2_000_000n, T0 + i * 3_600_000)).toMatchObject({ ok: true });
    expect(await reserveSpend(s, env, "u1", "r9", 1_000_001n, T0 + 3 * 3_600_000)).toEqual({ ok: false, reason: "over_daily_limit", leftKobo: 1_000_000n });
    expect(await reserveSpend(s, env, "u1", "r9", 1_000_000n, T0 + 3 * 3_600_000)).toMatchObject({ ok: true });
  });
  it("the day is the Lagos day: a new day starts at midnight in Lagos (23:00 UTC)", async () => {
    expect(lagosDay(Date.parse("2026-12-09T22:59:59Z"))).toBe("2026-12-09");
    expect(lagosDay(Date.parse("2026-12-09T23:00:00Z"))).toBe("2026-12-10");
    const s = new MemoryStore();
    const late = Date.parse("2026-12-09T22:00:00Z");
    for (let i = 0; i < 3; i++) await reserveSpend(s, { VOICE_LIMIT_MINOR: "5000000" }, "u1", `a${i}`, i === 0 ? 5_000_000n : 1n, late + i);
    expect(await reserveSpend(s, env, "u1", "b", 1n, late + 10)).toMatchObject({ ok: false, reason: "over_daily_limit" });
    expect(await reserveSpend(s, env, "u1", "b", 1n, Date.parse("2026-12-09T23:00:01Z"))).toMatchObject({ ok: true });
  });
  it("at most 5 payments in any hour", async () => {
    const s = new MemoryStore();
    for (let i = 0; i < 5; i++) expect(await reserveSpend(s, env, "u1", `r${i}`, 100n, T0 + i)).toMatchObject({ ok: true });
    expect(await reserveSpend(s, env, "u1", "r6", 100n, T0 + 10)).toEqual({ ok: false, reason: "too_many_payments" });
    expect(await reserveSpend(s, env, "u1", "r6", 100n, T0 + 3_600_001)).toMatchObject({ ok: true });
  });
  it("two payments at the same moment cannot both squeeze under the daily limit", async () => {
    const s = new MemoryStore();
    const big = { VOICE_LIMIT_MINOR: "5000000" };
    const r = await Promise.all([reserveSpend(s, big, "u1", "a", 3_000_000n, T0), reserveSpend(s, big, "u1", "b", 3_000_000n, T0)]);
    expect(r.filter((x) => x.ok)).toHaveLength(1);
  });
  it("a payment the bank refused gives its amount back; the same reference twice is not counted twice", async () => {
    const s = new MemoryStore();
    const big = { VOICE_LIMIT_MINOR: "5000000" };
    await reserveSpend(s, big, "u1", "a", 5_000_000n, T0);
    expect(await reserveSpend(s, big, "u1", "b", 1n, T0)).toMatchObject({ ok: false });
    await releaseSpend(s, "u1", "a");
    expect(await reserveSpend(s, big, "u1", "b", 1n, T0)).toMatchObject({ ok: true });
    expect(await reserveSpend(s, big, "u1", "b", 1n, T0)).toMatchObject({ ok: true }); // idempotent
    await releaseSpend(s, "u1", "nope");
  });
  it("users are separate", async () => {
    const s = new MemoryStore();
    const big = { VOICE_LIMIT_MINOR: "5000000" };
    await reserveSpend(s, big, "u1", "a", 5_000_000n, T0);
    expect(await reserveSpend(s, big, "u2", "a", 5_000_000n, T0)).toMatchObject({ ok: true });
  });
  it("the owner can raise one customer's limits (verified traders) with the owner key only", async () => {
    const s = new MemoryStore();
    const key = "o".repeat(32);
    expect((await ownerSetLimits(s, { key: "x".repeat(32), expected: key, userId: "u1", dailyKobo: "50000000", perPaymentKobo: "20000000" })).status).toBe(403);
    expect((await ownerSetLimits(s, { key, expected: undefined, userId: "u1", dailyKobo: "1", perPaymentKobo: "1" })).status).toBe(404);
    expect((await ownerSetLimits(s, { key, expected: key, userId: "u1", dailyKobo: "1.5", perPaymentKobo: "1" })).status).toBe(400);
    expect((await ownerSetLimits(s, { key, expected: key, userId: "u1", dailyKobo: "100", perPaymentKobo: "200" })).status).toBe(400); // per payment above daily
    expect((await ownerSetLimits(s, { key, expected: key, userId: "u1", dailyKobo: "50000000", perPaymentKobo: "20000000" })).status).toBe(200);
    expect(await limitsFor(s, env, "u1")).toEqual({ dailyKobo: 50_000_000n, perPaymentKobo: 20_000_000n });
    expect(await reserveSpend(s, env, "u1", "a", 20_000_000n, T0)).toMatchObject({ ok: true });
  });
});
