// Keypad sound for the PIN box: a short click per digit, like a phone. It never says how many digits or which ones.
export type KeyFeedback = "click" | "back" | "none";

export function keyFeedback(before: number, after: number): KeyFeedback {
  if (after === before + 1) return "click";
  if (after === before - 1) return "back";
  return "none";
}

type Ctx = Pick<AudioContext, "currentTime" | "destination" | "createOscillator" | "createGain">;

/** A 40 ms tone: higher for a digit, lower for a delete. */
export function playClick(ctx: Ctx, kind: Exclude<KeyFeedback, "none">): void {
  const t = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "square";
  osc.frequency.value = kind === "click" ? 1200 : 500;
  gain.gain.setValueAtTime(0.08, t);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + 0.04);
}

let shared: AudioContext | null = null;
/** Plays the click in the browser. Silent if the browser has no Web Audio. */
export function click(kind: KeyFeedback): void {
  if (kind === "none" || typeof window === "undefined") return;
  try {
    shared ??= new AudioContext();
    void shared.resume();
    playClick(shared, kind);
  } catch {
    /* no sound available: the digits still appear as dots */
  }
}
