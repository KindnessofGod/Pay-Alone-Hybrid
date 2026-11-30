import { describe, expect, it } from "vitest";
import { CACHE_KEY, MAX_CACHED, loadCachedReceipts, saveCachedReceipts, toCached } from "./receiptcache";

const r = (id: string, at: string, extra: object = {}) => ({
  id, payeeName: "Tunde", debit: { value: "200000", assetCode: "NGN", assetScale: 2 }, simulated: true, createdAt: at, method: "pin" as const, ref: "ref1", token: "SECRET", userId: "u1", ...extra,
});
const store = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

describe("receipt cache (on this device)", () => {
  it("keeps only the listed fields: no tokens, no user ids, no method", () => {
    const c = toCached([r("rcpt_1", "2026-11-30T10:00:00Z")]);
    expect(Object.keys(c[0]).sort()).toEqual(["createdAt", "debit", "id", "payeeName", "ref", "simulated"]);
  });
  it("keeps the newest 50", () => {
    const many = Array.from({ length: 70 }, (_, i) => r(`rcpt_${i}`, new Date(Date.UTC(2026, 10, 1) + i * 3_600_000).toISOString()));
    const c = toCached(many);
    expect(c).toHaveLength(MAX_CACHED);
    expect(c[0].id).toBe("rcpt_69");
  });
  it("save then load round-trips", () => {
    const s = store();
    saveCachedReceipts(s, [r("rcpt_1", "2026-11-30T10:00:00Z")]);
    expect(s.m.get(CACHE_KEY)).not.toContain("SECRET");
    expect(loadCachedReceipts(s)).toHaveLength(1);
  });
  it("drops malformed entries and survives bad JSON, missing or throwing storage", () => {
    const s = store();
    s.setItem(CACHE_KEY, JSON.stringify([{ id: "x" }, { id: "rcpt_1", payeeName: "Tunde", debit: { value: "1.5", assetCode: "NGN", assetScale: 2 }, simulated: true, createdAt: "2026-11-30T10:00:00Z" }, null]));
    expect(loadCachedReceipts(s)).toEqual([]);
    s.setItem(CACHE_KEY, "{oops");
    expect(loadCachedReceipts(s)).toEqual([]);
    expect(loadCachedReceipts(null)).toEqual([]);
    const boom = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(loadCachedReceipts(boom)).toEqual([]);
    expect(() => saveCachedReceipts(boom, [r("rcpt_1", "2026-11-30T10:00:00Z")])).not.toThrow();
  });
});
