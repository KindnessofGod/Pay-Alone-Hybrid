import { describe, expect, it } from "vitest";
import manifest from "./manifest";

describe("install as an app (Windows Start menu, phone home screen)", () => {
  it("is named Pay Alone, opens standalone at the start page, with 192 and 512 icons", () => {
    const m = manifest();
    expect(m.name).toBe("Pay Alone");
    expect(m.short_name).toBe("Pay Alone");
    expect(m.start_url).toBe("/");
    expect(m.display).toBe("standalone");
    const sizes = (m.icons ?? []).map((i) => i.sizes);
    expect(sizes).toEqual(expect.arrayContaining(["192x192", "512x512"]));
  });
});
