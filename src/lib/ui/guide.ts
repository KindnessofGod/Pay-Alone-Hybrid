// What the app says on every screen so nobody has to see it: where you are and exactly which key to press or what
// to say next. Plain sentences, our own wording (no model). English; other languages keep their own strings, where
// languages.ts has them. Spoken through the page's one voice path (Live when connected, else the browser voice).

export const GUIDE = {
  setupConfirm: "Type it again to confirm, then press Enter.",
  setupPasskey: "Now let's add your fingerprint or Windows Hello. Press Enter to add it now, or press Escape to skip. You can also say skip.",
  setupDone: "You're set. Press Enter to start paying.",
  approveFingerprint: "To approve, use your fingerprint or Windows Hello now. Or say cancel, or press Escape.",
  setPin: "First, choose a PIN of 4 to 6 digits. Type it on the keys, then press Enter. Never say it out loud.",
  confirmPin: "Type the same PIN again, then press Enter.",
  pinDifferent: "The two PINs were different. Choose a PIN again, then press Enter.",
  pinTooEasy: "That PIN is too easy to guess. Choose another one, then press Enter.",
  pinShape: "A PIN has 4 to 6 digits. Type it again, then press Enter.",
  offerPin: "Type your PIN to add your fingerprint, then press Enter. Or press Escape to skip.",
  walletConnect: "First, connect your wallet once and set a weekly spending limit. Press Enter to connect, or press Escape for not now.",
  walletUnreachable: "I could not reach your wallet. Nothing was changed. Press Enter to go back.",
  goBack: "Press Enter to go back.",
  limitPin: "Type your PIN on the keys, then press Enter. Never say it out loud. Press Escape to cancel.",
  limitFingerprint: "Use your fingerprint or Windows Hello now, or press Escape to cancel. Nothing changes until you approve.",
  consent: "Press Enter to use online speech, or press Escape to type instead.",
  request: "Press Enter to check it, or press Escape to decline.",
  resume: "Press Enter to continue your payment.",
  walletBack: "Press Enter to continue your payment.",
  liveProblem: "Press the space bar to try the voice again, or type in the box.",
  reprompt: "I'm still here. Say who you want to pay and how much, or ask what is left to spend.",
  sheetSettings: "Voice and settings. Press Escape to close.",
  sheetHistory: "Your payments. Press Escape to close.",
  pinWaiting: "I'm waiting for your PIN. Type it on the keys, then press Enter. Or press Escape to cancel.",
  helloOpen: "A Windows Hello window is open now. Touch your fingerprint reader, or type your Windows PIN in that window. Press Escape to skip.",
  afterSetup: "You're ready. Say who you want to pay and how much, or ask what you can do.",
  micDenied: "I could not use the microphone. Type in the box instead, or allow the microphone in your browser and reload.",
} as const;

export const WAITS = {
  wallet: "One moment, I'm checking with your wallet.",
  server: "One moment, I'm checking with the server.",
  saving: "One moment, I'm saving it.",
  pinSaved: "Your PIN is saved. One moment, I am getting your payment ready.",
} as const;

/** A wait longer than this speaks once. */
export const SLOW_MS = 3000;
/** Listening and hearing nothing this long: Live says what it can do, once. */
export const REPROMPT_MS = 15000;
/** The device's fingerprint window (Windows Hello) gets this long; then it is closed and setup carries on without it. */
export const HELLO_TIMEOUT_MS = 30000;

/** Add the keys to a line (a server or fixed sentence) unless it already names one. */
export function withKeys(line: string, keys: string): string {
  return /\b(press|say|type)\b/i.test(line) ? line : `${line} ${keys}`;
}

/** An end state with only Done/OK closes itself this long after it was spoken. A refusal gets a little longer to take in. */
export function endCloseMs(kind: "info" | "error"): number {
  return kind === "error" ? 4000 : 1500;
}

/** Runs `speakOnce` if the work is still going after `ms`. Call the returned function when the work ends. */
export function whenSlow(speakOnce: () => void, ms: number = SLOW_MS): () => void {
  const t = setTimeout(speakOnce, ms);
  return () => clearTimeout(t);
}
