// Browser entry for the action bridge (/agent/bridge/bridge-actions.js). Another site's agent can ask Pay Alone's
// network for a payment; the action runs here, in a window on OUR origin, where the person sees the request and
// chooses. All rules are in bridgepay.ts (tested); this file is only the window and speech.
import { speakPlain } from "../money";
import { api } from "../firebase/client";
import { requestPayment } from "./bridgepay";
import type { PaymentRequest } from "./payrequest";

/** Exact origins that may call this action. Never "*": it starts a payment request. */
const CALLERS = ["https://pay-alone-hybrid.vercel.app", "http://localhost:8090", "http://127.0.0.1:8090"];

function speak(text: string): void {
  try {
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
  } catch {
    /* the text is on screen */
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (text) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

const STYLE = `
@font-face{font-family:Inter;font-weight:100 900;font-display:swap;src:url(/fonts/inter-latin-wght-normal.woff2) format('woff2')}@font-face{font-family:'Instrument Serif';font-weight:400;font-display:swap;src:url(/fonts/instrument-serif-latin-400-normal.woff2) format('woff2')}
:root{--ink:#0d1f19;--ink-2:#44564e;--line:#e2dccd;--brand:#0e7a55;--brand-strong:#0a5c40;--sage:#e6efd9}
body{margin:0;min-height:100vh;background:linear-gradient(180deg,#e8f1e3,#f7faf5);color:var(--ink);font:18px/1.55 Inter,system-ui,sans-serif;display:grid;place-items:center;padding:1rem}
main{background:#fff;border-radius:24px;box-shadow:0 8px 28px rgba(12,42,33,.08);padding:1.75rem;max-width:30rem;width:100%}
.pill{display:inline-block;background:var(--sage);color:#2a4a12;font-weight:600;font-size:.85rem;padding:.3rem .8rem;border-radius:999px}
h1{font:400 2rem/1.1 "Instrument Serif",Georgia,serif;margin:1rem 0 .25rem;letter-spacing:-.01em}
.amt{font:400 3.4rem/1 "Instrument Serif",Georgia,serif;letter-spacing:-.03em;margin:.5rem 0}
p{margin:.4rem 0;color:var(--ink-2)}
.keys{font-size:.95rem}
button{min-height:3rem;padding:.6rem 1.4rem;border-radius:999px;border:0;background:var(--brand);color:#fff;font:600 1rem Inter,system-ui,sans-serif;cursor:pointer;margin:.75rem .5rem 0 0}
button:hover{background:var(--brand-strong)}
button.no{background:transparent;color:var(--ink);border:1.5px solid var(--ink-2)}
:focus-visible{outline:3px solid #2563eb;outline-offset:2px}h1:focus-visible{outline:none}
`;

function screen(...kids: HTMLElement[]): HTMLElement {
  if (!document.getElementById("pa-style")) {
    const s = el("style");
    s.id = "pa-style";
    s.textContent = STYLE;
    document.head.append(s);
  }
  const m = el("main");
  m.setAttribute("role", "group");
  m.append(...kids);
  document.body.replaceChildren(m);
  return m;
}

/** Shows the request, speaks it, and resolves true only on the confirm button or Enter. Escape or "Not now" is no. */
function confirmWindow(caller: string, r: PaymentRequest): Promise<boolean> {
  const amount = speakPlain({ value: r.amountMinor, assetCode: r.currency, assetScale: 2 });
  const major = (Number(BigInt(r.amountMinor) / BigInt(100))).toLocaleString("en-NG");
  const minor = String(BigInt(r.amountMinor) % BigInt(100)).padStart(2, "0");
  return new Promise((resolve) => {
    const h = el("h1", `${r.payee} asks you to pay`);
    h.tabIndex = -1;
    const yes = el("button", "Ask for my approval");
    const no = el("button", "Not now", "no");
    const done = (v: boolean) => {
      window.removeEventListener("keydown", onKey);
      resolve(v);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") done(false);
      else if (e.key === "Enter" && document.activeElement !== no) {
        e.preventDefault();
        done(true);
      }
    };
    yes.addEventListener("click", () => done(true));
    no.addEventListener("click", () => done(false));
    window.addEventListener("keydown", onKey);
    screen(
      el("span", "Test money only. No real money moves.", "pill"),
      h,
      el("div", `₦${major}.${minor}`, "amt"),
      el("p", `Order ${r.reference}. Asked through the assistant on ${caller}.`),
      el("p", "Nothing is paid yet. If you continue, Pay Alone shows you this request on its own screen, and you approve it there with your fingerprint or PIN.", ""),
      el("p", "Press Enter to continue, or Escape for not now.", "keys"),
      yes,
      no,
    );
    h.focus();
    speak(`${r.payee} asks you to pay ${amount}, order ${r.reference}. Nothing is paid yet. Press Enter to continue, or Escape for not now.`);
  });
}

/** Shows what happened and WAITS for the person: the calling site closes this window as soon as the action returns. */
function resultWindow(ok: boolean, reason: string): Promise<void> {
  return new Promise((resolve) => {
    const h = el("h1", ok ? "Request sent" : "Nothing was sent");
    h.tabIndex = -1;
    const msg = ok
      ? "Open Pay Alone to approve it with your fingerprint or PIN. Nothing is paid until you do."
      : reason === "cancelled"
        ? "You chose not now. Nothing was sent and nothing was paid."
        : "Pay Alone could not send the request. Nothing was paid. You can close this window and try again.";
    const btn = el("button", ok ? "Open Pay Alone" : "Close this window");
    const finish = () => {
      window.removeEventListener("keydown", onKey);
      if (ok) window.open("/", "_blank");
      resolve();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        finish();
      }
    };
    btn.addEventListener("click", finish);
    window.addEventListener("keydown", onKey);
    screen(el("span", "Test money only. No real money moves.", "pill"), h, el("p", msg), el("p", `Press Enter to ${ok ? "open Pay Alone" : "close this window"}.`, "keys"), btn);
    h.focus();
    speak(`${ok ? "Request sent." : "Nothing was sent."} ${msg} Press Enter to ${ok ? "open Pay Alone" : "close this window"}.`);
  });
}

export function registerActions(actions: { register: (def: unknown) => void }): void {
  actions.register({
    name: "request_payment",
    description:
      "Ask this person to pay, on behalf of the shop you are working for. A window opens on Pay Alone, where the person sees the request and chooses; never ask them for names, PINs, pay codes or card details. It returns once they continue or decline. With ok true the request was only SENT: it waits for the person's own fingerprint or PIN approval on Pay Alone and no money has moved. Returns a short reference, or ok false with a reason.",
    effect: "irreversible",
    availability: "bridge",
    callerOrigins: CALLERS,
    confirmsInWindow: true,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["amountMinor", "payee", "reference"],
      properties: {
        amountMinor: { type: "string", minLength: 1, maxLength: 15, description: "Amount in kobo as a string of digits, so 2,000 naira is \"200000\"." },
        payee: { type: "string", minLength: 1, maxLength: 40, description: "The shop's name." },
        reference: { type: "string", minLength: 1, maxLength: 40, description: "The shop's order reference, such as order-41." },
      },
    },
    execute: async (args: unknown, context?: { callerOrigin?: string }) => {
      const caller = context?.callerOrigin ? new URL(context.callerOrigin).host : "another site";
      let lastRequest = false;
      const result = await requestPayment(
        {
          now: () => Date.now(),
          confirm: async (r) => {
            lastRequest = await confirmWindow(caller, r);
            return lastRequest;
          },
          api: (path, body) => api(path, body),
        },
        args,
      );
      if (result.ok || lastRequest || result.reason === "cancelled") await resultWindow(result.ok, result.ok ? "" : result.reason);
      return result;
    },
  });
}
