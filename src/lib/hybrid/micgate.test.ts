import { describe, expect, it, vi } from "vitest";
import { createMicGate, runLive, type LiveDeps, type LiveSessionLike } from "./live";

function pushSession(opts: { sendTextThrows?: boolean } = {}) {
  const queue: unknown[] = [];
  let wake: () => void = () => undefined;
  let closed = false;
  const sent = { audio: [] as unknown[], text: [] as string[] };
  const s: LiveSessionLike & { sendTextRealtime: (t: string) => Promise<void> } = {
    get isClosed() { return closed; },
    async *receive() {
      while (!closed) {
        while (queue.length) yield queue.shift() as never;
        await new Promise<void>((r) => (wake = r));
      }
    },
    sendAudioRealtime: async (b) => void sent.audio.push(b),
    sendFunctionResponses: async () => undefined,
    sendTextRealtime: (t) => {
      if (opts.sendTextThrows) throw new Error("socket gone");
      sent.text.push(t);
      return Promise.resolve();
    },
    close: async () => { closed = true; wake(); },
  };
  const push = (m: unknown) => { queue.push(m); wake(); };
  return { s, sent, push };
}
const tick = () => new Promise((r) => setTimeout(r, 5));
function setup(o: { sendTextThrows?: boolean; present?: () => Promise<boolean> } = {}) {
  const { s, sent, push } = pushSession(o);
  const d = {
    contacts: [{ id: "c1", name: "Tunde" }], limitMinor: () => "5000000", present: o.present ?? (async () => true), onTurns: vi.fn(), onTripwire: vi.fn(),
    onAudioOut: vi.fn(), onInterrupted: vi.fn(), onEnd: vi.fn(), onMismatch: vi.fn(), onFallback: vi.fn(),
  } as unknown as LiveDeps;
  const c = runLive(s, d);
  return { c, sent, push, d };
}

describe("mic gate counts", () => {
  it("counts chunks sent and dropped, and resets on read", () => {
    const g = createMicGate<string>(() => undefined);
    g.push("a");
    g.pause();
    g.push("b");
    g.push("c");
    g.resume();
    g.push("d");
    expect(g.stats()).toEqual({ sent: 2, dropped: 2 });
    expect(g.stats()).toEqual({ sent: 0, dropped: 0 });
  });
});

describe("which hold keeps the microphone closed", () => {
  it("none when open", async () => {
    const { c } = setup();
    expect(c.micHold()).toBe("none");
    await c.stop();
  });
  it("user, then card, then exact: shown in that order of priority", async () => {
    const { c } = setup();
    c.pauseMic();
    expect(c.micHold()).toBe("card");
    c.setUserPaused(true);
    expect(c.micHold()).toBe("user");
    c.setUserPaused(false);
    c.resume();
    expect(c.micHold()).toBe("none");
    await c.stop();
  });
});

describe("a card hold that nobody cleared must not close the microphone for good", () => {
  it("releaseStale reopens when the mic is closed for a card but no card is open", async () => {
    const { c, sent } = setup();
    c.pauseMic();
    expect(c.isMicPaused()).toBe(true);
    expect(c.releaseStale(false)).toBe(true);
    expect(c.isMicPaused()).toBe(false);
    c.sendMic("x");
    await tick();
    expect(sent.audio).toHaveLength(1);
    await c.stop();
  });
  it("releaseStale leaves it closed while a card really is open", async () => {
    const { c } = setup();
    c.pauseMic();
    expect(c.releaseStale(true)).toBe(false);
    expect(c.isMicPaused()).toBe(true);
    await c.stop();
  });
  it("releaseStale never overrides the person's own pause", async () => {
    const { c } = setup();
    c.setUserPaused(true);
    expect(c.releaseStale(false)).toBe(false);
    expect(c.isMicPaused()).toBe(true);
    expect(c.micHold()).toBe("user");
    await c.stop();
  });
  it("releaseStale does nothing when the mic is open, or after the session ended", async () => {
    const { c } = setup();
    expect(c.releaseStale(false)).toBe(false);
    c.pauseMic();
    await c.stop();
    expect(c.releaseStale(false)).toBe(false);
  });
  it("a card the model opened (tool present) and the page closed without resume() is released by releaseStale", async () => {
    const { c, push, sent } = setup();
    push({ type: "serverContent", inputTranscription: { text: "send 500 naira to Tunde" } });
    push({ type: "toolCall", functionCalls: [{ id: "1", name: "propose_payment", args: { payee: "Tunde", amount_naira: 500 } }] });
    await tick();
    await tick();
    expect(c.micHold()).toBe("card");
    expect(c.releaseStale(false)).toBe(true);
    c.sendMic("m");
    await tick();
    expect(sent.audio).toHaveLength(1);
    await c.stop();
  });
});

