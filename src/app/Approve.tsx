"use client";
// Approval of one payment. The server quotes, reads back and decides; this screen only collects the
// PIN and sends it once. Voice can only say NO here: a spoken "yes" just asks for the PIN.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, reportEvent } from "@/lib/firebase/client";
import { yesNo } from "@/lib/hybrid/confirm";
import { stopListening } from "@/lib/hybrid/listen";
import { amountSpoken, stringsFor, type LangCode } from "@/lib/hybrid/languages";
import { paidCardCloseMs, passkeyFailure, readBackFor, startKey } from "@/lib/ui/voiceflow";
import { spokenSecret } from "@/lib/hybrid/tripwire";
import { FINGERPRINT_FAILED, FINGERPRINT_OFFER, fingerprintAvailable, fingerprintRequest } from "@/lib/ui/fingerprint";
import { formatAmount, nairaOf, type Amount } from "@/lib/money";
import { bigAmount, isAmountView } from "@/lib/ui/amountview";
import { approvalMessage } from "@/lib/ui/messages";
import { endCloseMs, GUIDE, WAITS, whenSlow, withKeys } from "@/lib/ui/guide";
import { pinAnnouncement, pinKey, pinPress, PIN_REPROMPT_MS } from "@/lib/ui/pinpad";
import { saveResume } from "@/lib/ui/resume";
import type { Strip } from "@/lib/hybrid/strip";
import { HybridStrip } from "./dash";
import { FingerprintIcon, FingerprintWait, PayCard, ReceiptCard } from "./ui";

type Phase = "connect" | "starting" | "set_pin" | "confirm_pin" | "pin" | "offer_pin" | "sending" | "done" | "stopped";

interface Props {
  payeeId: string;
  amountMinor: string;
  /** Paying a shop's request: the server takes the payee and the amount from this request, not from the browser. */
  shopRequestId?: string;
  reference?: string;
  speak(text: string, o?: { names?: string[] }): Promise<void>;
  listen: (() => Promise<string>) | null; // null when the mic is off for privacy
  /** "paid" after a receipt; "stopped" after a cancel, a stop or Not now. */
  onClose(outcome: "paid" | "stopped"): void;
  /** Called the moment the server has saved a receipt, before the person closes the card. */
  onPaid?(): void;
  /** Language of the AI voice: our money sentences are spoken in it (English is the team's own wording, the rest machine-translated). */
  lang?: LangCode;
  /** Which part worked where, and the Nano chip when Gemini Nano on this device agreed with Live. Nothing here approves anything. */
  strip?: Strip;
}

interface Receipt {
  id: string;
  payeeName: string;
  debit: { value: string; assetCode: string; assetScale: number };
  simulated: boolean;
  createdAt: string;
  ref?: string;
}

function alreadyDeclined(): boolean {
  try {
    return window.localStorage.getItem("pay_alone_fp_offer_declined") === "1";
  } catch {
    return false;
  }
}

