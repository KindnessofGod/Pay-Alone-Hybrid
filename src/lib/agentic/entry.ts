// Browser entry for /agent/: bundled by `npm run build:agent` into public/agent/site-actions.js.
// Glue only (DOM, speech, storage); every rule lives in page.ts and is tested there.
import { DEMO_CONTACTS } from "../demo/contacts";
import { api, remoteSettings } from "../firebase/client";
import { buildActions } from "./actions";
import { writeHandoff } from "./handoff";
import { PayAlonePage } from "./page";

const contacts = DEMO_CONTACTS.map((c) => ({ ...c }));

/** Shows and speaks one of OUR sentences. The app's own voice, not a screen reader (no silent screens rule). */
function say(text: string): void {
  const box = document.getElementById("pa-said");
  if (box) box.textContent = text;
  try {
    window.speechSynthesis.cancel();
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
