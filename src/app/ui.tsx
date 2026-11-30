// Presentational pieces of the screen. No logic and no data of their own: the page and Approve pass
// everything in, and /design-preview passes fixed sample props.
import { useEffect, type ReactNode, type Ref } from "react";
import { GlassOrb } from "./GlassOrb";
import { LANGS, type LangCode } from "@/lib/hybrid/languages";
import { reportEvent } from "@/lib/firebase/client";
import { sourceChip } from "@/lib/ui/status";
import { formatPayCode, requestReceiptLine } from "@/lib/ui/requestprompt";

export function FingerprintIcon({ color = "#ffffff" }: { color?: string }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M12 11v3M8 9a4 4 0 0 1 8 0v4M5 12V9a7 7 0 0 1 14 0v3M9 16c.5 2 1.5 3.5 3 5M15 15c0 2-.5 4-1.5 5.5" />
    </svg>
  );
}

/** Desktop privacy card: three short promises, then the live technical status. */
export function PrivacyCard({ facts }: { facts: { label: string; value: string }[] }) {
  const rows: { icon: ReactNode; text: string }[] = [
    { icon: <path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6l7-3zM9 12l2 2 4-4" />, text: "AI never moves your money" },
    { icon: <path d="M7 11V8a5 5 0 0 1 10 0v3M6 11h12v9H6zM12 15v2" />, text: "Your PIN is never heard by AI" },
    { icon: <path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6zM4 4l16 16" />, text: "Names and amounts stay hidden online" },
  ];
  return (
    <section className="card privacy" aria-labelledby="privacy-h">
      <h2 id="privacy-h">Your privacy</h2>
      <ul className="promises">
        {rows.map((r) => (
          <li key={r.text}>
            <span className="ico" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{r.icon}</svg>
            </span>
            {r.text}
          </li>
        ))}
      </ul>
      <p className="techline">{facts.map((f) => `${f.label}: ${f.value}`).join(" · ")}</p>
      <p className="techline">Test money only. Test contacts are simulated.</p>
    </section>
  );
}

/** Small chip under an AI bubble. With details it opens to show what was sent and how long it took. */
export function Chip({ source, details }: { source: "on_device" | "cloud" | "rules"; details?: ReactNode }) {
  const c = sourceChip(source);
  if (!details) {
    return (
      <span className={`chipstatic tone-${c.tone}`}>
        <span aria-hidden="true">{c.icon}</span> {c.label}
      </span>
    );
  }
  return (
    <details className="chipwrap">
      <summary className={`tone-${c.tone}`}>
        <span aria-hidden="true">{c.icon}</span> {c.label}
      </summary>
      <div className="details">{details}</div>
    </details>
  );
}

export function Bubble({ who, children, chip }: { who: "you" | "app"; children: ReactNode; chip?: ReactNode }) {
  return (
    <li className={`b ${who === "you" ? "me" : "ai"}`}>
      <span className="vh">{who === "you" ? "You: " : "Pay Alone: "}</span>
      {children}
      {chip}
    </li>
  );
}

/** Live words while the mic is open. Shown on screen only; the final sentence is what the app understands. */
export function ListeningBubble({ words }: { words: string }) {
  return (
    <li className="b me live" aria-live="off">
      <span className="vh">You, listening: </span>
      <span className="dots" aria-hidden="true">Listening…</span> {words && <span>{words}</span>}
    </li>
  );
}

export const SPEECH_CONSENT_TEXT = "To hear you now, I can use Google's online speech. Your voice is sent to Google. You will never say your PIN out loud; you type it. Use online speech? Press Enter to use online speech, or press Escape to type instead.";

/** The one-tap choice for online speech. Nothing is sent to Google until "Use online speech" is pressed. */
export function SpeechConsent({ onYes, onNo }: { onYes: () => void; onNo: () => void }) {
  useEffect(() => reportEvent({ event: "speech_consent", choice: "shown" }), []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && (reportEvent({ event: "speech_consent", choice: "type" }), onNo());
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onNo]);
  return (
    <li className="b ai consent" role="group" aria-label="Online speech choice">
      <span className="vh">Pay Alone: </span>
      <p>To hear you now, I can use Google&apos;s online speech. <b>Your voice is sent to Google.</b> You will never say your PIN out loud; you type it. Use online speech? Press Enter to use online speech, or press Escape to type instead.</p>
      <div className="stack">
        <button type="button" className="btn primary" autoFocus onClick={() => (reportEvent({ event: "speech_consent", choice: "online" }), onYes())}>Use online speech</button>
        <button type="button" className="btn ghost" onClick={() => (reportEvent({ event: "speech_consent", choice: "type" }), onNo())}>I&apos;ll type instead</button>
      </div>
    </li>
  );
}

export function PinStopped() {
  return (
    <li className="b bad-bubble" role="alert">
      PIN stopped before any AI saw it
    </li>
  );
}

/** The payment card. Approve passes the server's read-back as `message`; the preview passes sample amount text. */
export function PayCard({ children, label = "Please check this payment" }: { children: ReactNode; label?: string }) {
  return (
    <section className="pay approve" aria-label="Approve payment">
      <p className="label">{label}</p>
      {children}
    </section>
  );
}

/** A shop is asking this person to pay. Amount, shop name and reference come from the server's request. */
export function RequestCard({ shopName, amount, reference, note, onCheck, onDecline, busy = false }: { shopName: string; amount: string; reference: string; note?: string; onCheck?: () => void; onDecline?: () => void; busy?: boolean }) {
  // Escape declines (the spoken prompt says so); Enter works on the focused Check and pay button.
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && !busy && onDecline?.();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [busy, onDecline]);
  return (
    <section className="pay request" aria-label="Payment request from a shop">
      <p className="label">A shop is asking you to pay</p>
      <p className="amt">{amount}</p>
      <p className="to">{shopName}</p>
      <div className="meta">
        <span>Reference <b className="ref">{reference}</b></span>
        {note && <span>For: {note}</span>}
      </div>
      <p className="note">Press Enter to check it, or press Escape to decline. Or say yes or no. Nothing is paid until you approve.</p>
      <div className="stack">
        <button type="button" className="btn primary" autoFocus onClick={onCheck} disabled={busy}>Check and pay (Enter)</button>
        <button type="button" className="btn quiet" onClick={onDecline} disabled={busy}>Decline (Esc)</button>
      </div>
    </section>
  );
}

