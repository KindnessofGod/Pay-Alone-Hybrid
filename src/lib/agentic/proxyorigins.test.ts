import { describe, expect, it } from "vitest";
import { proxyOrigins } from "./proxyorigins";

describe("proxyOrigins", () => {
  it("allows usepayalone.tech and the original payalone.tech app", () => {
    const o = proxyOrigins("");
    for (const x of ["https://usepayalone.tech", "https://www.usepayalone.tech", "https://payalone.tech", "https://www.payalone.tech", "https://pay-alone.vercel.app"]) expect(o).toContain(x);
  });
  it("adds trimmed extra origins from env and drops blanks", () => {
    expect(proxyOrigins(" http://localhost:3000 , ,")).toContain("http://localhost:3000");
    expect(proxyOrigins(" , ")).not.toContain("");
  });
  it("does not allow a random site", () => {
    expect(proxyOrigins(undefined)).not.toContain("https://evil.example");
  });
});
