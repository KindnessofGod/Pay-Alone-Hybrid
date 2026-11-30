"use client";
// Approval of ONE change to the app's weekly limit. The server turns the naira into the wallet's currency, reads it back
// and decides; this card only collects the Windows Hello / fingerprint or the PIN and sends it once. A spoken or
// tapped "yes" changes nothing. Escape (or Cancel) stops it. Same proof, same server checks as a payment.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, reportEvent } from "@/lib/firebase/client";
import { stopListening } from "@/lib/hybrid/listen";
import { FINGERPRINT_FAILED, fingerprintAvailable, fingerprintRequest } from "@/lib/ui/fingerprint";
import { passkeyFailure } from "@/lib/ui/voiceflow";
import { approvalMessage } from "@/lib/ui/messages";
import { endCloseMs, GUIDE, WAITS, whenSlow, withKeys } from "@/lib/ui/guide";
import { pinAnnouncement, pinPress } from "@/lib/ui/pinpad";
import { limitDoneLine, limitShown } from "@/lib/hybrid/limitview";
import type { Amount } from "@/lib/money";
import { FingerprintWait, PayCard } from "./ui";

type Phase = "starting" | "approve" | "pin" | "sending" | "done" | "stopped";

interface Props {
  nairaKobo: string;
  speak(text: string): Promise<void>;
  /** "saved" once the server has stored the new limit; "stopped" after a cancel or a refusal. */
  onClose(outcome: "saved" | "stopped"): void;
}

