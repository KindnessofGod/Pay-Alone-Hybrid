// Speaks the assistant's replies with the app's own voice (rule: no silent screens, no reliance on a screen reader).
// Pure logic: the page feeds it text changes, it decides when a reply has settled and what to say.
export interface ReplySpeakerDeps {
  say: (text: string) => void;
  schedule: (fn: () => void, ms: number) => unknown;
  cancel: (handle: unknown) => void;
  settleMs: number;
}

const MAX_SPOKEN = 320;
const NEXT = "Type your next request and press Enter.";

export function createReplySpeaker(deps: ReplySpeakerDeps) {
  let timer: unknown = null;
  let lastSpoken = "";
  const ignored = new Set<string>();

  function shorten(text: string): string {
    if (text.length <= MAX_SPOKEN) return text;
    const cut = text.slice(0, MAX_SPOKEN);
    const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
    return (end > 80 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, "")) + " The full answer is on the screen.";
  }

  return {
    /** Text the page already speaks itself (the greeting). */
    ignore(text: string) { ignored.add(text.trim()); },
    /** The person pressed send: say that something is happening. */
    sent() { deps.say("Working on it."); },
    /** The latest text of the assistant's reply. Speaks it once it stops changing. */
    botText(text: string) {
      const t = text.replace(/\s+/g, " ").trim();
      if (timer !== null) deps.cancel(timer);
      timer = null;
      if (!t || ignored.has(t) || t === lastSpoken || /(working|thinking)(\.\.\.|…)$/i.test(t)) return;
      timer = deps.schedule(() => {
        timer = null;
        lastSpoken = t;
        deps.say(`${shorten(t)} ${NEXT}`);
      }, deps.settleMs);
    },
  };
}
