import { beforeAll, describe, expect, it } from "vitest";
import { open } from "../secret";
import type { Amount } from "../money";
import { MemoryStore } from "../store/memory";
import { saveGrant } from "./walletgrant";
import { JUDGE_CAP_MINOR, JUDGE_LIMITS, judgeCheck, judgeRecord, judgeStatus, saveJudgeGrant, setupKeyOk, walletSource, loadJudgeGrant } from "./judge";

beforeAll(() => {
  process.env.APP_SECRET = "test-secret-test-secret-test-secret-1234";
});

const NOW = Date.parse("2026-11-27T10:00:00Z"); // a Friday
const usd = (cents: number): Amount => ({ value: String(cents), assetCode: "USD", assetScale: 2 });
const g = { accessToken: "RAW-J-ACC", manageUrl: "https://w.test/token/j1", continueUri: "https://w.test/continue/j", continueToken: "RAW-J-CONT", cap: usd(1000), interval: "R/2026-11-27T00:00:00Z/P1W" };

describe("setup key", () => {
  it("matches only the exact key, and never when no key is configured", () => {
    expect(setupKeyOk("s3cret-key", "s3cret-key")).toBe(true);
    expect(setupKeyOk("s3cret-kez", "s3cret-key")).toBe(false);
    expect(setupKeyOk("s3cret", "s3cret-key")).toBe(false);
    expect(setupKeyOk(null, "s3cret-key")).toBe(false);
    expect(setupKeyOk("", "")).toBe(false);
    expect(setupKeyOk("anything", undefined)).toBe(false);
  });
});

describe("judge grant storage", () => {
  it("is saved sealed, once; a second save is refused and changes nothing", async () => {
    const store = new MemoryStore();
    expect(await saveJudgeGrant(store, g, NOW)).toBe(true);
    expect(await saveJudgeGrant(store, { ...g, accessToken: "OTHER" }, NOW)).toBe(false);
    expect(JSON.stringify(store.dump())).not.toContain("RAW-J-ACC");
    const j = await loadJudgeGrant(store);
    expect(j?.token).toBe("RAW-J-ACC");
    expect(open((await store.get<{ continueToken: string }>("config", "judgeWallet"))!.continueToken)).toBe("RAW-J-CONT");
  });
  it("can be saved again after the doc is deleted (explicit reset)", async () => {
    const store = new MemoryStore();
    await saveJudgeGrant(store, g, NOW);
    await store.delete("config", "judgeWallet");
    expect(await saveJudgeGrant(store, { ...g, accessToken: "NEW" }, NOW)).toBe(true);
    expect((await loadJudgeGrant(store))?.token).toBe("NEW");
  });
});

describe("which wallet pays", () => {
  it("own grant first, else the judge wallet, else none", async () => {
    const store = new MemoryStore();
    expect(await walletSource(store, "u1")).toBeNull();
    await saveJudgeGrant(store, g, NOW);
    expect(await walletSource(store, "u1")).toBe("judge");
    await saveGrant(store, "u1", { ...g });
    expect(await walletSource(store, "u1")).toBe("own");
    expect(await walletSource(store, "u2")).toBe("judge");
  });
});

describe("judge abuse limits", () => {
  const setup = async () => {
    const store = new MemoryStore();
    await saveJudgeGrant(store, g, NOW);
    return store;
  };
  it("refuses more than $20.00 per payment, allows exactly $20.00", async () => {
    const store = new MemoryStore();
    await saveJudgeGrant(store, { ...g, cap: usd(JUDGE_CAP_MINOR) }, NOW);
    expect(await judgeCheck(store, "u1", usd(2000), NOW)).toEqual({ ok: true });
    expect(await judgeCheck(store, "u1", usd(2001), NOW)).toEqual({ ok: false, reason: "judge_over_payment" });
    expect(await judgeCheck(store, "u1", { value: "300", assetCode: "EUR", assetScale: 2 }, NOW)).toMatchObject({ ok: false, reason: "judge_over_payment" });
  });
  it("allows 5 payments per user per day, then refuses that user only", async () => {
    const store = await setup();
    for (let i = 0; i < JUDGE_LIMITS.perUserPerDay; i++) await judgeRecord(store, "u1", usd(10), NOW + i);
    expect(await judgeCheck(store, "u1", usd(10), NOW + 10)).toEqual({ ok: false, reason: "judge_user_day" });
    expect(await judgeCheck(store, "u2", usd(10), NOW + 10)).toEqual({ ok: true });
    // a day later it is open again
    expect(await judgeCheck(store, "u1", usd(10), NOW + 86_400_000 + 100)).toEqual({ ok: true });
  });
  it("allows 30 payments per hour overall", async () => {
    const store = await setup();
    for (let i = 0; i < JUDGE_LIMITS.perHour; i++) await judgeRecord(store, `user${i}`, usd(1), NOW + i);
    expect(await judgeCheck(store, "fresh", usd(1), NOW + 100)).toEqual({ ok: false, reason: "judge_hour" });
    expect(await judgeCheck(store, "fresh", usd(1), NOW + 3_600_000 + 100)).toEqual({ ok: true });
  });
  it("stops at the weekly limit with the reset day, counting everyone's payments", async () => {
    const store = await setup(); // cap $10.00, week starts Fri 27 Nov 00:00Z, resets Fri 4 Dec
    for (let i = 0; i < 5; i++) await judgeRecord(store, `user${i}`, usd(200), NOW + i); // $10.00 spent
    const r = await judgeCheck(store, "fresh", usd(1), NOW + 1000);
    expect(r).toEqual({ ok: false, reason: "judge_week", resetsOn: "Friday" });
  });
  it("status: limit, honest server-side sum of this week's judge payments, reset day", async () => {
    const store = await setup();
    await judgeRecord(store, "a", usd(150), NOW);
    await judgeRecord(store, "b", usd(50), NOW + 5);
    await judgeRecord(store, "c", usd(100), Date.parse("2026-11-20T10:00:00Z")); // last week: not counted
    expect(await judgeStatus(store, NOW + 10)).toEqual({ cap: usd(1000), interval: g.interval, spent: usd(200), resetsOn: "Friday" });
    expect(await judgeStatus(new MemoryStore(), NOW)).toBeNull();
  });
});

describe("judge wallet size", () => {
  it("asks the wallet for a $1,000 weekly limit and allows up to $20 per payment", () => {
    expect(JUDGE_CAP_MINOR).toBe(100000);
    expect(JUDGE_LIMITS.maxPaymentCents).toBe(BigInt(2000));
  });
});
