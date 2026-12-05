import { describe, expect, it } from "vitest";
import { MemoryStore } from "../store/memory";
import type { Store } from "../store";
import { LIVE_URL, SANDBOX_URL, moneyGate, moneyModeFromEnv, ownerSetPause, isPaused } from "./realmoney";

describe("money mode switches: real money only when BOTH the production address and REAL_MONEY_ENABLED=true are set", () => {
  it("sandbox address = sandbox, whatever the flag says", () => {
    expect(moneyModeFromEnv({ SAFEHAVEN_BASE_URL: SANDBOX_URL })).toBe("sandbox");
    expect(moneyModeFromEnv({ SAFEHAVEN_BASE_URL: SANDBOX_URL, REAL_MONEY_ENABLED: "true" })).toBe("sandbox");
  });
  it("production address without the flag = off (never silently live)", () => {
    expect(moneyModeFromEnv({ SAFEHAVEN_BASE_URL: LIVE_URL })).toBe("off");
    for (const v of ["1", "TRUE", "yes", "on", " true", ""]) expect(moneyModeFromEnv({ SAFEHAVEN_BASE_URL: LIVE_URL, REAL_MONEY_ENABLED: v })).toBe("off");
  });
  it("production address with REAL_MONEY_ENABLED=true = live", () => {
    expect(moneyModeFromEnv({ SAFEHAVEN_BASE_URL: LIVE_URL, REAL_MONEY_ENABLED: "true" })).toBe("live");
  });
  it("any other address (typo, http, trailing slash, look-alike) = off", () => {
    for (const u of ["https://api.safehavenmfb.com/", "http://api.safehavenmfb.com", "https://api.safehavenmfb.com.evil.io", "https://evil.io", "", undefined])
      expect(moneyModeFromEnv({ SAFEHAVEN_BASE_URL: u, REAL_MONEY_ENABLED: "true" })).toBe("off");
  });
});

describe("kill switch: stored on the server, stops every bank call", () => {
  it("is off by default and the gate passes in sandbox and live", async () => {
    const s = new MemoryStore();
    expect(await isPaused(s)).toBe(false);
    expect(await moneyGate({ SAFEHAVEN_BASE_URL: SANDBOX_URL }, s)).toEqual({ ok: true, mode: "sandbox" });
    expect(await moneyGate({ SAFEHAVEN_BASE_URL: LIVE_URL, REAL_MONEY_ENABLED: "true" }, s)).toEqual({ ok: true, mode: "live" });
  });
  it("live money is refused if App Check enforcement was turned off (security gate)", async () => {
    expect(await moneyGate({ SAFEHAVEN_BASE_URL: LIVE_URL, REAL_MONEY_ENABLED: "true", APPCHECK_ENFORCE: "0" }, new MemoryStore())).toEqual({ ok: false, reason: "app_check_off" });
    expect(await moneyGate({ SAFEHAVEN_BASE_URL: SANDBOX_URL, APPCHECK_ENFORCE: "0" }, new MemoryStore())).toEqual({ ok: true, mode: "sandbox" });
  });
  it("the gate refuses when the mode is off", async () => {
    expect(await moneyGate({ SAFEHAVEN_BASE_URL: LIVE_URL }, new MemoryStore())).toEqual({ ok: false, reason: "real_money_off" });
  });
  it("when paused, the gate refuses in every mode", async () => {
    const s = new MemoryStore();
    const r = await ownerSetPause(s, { key: "k".repeat(32), expected: "k".repeat(32), paused: true });
    expect(r.status).toBe(200);
    expect(await isPaused(s)).toBe(true);
    expect(await moneyGate({ SAFEHAVEN_BASE_URL: SANDBOX_URL }, s)).toEqual({ ok: false, reason: "paused" });
    expect(await moneyGate({ SAFEHAVEN_BASE_URL: LIVE_URL, REAL_MONEY_ENABLED: "true" }, s)).toEqual({ ok: false, reason: "paused" });
    await ownerSetPause(s, { key: "k".repeat(32), expected: "k".repeat(32), paused: false });
    expect(await isPaused(s)).toBe(false);
  });
  it("fails closed: if the switch cannot be read, live money is refused", async () => {
    const broken = { get: async () => { throw new Error("db down"); } } as unknown as Store;
    expect(await isPaused(broken)).toBe(true);
    expect(await moneyGate({ SAFEHAVEN_BASE_URL: LIVE_URL, REAL_MONEY_ENABLED: "true" }, broken)).toEqual({ ok: false, reason: "paused" });
  });
  it("only the owner key changes it: 404 when no key is configured, 403 on a wrong key, 400 on a bad value", async () => {
    const s = new MemoryStore();
    expect((await ownerSetPause(s, { key: "x", expected: undefined, paused: true })).status).toBe(404);
    expect((await ownerSetPause(s, { key: "short", expected: "short", paused: true })).status).toBe(404); // too short a key is treated as unset
    expect((await ownerSetPause(s, { key: "w".repeat(32), expected: "k".repeat(32), paused: true })).status).toBe(403);
    expect((await ownerSetPause(s, { key: null, expected: "k".repeat(32), paused: true })).status).toBe(403);
    expect((await ownerSetPause(s, { key: "k".repeat(32), expected: "k".repeat(32), paused: "yes" })).status).toBe(400);
    expect(await isPaused(s)).toBe(false);
  });
});
