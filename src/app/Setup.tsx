"use client";
// First-run setup by voice and on screen: a PIN (typed twice), then the fingerprint or Windows Hello (can be skipped).
// Same server calls as the approval card: /api/pin, /api/passkey/options, /api/passkey/register. No default PIN.
// The PIN is typed on the keypad only; the microphone to Live is closed while this card is open, and the PIN lives in
// a ref just long enough to ask the server for the passkey options, then it is cleared.
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/firebase/client";
import { stopListening } from "@/lib/hybrid/listen";
import { stringsFor, type LangCode } from "@/lib/hybrid/languages";
import { approvalMessage } from "@/lib/ui/messages";
import { PIN_COUNT_DELAY_MS, PIN_REPROMPT_MS, pinKey, pinPress } from "@/lib/ui/pinpad";
import { reportEvent } from "@/lib/firebase/client";
import { isSkip, passkeyFailure, setupNext, startKey, type SetupEvent, type SetupStep } from "@/lib/ui/voiceflow";
import { endCloseMs, GUIDE, HELLO_TIMEOUT_MS, WAITS, whenSlow, withKeys } from "@/lib/ui/guide";
import { SetupView } from "./ui";

interface Props {
  speak(text: string): Promise<void>;
  lang: LangCode;
  listen: (() => Promise<string>) | null;
  /** Called when setup is finished or the person leaves it. */
  onClose(): void;
}

