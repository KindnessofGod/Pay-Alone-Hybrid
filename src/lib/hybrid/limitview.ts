// The sentences and numbers for changing the app limit. One place, so the server's read-back, the card and the tests
// say the same thing. Amounts come from the server's own numbers (rule 7), never from what the model proposed.
import { speakPlain, toMajorString, type Amount } from "../money";

const group = (whole: string) => whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** "20,000 naira" from integer kobo (kobo shown only when not zero). */
export function nairaSpoken(kobo: string): string {
  const whole = (BigInt(kobo) / BigInt(100)).toString();
  const k = Number(BigInt(kobo) % BigInt(100));
  return `${group(whole)} naira${k ? ` and ${k} kobo` : ""}`;
}

/** "$14.77" for the screen. */
export function dollarsShown(a: Amount): string {
  const [w, f] = toMajorString(a.value, a.assetScale).split(".");
  return `${a.assetCode === "USD" ? "$" : a.assetCode + " "}${group(w)}${f !== undefined ? "." + f : ""}`;
}

/** What the card shows: "₦20,000 a week, about $14.77". */
export function limitShown(nairaKobo: string, limit: Amount): string {
  const naira = `₦${nairaSpoken(nairaKobo).replace(/ naira.*/, "")}${BigInt(nairaKobo) % BigInt(100) ? "." + String(BigInt(nairaKobo) % BigInt(100)).padStart(2, "0") : ""} a week`;
  return limit.assetCode === "NGN" ? naira : `${naira}, about ${dollarsShown(limit)}`;
}

/** The sentence the person hears before approving. Fixed words, the server's numbers. */
export function limitReadBack(a: { nairaKobo: string; limit: Amount; hasPasskey: boolean }): string {
  const about = a.limit.assetCode === "NGN" ? "" : `, about ${speakPlain(a.limit)}`;
  const how = a.hasPasskey ? "Approve with Windows Hello" : "Type your PIN to approve";
  return `Set your Pay Alone limit to ${nairaSpoken(a.nairaKobo)} a week${about}? ${how}, or press Escape to cancel.`;
}

/** Spoken once the server has saved the new limit. */
export const limitDoneLine = (nairaKobo: string): string => `Done. Your Pay Alone limit is now ${nairaSpoken(nairaKobo)} a week.`;