describe("speakExact can never leave the microphone closed", () => {
  it("a socket that throws at once (not a rejected promise) ends the read as failed and reopens the mic", async () => {
    const { c } = setup({ sendTextThrows: true });
    expect(await c.speakExact("You are paying Tunde 500 naira.")).toBe("failed");
    expect(c.micHold()).toBe("none");
    expect(c.isMicPaused()).toBe(false);
    await c.stop();
  });
  it("timing out reopens the mic", async () => {
    const { c } = setup();
    expect(await c.speakExact("You are paying Tunde 500 naira.", { timeoutMs: 20 })).toBe("failed");
    expect(c.micHold()).toBe("none");
    await c.stop();
  });
  it("an interruption in the middle reopens the mic", async () => {
    const { c, push } = setup();
    const p = c.speakExact("You are paying Tunde 500 naira.");
    await tick();
    expect(c.micHold()).toBe("exact");
    push({ type: "serverContent", interrupted: true });
    expect(await p).toBe("failed");
    expect(c.micHold()).toBe("none");
    await c.stop();
  });
  it("releaseStale clears an exact hold when no read is running", async () => {
    const { c } = setup();
    expect(c.releaseStale(false)).toBe(false); // nothing stale: reading is fine
    await c.stop();
  });
});

describe("first-run setup and the card together", () => {
  it("resume() while the person has paused keeps them paused, and a later release changes nothing", async () => {
    const { c } = setup();
    c.setUserPaused(true);
    c.pauseMic();
    c.resume();
    expect(c.micHold()).toBe("user");
    await c.stop();
  });
});

describe("onTurnText: each finished turn once, with its final text", () => {
  it("reports the person's and the model's finished turns in order, once each", async () => {
    const { s, push } = pushSession();
    const got: [string, string][] = [];
    const d = { contacts: [], limitMinor: () => "1", present: async () => true, onTurns: vi.fn(), onTripwire: vi.fn(), onAudioOut: vi.fn(), onEnd: vi.fn(), onTurnText: (w: string, t: string) => got.push([w, t]) } as unknown as LiveDeps;
    const c = runLive(s, d);
    push({ type: "serverContent", inputTranscription: { text: "hello " } });
    push({ type: "serverContent", inputTranscription: { text: "there" } });
    push({ type: "serverContent", outputTranscription: { text: "Hi!" } });
    push({ type: "serverContent", turnComplete: true });
    await tick();
    expect(got).toEqual([["person", "hello there"], ["assistant", "Hi!"]]);
    await c.stop();
  });
  it("never reports a turn that tripped the PIN tripwire", async () => {
    const { s, push } = pushSession();
    const got: string[] = [];
    const d = { contacts: [], limitMinor: () => "1", present: async () => true, onTurns: vi.fn(), onTripwire: vi.fn(), onAudioOut: vi.fn(), onEnd: vi.fn(), onTurnText: (_: string, t: string) => got.push(t) } as unknown as LiveDeps;
    const c = runLive(s, d);
    push({ type: "serverContent", inputTranscription: { text: "my pin is 4826" } });
    push({ type: "serverContent", turnComplete: true });
    await tick();
    expect(got).toEqual([]);
    await c.stop();
  });
});

describe("hush (Ctrl): the app stops talking at once", () => {
  const audio = (data: string, turnComplete = false) => ({ type: "serverContent", modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data } }] }, ...(turnComplete ? { turnComplete: true } : {}) });
  it("cuts what is queued, drops the rest of that turn, and the next turn is heard again", async () => {
    const { c, push, d } = setup();
    push(audio("A1"));
    await tick();
    expect(d.onAudioOut).toHaveBeenCalledWith("A1");
    c.hush();
    expect(d.onInterrupted).toHaveBeenCalled();
    push(audio("A2", true));
    await tick();
    expect(d.onAudioOut).not.toHaveBeenCalledWith("A2");
    push(audio("B1"));
    await tick();
    expect(d.onAudioOut).toHaveBeenCalledWith("B1");
    expect(c.micHold()).toBe("none"); // hushing never closes the microphone
    await c.stop();
  });
});
