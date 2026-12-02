import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Kindness scrolled down the chat and could not see the names the page had just spoken. The "said" box must stay in view.
describe("the box that shows what Pay Alone just said", () => {
  const css = readFileSync("public/agent/payalone.css", "utf8");
  const rule = css.split("\n").find((l) => l.startsWith(".pa-said {")) ?? "";
  it("stays at the top of the screen while the chat grows", () => {
    expect(rule).toMatch(/position:\s*sticky/);
    expect(rule).toMatch(/top:/);
  });
});
