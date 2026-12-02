import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// Kindness's rule (1 Dec 2026): no Google Fonts anywhere. Fonts are files in public/fonts and src/app/fonts.
function files(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    if (n === "node_modules" || n === "runtime" || n === ".next") continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) files(p, out);
    else if (/\.(tsx?|css|html|mjs)$/.test(n) && !n.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

describe("no Google Fonts", () => {
  it("nothing in src or public loads fonts from Google", () => {
    const bad = [...files("src"), ...files("public")].filter((f) => /fonts\.googleapis\.com|fonts\.gstatic\.com|next\/font\/google/.test(readFileSync(f, "utf8")));
    expect(bad).toEqual([]);
  });
});
