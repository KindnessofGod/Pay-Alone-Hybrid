// Gemini Live conversation engine (Firebase AI Logic Live API). ON by default; ?live=0 turns it off.
// Plain code only: no Firebase import here, so every rule below is unit-tested with a mock session.
//
// Money stays locked exactly as in the normal flow:
//  - Live is only a voice. The model may call ONE tool, propose_payment, and it never approves anything.
//  - The tool arguments {payee, amount_naira} are only a suggestion: livepay.ts checks them in plain code
//    against the saved contacts, the spending limit and OUR transcript of what the person said. The PIN tripwire runs first.
//  - The read-back the person hears is our template, spoken by our own say(); Live audio is muted then.
//  - The PIN tripwire runs on every transcription chunk. HONEST LIMIT: with Live the audio itself has
//    already reached Google when the words are transcribed, so the tripwire cannot recall it. It stops
//    the session at once and nothing further is sent or used.
import { spokenSecret, type SecretKind } from "./tripwire";
import type { Understood } from "./understand";
import type { Contact } from "./crosscheck";
import { decideLivePayment, promisesDetails } from "./livepay";
import type { DeviceCheckResult } from "./nanocheck";
import type { Amount } from "../money";
import { validateCommand, type CommandCheck } from "./commands";
import { exactInstruction, matchesTemplate, stillOnTrack, type NameRules, type Verdict } from "./exact";

export const LIVE_MODEL = "gemini-3.1-flash-live-preview"; // first Gemini Developer API model on firebase.google.com/docs/ai-logic/live-api
export const LIVE_FLAG_KEY = "payalone_live";

/** Live is the default conversation engine. ?live=0 turns it off for this tab session (remembered), ?live=1 turns it back on. */
export function liveEnabled(search: string, storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">): boolean {
  const q = new URLSearchParams(search).get("live");
  try {
    if (q === "0") storage?.setItem(LIVE_FLAG_KEY, "0");
    else if (q === "1") storage?.removeItem(LIVE_FLAG_KEY);
  } catch {
    /* storage blocked: the switch then only lasts for this page load */
  }
  if (q === "0") return false;
  if (q === "1") return true;
  try {
    return storage?.getItem(LIVE_FLAG_KEY) !== "0";
  } catch {
    return true;
  }
}

// ---- transcripts ----------------------------------------------------------------------------------

export interface LiveTurn {
  who: "you" | "app";
  text: string;
  final: boolean;
}
export interface ServerContentLike {
  inputTranscription?: { text?: string };
  outputTranscription?: { text?: string };
  turnComplete?: boolean;
  interrupted?: boolean;
}

const finishLast = (t: LiveTurn[]): LiveTurn[] => (t.length && !t[t.length - 1].final ? [...t.slice(0, -1), { ...t[t.length - 1], final: true }] : t);

/** Folds one server message into the bubble list. Partial chunks grow the open bubble; returns a new array. */
export function applyServerContent(turns: LiveTurn[], m: ServerContentLike): LiveTurn[] {
  let t = turns;
  const add = (who: "you" | "app", text: string) => {
    const last = t[t.length - 1];
    if (last && last.who === who && !last.final) t = [...t.slice(0, -1), { ...last, text: last.text + text }];
    else t = [...finishLast(t), { who, text, final: false }];
  };
  if (m.inputTranscription?.text) add("you", m.inputTranscription.text);
  if (m.outputTranscription?.text) add("app", m.outputTranscription.text);
  if (m.turnComplete || m.interrupted) t = finishLast(t);
  return t;
}

/** The person's latest words, as we transcribed them. */
export function currentInput(turns: LiveTurn[]): string {
  for (let i = turns.length - 1; i >= 0; i--) if (turns[i].who === "you") return turns[i].text.trim();
  return "";
}

// ---- mic gate -------------------------------------------------------------------------------------

