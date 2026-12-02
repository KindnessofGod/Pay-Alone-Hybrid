import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Kindness scrolled down the chat and could not see the names the page had just spoken, and then the AI's own reply
// replaced them in the box. The page's own answer (names, limit, receipts) needs its own box, and both stay in view.
describe("what Pay Alone just said", () => {
  const css = readFileSync("public/agent/payalone.css", "utf8");
  const html = readFileSync("public/agent/index.html", "utf8");
  const entry = readFileSync("src/lib/agentic/entry.ts", "utf8");
  it("the boxes sit in one wrapper that stays at the top of the screen", () => {
    const rule = css.split("\n").find((l) => l.startsWith(".pa-sticky {")) ?? "";
    expect(rule).toMatch(/position:\s*sticky/);
    expect(html).toMatch(/class="pa-sticky"[\s\S]*id="pa-said"[\s\S]*id="pa-facts"/);
  });
  it("the page's own sentences go to the facts box; the AI's reply speech only touches the said box and does not cut the page off", () => {
    expect(entry).toMatch(/getElementById\("pa-facts"\)/);
    expect(entry).toMatch(/function speakReply/);
    expect(entry).toMatch(/say:\s*speakReply/);
  });
});
