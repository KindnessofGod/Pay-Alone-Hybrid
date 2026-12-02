// Browser entry for /agent/: bundled by `npm run build:agent` into public/agent/site-actions.js.
// Glue only (DOM, speech, storage); every rule lives in page.ts and is tested there.
import { DEMO_CONTACTS } from "../demo/contacts";
import { api, remoteSettings } from "../firebase/client";
import { buildActions } from "./actions";
import { writeHandoff } from "./handoff";
import { PayAlonePage } from "./page";
import { createReplySpeaker } from "./replyspeaker";

const contacts = DEMO_CONTACTS.map((c) => ({ ...c }));

/** Shows and speaks one of OUR sentences. The app's own voice, not a screen reader (no silent screens rule). */
function say(text: string): void {
  const box = document.getElementById("pa-said");
  if (box) box.textContent = text;
  // The page's own answer (names, limit, receipts) stays in its own box, so the AI's later reply cannot replace it.
  const facts = document.getElementById("pa-facts");
  if (facts) {
    facts.textContent = text;
    facts.hidden = false;
  }
  try {
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
  } catch {
    /* the text is on screen */
  }
}

/** Speaks the AI's reply. It does not cut off a sentence the page is still reading (queued after it) and never touches the facts box. */
function speakReply(text: string): void {
  const box = document.getElementById("pa-said");
  if (box) box.textContent = text;
  try {
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
  } catch {
    /* the text is on screen */
  }
}

export const page = new PayAlonePage({
  api: (path, body) => api(path, body),
  contacts,
  limitMinor: async () => (await remoteSettings()).limitMinor,
  say,
  showList: (lines) => {
    const facts = document.getElementById("pa-facts");
    if (facts) {
      facts.textContent = lines.join("\n");
      facts.hidden = false;
    }
  },
  writeHandoff: (h) => {
    try {
      writeHandoff(window.localStorage, h, Date.now());
    } catch {
      say("I could not hand the payment over because this browser blocks storage. Open Pay Alone and say it there.");
    }
  },
  openApproval: () => {
    if (!window.open("/?agent=1", "payalone-approve")) say("Your browser blocked the approval window. Allow pop-ups for this site, then ask again.");
  },
});

/** The runtime calls this with its action registry (templates/site-actions.js). */
export function registerActions(actions: { register: (def: unknown) => void }): void {
  for (const def of buildActions(page)) actions.register(def);
}

export { guardEngine } from "./engineguard";
export { say as speak };

/** Speaks the assistant's replies aloud with the app's own voice. `ignoreText` is text the page already speaks (the greeting). */
export function watchReplies(ignoreText: string): void {
  const msgs = document.getElementById("ns-msgs");
  if (!msgs) return;
  const speaker = createReplySpeaker({
    say: speakReply,
    schedule: (fn, ms) => window.setTimeout(fn, ms),
    cancel: (h) => window.clearTimeout(h as number),
    settleMs: 900,
  });
  speaker.ignore(ignoreText);
  const latest = () => {
    const bots = msgs.querySelectorAll(".ns-msg.bot");
    return bots.length ? (bots[bots.length - 1].textContent ?? "") : "";
  };
  new MutationObserver(() => speaker.botText(latest())).observe(msgs, { childList: true, subtree: true, characterData: true });
  const input = document.getElementById("ns-input");
  input?.addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Enter" && !(e as KeyboardEvent).shiftKey && (input as HTMLInputElement).value.trim()) speaker.sent();
  }, true);
  document.getElementById("ns-send")?.addEventListener("click", () => {
    if ((input as HTMLInputElement | null)?.value.trim()) speaker.sent();
  }, true);
}
