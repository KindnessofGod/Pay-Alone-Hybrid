import { describe, expect, it, vi } from "vitest";
import { keyFeedback, playClick } from "./keyclick";

// Kindness (2 Dec): "1 digit, 2 digits" lagged behind fast typing. A keypad should click on each key, like a phone.
describe("PIN keypad feedback", () => {
  it("clicks when a digit is added, a lower tone when one is deleted, nothing otherwise", () => {
    expect(keyFeedback(0, 1)).toBe("click");
    expect(keyFeedback(3, 4)).toBe("click");
    expect(keyFeedback(4, 3)).toBe("back");
    expect(keyFeedback(4, 0)).toBe("none"); // sent or cleared: no sound
    expect(keyFeedback(2, 2)).toBe("none");
  });
  it("plays a very short tone and never speaks", () => {
    const stop = vi.fn();
    const osc = { type: "", frequency: { value: 0 }, connect: vi.fn(() => gain), start: vi.fn(), stop };
    const gain = { gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() };
    const ctx = { currentTime: 1, destination: {}, createOscillator: () => osc, createGain: () => gain };
    playClick(ctx as never, "click");
    expect(osc.start).toHaveBeenCalled();
    expect(stop).toHaveBeenCalledWith(expect.any(Number));
    expect(stop.mock.calls[0][0] - 1).toBeLessThanOrEqual(0.06);
  });
});
