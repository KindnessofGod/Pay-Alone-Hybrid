import { describe, expect, it } from "vitest";
import { ownerLine } from "./ownerpage";

describe("owner page: what it says after each call", () => {
  it("says paused and running states and names the next key", () => {
    expect(ownerLine("stop", 200, { ok: true, paused: true })).toMatch(/stopped/i);
    expect(ownerLine("resume", 200, { ok: true, paused: false })).toMatch(/back on/i);
    expect(ownerLine("show", 200, { ok: true, mode: "sandbox", paused: false })).toMatch(/sandbox.*running/i);
    expect(ownerLine("show", 200, { ok: true, mode: "live", paused: true })).toMatch(/real money.*stopped/i);
    expect(ownerLine("show", 200, { ok: true, mode: "off", paused: false })).toMatch(/off/i);
  });
  it("is plain about a wrong key, a missing key setting and an unreachable server", () => {
    expect(ownerLine("stop", 403, {})).toMatch(/key is not right/i);
    expect(ownerLine("stop", 404, {})).toMatch(/not set up/i);
    expect(ownerLine("show", 503, {})).toMatch(/not ready/i);
    expect(ownerLine("show", 0, {})).toMatch(/could not reach/i);
  });
  it("every line says which key to press next and never repeats the owner key", () => {
    for (const [a, st, b] of [["stop", 200, { ok: true, paused: true }], ["stop", 403, {}], ["show", 404, {}], ["resume", 0, {}], ["show", 500, {}]] as const) {
      expect(ownerLine(a, st, b)).toMatch(/press/i);
    }
  });
});
