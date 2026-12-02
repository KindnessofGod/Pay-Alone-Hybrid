// The on-screen PIN pad. The PIN lives only in this component's state until it is sent, and a
// screen reader hears how many digits were typed, never the digits.
const WORDS = ["no digits", "one digit", "two digits", "three digits", "four digits", "five digits", "six digits"];

export function pinPress(pin: string, key: string): string {
  if (key === "back") return pin.slice(0, -1);
  if (key === "clear") return "";
  if (/^\d$/.test(key) && pin.length < 6) return pin + key;
  return pin;
}

export function pinAnnouncement(pin: string): string {
  return `${WORDS[Math.min(pin.length, 6)]} typed`;
}

/** The keypad says how many digits are typed once the person pauses this long, so the voice never lags behind fast typing. */
export const PIN_COUNT_DELAY_MS = 1200;

/** No key pressed on a PIN screen for this long: the app says again what to type and which key to press. */
export const PIN_REPROMPT_MS = 15000;

/**
 * A key pressed while a PIN screen is open but the PIN box does not have focus (focus moved to the page, a button or
 * the chat box). Digits and Backspace still go into the PIN, never anywhere else; Enter on nothing in particular sends
 * it. Enter on a button keeps that button's meaning. With focus in the PIN box the form handles every key itself.
 */
export function pinKey(key: string, at: { typing: boolean; inPin: boolean; onControl: boolean }): "digit" | "back" | "submit" | null {
  if (!at.typing || at.inPin) return null;
  if (/^\d$/.test(key)) return "digit";
  if (key === "Backspace") return "back";
  if (key === "Enter" && !at.onControl) return "submit";
  return null;
}