/** Chunks pass while open and are dropped (never queued) while paused, e.g. during approval. */
export function createMicGate<T>(send: (chunk: T) => void) {
  let paused = false;
  let sent = 0;
  let dropped = 0;
  return {
    push: (c: T) => {
      if (paused) dropped++;
      else {
        sent++;
        send(c);
      }
    },
    /** Chunks sent and dropped since the last call (counts only), for the mic_health step log. */
    stats: () => {
      const r = { sent, dropped };
      sent = 0;
      dropped = 0;
      return r;
    },
    pause: () => void (paused = true),
    resume: () => void (paused = false),
    isPaused: () => paused,
  };
}

// ---- the one tool ---------------------------------------------------------------------------------

export type ToolResponse = { shown: boolean; reason?: string; names?: string[]; note?: string };
export type CommandOk = Extract<CommandCheck, { ok: true }>;
export type ToolOutcome = { kind: "response"; response: ToolResponse } | { kind: "tripwire"; secret: SecretKind } | { kind: "command"; check: CommandOk; response: ToolResponse };
/** What the model hears when an app command is accepted. The app speaks the answer from its own templates. */
export const COMMAND_NOTE = "The app is doing it and will speak the answer itself. Say nothing more.";
type ProposalResult = Extract<Understood, { kind: "proposal" }>;

export interface ToolDeps {
  latestInput: () => string;
  /** The person's last few turns, oldest first (e.g. "send 500 to Sunday", then "Yes, Tunde"). */
  recentInputs?: () => string[];
  contacts: Contact[];
  limitMinor: () => string;
  /** Opens the existing Approve card. False if the app could not (the dialog said no). */
  present: (r: ProposalResult, said: string, meta?: { deviceCheck: "agree" | "unavailable" }) => Promise<boolean>;
  onTripwire: (secret: SecretKind) => void;
  /** The wallet grant's weekly limit, so an app limit above it is refused before anything is shown. */
  walletCap?: () => Amount | null;
  /**
   * Gemini Nano on this device reads the same transcript again (nanocheck.ts). Runs after the plain-code check and
   * before the card. Without it (tests, no Nano) the card opens on the plain-code check alone, marked "rules".
   */
  deviceCheck?: (said: string, live: { amountMinor: string; payeeId: string }) => Promise<DeviceCheckResult>;
  /** The check's outcome, for the audit event and the strip: a fixed word, no content. */
  onCheck?: (c: DeviceCheckResult) => void;
}

/** The arguments are checked in plain code against our own transcript (livepay.ts); they never open anything alone. */
export async function handleToolCall(call: { name: string; args?: unknown }, d: ToolDeps): Promise<ToolOutcome> {
  if (call.name !== "propose_payment" && call.name !== "app_command") return { kind: "response", response: { shown: false, reason: "unknown_tool" } };
  const said = d.latestInput();
  const trip = spokenSecret(said);
  if (trip.tripped) {
    d.onTripwire(trip.kind ?? "pin");
    return { kind: "tripwire", secret: trip.kind ?? "pin" };
  }
  if (call.name === "app_command") return handleCommand(call.args, said, d);
  let v = decideLivePayment(call.args, said, d.contacts, d.limitMinor());
  let used = said;
  // A follow-up ("Yes, Tunde") may hold only part of the request: also try the last two, then three, turns
  // joined. The same plain checks apply, so an amount or name still has to be in what the person said.
  const recent = d.recentInputs?.() ?? [];
  for (let n = 2; !v.ok && v.reason !== "over_limit" && n <= Math.min(3, recent.length); n++) {
    const joined = recent.slice(-n).join(" ").trim();
    if (spokenSecret(joined).tripped) break;
    const w = decideLivePayment(call.args, joined, d.contacts, d.limitMinor());
    if (w.ok) {
      v = w;
      used = joined;
    }
  }
  if (!v.ok) return { kind: "response", response: { shown: false, reason: v.reason, ...(v.names ? { names: v.names } : {}) } };
  let check: DeviceCheckResult = { result: "unavailable", source: "rules" };
  if (d.deviceCheck) {
    try {
      check = await d.deviceCheck(used, { amountMinor: v.proposal.amountMinor, payeeId: v.proposal.payeeId });
    } catch {
      /* a failed check is "unavailable", never a block and never a pass */
    }
    d.onCheck?.(check);
    if (check.result === "mismatch") return { kind: "response", response: { shown: false, reason: "device_check_mismatch" } };
  }
  const agreed = check.result === "agree";
  const r: ProposalResult = { kind: "proposal", proposal: v.proposal, needsApproval: true, source: agreed ? "on_device" : "rules" };
  try {
    const ok = d.deviceCheck ? await d.present(r, used, { deviceCheck: agreed ? "agree" : "unavailable" }) : await d.present(r, used);
    return { kind: "response", response: ok ? { shown: true } : { shown: false, reason: "not_ready" } };
  } catch {
    return { kind: "response", response: { shown: false, reason: "failed" } };
  }
}

