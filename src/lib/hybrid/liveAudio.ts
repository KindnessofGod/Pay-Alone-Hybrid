// Browser audio for the Gemini Live prototype: microphone at 16 kHz in, model voice at 24 kHz out.
// The pure helpers are tested; the Web Audio parts need a real browser and microphone.
"use client";

export function floatToPcm16Base64(samples: Float32Array): string {
  const buf = new ArrayBuffer(samples.length * 2);
  const v = new DataView(buf);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(i * 2, s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), true);
  }
  let bin = "";
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function pcm16Base64ToFloat(b64: string): Float32Array {
  const bin = atob(b64);
  const n = Math.floor(bin.length / 2);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let x = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8);
    if (x >= 0x8000) x -= 0x10000;
    out[i] = x / 32768;
  }
  return out;
}

// ---- pure helpers (tested) ----------------------------------------------------------------------

/** A sound cushion: when the queue has run dry, the next chunk starts this far ahead, so late chunks do not leave a hole after every one. */
export const JITTER_S = 0.15;
/** Peak (0-100) a voice must reach to interrupt the app while it is talking. Quieter sound is held back then. */
export const BARGE_IN_PEAK = 40;
/** Echo guard: while our own voice is playing, the mic hears it (and the room); only a loud voice goes through so Live does not cut itself off. */
export function micPassWhileSpeaking(pendingMs: number, peak: number): boolean {
  return pendingMs <= 0 || peak >= BARGE_IN_PEAK;
}
/** The longest head start a slow connection gets (seconds). */
export const MAX_JITTER_S = 1.2;
/** After a gap the head start doubles (up to MAX_JITTER_S) and stays for the session: a slow line then plays late but unbroken. */
export function nextJitter(j: number, underrun: boolean): number {
  return underrun ? Math.min(MAX_JITTER_S, j * 2) : j;
}
/** Less than this much sound left in the queue counts as run dry. */
export const DRAIN_EPS_S = 0.02;

/**
 * Where the next model-voice chunk starts. at = end of the queued sound (0 = nothing queued), now = the audio clock.
 * On time: appended back to back. Run dry: wait JITTER_S so the chunks after it have time to arrive.
 * underrun is true only when sound had been playing and then ran out (the person hears a gap).
 */
export function scheduleChunk(at: number, now: number, duration: number, jitter: number = JITTER_S): { start: number; next: number; underrun: boolean } {
  const dry = at < now + DRAIN_EPS_S;
  const start = dry ? now + jitter : at;
  return { start, next: start + duration, underrun: dry && at > 0 };
}

/** Collects small audio frames into batches of about `size` samples (100 ms = 1600 at 16 kHz) before they are encoded and sent. */
export function createBatcher(size: number, emit: (samples: Float32Array) => void) {
  let parts: Float32Array[] = [];
  let n = 0;
  return {
    push(f: Float32Array) {
      if (!f.length) return;
      parts.push(f);
      n += f.length;
      if (n < size) return;
      const out = new Float32Array(n);
      let o = 0;
      for (const p of parts) {
        out.set(p, o);
        o += p.length;
      }
      parts = [];
      n = 0;
      emit(out);
    },
    pending: () => n,
    reset() {
      parts = [];
      n = 0;
    },
  };
}

/** Loudest sample as a whole number, 0 to 100. */
export function peakPercent(samples: Float32Array): number {
  let m = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > m) m = a;
  }
  return Math.min(100, Math.round(m * 100));
}

// ---- browser parts (need a real microphone) -------------------------------------------------------

export type CtxState = "running" | "suspended" | "closed";
const ctxState = (c: AudioContext): CtxState => (c.state === "running" ? "running" : c.state === "closed" ? "closed" : "suspended");

// Runs on the audio thread, so a busy page (Gemini Nano on the CPU, the orb, React) cannot make it skip a frame.
const WORKLET_SRC = `class PaMic extends AudioWorkletProcessor {
  process(inputs) { const c = inputs[0] && inputs[0][0]; if (c) this.port.postMessage(c.slice(0)); return true; }
}
registerProcessor("pa-mic", PaMic);`;

export interface MicHandle {
  stop: () => void;
  /** Wakes the audio context if the browser suspended it. */
  wake: () => void;
  /** Fixed-shape facts about the microphone since the last call: chunks made, loudest peak (0-100), audio context state, worklet or fallback. Never audio. */
  health: () => { chunks: number; level: number; ctx: CtxState; worklet: boolean };
}

