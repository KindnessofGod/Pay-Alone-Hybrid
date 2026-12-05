"use client";
// The bank card: open an account, check arrivals, send to a bank account, buy airtime, data, TV or electricity.
// All the steps live in lib/ui/bankflow.ts; this file only shows them, speaks them and makes the server calls.
// Every step speaks where you are and which key to press. The identity number, the one-time code and the PIN are
// typed on the keys only (the microphone is closed), held in refs, and cleared right after the server call.
import { useEffect, useRef, useState } from "react";
import { api, reportEvent } from "@/lib/firebase/client";
import { stopListening } from "@/lib/hybrid/listen";
import type { LangCode } from "@/lib/hybrid/languages";
import { BANK_STAGES, billBody, describeStep, entryKind, initialState, keepsIdNumber, openBody, reduce, sendBody, spokenOf, type BankState, type Effect, type Ev, type Res, type ResultOf } from "@/lib/ui/bankflow";
import { fingerprintAvailable, fingerprintRequest } from "@/lib/ui/fingerprint";
import { click, keyFeedback } from "@/lib/ui/keyclick";
import { WAITS, whenSlow } from "@/lib/ui/guide";
import { passkeyFailure } from "@/lib/ui/voiceflow";

export interface BankStatus {
  mode: "sandbox" | "live";
  hasAccount: boolean;
  consentVersion: string;
  consentText: string | null;
}

interface Props {
  status: BankStatus;
  speak(text: string): Promise<void>;
  lang: LangCode; // English only for now: the new lines are our own English wording
  onClose(): void;
  /** The account was just opened: the page starts listening for arrivals. */
  onOpened?(): void;
}

const MAX: Partial<Record<BankState["step"], number>> = { idNumber: 11, phone: 11, code: 8, acct: 10, billTarget: 20, approve: 6 };
const stageWord = (s: string) => ((BANK_STAGES as readonly string[]).includes(s) ? s : "home");