/** The model only proposes a command; plain code checks it against our transcript. Running it is the page's job. */
function handleCommand(args: unknown, said: string, d: ToolDeps): ToolOutcome {
  const cap = { walletCap: d.walletCap?.() ?? null };
  let v = validateCommand(args, said, cap);
  // A follow-up ("yes") may hold only part of the request: also try the last two, then three, turns joined.
  const recent = d.recentInputs?.() ?? [];
  for (let n = 2; !v.ok && v.reason === "amount_not_heard" && n <= Math.min(3, recent.length); n++) {
    const joined = recent.slice(-n).join(" ").trim();
    if (spokenSecret(joined).tripped) break;
    const w = validateCommand(args, joined, cap);
    if (w.ok) v = w;
  }
  if (!v.ok) return { kind: "response", response: { shown: false, reason: v.reason } };
  return { kind: "command", check: v, response: { shown: true, note: COMMAND_NOTE } };
}

// ---- the session loop -----------------------------------------------------------------------------

type Part = { type?: string; inlineData?: { mimeType?: string; data?: string } };
type Msg =
  | ({ type: "serverContent"; modelTurn?: { parts?: Part[] } } & ServerContentLike)
  | { type: "toolCall"; functionCalls: { id?: string; name: string; args?: unknown }[] }
  | { type: string };

/** The part of Firebase's LiveSession that we use, so tests can pass a mock. */
export interface LiveSessionLike {
  readonly isClosed: boolean;
  receive(): AsyncGenerator<Msg>;
  sendAudioRealtime(blob: { mimeType: string; data: string }): Promise<void>;
  sendTextRealtime?(text: string): Promise<void>;
  sendFunctionResponses(r: { id?: string; name: string; response: object }[]): Promise<void>;
  close(): Promise<void>;
}

export type FallbackReason = "mismatch_amount" | "mismatch_name" | "no_start";
export type SpeakExactResult = "spoken" | "mismatch" | "no_start" | "failed";
/** Live may take this long to start talking after we hand it a template. */
export const EXACT_START_MS = 3_000;
const fallbackOf = (v: Verdict): FallbackReason => (v.reason === "name" || v.reason === "other_name" ? "mismatch_name" : v.reason === "empty" ? "no_start" : "mismatch_amount");