/** Opens the microphone (this is where the browser asks permission) and calls onChunk with base64 PCM16 at 16 kHz, about every 100 ms. */
export async function startMic(onChunk: (b64: string, peak: number) => void): Promise<MicHandle> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  const ctx = new AudioContext({ sampleRate: 16_000 });
  await ctx.resume().catch(() => undefined); // made after awaits, so the browser may start it suspended
  const src = ctx.createMediaStreamSource(stream);
  let chunks = 0;
  let level = 0;
  const batcher = createBatcher(1600, (f) => {
    chunks++;
    const peak = peakPercent(f);
    level = Math.max(level, peak);
    onChunk(floatToPcm16Base64(f), peak);
  });
  let node: AudioNode | undefined;
  let worklet = false;
  let url: string | undefined;
  if (ctx.audioWorklet && typeof Blob !== "undefined") {
    try {
      url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: "application/javascript" }));
      await ctx.audioWorklet.addModule(url);
      // One silent output wired to the speakers so every browser keeps pulling the node (it never writes sound)
      const w = new AudioWorkletNode(ctx, "pa-mic", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      w.port.onmessage = (e) => batcher.push(e.data as Float32Array);
      src.connect(w);
      w.connect(ctx.destination);
      node = w;
      worklet = true;
    } catch {
      worklet = false; // fall back below
    }
  }
  if (!worklet) {
    const proc = ctx.createScriptProcessor(4096, 1, 1); // old fallback: runs on the page's own thread
    proc.onaudioprocess = (e) => batcher.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    src.connect(proc);
    proc.connect(ctx.destination); // required for the processor to run; its output is silent
    node = proc;
  }
  return {
    wake: () => void ctx.resume().catch(() => undefined),
    stop: () => {
      try {
        if (node instanceof ScriptProcessorNode) node.onaudioprocess = null;
        else if (node && "port" in node) (node as AudioWorkletNode).port.onmessage = null;
      } catch {
        /* closing anyway */
      }
      src.disconnect();
      node?.disconnect();
      if (url) URL.revokeObjectURL(url);
      stream.getTracks().forEach((t) => t.stop());
      batcher.reset();
      void ctx.close().catch(() => undefined);
    },
    health: () => {
      const h = { chunks, level, ctx: ctxState(ctx), worklet };
      chunks = 0;
      level = 0;
      return h;
    },
  };
}

/** Plays the model's 24 kHz PCM in order. flush() cuts anything queued (interruption, or our own read-back starting). */
export function createPlayer() {
  const ctx = new AudioContext({ sampleRate: 24_000, latencyHint: "playback" });
  void ctx.resume().catch(() => undefined); // the page calls this inside the person's key press; if it still starts suspended, this wakes it
  let at = 0;
  let underruns = 0;
  let jitter = JITTER_S;
  let sources: AudioBufferSourceNode[] = [];
  return {
    play(b64: string) {
      const f = pcm16Base64ToFloat(b64);
      if (!f.length) return;
      if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
      const b = ctx.createBuffer(1, f.length, 24_000);
      b.copyToChannel(f as Float32Array<ArrayBuffer>, 0);
      const s = ctx.createBufferSource();
      s.buffer = b;
      s.connect(ctx.destination);
      if (at > 0 && at < ctx.currentTime + DRAIN_EPS_S) jitter = nextJitter(jitter, true); // ran dry mid-speech: wait longer from now on
      const r = scheduleChunk(at, ctx.currentTime, b.duration, jitter);
      if (r.underrun) underruns++;
      s.start(r.start);
      at = r.next;
      sources.push(s);
      s.onended = () => (sources = sources.filter((x) => x !== s));
    },
    /** Milliseconds of queued sound still to play, so callers can wait for the end of a sentence (the turn ends before the audio does). */
    pendingMs() {
      return Math.max(0, Math.round((at - ctx.currentTime) * 1000));
    },
    /** Gaps heard since the last call (sound ran out while the model was still speaking), and the audio context state. */
    health() {
      const h = { gaps: underruns, ctx: ctxState(ctx) };
      underruns = 0;
      return h;
    },
    flush() {
      for (const s of sources) {
        try {
          s.stop();
        } catch {
          /* already stopped */
        }
      }
      sources = [];
      at = 0;
    },
    close() {
      this.flush();
      void ctx.close().catch(() => undefined);
    },
  };
}
