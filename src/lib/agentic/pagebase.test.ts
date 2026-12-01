import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Vercel serves public/agent/index.html at /agent (no trailing slash), so relative files would 404.
// The page adds a <base> for that case only.
function baseFor(html: string, pathname: string): string | null {
  const m = html.match(/<script>(if\(!.*?)<\/script>/);
  expect(m).toBeTruthy();
  let out: string | null = null;
  const document = { createElement: () => ({} as { href?: string }), head: { appendChild: (b: { href?: string }) => { out = b.href ?? null; } } };
  new Function("location", "document", m![1])({ pathname }, document);
  return out;
}

describe("agent pages find their files without a trailing slash", () => {
  for (const [file, dir] of [["public/agent/index.html", "/agent"], ["public/agent-shop/index.html", "/agent-shop"]] as const) {
    const html = readFileSync(file, "utf8");
    it(`${dir}`, () => {
      expect(baseFor(html, dir)).toBe(dir + "/");
      expect(baseFor(html, dir + "/")).toBeNull();
      expect(baseFor(html, dir + "/index.html")).toBeNull();
      expect(baseFor(html, "/")).toBeNull();
    });
  }
});