export type LiveEnd = "ended" | "tripwire" | "error";
export interface LiveDeps {
  contacts: Contact[];
  limitMinor: () => string;
  present: ToolDeps["present"];
  walletCap?: ToolDeps["walletCap"];
  /** Runs a validated app command (the page speaks the answer from its own template). card: it opened an approval card. */
  onCommand?: (c: CommandOk) => Promise<{ ok: boolean; card?: boolean }>;
  deviceCheck?: ToolDeps["deviceCheck"];
  onCheck?: ToolDeps["onCheck"];
  /** Fallback only: the existing understand() path, used when the model promised details but never called the tool. */
  understand?: (said: string) => Promise<Understood>;
  /** Every tool call, answered: for the audit event (shown, reason) and the ?debug=1 panel (raw, memory only). */
  onTool?: (e: { shown: boolean; reason: string; call: { name: string; args?: unknown }; response: ToolResponse }) => void;
  /** A finished turn: who spoke and how many characters. Counts only. */
  onTurnDone?: (who: "person" | "assistant", chars: number) => void;
  /** A finished turn with its final text (the person's words as we transcribed them, or what the model said and was heard). For the saved conversation log. */
  onTurnText?: (who: "person" | "assistant", text: string) => void;
  onTurns: (turns: LiveTurn[]) => void;
  onTripwire: (secret: SecretKind) => void;
  /** Base64 16-bit PCM at 24 kHz from the model. Not called while output is muted. */
  onAudioOut: (b64: string) => void;
  /** The model said something other than our template while reading it: the page speaks the template itself. No content. */
  onMismatch?: (reason?: FallbackReason) => void;
  /** Our own voice takes over from Live, and the fixed word why: a wrong amount, a wrong name, or Live never started. */
  onFallback?: (reason: FallbackReason) => void;
  /** The person talked over the model: drop any audio still queued. */
  onInterrupted?: () => void;
  /** Called once. code is a fixed word for the audit event, never text. */
  onEnd: (how: LiveEnd, code?: string, detail?: { reason: string; closeCode?: number }) => void;
}

/** Error text for the step log: name and message, every digit removed, only letters, spaces and . : _ - kept, max 100. */
export function sanitizeReason(e: unknown): string {
  const raw = e instanceof Error ? `${e.name} ${e.message}` : String(e);
  return raw.replace(/[^A-Za-z .:_-]/g, "").replace(/\s+/g, " ").trim().slice(0, 100);
}

/** An integer WebSocket close code, if the error carries one. */
export function closeCodeOf(e: unknown): number | undefined {
  if (!e || typeof e !== "object") return undefined;
  const o = e as Record<string, unknown>;
  for (const v of [o.code, o.closeCode]) if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 65_535) return v;
  return undefined;
}

export function liveErrorCode(e: unknown): string {
  const m = (e instanceof Error ? `${e.name} ${e.message}` : String(e)).toLowerCase();
  if (/notallowed|permission|denied/.test(m)) return "mic_denied";
  if (/quota|429|exhaust|rate/.test(m)) return "quota";
  if (/unavailable|not found|404|503|unsupported|network/.test(m)) return "unavailable";
  return "other";
}

