import { describe, expect, it } from "vitest";
import { createReplySpeaker } from "./replyspeaker";

function make() {
  const said: string[] = [];
  const timers: { fn: () => void; ms: number; id: number }[] = [];
  let id = 0;
  const s = createReplySpeaker({
    say: (t) => said.push(t),
    schedule: (fn, ms) => { timers.push({ fn, ms, id: ++id }); return id; },
    cancel: (h) => { const i = timers.findIndex((t) => t.id === h); if (i >= 0) timers.splice(i, 1); },
    settleMs: 800,
  });
  const flush = () => { while (timers.length) timers.shift()!.fn(); };
  return { s, said, flush, timers };
}

describe("reply speaker (no silent screens)", () => {
  it("speaks a reply once it stops changing, then says what to do next", () => {
    const { s, said, flush } = make();
    s.botText("I can");
    s.botText("I can check your limit.");
    expect(said).toEqual([]);
    flush();
    expect(said).toEqual(["I can check your limit. Type your next request and press Enter."]);
  });
  it("does not speak the same text twice", () => {
    const { s, said, flush } = make();
    s.botText("Hello there.");
    flush();
    s.botText("Hello there.");
    flush();
    expect(said).toHaveLength(1);
  });
  it("skips empty text and the first greeting the page already speaks", () => {
    const { s, said, flush } = make();
    s.botText("   ");
    s.ignore("Greeting text.");
    s.botText("Greeting text.");
    flush();
    expect(said).toEqual([]);
  });
  it("does not speak the runtime's progress line", () => {
    const { s, said, flush } = make();
    s.botText("Pay Alone Assistant is working…");
    s.botText("Website Scam Check finished; reviewing the result…");
    flush();
    expect(said).toEqual([]);
  });
  it("says the person is waiting when they send, and keeps replies short", () => {
    const { s, said, flush } = make();
    s.sent();
    expect(said).toEqual(["Working on it."]);
    s.botText("A".repeat(900));
    flush();
    expect(said[1].length).toBeLessThan(400);
    expect(said[1]).toMatch(/Type your next request and press Enter\.$/);
  });
});
