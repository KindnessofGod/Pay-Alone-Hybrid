import { describe, expect, it } from "vitest";
import { createLlmProxy } from "./llmproxy";

const ORIGIN = "https://usepayalone.tech";
function make(over: Partial<Parameters<typeof createLlmProxy>[0]> = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  let now = 1_000_000;
  const proxy = createLlmProxy({
    key: "SERVER-KEY",
    upstream: "https://up.example/v1",
    models: ["alibaba/qwen3.8-flash"],
    origins: [ORIGIN],
    maxBodyBytes: 20_000,
    maxTokens: 700,
    perIpPerMinute: 3,
    dailyCap: 5,
    now: () => now,
    fetch: async (url, init) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response("data: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
    },
    ...over,
  });
  return { proxy, calls, tick: (ms: number) => (now += ms) };
}
const body = (o: object = {}) => JSON.stringify({ model: "alibaba/qwen3.8-flash", messages: [{ role: "user", content: "hi" }], stream: true, ...o });
const req = (b: string, h: Record<string, string> = {}) => ({ body: b, ip: "1.1.1.1", origin: ORIGIN, headers: h });

describe("llm proxy", () => {
  it("adds the server key, caps max_tokens and never forwards the browser's Authorization", async () => {
    const { proxy, calls } = make();
    const r = await proxy.chat(req(body({ max_tokens: 99999 }), { authorization: "Bearer VISITOR" }));
    expect(r.status).toBe(200);
    const sent = calls[0].init;
    expect((sent.headers as Record<string, string>).authorization).toBe("Bearer SERVER-KEY");
    expect(JSON.stringify(sent.headers)).not.toContain("VISITOR");
    expect(JSON.parse(String(sent.body)).max_tokens).toBe(700);
  });
  it("refuses a model that is not in the network file", async () => {
    const { proxy, calls } = make();
    const r = await proxy.chat(req(body({ model: "expensive/model" })));
    expect(r.status).toBe(400);
    expect(calls).toHaveLength(0);
  });
  it("refuses another origin, a big body and bad JSON, in plain text", async () => {
    const { proxy } = make();
    expect((await proxy.chat({ ...req(body()), origin: "https://evil.example" })).status).toBe(403);
    expect((await proxy.chat(req("x".repeat(30_000)))).status).toBe(413);
    const bad = await proxy.chat(req("{nope"));
    expect(bad.status).toBe(400);
    expect(bad.contentType).toBe("text/plain");
  });
  it("limits one address per minute, then lets it back in", async () => {
    const { proxy, tick } = make();
    for (let i = 0; i < 3; i++) expect((await proxy.chat(req(body()))).status).toBe(200);
    const r = await proxy.chat(req(body()));
    expect(r.status).toBe(429);
    expect(r.text).toMatch(/add your own key/i);
    tick(61_000);
    expect((await proxy.chat(req(body()))).status).toBe(200);
  });
  it("stops everyone at the daily cap", async () => {
    const { proxy, tick } = make({ perIpPerMinute: 100 });
    for (let i = 0; i < 5; i++) expect((await proxy.chat({ ...req(body()), ip: "9.9.9." + i })).status).toBe(200);
    const r = await proxy.chat({ ...req(body()), ip: "8.8.8.8" });
    expect(r.status).toBe(429);
    expect(r.text).toMatch(/allowance/i);
    tick(25 * 3600_000);
    expect((await proxy.chat(req(body()))).status).toBe(200);
  });
  it("logs the upstream status and a short snippet when the provider refuses, never the key", async () => {
    const logs: string[] = [];
    const { proxy } = make({
      log: (m) => logs.push(m),
      fetch: async () => new Response('{"error":{"message":"bad tools schema"}}', { status: 400 }),
    });
    const r = await proxy.chat(req(body()));
    expect(r.status).toBe(502);
    expect(logs.join(" ")).toMatch(/400/);
    expect(logs.join(" ")).toMatch(/bad tools schema/);
    expect(logs.join(" ")).not.toContain("SERVER-KEY");
  });
  it("retries a provider that fails with a 5xx before any answer streams, then succeeds", async () => {
    let n = 0;
    const { proxy } = make({
      retryDelayMs: 0,
      fetch: async () => (++n < 3 ? new Response('{"detail":"All upstream providers failed"}', { status: 502 }) : new Response("data: [DONE]\n\n", { status: 200 })),
    });
    const r = await proxy.chat(req(body()));
    expect(r.status).toBe(200);
    expect(n).toBe(3);
  });
  it("does not retry a 4xx refusal and gives up after seven tries on 5xx", async () => {
    let n = 0;
    const a = make({ retryDelayMs: 0, fetch: async () => (n++, new Response("bad", { status: 400 })) });
    expect((await a.proxy.chat(req(body()))).status).toBe(502);
    expect(n).toBe(1);
    n = 0;
    const b = make({ retryDelayMs: 0, fetch: async () => (n++, new Response("down", { status: 503 })) });
    expect((await b.proxy.chat(req(body()))).status).toBe(502);
    expect(n).toBe(7);
  });
  it("says so in plain text when no key is set, and never calls out", async () => {
    const { proxy, calls } = make({ key: "" });
    const r = await proxy.chat(req(body()));
    expect(r.status).toBe(503);
    expect(r.text).toMatch(/add your own key/i);
    expect(calls).toHaveLength(0);
  });
  it("answers the preflight for the site's own origin only", () => {
    const { proxy } = make();
    expect(proxy.cors(ORIGIN)["access-control-allow-origin"]).toBe(ORIGIN);
    expect(proxy.cors("https://evil.example")["access-control-allow-origin"]).toBeUndefined();
  });
});

describe("retryDelay", () => {
  it("backs off: doubles each try and caps at 4 seconds", async () => {
    const { retryDelay } = await import("./llmproxy");
    expect([1, 2, 3, 4, 5, 6].map((a) => retryDelay(a, 500))).toEqual([500, 1000, 2000, 4000, 4000, 4000]);
  });
});