export function runLive(session: LiveSessionLike, d: LiveDeps, opts: { startMuted?: boolean; commandWaitMs?: number } = {}) {
  let turns: LiveTurn[] = [];
  let ended = false;
  let muted = Boolean(opts.startMuted);
  let counted = 0;
  let toolSeen = false; // a tool call came in during the current turn
  const gate = createMicGate<string>((b64) => void session.sendAudioRealtime({ mimeType: "audio/pcm;rate=16000", data: b64 }).catch(() => undefined));
  // The microphone is closed while ANY of these holds: the person paused (space bar), a payment card is open, or
  // we are having the model read one of our templates (so it cannot hear itself or a PIN).
  const holds = { user: false, card: false, exact: false };
  const syncGate = () => (holds.user || holds.card || holds.exact ? gate.pause() : gate.resume());
  type Exact = { template: string; rules: NameRules; buf: string; prevMuted: boolean; started: boolean; startTimer?: ReturnType<typeof setTimeout>; done: (r: SpeakExactResult) => void };
  let exact: Exact | null = null;
  let restoreMuted: boolean | null = null; // set after an aborted read: drop the rest of that turn, then go back to this
  let exactQueue: Promise<unknown> = Promise.resolve();
  const pendingCmds: CommandOk[] = []; // validated app commands, run once the model's own turn is over
  let cmdTimer: ReturnType<typeof setTimeout> | undefined;
  const turnWaiters: (() => void)[] = []; // sendText(..., {wait}) callers, released when a model turn completes

  const finish = async (how: LiveEnd, code?: string, detail?: { reason: string; closeCode?: number }) => {
    if (ended) return;
    ended = true;
    gate.pause();
    exact?.done("failed");
    clearTimeout(cmdTimer);
    pendingCmds.length = 0;
    turnWaiters.splice(0).forEach((r) => r());
    try {
      await session.close();
    } catch {
      /* already closed */
    }
    if (detail) d.onEnd(how, code, detail);
    else d.onEnd(how, code);
  };
  const trip = async (secret: SecretKind) => {
    if (ended) return;
    d.onTripwire(secret); // the page shows "PIN stopped" and speaks the warning
    await finish("tripwire", "tripwire");
  };

  /** At the end of a turn: if the model promised to show details but called no tool, run the person's words through understand() ourselves. */
  async function fallback() {
    const sawTool = toolSeen;
    toolSeen = false;
    if (sawTool || ended || muted || !d.understand) return;
    const reply = [...turns].reverse().find((t) => t.who === "app")?.text ?? "";
    const said = currentInput(turns);
    if (!said || !promisesDetails(reply) || spokenSecret(said).tripped) return;
    try {
      const r = await d.understand(said);
      if (r.kind !== "proposal") return;
      const ok = await d.present(r, said);
      if (ok) {
        holds.card = true;
        syncGate();
        muted = true;
      }
      d.onTool?.({ shown: ok, reason: ok ? "fallback" : "not_ready", call: { name: "fallback" }, response: { shown: ok } });
    } catch {
      /* the normal flow stays available */
    }
  }

  function checkExact(e: Exact, c: ServerContentLike) {
    if (c.interrupted) return endExact(e, "failed", true);
    if (c.outputTranscription?.text) {
      e.buf += c.outputTranscription.text;
      const v = stillOnTrack(e.template, e.buf, e.rules);
      if (!v.ok) return endExact(e, "mismatch", !c.turnComplete, fallbackOf(v));
    }
    if (c.turnComplete) {
      const v = matchesTemplate(e.template, e.buf, e.rules);
      if (v.ok) endExact(e, "spoken", false);
      else endExact(e, v.reason === "empty" ? "no_start" : "mismatch", false, fallbackOf(v));
    }
  }

  function endExact(e: Exact, r: SpeakExactResult, cut: boolean, why?: FallbackReason) {
    if (exact !== e) return;
    exact = null;
    clearTimeout(e.startTimer);
    holds.exact = false;
    syncGate();
    if (cut) {
      // stop whatever is queued and drop the rest of this turn
      d.onInterrupted?.();
      muted = true;
      restoreMuted = e.prevMuted;
    } else muted = e.prevMuted;
    if (r === "mismatch") d.onMismatch?.(why);
    if (why && (r === "mismatch" || r === "no_start")) d.onFallback?.(why);
    e.done(r);
  }

  function runExact(template: string, o: { timeoutMs: number; startMs: number; names?: string[] }): Promise<SpeakExactResult> {
    return new Promise((resolve) => {
      if (ended || !session.sendTextRealtime) return resolve("failed");
      let timer: ReturnType<typeof setTimeout> | undefined;
      const e: Exact = {
        template,
        rules: { names: o.names, contacts: d.contacts.map((c) => c.name) },
        buf: "",
        prevMuted: muted,
        started: false,
        done: (r) => {
          clearTimeout(timer);
          resolve(r);
        },
      };
      exact = e;
      holds.exact = true;
      syncGate();
      muted = false;
      timer = setTimeout(() => endExact(e, "failed", true), o.timeoutMs);
      e.startTimer = setTimeout(() => !e.started && endExact(e, "no_start", true, "no_start"), o.startMs); // Live has not begun to speak: our own voice takes over
      try {
        session.sendTextRealtime(exactInstruction(template)).catch(() => endExact(e, "failed", false));
      } catch {
        endExact(e, "failed", false); // a socket that throws at once must not leave the microphone closed
      }
    });
  }

  /** The model keeps talking after a tool answer; we drop its words (the app speaks our own template), then run the command. */
  function queueCommand(c: CommandOk) {
    if (restoreMuted === null) restoreMuted = muted;
    muted = true;
    pendingCmds.push(c);
    clearTimeout(cmdTimer);
    cmdTimer = setTimeout(() => void flushCommands(), opts.commandWaitMs ?? 4_000);
  }
  async function flushCommands() {
    clearTimeout(cmdTimer);
    for (const c of pendingCmds.splice(0)) {
      if (ended) return;
      try {
        const r = await d.onCommand?.(c);
        if (r?.ok && r.card) {
          holds.card = true; // an approval card is open: no audio goes to Live and its voice stays silent
          syncGate();
          muted = true;
        }
      } catch {
        /* a failed command changes nothing */
      }
    }
  }

  async function onMessage(m: Msg) {
    if (m.type === "serverContent") {
      const c = m as Extract<Msg, { type: "serverContent" }>;
      if (c.inputTranscription?.text) {
        const next = applyServerContent(turns, c);
        const t = spokenSecret(currentInput(next));
        if (t.tripped) return trip(t.kind ?? "pin"); // the words are never shown or kept
      }
      const reading = exact; // one of our templates is being read by the model right now
      if (reading && !reading.started && (c.outputTranscription?.text || (c.modelTurn?.parts ?? []).some((p) => p.inlineData?.data))) {
        reading.started = true; // it has begun to speak
        clearTimeout(reading.startTimer);
      }
      if (reading) checkExact(reading, c);
      const heard = muted || reading || restoreMuted !== null ? { ...c, outputTranscription: undefined } : c; // not heard (or our own template), so not shown either
      if (c.interrupted) d.onInterrupted?.();
      turns = applyServerContent(turns, heard);
      d.onTurns(turns);
      while (counted < turns.length && turns[counted].final) {
        const who = turns[counted].who === "you" ? "person" : "assistant";
        d.onTurnDone?.(who, turns[counted].text.length);
        d.onTurnText?.(who, turns[counted].text);
        counted++;
      }
      if (c.turnComplete) turnWaiters.splice(0).forEach((r) => r());
      const silentHere = muted; // audio in the message that ends a dropped turn is still part of that turn
      if (c.turnComplete && restoreMuted !== null) {
        muted = holds.card ? true : restoreMuted;
        restoreMuted = null;
      }
      if (c.turnComplete && !reading && pendingCmds.length) await flushCommands();
      if (c.turnComplete && !reading) await fallback();
      if (!muted && !silentHere) for (const p of c.modelTurn?.parts ?? []) if (p.inlineData?.data && (p.inlineData.mimeType ?? "").startsWith("audio/")) d.onAudioOut(p.inlineData.data);
    } else if (m.type === "toolCall") {
      toolSeen = true;
      for (const call of (m as Extract<Msg, { type: "toolCall" }>).functionCalls) {
        let out: ToolOutcome;
        try {
          out = await handleToolCall(call, {
            latestInput: () => currentInput(turns),
            recentInputs: () => turns.filter((t) => t.who === "you").slice(-3).map((t) => t.text.trim()),
            contacts: d.contacts,
            limitMinor: d.limitMinor,
            walletCap: d.walletCap,
            deviceCheck: d.deviceCheck,
            onCheck: d.onCheck,
            present: async (r, said, meta) => {
              const ok = await d.present(r, said, meta);
              if (ok) {
                holds.card = true; // no audio goes to Live while the card is open
                syncGate();
                muted = true; // and its voice stays silent: our own read-back is the only thing spoken
              }
              return ok;
            },
            onTripwire: (s) => void trip(s),
          });
        } catch {
          out = { kind: "response", response: { shown: false, reason: "failed" } };
        }
        if (out.kind === "tripwire" || ended) return; // nothing further is sent
        if (out.kind === "command") queueCommand(out.check);
        d.onTool?.({ shown: out.response.shown, reason: out.response.shown ? "ok" : (out.response.reason ?? "failed"), call, response: out.response });
        await session.sendFunctionResponses([{ ...(call.id ? { id: call.id } : {}), name: call.name, response: out.response }]);
      }
    }
  }

  const done = (async () => {
    try {
      while (!ended && !session.isClosed) {
        for await (const m of session.receive()) {
          if (ended) break;
          await onMessage(m);
        }
      }
      await finish("ended");
    } catch (e) {
      await finish("error", liveErrorCode(e), { reason: sanitizeReason(e), closeCode: closeCodeOf(e) });
    }
  })();

  return {
    done,
    sendMic: (b64: string) => {
      if (!ended) gate.push(b64);
    },
    pauseMic: () => {
      holds.card = true;
      syncGate();
    },
    resume: () => {
      muted = false;
      holds.card = false;
      if (!ended) syncGate();
    },
    /** The person's own pause (space bar): the microphone stays closed until they resume. */
    setUserPaused: (v: boolean) => {
      holds.user = v;
      if (!ended) syncGate();
    },
    isUserPaused: () => holds.user,
    /** A plain client text turn (e.g. "[app opened]"). Never contains the person's money details. */
    sendText: async (text: string, o: { wait?: boolean; timeoutMs?: number } = {}) => {
      if (ended) return;
      const waited = o.wait ? new Promise<void>((r) => { turnWaiters.push(r); setTimeout(r, o.timeoutMs ?? 20_000); }) : undefined;
      await session.sendTextRealtime?.(text);
      await waited;
    },
    /**
     * Has the model read one of OUR templates aloud, word for word, and checks what it actually said. Result:
     * "spoken", "mismatch" (a wrong amount or name was said: audio is cut, the page speaks the template itself),
     * "no_start" (Live did not begin to speak in time) or "failed". Calls queue, so lines never talk over each other.
     */
    speakExact: (template: string, o: { timeoutMs?: number; startMs?: number; names?: string[] } = {}): Promise<SpeakExactResult> => {
      const run = exactQueue.then(() => runExact(template, { timeoutMs: o.timeoutMs ?? 20_000, startMs: o.startMs ?? EXACT_START_MS, names: o.names }));
      exactQueue = run.catch(() => undefined);
      return run;
    },
    /** Ctrl: stop talking now. Cuts what is queued and drops the rest of this turn; the next turn is heard again. The mic stays as it was. */
    hush: () => {
      if (ended) return;
      if (exact) return endExact(exact, "spoken", true); // the person silenced our own read-back: do not repeat it in another voice
      if (restoreMuted === null) restoreMuted = muted;
      muted = true;
      d.onInterrupted?.();
    },
    isMicPaused: gate.isPaused,
    /** Why the microphone is closed right now, as a fixed word (for the mic_health step log). */
    micHold: (): "user" | "card" | "exact" | "none" => (holds.user ? "user" : holds.card ? "card" : holds.exact ? "exact" : "none"),
    /** Chunks sent and dropped since the last call. */
    micStats: gate.stats,
    /**
     * Safety net: a card hold nobody cleared (the page closed its card without calling resume) or an exact-read hold with no read
     * running would keep the microphone closed for good. cardOpen = the page says a card is really open. The person's own
     * pause is never touched. True when something was released.
     */
    releaseStale: (cardOpen: boolean): boolean => {
      if (ended) return false;
      let changed = false;
      if (!cardOpen && holds.card) {
        holds.card = false;
        if (restoreMuted === null && !exact) muted = false;
        changed = true;
      }
      if (!exact && holds.exact) {
        holds.exact = false;
        changed = true;
      }
      if (changed) syncGate();
      return changed;
    },
    setOutputMuted: (v: boolean) => void (muted = v),
    stop: () => finish("ended", "stopped"),
  };
}
export type LiveController = ReturnType<typeof runLive>;
