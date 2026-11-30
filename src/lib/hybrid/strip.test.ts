import { describe, expect, it } from "vitest";
import { hybridStrip } from "./strip";

const base = { mode: "cloud" as const, liveActive: true, nanoUsable: true, lastCheck: null, checking: false, offer: false };

describe("hybridStrip (what lights up, in plain words)", () => {
  it("Live on: Voice is Gemini Live in the cloud, money check is Gemini Nano on this device", () => {
    const r = hybridStrip(base);
    expect(r.voice).toEqual({ label: "Voice", engine: "Gemini Live", where: "cloud", lit: true });
    expect(r.money).toEqual({ label: "Money check", engine: "Gemini Nano", where: "on this device", lit: false });
  });
  it("the money row lights while checking and after Nano agreed", () => {
    expect(hybridStrip({ ...base, checking: true }).money.lit).toBe(true);
    expect(hybridStrip({ ...base, lastCheck: { result: "agree", source: "on_device" } }).money.lit).toBe(true);
  });
  it("Nano unavailable on the last check: rules on this device", () => {
    const r = hybridStrip({ ...base, lastCheck: { result: "unavailable", source: "rules" } });
    expect(r.money).toMatchObject({ engine: "rules", where: "on this device" });
  });
  it("no Nano on this computer: rules, always", () => {
    expect(hybridStrip({ ...base, nanoUsable: false }).money.engine).toBe("rules");
  });
  it("offline handoff: Voice is on this device, not Gemini Live", () => {
    const r = hybridStrip({ ...base, mode: "device", liveActive: false });
    expect(r.voice).toEqual({ label: "Voice", engine: "Web Speech", where: "on this device", lit: true });
    expect(r.text).toBe("Voice · on this device. Scam check · Gemini Nano · on this device");
  });
  it("Live not started yet: Voice row is dim", () => {
    expect(hybridStrip({ ...base, liveActive: false }).voice.lit).toBe(false);
  });
  it("offer to go back to Live is carried through", () => {
    expect(hybridStrip({ ...base, mode: "device", liveActive: false, offer: true }).offer).toBe(true);
  });
  it("Nano chip text only after an agree", () => {
    expect(hybridStrip({ ...base, lastCheck: { result: "agree", source: "on_device" } }).chip).toBe("Double-checked on this device by Gemini Nano");
    expect(hybridStrip({ ...base, lastCheck: { result: "unavailable", source: "rules" } }).chip).toBeNull();
    expect(hybridStrip(base).chip).toBeNull();
  });
  describe("scam check line", () => {
    it("Nano usable: Scam check · Gemini Nano · on this device, dim until used", () => {
      const r = hybridStrip(base);
      expect(r.scam).toEqual({ label: "Scam check", engine: "Gemini Nano", where: "on this device", lit: false });
      expect(r.text).toContain("Scam check · Gemini Nano · on this device");
    });
    it("no Nano, or the last check ran on rules: rules", () => {
      expect(hybridStrip({ ...base, nanoUsable: false }).scam.engine).toBe("rules");
      expect(hybridStrip({ ...base, lastScam: { category: "none", source: "rules" } }).scam.engine).toBe("rules");
      expect(hybridStrip({ ...base, nanoUsable: false }).text).toContain("Scam check · rules · on this device");
    });
    it("lights while checking and after a warning", () => {
      expect(hybridStrip({ ...base, scamChecking: true }).scam.lit).toBe(true);
      expect(hybridStrip({ ...base, lastScam: { category: "pressure", source: "on_device" } }).scam.lit).toBe(true);
      expect(hybridStrip({ ...base, lastScam: { category: "none", source: "on_device" } }).scam.lit).toBe(false);
    });
    it("offline (device mode) shows it too", () => {
      expect(hybridStrip({ ...base, mode: "device", liveActive: false }).scam.where).toBe("on this device");
    });
  });
});
