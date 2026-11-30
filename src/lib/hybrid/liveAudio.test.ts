import { describe, expect, it } from "vitest";
import { createBatcher, floatToPcm16Base64, JITTER_S, pcm16Base64ToFloat, peakPercent, scheduleChunk, nextJitter, MAX_JITTER_S, micPassWhileSpeaking, BARGE_IN_PEAK } from "./liveAudio";

describe("live audio helpers", () => {
  it("float samples become 16-bit little-endian PCM in base64 and back", () => {
    const b64 = floatToPcm16Base64(new Float32Array([0, 1, -1, 0.5]));
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    expect(bytes.length).toBe(8);
    const v = new DataView(bytes.buffer);
    expect([v.getInt16(0, true), v.getInt16(2, true), v.getInt16(4, true), v.getInt16(6, true)]).toEqual([0, 32767, -32768, 16384]);
    const back = pcm16Base64ToFloat(b64);
    expect(back[1]).toBeCloseTo(1, 3);
    expect(back[2]).toBeCloseTo(-1, 3);
  });
  it("clips out-of-range samples", () => {
    const v = new DataView(Uint8Array.from(atob(floatToPcm16Base64(new Float32Array([5, -5]))), (c) => c.charCodeAt(0)).buffer);
    expect([v.getInt16(0, true), v.getInt16(2, true)]).toEqual([32767, -32768]);
  });
});

describe("player scheduling (jitter buffer)", () => {
  it("the very first chunk starts after a small cushion, and is not an underrun", () => {
    const r = scheduleChunk(0, 10, 0.2);
    expect(r.start).toBeCloseTo(10 + JITTER_S, 5);
    expect(r.next).toBeCloseTo(10 + JITTER_S + 0.2, 5);
    expect(r.underrun).toBe(false);
  });
  it("a chunk that arrives while sound is still queued is appended with no gap", () => {
    const r = scheduleChunk(10.5, 10, 0.2);
    expect(r.start).toBe(10.5);
    expect(r.next).toBeCloseTo(10.7, 5);
    expect(r.underrun).toBe(false);
  });
  it("when the queue has drained, the next chunk waits for a cushion again and counts as an underrun", () => {
    const r = scheduleChunk(10.0, 10.3, 0.2);
    expect(r.start).toBeCloseTo(10.3 + JITTER_S, 5);
    expect(r.underrun).toBe(true);
  });
  it("a queue about to drain (less than the epsilon left) is treated as drained", () => {
    expect(scheduleChunk(10.01, 10, 0.2).underrun).toBe(true);
  });
  it("many on-time chunks stay back to back", () => {
    let at = 0;
    let t = 1;
    const starts: number[] = [];
    for (let i = 0; i < 5; i++) {
      const r = scheduleChunk(at, t, 0.1);
      starts.push(r.start);
      at = r.next;
      t += 0.05; // chunks arrive faster than they play
    }
    for (let i = 1; i < starts.length; i++) expect(starts[i]).toBeCloseTo(starts[i - 1] + 0.1, 5);
  });
});

describe("mic batching and level", () => {
  it("collects small frames into one batch of the target size", () => {
    const out: number[] = [];
    const b = createBatcher(1600, (f) => out.push(f.length));
    for (let i = 0; i < 12; i++) b.push(new Float32Array(128)); // 1536 samples: not yet
    expect(out).toEqual([]);
    b.push(new Float32Array(128)); // 1664
    expect(out).toEqual([1664]);
    expect(b.pending()).toBe(0);
  });
  it("keeps the order of the samples", () => {
    const got: Float32Array[] = [];
    const b = createBatcher(4, (f) => got.push(f));
    b.push(new Float32Array([1, 2, 3]));
    b.push(new Float32Array([4, 5]));
    expect(Array.from(got[0])).toEqual([1, 2, 3, 4, 5]);
  });
  it("reset drops what is waiting", () => {
    const got: Float32Array[] = [];
    const b = createBatcher(10, (f) => got.push(f));
    b.push(new Float32Array(3));
    b.reset();
    expect(b.pending()).toBe(0);
    expect(got).toEqual([]);
  });
  it("peakPercent is the loudest sample as a whole number 0 to 100", () => {
    expect(peakPercent(new Float32Array([0, 0.5, -0.25]))).toBe(50);
    expect(peakPercent(new Float32Array([0, -2]))).toBe(100);
    expect(peakPercent(new Float32Array(0))).toBe(0);
  });
});

describe("adaptive buffer: a slow connection gets a longer head start, so the voice stops breaking", () => {
  it("doubles after each gap, up to the maximum, and never shrinks below the start", () => {
    expect(nextJitter(JITTER_S, true)).toBeCloseTo(JITTER_S * 2, 5);
    let j = JITTER_S;
    for (let i = 0; i < 10; i++) j = nextJitter(j, true);
    expect(j).toBe(MAX_JITTER_S);
    expect(nextJitter(JITTER_S, false)).toBe(JITTER_S);
  });
  it("scheduleChunk uses the buffer it is given when the queue ran dry", () => {
    expect(scheduleChunk(0, 10, 0.2, 0.6).start).toBeCloseTo(10.6, 5);
  });
});

describe("echo guard: while the app is talking, only a loud voice (barge-in) reaches Live", () => {
  it("passes everything when nothing is playing", () => {
    expect(micPassWhileSpeaking(0, 3)).toBe(true);
  });
  it("holds back quiet sound (the app's own voice in the mic, room noise) while it plays", () => {
    expect(micPassWhileSpeaking(800, 20)).toBe(false);
  });
  it("lets a loud voice through, so the person can still interrupt", () => {
    expect(micPassWhileSpeaking(800, BARGE_IN_PEAK)).toBe(true);
  });
});
