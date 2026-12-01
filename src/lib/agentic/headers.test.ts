import { describe, expect, it } from "vitest";
import { agentHeaders } from "./headers";

describe("agentHeaders: CORS only on the public agent files", () => {
  const rules = agentHeaders();
  const cors = (r: { headers: { key: string; value: string }[] }) => r.headers.find((h) => h.key === "Access-Control-Allow-Origin")?.value;

  it("opens the manifest, the network file, links and the bridge to every origin", () => {
    const sources = rules.map((r) => r.source);
    for (const s of ["/agent/agent-manifest.json", "/agent/pay_alone.network.json", "/agent/links.json"]) expect(sources).toContain(s);
    for (const r of rules) expect(cors(r)).toBe("*");
  });
  it("also opens the shop's public agent files", () => {
    const sources = rules.map((r) => r.source);
    for (const s of ["/agent-shop/agent-manifest.json", "/agent-shop/harbor_shop.network.json", "/agent-shop/links.json"]) expect(sources).toContain(s);
  });
  it("never covers /api or any wildcard that could reach it", () => {
    for (const r of rules) {
      expect(r.source.startsWith("/agent/") || r.source.startsWith("/agent-shop/")).toBe(true);
      expect(r.source).not.toMatch(/api|\*|:path/);
    }
  });
  it("never sends credentials headers", () => {
    for (const r of rules) expect(r.headers.some((h) => /allow-credentials/i.test(h.key))).toBe(false);
  });
});