export default function BankMoney({ status, speak, onClose, onOpened }: Props) {
  const [state, setStateRaw] = useState<BankState>(() => initialState(status));
  const sref = useRef(state);
  const [entry, setEntryRaw] = useState(""); // what is typed on a step that is not secret (phone, account, amount, name)
  const entryRef = useRef("");
  const secret = useRef(""); // identity number, code or PIN: this ref only
  const idNumber = useRef("");
  const [dots, setDots] = useState(0); // how many dots to draw for a secret entry (drawn, never spoken)
  const requestId = useRef("");
  const busy = useRef(false);
  const started = useRef(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const openedRef = useRef(onOpened);
  openedRef.current = onOpened;
  const speakRef = useRef(speak);
  speakRef.current = speak;
  const inputBox = useRef<HTMLInputElement>(null);

  const say = (t: string) => (t ? speakRef.current(t).catch(() => undefined) : Promise.resolve());
  const setEntry = (v: string) => {
    entryRef.current = v;
    setEntryRaw(v);
  };
  const wipeSecrets = () => {
    secret.current = "";
    setDots(0);
  };

  async function call(path: string, body: unknown): Promise<Res> {
    const slow = whenSlow(() => void say(WAITS.bank), 2000);
    try {
      return (await api(path, body)) as Res;
    } catch {
      reportEvent({ event: "client_error", where: "bank", code: "unreachable" });
      return { ok: false, reason: "unreachable" };
    } finally {
      slow();
    }
  }

  function dispatch(ev: Ev) {
    const before = sref.current;
    const out = reduce(before, ev);
    sref.current = out.state;
    setStateRaw(out.state);
    if (out.state.step !== before.step) {
      // Each step starts with an empty box, and the identity number is dropped as soon as it is not needed.
      setEntry("");
      if (before.step === "idNumber" || before.step === "code" || before.step === "approve") wipeSecrets();
      if (!keepsIdNumber(out.state.step)) idNumber.current = "";
      if (entryKind(out.state.step) !== "none") stopListening();
      const outcome = ev.type === "escape" ? "cancel" : ev.type === "result" && !ev.res.ok ? "fail" : "ok";
      reportEvent({ event: "bank_ui_step", stage: stageWord(out.state.step), outcome });
      if (ev.type === "result" && ev.of === "openFinish" && ev.res.ok) openedRef.current?.();
    }
    if (out.say) void say(out.say);
    if (out.effect) void run(out.effect, out.state);
  }

  function finish(of: ResultOf, res: Res) {
    busy.current = false;
    dispatch({ type: "result", of, res });
  }

  async function run(e: Effect, s: BankState) {
    switch (e.kind) {
      case "close":
        wipeSecrets();
        idNumber.current = "";
        return closeRef.current();
      case "openStart":
        busy.current = true;
        return finish("openStart", await call("/api/bank/account/start", openBody(s, idNumber.current)));
      case "openFinish": {
        busy.current = true;
        const otp = secret.current;
        wipeSecrets();
        const r = await call("/api/bank/account/finish", { otp, idNumber: idNumber.current });
        return finish("openFinish", r);
      }
      case "arrivals":
        return finish("arrivals", await call("/api/bank/arrivals", {}));
      case "banks":
        return finish("banks", await call("/api/bank/banks", {}));
      case "providers":
        return finish("providers", await call("/api/bills/providers", { kind: e.billKind }));
      case "sendStart": {
        const r = await call("/api/bank/start", sendBody(s));
        if (r.ok) requestId.current = String(r.requestId ?? "");
        return finish("sendStart", r);
      }
      case "billStart": {
        const r = await call("/api/bills/start", billBody(s));
        if (r.ok) requestId.current = String(r.requestId ?? "");
        return finish("billStart", r);
      }
      case "check":
        return finish("check", await call(s.flow === "bills" ? "/api/bills/status" : "/api/bank/status", { requestId: requestId.current }));
      case "pay":
        return pay(e.method, s);
    }
  }

  async function pay(method: "pin" | "passkey", s: BankState) {
    const q = s.quote;
    if (!q) return finish("pay", { ok: false, reason: "not_found" });
    const path = s.flow === "bills" ? "/api/bills/finish" : "/api/bank/finish";
    const extra = s.flow === "bills" ? {} : { newPayeeConfirmed: s.newPayeeOk };
    busy.current = true;
    if (method === "pin") {
      const pin = secret.current;
      wipeSecrets(); // the PIN leaves this screen the moment it is taken
      const r = await call(path, { requestId: q.requestId, proof: { method: "pin", challenge: q.challenge, pin }, ...extra });
      return finish("pay", r);
    }
    if (!fingerprintAvailable()) {
      busy.current = false;
      return dispatch({ type: "fingerprintFailed" });
    }
    let response: unknown;
    const tF = performance.now();
    try {
      const { startAuthentication } = await import("@simplewebauthn/browser");
      response = await startAuthentication({ optionsJSON: fingerprintRequest(q.challenge) });
    } catch (e) {
      busy.current = false;
      const kind = passkeyFailure(e instanceof Error ? e.name : "", performance.now() - tF);
      if (kind === "aborted") return;
      return dispatch({ type: "fingerprintFailed" });
    }
    const r = await call(path, { requestId: q.requestId, proof: { method: "passkey", challenge: q.challenge, response }, ...extra });
    return finish("pay", r);
  }

  // Open: close the microphone for the whole card, say where we are and which key to press.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    stopListening();
    reportEvent({ event: "bank_ui_step", stage: "home", outcome: "ok" });
    void say(`${describeStep(sref.current).badge}. ${spokenOf(sref.current)}`);
    return () => {
      secret.current = "";
      idNumber.current = "";
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keys: digits on a menu choose; digits on a keypad step are typed; Enter or Space is the main action; Escape goes back.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const s = sref.current;
      const kind = entryKind(s.step);
      const inInput = e.target === inputBox.current;
      const handled = () => (e.preventDefault(), e.stopImmediatePropagation());
      if (e.key === "Escape") {
        handled();
        return dispatch({ type: "escape" });
      }
      if (inInput && kind === "text") {
        if (e.key === "Enter") {
          handled();
          return dispatch({ type: "enter", len: entryRef.current.length, text: entryRef.current });
        }
        return; // the box types by itself
      }
      if (e.key === "Enter" || e.key === " ") {
        handled();
        if (e.repeat || busy.current) return;
        const isSecret = s.step === "idNumber" || s.step === "code" || s.step === "approve";
        const len = isSecret ? secret.current.length : entryRef.current.length;
        return dispatch({ type: "enter", len, text: isSecret ? undefined : entryRef.current });
      }
      if (kind === "none") {
        if (/^\d$/.test(e.key)) {
          handled();
          if (!e.repeat) dispatch({ type: "key", key: e.key });
        }
        return;
      }
      if (kind === "text") return; // typing letters with the box not focused: ignore here, the box is focused on these steps
      const isSecret = s.step === "idNumber" || s.step === "code" || s.step === "approve";
      const cur = isSecret ? secret.current : entryRef.current;
      let next = cur;
      if (e.key === "Backspace") next = cur.slice(0, -1);
      else if (/^\d$/.test(e.key) && cur.length < (MAX[s.step] ?? 20) && kind === "digits") next = cur + e.key;
      else if (kind === "amount" && (/^\d$/.test(e.key) || e.key === "." || e.key === ",") && cur.length < 12) next = cur + e.key;
      else if (e.key.length === 1) return void handled(); // a stray character never lands anywhere else
      else return;
      handled();
      click(keyFeedback(cur.length, next.length));
      if (isSecret) {
        secret.current = next;
        setDots(next.length);
      } else setEntry(next);
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.key === " ") e.preventDefault(); // Space never also presses the focused button
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onUp, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onUp, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A step on which nothing is pressed for a while says again where we are and which key to press (twice at most).
  const reprompts = useRef(0);
  useEffect(() => {
    reprompts.current = 0;
  }, [state.step]);
  useEffect(() => {
    if (state.step === "waiting" || state.step === "loading" || state.step === "sending") return;
    const t = setTimeout(() => {
      if (reprompts.current++ < 2) void say(`I'm still here. ${spokenOf(sref.current)}`);
    }, 15000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.step, entry, dots]);

  useEffect(() => {
    if (entryKind(state.step) === "text") inputBox.current?.focus();
  }, [state.step]);

  const d = describeStep(state);
  const typedShown = d.secret ? "•".repeat(dots) : entry;
  const waiting = state.step === "waiting" || state.step === "loading" || state.step === "sending";
  const NUMPAD = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "back", entryKind(state.step) === "amount" ? "." : "", "0"];
  const press = (k: string) => {
    const kind = entryKind(state.step);
    if (kind === "none") return dispatch({ type: "key", key: k });
    window.dispatchEvent(new KeyboardEvent("keydown", { key: k === "back" ? "Backspace" : k, bubbles: true, cancelable: true }));
  };

  return (
    <section className="pay bank" aria-label="Bank account">
      <p className={`label bankbadge ${state.mode}`}>{d.badge}</p>
      <p className="msg bankprompt" aria-live="polite">{d.title}</p>
      <p className="note bankhelp">{d.prompt}</p>
      {state.step === "approve" && state.quote && <p className="note">Check it, then approve.</p>}
      {d.entry === "text" && (
        <input
          ref={inputBox}
          className="bankinput"
          type={state.step === "email" ? "email" : "text"}
          autoComplete="off"
          aria-label={d.title}
          value={entry}
          onChange={(e) => setEntry(e.target.value.slice(0, 120))}
        />
      )}
      {d.entry !== "none" && d.entry !== "text" && (
        <>
          <p className="pin bankentry" aria-label={d.title}>{typedShown || " "}</p>
          <div className="pad" aria-label="Number keys">
            {NUMPAD.map((k, i) =>
              k ? (
                <button type="button" key={k + i} onClick={() => press(k)} aria-label={k === "back" ? "Delete one" : k === "." ? "Point" : k}>
                  {k === "back" ? "⌫" : k}
                </button>
              ) : (
                <span key={i} />
              ),
            )}
          </div>
        </>
      )}
      <div className="stack">
        {d.options.map((o) => (
          <button type="button" key={o.key} className={`btn ${o.key === "0" ? "quiet" : "ghost"}`} onClick={() => press(o.key)} disabled={waiting}>
            {o.key} {o.label}
          </button>
        ))}
        {d.main && (
          <button type="button" className="btn primary" disabled={waiting} onClick={() => dispatch({ type: "enter", len: d.secret ? secret.current.length : entryRef.current.length, text: d.secret ? undefined : entryRef.current })}>
            {d.main} (Enter)
          </button>
        )}
        {d.back && (
          <button type="button" className="btn quiet" onClick={() => dispatch({ type: "escape" })}>
            Back (Escape)
          </button>
        )}
        {waiting && <p className="note" aria-live="polite">Working on it...</p>}
      </div>
    </section>
  );
}