export default function Approve({ payeeId, amountMinor, shopRequestId, reference, speak, listen, onClose, onPaid, lang = "en", strip }: Props) {
  // Nobody should have to find a "Done" button: the receipt card closes by itself after it was spoken.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  const autoClose = (askingQuestion: boolean) => {
    const ms = paidCardCloseMs(askingQuestion);
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => onCloseRef.current("paid"), ms);
  };
  // A refusal, a failure or a cancel only has "Done": it closes by itself after it was spoken (Enter closes at once).
  const closeStopped = (kind: "info" | "error") => {
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => onCloseRef.current("stopped"), endCloseMs(kind));
  };
  const S = stringsFor(lang);
  const [phase, setPhaseState] = useState<Phase>("starting");
  const phaseRef = useRef<Phase>("starting"); // the async steps below read the newest phase, not the one from when they started
  const setPhase = useCallback((p: Phase) => {
    phaseRef.current = p;
    setPhaseState(p);
  }, []);
  const [waitingFp, setWaitingFp] = useState(false); // the device's fingerprint / Windows Hello prompt is open
  const [needKey, setNeedKey] = useState(false); // the browser wants a key press before it shows that prompt
  const cancelled = useRef(false);
  const pinBox = useRef<HTMLInputElement>(null);
  const [pin, setPin] = useState("");
  const [firstPin, setFirstPin] = useState("");
  const [message, setMessage] = useState("");
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [hasPasskey, setHasPasskey] = useState(false);
  const [quote, setQuote] = useState<{ debit: Amount; payeeName: string; readBack: string } | null>(null); // straight from the server quote
  const [showPin, setShowPin] = useState(false); // with a fingerprint on file the PIN pad opens on request
  const [approvedBy, setApprovedBy] = useState<"PIN" | "fingerprint">("PIN");
  const [spokenReceipt, setSpokenReceipt] = useState("");
  const [offer, setOffer] = useState(false); // after a PIN receipt: offer the fingerprint once
  const req = useRef<{ requestId: string; challenge: string } | null>(null);
  const started = useRef(false);
  const t0 = useRef(0); // when this card opened, for the payment_result time
  // Step log: codes, outcomes and times only. Never the PIN, the amount or the names.
  const lap = () => Math.max(0, Math.round(performance.now() - t0.current));
  const paymentEnd = (outcome: "paid" | "failed" | "stopped", simulated?: boolean) =>
    reportEvent({ event: "payment_result", outcome, ms: lap(), ...(simulated === undefined ? {} : { simulated }) });

  // Any network or sign-in failure becomes a spoken, honest message instead of a blank box.
  async function call<T = Record<string, unknown>>(path: string, body: unknown): Promise<T & { ok: boolean; reason?: string }> {
    try {
      return await api<T>(path, body);
    } catch {
      reportEvent({ event: "client_error", where: "approve", code: "unreachable" });
      return { ok: false, reason: "unreachable" } as T & { ok: boolean; reason?: string };
    }
  }

  /** The spoken receipt: the server's English line, or our template built from the saved receipt in another language. */
  const spokenReceiptFor = (rc: Receipt, serverSpoken: string): string =>
    lang === "en" || rc.debit.assetCode !== "NGN" || rc.debit.assetScale !== 2 ? serverSpoken : S.receipt({ amount: amountSpoken(rc.debit.value, lang), name: rc.payeeName });

  // names: a name the read-out must contain (a shop's name is not in the saved contacts; exact.ts checks it was said)
  const tell = async (t: string, names?: string[]) => {
    setMessage(t);
    await speak(t, names ? { names } : undefined);
  };

  async function begin() {
    const slow = whenSlow(() => void speak(WAITS.wallet).catch(() => undefined));
    const r = await call<{ requestId: string; challenge: string; readBack: string; hasPasskey?: boolean; debit?: unknown; payeeName?: unknown; resetsOn?: string }>("/api/pay/start", shopRequestId ? { shopRequestId } : { payeeId, amountMinor });
    slow();
    if (r.ok) {
      req.current = { requestId: r.requestId, challenge: r.challenge };
      if (isAmountView(r.debit) && typeof r.payeeName === "string") setQuote({ debit: r.debit, payeeName: r.payeeName, readBack: r.readBack });
      setPhase("pin");
      const fp = Boolean(r.hasPasskey) && fingerprintAvailable();
      setHasPasskey(Boolean(r.hasPasskey));
      reportEvent({ event: "approve_open", method_offered: fp ? "passkey" : "pin" });
      // The read-back is OUR template: English from the server quote, other languages built from the same quote.
      const readBack = isAmountView(r.debit) && typeof r.payeeName === "string" ? readBackFor(lang, r.readBack, r.debit, r.payeeName) : r.readBack;
      await tell(readBack, typeof r.payeeName === "string" ? [r.payeeName] : undefined);
      if (cancelled.current) return;
      if (fp) {
        // Say what to do and, at the same moment, ask the device: Windows Hello, Touch ID or the phone's unlock opens.
        setWaitingFp(true);
        const said = tell(lang === "en" ? GUIDE.approveFingerprint : S.approveFingerprint);
        void voiceNo(); // "cancel" or "no" by voice stops it; the browser listens only until the PIN pad opens
        await Promise.all([said, approveWithFingerprint(true)]);
      } else {
        await askPin();
      }
    } else if (r.reason === "no_pin_set") {
      setPhase("set_pin");
      await tell(GUIDE.setPin);
    } else if (r.reason === "wallet_not_connected") {
      setPhase("connect");
      await tell(GUIDE.walletConnect);
    } else {
      paymentEnd("failed");
      setPhase("stopped");
      await tell(withKeys(approvalMessage({ ok: false, reason: r.reason ?? "unknown", resetsOn: r.resetsOn }), GUIDE.goBack));
      closeStopped("error");
    }
  }

  // One-time wallet connection: the wallet's own page is where the weekly limit is set and agreed to.
  async function connectWallet() {
    const tW = performance.now();
    const r = await call<{ redirectUrl: string }>("/api/wallet/connect", {});
    reportEvent({ event: "approve_action", action: "wallet_connect", outcome: r.ok && r.redirectUrl ? "ok" : "fail", ms: Math.round(performance.now() - tW) });
    if (r.ok && r.redirectUrl) {
      if (!shopRequestId) saveResume(window.sessionStorage, { payeeId, amountMinor }); // a shop request stays open and comes back by itself // so the person can carry on after the wallet page
      window.location.href = r.redirectUrl;
      return;
    }
    setPhase("stopped");
    await tell(GUIDE.walletUnreachable);
    closeStopped("error");
  }

  /** The PIN way: say how, put the cursor in the box, and stop listening (nobody should speak or be heard saying a PIN). */
  async function askPin() {
    stopListening();
    setWaitingFp(false);
    setNeedKey(false);
    setShowPin(true);
    pinBox.current?.focus();
    await tell(S.typePin);
    pinBox.current?.focus();
  }

  // After the read-back the person may say "no". "Yes" only reminds them to type the PIN.
  async function voiceNo() {
    if (!listen) return;
    const said = await listen().catch(() => "");
    if (!said) return;
    if (spokenSecret(said).tripped) return void tell("Stop. Never say your PIN out loud. Type it on the keys.");
    const a = yesNo(said);
    if (a === "no") await cancel();
    else if (a === "yes") await tell(lang === "en" ? GUIDE.approveFingerprint : S.approveFingerprint);
  }

  async function cancel() {
    cancelled.current = true;
    stopListening();
    setWaitingFp(false);
    setNeedKey(false);
    void import("@simplewebauthn/browser").then((m) => m.WebAuthnAbortService.cancelCeremony()).catch(() => undefined);
    reportEvent({ event: "approve_action", action: "cancel", outcome: "cancel", ms: lap() });
    paymentEnd("stopped");
    if (req.current) await call("/api/pay/cancel", { requestId: req.current.requestId }).catch(() => undefined);
    req.current = null;
    setPin("");
    setPhase("stopped");
    await tell(S.cancelled);
    closeStopped("info");
  }

  async function submit() {
    const p = pin;
    justSent.current = true;
    setPin(""); // the PIN leaves this screen's memory as soon as it is sent
    if (!/^\d{4,6}$/.test(p)) return void tell(GUIDE.pinShape);
    if (phase === "set_pin") {
      setFirstPin(p);
      setPhase("confirm_pin");
      return void tell(GUIDE.confirmPin);
    }
    if (phase === "confirm_pin") {
      const same = p === firstPin;
      setFirstPin("");
      if (!same) {
        setPhase("set_pin");
        return void tell(GUIDE.pinDifferent);
      }
      const slowPin = whenSlow(() => void speak(WAITS.saving).catch(() => undefined));
      const s = await call("/api/pin", { pin: p });
      slowPin();
      if (!s.ok) {
        setPhase("set_pin");
        return void tell(s.reason === "weak_pin" ? GUIDE.pinTooEasy : withKeys(approvalMessage({ ok: false, reason: s.reason ?? "unknown" }), "Type a PIN of 4 to 6 digits, then press Enter."));
      }
      await tell(WAITS.pinSaved);
      setPhase("starting");
      return void begin();
    }
    if (phase === "offer_pin") return void addFingerprint(p);
    if (phase !== "pin" || !req.current) return;
    setPhase("sending");
    const tP = performance.now();
    const slowSend = whenSlow(() => void speak(WAITS.server).catch(() => undefined));
    const r = await call<{ receipt: Receipt; spoken: string; challenge?: string; triesLeft?: number }>("/api/pay/finish", {
      requestId: req.current.requestId,
      proof: { method: "pin", challenge: req.current.challenge, pin: p },
    });
    slowSend();
    reportEvent({ event: "approve_action", action: "pin", outcome: r.ok ? "ok" : "fail", ms: Math.round(performance.now() - tP) });
    if (r.ok) {
      paymentEnd("paid", r.receipt.simulated);
      req.current = null;
      setReceipt(r.receipt);
      setApprovedBy("PIN");
      const said = spokenReceiptFor(r.receipt, r.spoken);
      setSpokenReceipt(said);
      onPaid?.();
      setPhase("done");
      await tell(said, [r.receipt.payeeName]);
      if (!hasPasskey && fingerprintAvailable() && !alreadyDeclined()) {
        setOffer(true);
        await speak(FINGERPRINT_OFFER);
        autoClose(true);
      } else autoClose(false);
      return;
    }
    const retry = Boolean(r.challenge);
    if (r.challenge) {
      req.current = { ...req.current, challenge: r.challenge };
      setPhase("pin");
    } else {
      paymentEnd("failed");
      req.current = null;
      setPhase("stopped");
    }
    await tell(withKeys(approvalMessage({ ok: false, reason: r.reason ?? "unknown", triesLeft: r.triesLeft }), retry ? "Type your PIN, then press Enter." : GUIDE.goBack));
    if (!retry) closeStopped("error");
  }

  // Fingerprint: the device signs this payment's challenge; the server checks the signature and decides.
  // auto: started by the app itself (no tap). The browser may then want a key press first; we ask for one.
  async function approveWithFingerprint(auto = false) {
    if (phaseRef.current !== "pin" || !req.current || cancelled.current) return;
    const cur = req.current;
    setPhase("sending");
    setWaitingFp(true);
    setNeedKey(false);
    let response: unknown;
    const tF = performance.now();
    try {
      const { startAuthentication } = await import("@simplewebauthn/browser");
      response = await startAuthentication({ optionsJSON: fingerprintRequest(cur.challenge) });
    } catch (e) {
      if (cancelled.current) return;
      setPhase("pin"); // nothing reached the server, the same challenge still works
      const kind = passkeyFailure(e instanceof Error ? e.name : "", performance.now() - tF);
      if (kind === "aborted") return;
      if (kind === "needs_gesture" && auto) {
        setNeedKey(true);
        return void (await tell(S.pressKeyFingerprint));
      }
      reportEvent({ event: "approve_action", action: "fingerprint", outcome: "cancel", ms: Math.round(performance.now() - tF) });
      setMessage(FINGERPRINT_FAILED);
      return void (await askPin());
    }
    setWaitingFp(false);
    const slowSend = whenSlow(() => void speak(WAITS.server).catch(() => undefined));
    const r = await call<{ receipt: Receipt; spoken: string; challenge?: string; triesLeft?: number }>("/api/pay/finish", {
      requestId: cur.requestId,
      proof: { method: "passkey", challenge: cur.challenge, response },
    });
    slowSend();
    reportEvent({ event: "approve_action", action: "fingerprint", outcome: r.ok ? "ok" : "fail", ms: Math.round(performance.now() - tF) });
    if (r.ok) {
      stopListening();
      paymentEnd("paid", r.receipt.simulated);
      req.current = null;
      setReceipt(r.receipt);
      setApprovedBy("fingerprint");
      const said = spokenReceiptFor(r.receipt, r.spoken);
      setSpokenReceipt(said);
      onPaid?.();
      setPhase("done");
      await tell(said, [r.receipt.payeeName]);
      return autoClose(false);
    }
    const retry = Boolean(r.challenge);
    if (r.challenge) {
      req.current = { ...cur, challenge: r.challenge };
      setPhase("pin");
    } else {
      paymentEnd("failed");
      req.current = null;
      setPhase("stopped");
    }
    await tell(withKeys(approvalMessage({ ok: false, reason: r.reason ?? "unknown", triesLeft: r.triesLeft }), retry ? "Type your PIN, then press Enter." : GUIDE.goBack));
    if (!retry) closeStopped("error");
  }

  // Offered once, after a payment approved with the PIN. Adding a fingerprint asks for the PIN again.
  async function addFingerprint(p: string) {
    setPhase("sending");
    const o = await call<{ options: unknown; triesLeft?: number }>("/api/passkey/options", { pin: p });
    if (!o.ok) {
      const stay = o.reason === "wrong" || o.reason === "bad_pin";
      setPhase(stay ? "offer_pin" : "done");
      await tell(withKeys(approvalMessage({ ok: false, reason: o.reason ?? "unknown", triesLeft: o.triesLeft }), stay ? "Type your PIN, then press Enter." : GUIDE.goBack));
      if (!stay) autoClose(false);
      return;
    }
    let response: unknown;
    try {
      const { startRegistration } = await import("@simplewebauthn/browser");
      response = await startRegistration({ optionsJSON: o.options as Parameters<typeof startRegistration>[0]["optionsJSON"] });
    } catch {
      setPhase("done");
      await tell("Fingerprint was not added. Nothing was changed. You can still use your PIN.");
      return autoClose(false);
    }
    const r = await call("/api/passkey/register", { response });
    setPhase("done");
    setHasPasskey(r.ok);
    await tell(r.ok ? "Done. Next time you can approve with your fingerprint." : approvalMessage({ ok: false, reason: r.reason ?? "unknown" }));
    autoClose(false);
  }

  async function declineOffer() {
    setOffer(false);
    autoClose(false);
    try {
      window.localStorage.setItem("pay_alone_fp_offer_declined", "1");
    } catch {
      /* no storage: it may be offered again, which is harmless */
    }
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    t0.current = performance.now();
    void begin();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Escape cancels from anywhere on the card. While the browser wants a key press first, any key starts the fingerprint.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ph = phaseRef.current;
      if (ph === "connect" && e.key === "Escape") return void (paymentEnd("stopped"), onCloseRef.current("stopped"));
      if (ph === "stopped" && (e.key === "Escape" || e.key === "Enter")) return void (clearTimeout(closeTimer.current), onCloseRef.current("stopped"));
      if (ph === "done" && e.key === "Escape") return void (clearTimeout(closeTimer.current), onCloseRef.current("paid"));
      if (ph === "offer_pin" && e.key === "Escape") return void (setPin(""), setPhase("done"), autoClose(false));
      if (e.key === "Escape" && ph !== "done" && ph !== "stopped" && ph !== "connect") return void cancel();
      if (needKey && startKey(e.key)) {
        e.preventDefault();
        setNeedKey(false);
        void approveWithFingerprint(false);
      }
    };
    const onTap = () => {
      if (!needKey) return;
      setNeedKey(false);
      void approveWithFingerprint(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onTap);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onTap);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needKey]);

  // Keys meant for the PIN still reach it when focus has wandered off the box (to the page, a button or the chat box):
  // digits never land anywhere else, and Enter sends the PIN. Nobody has to find the box again by sight.
  const submitRef = useRef<() => Promise<void>>(async () => undefined);
  const lastEnter = useRef(-10000);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ph = phaseRef.current;
      const a = document.activeElement as HTMLElement | null;
      const box = pinBox.current;
      const typingNow = Boolean(box) && (ph === "set_pin" || ph === "confirm_pin" || ph === "pin" || ph === "offer_pin");
      const onControl = Boolean(a) && a !== document.body && /^(BUTTON|INPUT|SELECT|TEXTAREA|A)$/.test(a?.tagName ?? "");
      // Enter in the PIN box sends it ourselves (not left to the browser's form handling, which failed on one laptop).
      if (e.key === "Enter" && typingNow && a === box) {
        e.preventDefault();
        const now = performance.now();
        if (now - lastEnter.current < 800) return;
        lastEnter.current = now;
        reportEvent({ event: "pin_enter", where: "approve" });
        return void submitRef.current();
      }
      const r = pinKey(e.key, { typing: typingNow, inPin: a === box, onControl });
      if (!r) return;
      e.preventDefault();
      reportEvent({ event: "pin_refocus", from: (a?.tagName ?? "none").toLowerCase() });
      box?.focus();
      if (r === "digit") setPin((p) => pinPress(p, e.key));
      else if (r === "back") setPin((p) => pinPress(p, "back"));
      else void submitRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // The keypad speaks how MANY digits are typed, never which. One short phrase, after a short pause in typing.
  const counted = useRef(0);
  const justSent = useRef(false);
  useEffect(() => {
    const n = pin.length;
    if (n === counted.current) return;
    counted.current = n;
    if (justSent.current) {
      justSent.current = false;
      return;
    }
    const t = setTimeout(() => void speak(S.digits(n)).catch(() => undefined), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pin]);

  const typing = phase === "set_pin" || phase === "confirm_pin" || phase === "pin" || phase === "offer_pin";
  const fingerprintReady = phase === "pin" && hasPasskey && fingerprintAvailable();
  const title = phase === "set_pin" ? "Choose your PIN" : phase === "confirm_pin" ? "Type the same PIN again" : phase === "offer_pin" ? "Type your PIN to add your fingerprint" : phase === "pin" && hasPasskey ? "Or type your PIN to approve" : "Type your PIN to approve";

  const pinFormOpen = typing && !(fingerprintReady && !showPin);
  const paymentPhase = phase === "pin" || phase === "sending" || phase === "starting";
  submitRef.current = submit;
  // A PIN screen never goes quiet: after a pause with no key pressed, say again what to type and which key (twice at most).
  const reprompts = useRef(0);
  useEffect(() => {
    if (!pinFormOpen || reprompts.current >= 2) return;
    const line = phase === "set_pin" ? GUIDE.setPin : phase === "confirm_pin" ? GUIDE.confirmPin : phase === "offer_pin" ? GUIDE.offerPin : GUIDE.pinWaiting;
    const t = setTimeout(() => {
      reprompts.current++;
      pinBox.current?.focus();
      void speak(line).catch(() => undefined);
    }, PIN_REPROMPT_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, pin, pinFormOpen]);


  if (phase === "done" && receipt) {
    return (
      <div className="chat" aria-label="Approve payment">
        <ReceiptCard
          amount={formatAmount(receipt.debit)}
          to={receipt.payeeName}
          how={`Approved with ${approvedBy} · ${new Date(receipt.createdAt).toLocaleTimeString([], { timeStyle: "short" })} · saved by the server`}
          simulated={receipt.simulated}
          reference={receipt.ref}
          onRead={spokenReceipt ? () => void speak(spokenReceipt).catch(() => undefined) : undefined}
        />
        <p className="note" aria-live="polite">{message}</p>
        {offer && (
          <div className="pay">
            <p className="msg">{FINGERPRINT_OFFER}</p>
            <div className="stack">
              <button type="button" className="btn primary" autoFocus onClick={() => (clearTimeout(closeTimer.current), setOffer(false), setPhase("offer_pin"), void tell(GUIDE.offerPin))}>
                <FingerprintIcon /> Yes, add fingerprint
              </button>
              <button type="button" className="btn ghost" onClick={() => void declineOffer()}>
                Not now
              </button>
            </div>
          </div>
        )}
        <button type="button" className="btn ghost" autoFocus={!offer} onClick={() => onClose("paid")}>
          Done (Enter)
        </button>
      </div>
    );
  }

  return (
    <PayCard label={paymentPhase ? "Please check this payment" : "Pay Alone"}>
      {waitingFp && !showPin && (phase === "sending" || phase === "pin") && (
        <FingerprintWait
          title={needKey ? "Press any key to approve with your fingerprint" : "Use your fingerprint or Windows Hello now"}
          hint={needKey ? "The browser needs one key press first." : "Say cancel, or press Esc, to stop. Nothing is sent until you approve."}
          onPin={() => {
            void import("@simplewebauthn/browser").then((m) => m.WebAuthnAbortService.cancelCeremony()).catch(() => undefined);
            void askPin();
          }}
          onCancel={() => void cancel()}
        />
      )}
      {quote && paymentPhase && (
        <>
          <p className="amt">{bigAmount(quote.debit)}</p>
          {nairaOf(quote.debit) && <p className="note">about ₦{nairaOf(quote.debit)}</p>}
          <p className="to">to {quote.payeeName}</p>
          <div className="meta">
            <span>Fees included</span>
            {reference ? <span>Reference {reference}</span> : <span>From the wallet&apos;s quote</span>}
          </div>
          {strip && (
            <div className="hy-wrap">
              {strip.chip && <p className="hy-chip"><span aria-hidden="true">✓</span> {strip.chip}</p>}
              <HybridStrip strip={strip} />
            </div>
          )}
        </>
      )}
      <p className={quote && paymentPhase && message === quote.readBack ? "vh" : "msg"} aria-live="polite">{message}</p>
      <div className="stack">
        {fingerprintReady && !waitingFp && (
          <button type="button" className="btn primary" onClick={() => void approveWithFingerprint()}>
            <FingerprintIcon /> Approve with fingerprint
          </button>
        )}
        {fingerprintReady && !showPin && !waitingFp && (
          <button type="button" className="btn ghost" onClick={() => void askPin()}>
            Use my PIN instead
          </button>
        )}
        {pinFormOpen && (
          <form
            role="application"
            aria-label="PIN entry. Type your PIN, then press Enter."
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <label className="pinlabel" htmlFor="pin">
              {title}
            </label>
            <input
              id="pin"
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
            <p className="note" aria-live="polite">
              {pinAnnouncement(pin)}
            </p>
            {/* Right under the box, so it is on screen even on a short laptop screen; the keypad below is for touch. */}
            <button type="submit" className="btn primary">
              {phase === "pin" ? "Approve with PIN (Enter)" : phase === "offer_pin" ? "Add fingerprint (Enter)" : "Save my PIN (Enter)"}
            </button>
            <div className="pad">
              {["1", "2", "3", "4", "5", "6", "7", "8", "9", "back", "0", "clear"].map((k) => (
                <button type="button" key={k} onClick={() => setPin((p) => pinPress(p, k))} aria-label={k === "back" ? "Delete one digit" : k === "clear" ? "Clear" : k}>
                  {k === "back" ? "⌫" : k === "clear" ? "C" : k}
                </button>
              ))}
            </div>
          </form>
        )}
        {typing && (
          <button type="button" className="btn quiet" onClick={() => (phase === "offer_pin" ? (setPin(""), setPhase("done"), autoClose(false)) : void cancel())}>
            {phase === "offer_pin" ? "Not now" : "Cancel"}
          </button>
        )}
        {phase === "connect" && (
          <>
            <button type="button" className="btn primary" autoFocus onClick={() => void connectWallet()}>
              Connect wallet (Enter)
            </button>
            <button type="button" className="btn quiet" onClick={() => (paymentEnd("stopped"), onClose("stopped"))}>
              Not now (Esc)
            </button>
          </>
        )}
        {phase === "sending" && <p className="note">Checking on the server...</p>}
        {(phase === "done" || phase === "stopped") && (
          <button type="button" className="btn ghost" autoFocus onClick={() => onClose(phase === "done" ? "paid" : "stopped")}>
            Done (Enter)
          </button>
        )}
      </div>
    </PayCard>
  );
}