export default function LimitApprove({ nairaKobo, speak, onClose }: Props) {
  const [phase, setPhaseState] = useState<Phase>("starting");
  const phaseRef = useRef<Phase>("starting");
  const setPhase = useCallback((p: Phase) => {
    phaseRef.current = p;
    setPhaseState(p);
  }, []);
  const [message, setMessage] = useState("");
  const [pin, setPin] = useState("");
  const [shown, setShown] = useState<{ limit: Amount; nairaKobo: string } | null>(null); // from the server, never from the model
  const [waitingFp, setWaitingFp] = useState(false);
  const req = useRef<{ requestId: string; challenge: string } | null>(null);
  const cancelled = useRef(false);
  const started = useRef(false);
  const pinBox = useRef<HTMLInputElement>(null);
  // "Done" is never waited for: an end state closes itself after it was spoken, and Enter or Escape closes it at once.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  const closeSoon = (outcome: "saved" | "stopped", kind: "info" | "error") => {
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => onCloseRef.current(outcome), endCloseMs(kind));
  };

  async function call<T = Record<string, unknown>>(path: string, body: unknown): Promise<T & { ok: boolean; reason?: string }> {
    try {
      return await api<T>(path, body);
    } catch {
      return { ok: false, reason: "unreachable" } as T & { ok: boolean; reason?: string };
    }
  }
  const tell = async (t: string) => {
    setMessage(t);
    await speak(t).catch(() => undefined);
  };

  async function askPin() {
    stopListening();
    setWaitingFp(false);
    setPhase("pin");
    pinBox.current?.focus();
    await tell(GUIDE.limitPin);
    pinBox.current?.focus();
  }

  async function begin() {
    const slow = whenSlow(() => void speak(WAITS.wallet).catch(() => undefined));
    const r = await call<{ requestId: string; challenge: string; readBack: string; hasPasskey?: boolean; limit: Amount; nairaKobo: string }>("/api/limit/start", { nairaKobo });
    slow();
    if (!r.ok) {
      setPhase("stopped");
      reportEvent({ event: "approve_action", action: "pin", outcome: "fail", ms: 0 });
      await tell(withKeys(approvalMessage({ ok: false, reason: r.reason ?? "unknown" }), GUIDE.goBack));
      return void closeSoon("stopped", "error");
    }
    req.current = { requestId: r.requestId, challenge: r.challenge };
    setShown({ limit: r.limit, nairaKobo: r.nairaKobo });
    setPhase("approve");
    const fp = Boolean(r.hasPasskey) && fingerprintAvailable();
    if (fp) {
      setWaitingFp(true);
      // The read-back, then what to do; the device's prompt is already open.
      await Promise.all([tell(r.readBack).then(() => (cancelled.current || phaseRef.current !== "approve" ? undefined : tell(GUIDE.limitFingerprint))), approveWithFingerprint()]);
    } else {
      setMessage(r.readBack);
      await speak(r.readBack).catch(() => undefined);
      if (!cancelled.current) await askPin();
    }
  }

  async function finish(proof: unknown) {
    if (!req.current) return;
    const cur = req.current;
    setPhase("sending");
    const slow = whenSlow(() => void speak(WAITS.server).catch(() => undefined));
    const r = await call<{ limit: Amount; nairaKobo: string; challenge?: string; triesLeft?: number }>("/api/limit/finish", { requestId: cur.requestId, proof: { ...(proof as object), challenge: cur.challenge } });
    slow();
    if (r.ok) {
      req.current = null;
      setPhase("done");
      await tell(limitDoneLine(r.nairaKobo));
      return void closeSoon("saved", "info");
    }
    if (r.challenge) {
      req.current = { ...cur, challenge: r.challenge };
      setPhase("pin"); // a wrong PIN or a failed fingerprint: the PIN pad, with a fresh challenge
    } else {
      req.current = null;
      setPhase("stopped");
    }
    const retry = Boolean(r.challenge);
    await tell(withKeys(approvalMessage({ ok: false, reason: r.reason ?? "unknown", triesLeft: r.triesLeft }), retry ? "Type your PIN, then press Enter." : GUIDE.goBack));
    if (!retry) closeSoon("stopped", "error");
  }

  async function approveWithFingerprint() {
    if (!req.current || cancelled.current) return;
    const cur = req.current;
    const tF = performance.now();
    let response: unknown;
    try {
      const { startAuthentication } = await import("@simplewebauthn/browser");
      response = await startAuthentication({ optionsJSON: fingerprintRequest(cur.challenge) });
    } catch (e) {
      if (cancelled.current) return;
      if (passkeyFailure(e instanceof Error ? e.name : "", performance.now() - tF) === "aborted") return;
      setMessage(FINGERPRINT_FAILED);
      return void (await askPin());
    }
    setWaitingFp(false);
    await finish({ method: "passkey", response });
  }

  async function cancel() {
    cancelled.current = true;
    stopListening();
    setWaitingFp(false);
    void import("@simplewebauthn/browser").then((m) => m.WebAuthnAbortService.cancelCeremony()).catch(() => undefined);
    if (req.current) await call("/api/limit/cancel", { requestId: req.current.requestId }).catch(() => undefined);
    req.current = null;
    setPin("");
    setPhase("stopped");
    await tell("Cancelled. Your limit was not changed.");
    closeSoon("stopped", "info");
  }

  async function submitPin() {
    const p = pin;
    setPin(""); // the PIN leaves this screen's memory as soon as it is sent
    if (!/^\d{4,6}$/.test(p)) return void tell(GUIDE.pinShape);
    await finish({ method: "pin", pin: p });
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void begin();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Escape cancels from anywhere on the card.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ph = phaseRef.current;
      if (ph === "done" || ph === "stopped") {
        if (e.key === "Escape" || e.key === "Enter") (clearTimeout(closeTimer.current), onCloseRef.current(ph === "done" ? "saved" : "stopped"));
      } else if (e.key === "Escape") void cancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const typing = phase === "pin";
  return (
    <PayCard label="Please check this limit">
      {shown && (
        <>
          <p className="amt">{limitShown(shown.nairaKobo, shown.limit)}</p>
          <div className="meta">
            <span>Weekly limit inside Pay Alone</span>
            <span>Never higher than your wallet&apos;s limit</span>
          </div>
        </>
      )}
      <p className="msg" aria-live="polite">{message}</p>
      {waitingFp && phase !== "pin" && (
        <FingerprintWait
          title="Use Windows Hello or your fingerprint now"
          hint="Press Esc to cancel. Nothing changes until you approve."
          onPin={() => {
            void import("@simplewebauthn/browser").then((m) => m.WebAuthnAbortService.cancelCeremony()).catch(() => undefined);
            void askPin();
          }}
          onCancel={() => void cancel()}
        />
      )}
      <div className="stack">
        {typing && (
          <form
            role="application"
            aria-label="PIN entry. Type your PIN, then press Enter."
            onSubmit={(e) => {
              e.preventDefault();
              void submitPin();
            }}
          >
            <label className="pinlabel" htmlFor="limit-pin">Type your PIN to approve</label>
            <input
              id="limit-pin"
              className="pin"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              value={pin}
              autoFocus
              ref={pinBox}
              onFocus={() => stopListening()}
              onChange={(e) => (stopListening(), setPin(e.target.value.replace(/\D/g, "").slice(0, 6)))}
            />
            <p className="note" aria-live="polite">{pinAnnouncement(pin)}</p>
            <button type="submit" className="btn primary">Approve with PIN (Enter)</button>
            <div className="pad">
              {["1", "2", "3", "4", "5", "6", "7", "8", "9", "back", "0", "clear"].map((k) => (
                <button type="button" key={k} onClick={() => setPin((p) => pinPress(p, k))} aria-label={k === "back" ? "Delete one digit" : k === "clear" ? "Clear" : k}>
                  {k === "back" ? "⌫" : k === "clear" ? "C" : k}
                </button>
              ))}
            </div>
          </form>
        )}
        {(typing || phase === "approve") && (
          <button type="button" className="btn quiet" onClick={() => void cancel()}>Cancel (Esc)</button>
        )}
        {phase === "sending" && <p className="note">Checking on the server...</p>}
        {(phase === "done" || phase === "stopped") && (
          <button type="button" className="btn ghost" autoFocus onClick={() => onClose(phase === "done" ? "saved" : "stopped")}>Done (Enter)</button>
        )}
      </div>
    </PayCard>
  );
}
