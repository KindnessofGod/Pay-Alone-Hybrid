import { describe, expect, it, vi } from "vitest";
import { createTurnQueue } from "./turnqueue";

function make(over: Partial<Parameters<typeof createTurnQueue>[0]> = {}) {
  const sent: { turns: unknown[]; unloading: boolean }[] = [];
  let fn: (() => void) | null = null;
  const q = createTurnQueue({
    send: (turns, o) => void sent.push({ turns, unloading: o.unloading }),
    schedule: (f) => ((fn = f), 1),
    cancel: () => (fn = null),
    sid: "abcdefgh",
    ...over,
  });
  return { q, sent, fire: () => fn?.() };
}

describe("turn queue", () => {
  it("sends turns together after a short wait", () => {
    const { q, sent, fire } = make();
    q.push({ who: "you", text: "hi", source: "live" });
    q.push({ who: "assistant", text: "hello", source: "live" });
    expect(sent).toHaveLength(0);
    fire();
    expect(sent).toHaveLength(1);
    expect(sent[0].turns).toEqual([
      { who: "you", text: "hi", source: "live" },
      { who: "assistant", text: "hello", source: "live" },
    ]);
  });
  it("flushes at once at 20 turns", () => {
    const { q, sent } = make();
    for (let i = 0; i < 20; i++) q.push({ who: "you", text: `t${i}`, source: "local" });
    expect(sent).toHaveLength(1);
    expect(sent[0].turns).toHaveLength(20);
  });
  it("ignores empty text", () => {
    const { q, sent } = make();
    q.push({ who: "you", text: "   ", source: "live" });
    q.flush();
    expect(sent).toHaveLength(0);
  });
  it("flush(true) marks the send as unloading", () => {
    const { q, sent } = make();
    q.push({ who: "app", text: "x", source: "local" });
    q.flush(true);
    expect(sent[0].unloading).toBe(true);
  });
  it("a failing send never throws", () => {
    const { q } = make({ send: () => { throw new Error("offline"); } });
    q.push({ who: "you", text: "x", source: "live" });
    expect(() => q.flush()).not.toThrow();
  });
  it("exposes the session id", () => {
    expect(make().q.sid).toBe("abcdefgh");
  });
  it("does not keep more than 200 waiting turns", () => {
    const { q } = make({ send: vi.fn(), maxBatch: 1000 } as never);
    for (let i = 0; i < 300; i++) q.push({ who: "you", text: `t${i}`, source: "live" });
    expect(q.size()).toBe(200);
  });
});