/** The person's pay code. Not secret and not a PIN: it only lets a shop ask. */
export function PayCodeView({ code, onSay }: { code: string | null; onSay?: () => void }) {
  return (
    <section className="card paycode" aria-labelledby="paycode-h">
      <h2 id="paycode-h" className="h3">Your pay code</h2>
      <p className="code" aria-label={code ? `Your pay code: ${formatPayCode(code)}` : "Pay code loading"}>{code ? formatPayCode(code) : "…"}</p>
      <p className="note">A pay code, not your PIN. A shop types it to ask you for a payment. You still approve every payment yourself.</p>
      <button type="button" className="btn ghost small" onClick={onSay} disabled={!code}><span aria-hidden="true">🔊</span> Say my pay code</button>
    </section>
  );
}

export function ReceiptCard({
  amount,
  to,
  how,
  simulated,
  onRead,
  reference,
}: {
  amount: string;
  to: string;
  how?: string;
  simulated: boolean;
  onRead?: () => void;
  /** A shop payment's 2-digit reference. */
  reference?: string;
}) {
  return (
    <section className="done" aria-label="Receipt">
      <div className="check" aria-hidden="true">✓</div>
      <p className="paid">{reference ? requestReceiptLine(to, reference) : "Paid"}</p>
      <p className="amt">{amount}</p>
      {!reference && <p className="to">to {to}</p>}
      {how && <p className="sub">{how}</p>}
      <span className={`badge ${simulated ? "sim" : ""}`}>{simulated ? "SIMULATED: no real money moved" : "REAL TEST-WALLET PAYMENT"}</span>
      {onRead && (
        <button type="button" className="btn ghost" onClick={() => (reportEvent({ event: "read_receipt" }), onRead())}>
          <span aria-hidden="true">🔊</span> Read my receipt
        </button>
      )}
    </section>
  );
}

export function ReceiptRow({ name, sub, amount, badge, simulated }: { name: string; sub: string; amount: string; badge: string; simulated: boolean }) {
  return (
    <li className="r">
      <div>
        <b>{name}</b>
        <small>{sub}</small>
      </div>
      <div className="amtr">
        <span>{amount}</span>
        <span className={`tag ${simulated ? "sim" : ""}`}>{badge}</span>
      </div>
    </li>
  );
}

/** The AI voice's language. Labelled, native-name options, remembered by the page. */
export function LanguagePicker({ value, onChange, id = "lang", className = "" }: { value: LangCode; onChange?: (c: LangCode) => void; id?: string; className?: string }) {
  return (
    <div className={`langpick ${className}`}>
      <label htmlFor={id}>Language</label>
      <select id={id} value={value} onChange={(e) => onChange?.(e.target.value as LangCode)}>
        {LANGS.map((l) => (
          <option key={l.code} value={l.code}>
            {l.label}
            {l.experimental ? " (experimental)" : ""}
          </option>
        ))}
      </select>
    </div>
  );
}

/**
 * The first thing on screen. Browsers allow sound and the microphone only after a key press or tap, so this whole
 * layer is one big button: any key, click or touch starts the app, and the voice then speaks first.
 */