export default function Setup({ speak, lang, listen, onClose }: Props) {
  const S = stringsFor(lang);
  const [step, setStepState] = useState<SetupStep>("pin");
  const stepRef = useRef<SetupStep>("pin");
  const [pin, setPin] = useState("");
  const [message, setMessage] = useState("");
  const [needKey, setNeedKey] = useState(false);
  const first = useRef("");
  const secret = useRef("");
  const started = useRef(false);
  const skipped = useRef(false);
  const inputBox = useRef<HTMLInputElement>(null);

  const setStep = (s: SetupStep) => {
    stepRef.current = s;
    setStepState(s);
  };
  const tell = useCallback(
    async (t: string) => {
      setMessage(t);
      await speak(t).catch(() => undefined);
    },
    [speak],
  );
  // English says which key to press on each step; the other languages keep their own strings.
  const EN_LINES: Partial<Record<string, string>> = { setupConfirm: GUIDE.setupConfirm, setupPasskey: GUIDE.setupPasskey, setupDone: GUIDE.setupDone };
  const lineFor = (k: string): string => (lang === "en" ? EN_LINES[k] : undefined) ?? (S[k as keyof typeof S] as string);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  const closed = useRef(false);
  const closeOnce = () => {
    if (closed.current) return;
    closed.current = true;
    clearTimeout(closeTimer.current);
    onCloseRef.current();
  };
  const go = async (ev: SetupEvent) => {
    const n = setupNext(stepRef.current, ev);
    setStep(n.step);
    if (n.say) await tell(lineFor(n.say));
    if (n.step === "pin" || n.step === "confirm") inputBox.current?.focus();
  };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void tell(S.setupIntro);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The keypad speaks how many digits are typed, never which.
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
    const t = setTimeout(() => void speak(S.digits(n)).catch(() => undefined), PIN_COUNT_DELAY_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pin]);

  const abortCeremony = () => void import("@simplewebauthn/browser").then((m) => m.WebAuthnAbortService.cancelCeremony()).catch(() => undefined);

  async function finishPasskey(ev: "passkey_done" | "passkey_failed" | "skip") {
    secret.current = ""; // the PIN is not kept past this step
    stopListening();
    setNeedKey(false);
    await go(ev);
    if (stepRef.current === "done" && ev !== "passkey_done") await tell(lineFor("setupDone"));
    // Nobody should have to find the Done button: Enter closes now, and it closes by itself shortly after the words.
    if (stepRef.current === "done") {
      clearTimeout(closeTimer.current);
      closeTimer.current = setTimeout(closeOnce, endCloseMs("error"));
    }
  }

  const inFlight = useRef(false);
  async function registerPasskey(auto: boolean) {
    if (stepRef.current !== "passkey" || skipped.current || inFlight.current) return;
    inFlight.current = true;
    setNeedKey(false);
    const o = await api<{ options: unknown }>("/api/passkey/options", { pin: secret.current }).catch(() => ({ ok: false }) as { ok: false });
    if (!o.ok) {
      inFlight.current = false;
      return void (await finishPasskey("passkey_failed"));
    }
    const t0 = performance.now();
    let response: unknown;
    // The device's own window opens now and a blind person cannot see it: say what it is and how to leave it,
    // and close it ourselves if nothing happens, so setup can never get stuck there.
    void tell(lang === "en" ? GUIDE.helloOpen : S.approveFingerprint);
    const watchdog = setTimeout(() => void skip(), HELLO_TIMEOUT_MS);
    try {
      const { startRegistration } = await import("@simplewebauthn/browser");
      response = await startRegistration({ optionsJSON: (o as { options: unknown }).options as Parameters<typeof startRegistration>[0]["optionsJSON"] });
    } catch (e) {
      clearTimeout(watchdog);
      inFlight.current = false;
      if (skipped.current) return;
      const kind = passkeyFailure(e instanceof Error ? e.name : "", performance.now() - t0);
      if (kind === "aborted") return;
      if (kind === "needs_gesture" && auto) {
        setNeedKey(true);
        return void (await tell(S.pressKeyAdd));
      }
      return void (await finishPasskey("passkey_failed"));
    }
    clearTimeout(watchdog);
    inFlight.current = false;
    if (skipped.current) return;
    const r = await api("/api/passkey/register", { response }).catch(() => ({ ok: false }));
    await finishPasskey(r.ok ? "passkey_done" : "passkey_failed");
  }

  // Last step: Enter closes. Passkey step: Escape skips (the same as saying skip).
  useEffect(() => {
    if (step !== "done" && step !== "passkey") return;
    const onKey = (e: KeyboardEvent) => {
      if (step === "done" && e.key === "Enter") {
        e.preventDefault();
        closeOnce();
      } else if (step === "passkey" && e.key === "Escape") void skip();
      else if (step === "passkey" && e.key === "Enter" && !needKey) {
        // Enter opens the fingerprint window (only when asked: it is never opened by itself).
        e.preventDefault();
        void registerPasskey(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, needKey]);

  // Waiting at the fingerprint question with no key pressed: ask again once.
  useEffect(() => {
    if (step !== "passkey") return;
    const t = setTimeout(() => {
      if (stepRef.current === "passkey" && !inFlight.current && !skipped.current) void tell(lineFor("setupPasskey"));
    }, PIN_REPROMPT_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  // Keys meant for the PIN still reach it when focus has wandered off the box; Enter on nothing in particular sends it.
  const submitRef = useRef<() => Promise<void>>(async () => undefined);
  const lastEnter = useRef(-10000);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const a = document.activeElement as HTMLElement | null;
      const box = inputBox.current;
      const st = stepRef.current;
      const onControl = Boolean(a) && a !== document.body && /^(BUTTON|INPUT|SELECT|TEXTAREA|A)$/.test(a?.tagName ?? "");
      // Enter in the PIN box sends it ourselves (not left to the browser's form handling, which failed on one laptop).
      if (e.key === "Enter" && a === box && Boolean(box) && (st === "pin" || st === "confirm")) {
        e.preventDefault();
        const now = performance.now();
        if (now - lastEnter.current < 800) return;
        lastEnter.current = now;
        reportEvent({ event: "pin_enter", where: "setup" });
        return void submitRef.current();
      }
      const r = pinKey(e.key, { typing: Boolean(box) && (st === "pin" || st === "confirm"), inPin: a === box, onControl });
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

  // "Press any key": the browser wanted a fresh key press before it would show the fingerprint prompt.
  useEffect(() => {
    if (!needKey) return;
    const go1 = (e: Event) => {
      if (e instanceof KeyboardEvent && !startKey(e.key)) return;
      setNeedKey(false);
      void registerPasskey(false);
    };
    window.addEventListener("keydown", go1);
    window.addEventListener("pointerdown", go1);
    return () => {
      window.removeEventListener("keydown", go1);
      window.removeEventListener("pointerdown", go1);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needKey]);

  async function skip() {
    if (skipped.current) return;
    skipped.current = true;
    abortCeremony();
    await finishPasskey("skip");
  }

  async function submit() {
    const p = pin;
    justSent.current = true;
    setPin(""); // the PIN leaves this screen's state the moment it is taken
    if (!/^\d{4,6}$/.test(p)) return void (await tell(S.typePin));
    if (stepRef.current === "pin") {
      first.current = p;
      return void (await go("pin_entered"));
    }
    if (stepRef.current !== "confirm") return;
    const same = p === first.current;
    first.current = "";
    if (!same) return void (await go("different"));
    secret.current = p;
    await go("same"); // saving
    const slow = whenSlow(() => void speak(WAITS.saving).catch(() => undefined));
    const s = await api("/api/pin", { pin: p }).catch(() => ({ ok: false, reason: "unreachable" }) as { ok: false; reason: string });
    slow();
    if (!s.ok) {
      secret.current = "";
      setStep("pin");
      const reason = (s as { reason?: string }).reason ?? "unknown";
      await tell(withKeys(reason === "weak_pin" ? S.weakPin : approvalMessage({ ok: false, reason }), "Type a 4 digit PIN, then press Enter."));
      return void inputBox.current?.focus();
    }
    await go("saved");
    // Speak the fingerprint step and, at once, ask the device. Saying "skip" (or the Skip button) leaves it.
    if (listen) void listen().then((said) => (isSkip(said) ? skip() : undefined)).catch(() => undefined);
    // The fingerprint window opens only when the person presses Enter (the line just spoken says so).
  }

  submitRef.current = submit;
  const count = pin.length === 0 ? "" : `${S.digits(pin.length)}`;
  return (
    <SetupView
      step={step}
      pin={pin}
      count={count}
      message={message}
      onPin={(v) => (stopListening(), setPin(v))}
      onSubmit={() => void submit()}
      onFingerprint={() => void registerPasskey(false)}
      onSkip={() => void skip()}
      onFinish={closeOnce}
      inputRef={inputBox}
    />
  );
}
