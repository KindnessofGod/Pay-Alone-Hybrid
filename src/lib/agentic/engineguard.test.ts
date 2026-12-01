import { describe, expect, it, vi } from "vitest";
import { guardEngine, type GuardableEngine } from "./engineguard";
import { PayAlonePage } from "./page";

function setup() {
  const seen: string[] = [];
  const steered: string[] = [];
  const engine: GuardableEngine = {
    streamTurn: vi.fn((text: string) => {
      seen.push(text);
      return { steer: (t: string) => (steered.push(t), true) };
    }),
    run: vi.fn(async (text: string) => (seen.push(text), "ok")),
  };
  const said: string[] = [];
  const page = new PayAlonePage({
    api: async () => ({ ok: true }),
    contacts: [{ id: "c2", name: "Tunde" }],
    limitMinor: async () => "10000000",
    say: (t) => void said.push(t),
    writeHandoff: () => undefined,
    openApproval: () => undefined,
  });
  guardEngine(engine, page);
  return { engine, page, seen, steered, said };
}

describe("guardEngine: the runtime's router never receives the raw sentence", () => {
  it("streamTurn gets redacted text", () => {
    const { engine, seen } = setup();
    engine.streamTurn("send 2000 naira to Tunde", {});
    expect(seen).toEqual(["send [AMOUNT] naira to [CONTACT_1]"]);
  });
  it("a spoken PIN never reaches the router, a steer or run", async () => {
    const { engine, seen, steered, said } = setup();
    const s = engine.streamTurn("my pin is 4829", {}) as AsyncIterable<{ type: string; result: { text: string } }>;
    const events: { type: string; result: { text: string } }[] = [];
    for await (const e of s) events.push(e);
    await engine.run("pin 4829");
    const stream = engine.streamTurn("hello", {}) as { steer: (t: string) => boolean };
    stream.steer("my pin is 4829");
    expect(JSON.stringify([seen, steered])).not.toMatch(/4829/);
    expect(said.join(" ")).toMatch(/never say/i);
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("turn.completed");
    expect(events[0].result.text).toMatch(/never say/i);
  });
  it("a steering message is redacted too", () => {
    const { engine, steered } = setup();
    const stream = engine.streamTurn("hello", {}) as { steer: (t: string) => boolean };
    stream.steer("actually pay Tunde 500");
    expect(steered).toEqual(["actually pay [CONTACT_1] [AMOUNT]"]);
  });
  it("no raw amount or name reaches the router for a range of sentences", async () => {
    const { engine, seen } = setup();
    for (const s of ["send 2000 naira to Tunde", "pay Tunde 1500", "abeg give Tunde 5k", "transfer 25,000 to Tunde now"]) await engine.run(s);
    for (const t of seen) expect(t).not.toMatch(/Tunde|\d{3,}|5k/i);
  });
});