export function StartLayer({ lang, onLang, onStart, busy = false, inline = false }: { lang: LangCode; onLang?: (c: LangCode) => void; onStart?: () => void; busy?: boolean; inline?: boolean }) {
  return (
    <div className={`startlayer${inline ? " inline" : ""}`} role="button" tabIndex={0} autoFocus={!inline} aria-label="Pay Alone. Press Enter to start. Pay Alone will then speak to you. Press Control at any time to stop it talking. Test version: conversations are saved to improve the app. Never say your PIN." onClick={() => onStart?.()} aria-busy={busy}>
      <div className="startinner">
        <div className="startbrand" aria-hidden="true">
          <span className="mark big"><svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3zm-3 9l2 2 4-4" /></svg></span>
          <span className="startname">Pay Alone</span>
        </div>
        <div className="startorb"><GlassOrb mode={busy ? "connecting" : "idle"} size="min(17rem, 54vw)" /></div>
        <p className="starttext">{busy ? "Starting…" : "Press any key or tap anywhere to start"}</p>
        <p className="startsub">Pay Alone will speak to you first. You can talk to it. Test money only.</p>
        <p className="startsub" data-testid="conv-notice">Test version: conversations are saved to improve the app. Never say your PIN.</p>
        <div className="startlang" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <LanguagePicker id="lang-start" value={lang} onChange={onLang} />
        </div>
      </div>
    </div>
  );
}

/** Waiting for the fingerprint, Windows Hello or phone unlock. The voice says the same thing. */
export function FingerprintWait({ title, hint, onPin, onCancel }: { title: string; hint: string; onPin?: () => void; onCancel?: () => void }) {
  return (
    <div className="fpwait" role="status">
      <div className="fpicon" aria-hidden="true"><FingerprintIcon color="currentColor" /></div>
      <p className="fptitle">{title}</p>
      <p className="note">{hint}</p>
      <div className="stack">
        <button type="button" className="btn ghost" onClick={onPin}>Type my PIN instead</button>
        <button type="button" className="btn quiet" onClick={onCancel}>Cancel (Esc)</button>
      </div>
    </div>
  );
}

export type SetupStepView = "pin" | "confirm" | "saving" | "passkey" | "done";
const SETUP_TITLES: Record<SetupStepView, { n: number; title: string }> = {
  pin: { n: 1, title: "Choose a 4 digit PIN" },
  confirm: { n: 2, title: "Type it again to confirm" },
  saving: { n: 2, title: "Saving your PIN…" },
  passkey: { n: 3, title: "Add your fingerprint or Windows Hello" },
  done: { n: 3, title: "You're set" },
};
/** First-run setup, mirrored on screen with large controls. Everything shown here is also spoken. */
export function SetupView({ step, pin, count, message, onPin, onSubmit, onFingerprint, onSkip, onFinish, inputRef }: { step: SetupStepView; pin: string; count: string; message: string; onPin?: (v: string) => void; onSubmit?: () => void; onFingerprint?: () => void; onSkip?: () => void; onFinish?: () => void; inputRef?: Ref<HTMLInputElement> }) {
  const t = SETUP_TITLES[step];
  const typing = step === "pin" || step === "confirm";
  return (
    <section className="pay setup" aria-label="First-time setup">
      <p className="label">Set up Pay Alone · step {t.n} of 3</p>
      <p className="msg">{t.title}</p>
      {typing && (
        <form role="application" aria-label="PIN entry. Type your PIN, then press Enter." onSubmit={(e) => (e.preventDefault(), onSubmit?.())}>
          <label className="vh" htmlFor="setup-pin">{t.title}</label>
          <input ref={inputRef} id="setup-pin" className="pin" type="password" inputMode="numeric" autoComplete="off" maxLength={6} autoFocus value={pin} onChange={(e) => onPin?.(e.target.value.replace(/\D/g, "").slice(0, 6))} />
          <p className="note" aria-live="polite">{count}</p>
          <button type="submit" className="btn primary">{step === "pin" ? "Continue (Enter)" : "Save my PIN (Enter)"}</button>
        </form>
      )}
      {step === "passkey" && (
        <div className="stack">
          <button type="button" className="btn primary" autoFocus onClick={onFingerprint}><FingerprintIcon /> Add fingerprint or Windows Hello (Enter)</button>
          <button type="button" className="btn ghost" onClick={onSkip}>Skip for now (Esc)</button>
        </div>
      )}
      {step === "done" && (
        <div className="stack">
          <p className="note">Your weekly limit is set on your wallet&apos;s own page when you connect it.</p>
          <button type="button" className="btn primary" autoFocus onClick={onFinish}>Done (Enter)</button>
        </div>
      )}
      {message && <p className="note" aria-live="polite">{message}</p>}
    </section>
  );
}
