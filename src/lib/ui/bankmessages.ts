// What the app says when the bank side says no or fails: one plain sentence for each reason, our own wording.
// Every line says what happened and which key to press next. Nothing typed by the person ever goes in here.
const BACK = "Press Enter to go back.";
const AGAIN = "Type it again, then press Enter.";

const LINES: Record<string, string> = {
  consent_needed: `I need your yes before I can open an account. ${BACK}`,
  already_open: `You already have an account. ${BACK}`,
  being_checked: `Your details are being checked right now. Wait a minute, then try again. ${BACK}`,
  bad_id_type: `I did not understand which number you chose. ${BACK}`,
  bad_id_number: `That identity number is not right. It has 11 digits. ${AGAIN}`,
  bad_phone: `That phone number is not right. It starts with 0 and has 11 digits. ${AGAIN}`,
  bad_email: `That email address is not right. ${AGAIN} Or press Enter with nothing typed to skip it.`,
  email_needed: `The bank needs an email address for you. Type it, then press Enter.`,
  identity_in_use: `That identity number is already used for another account. Nothing was opened. ${BACK}`,
  too_many_checks: `Too many checks were tried. Nothing was opened. Try again tomorrow. ${BACK}`,
  identity_not_found: `The bank could not find that identity number. Nothing was opened. Type it again, then press Enter, or press Escape to go back.`,
  bank_unreachable: `I could not reach the bank. Nothing was changed. ${BACK}`,
  support_number_missing: `Opening an account is not ready yet. Nothing was changed. ${BACK}`,
  paused: `Payments are paused for now. Nothing was sent. ${BACK}`,
  real_money_off: `Bank accounts are switched off. Nothing was changed. ${BACK}`,
  app_check_off: `The app cannot prove it is safe right now, so it stopped. Nothing was changed. ${BACK}`,
  start_again: `That took too long, so I stopped. Nothing was opened. ${BACK}`,
  bad_code: `That code is not the right shape. ${AGAIN}`,
  wrong_code: `That code is not right.`,
  outcome_unknown: `I do not know if the account was opened. Do not start again. Wait a few minutes, then press Enter to go back and check.`,
  bank_refused: `The bank said no. Nothing was opened. ${BACK}`,
  no_account: `You do not have a bank account here yet. ${BACK}`,
  wrong: `That PIN is not right.`,
  bad_passkey: `The fingerprint did not work. Type your PIN, then press Enter.`,
  locked: `Too many wrong tries. Payments are locked for 15 minutes. Nothing was sent. ${BACK}`,
  confirm_new_payee: `Please confirm this new person first. Press 1 to confirm, or press 0 to go back.`,
  not_found: `That payment has expired or was cancelled. Nothing was sent. ${BACK}`,
  bad_challenge: `That approval has expired. Nothing was sent. ${BACK}`,
  payment_failed: `The bank could not send it. Nothing was sent. ${BACK}`,
  over_limit: `That is more than the limit. Nothing was sent. ${BACK}`,
  over_payment_limit: `That is more than your limit for one payment. Nothing was sent. ${BACK}`,
  bad_amount: `I could not use that amount. Nothing was sent. ${BACK}`,
  bad_account: `That bank account number is not right. Nothing was sent. ${BACK}`,
  account_not_found: `The bank could not find that account. Nothing was sent. ${BACK}`,
  no_pin_set: `You have not set a PIN yet. Nothing was sent. ${BACK}`,
  failed: `The bank says it did not go through. Nothing was sent. ${BACK}`,
  reversed: `The bank sent it back. Nothing was kept. ${BACK}`,
  unreachable: `I could not reach the server. Nothing was sent. ${BACK}`,
  signed_out: `You are signed out. Please reload the page. Nothing was sent. ${BACK}`,
  server_not_set_up: `The server is not set up yet. Nothing was sent. ${BACK}`,
  bank_rail_not_set_up: `The bank connection is not set up yet. Nothing was sent. ${BACK}`,
  processing: `The bank is still processing it. Press 3 to check again, or press Enter to go back. Do not pay again yet.`,
};

export const ALL_REASONS: string[] = Object.keys(LINES);

export function hasMessage(reason: string): boolean {
  return Object.prototype.hasOwnProperty.call(LINES, reason);
}

/** triesLeft is the server's own count of tries; it is the only number ever added to a line. */
export function bankMessage(reason: string, o: { triesLeft?: number } = {}): string {
  const base = hasMessage(reason) ? LINES[reason] : `Something went wrong. Nothing was sent. ${BACK}`;
  if ((reason === "wrong_code" || reason === "wrong") && typeof o.triesLeft === "number" && Number.isInteger(o.triesLeft)) {
    const n = o.triesLeft;
    if (n <= 0) return `${base} No tries left. ${BACK}`;
    const again = reason === "wrong" ? "Type your PIN again, then press Enter." : AGAIN;
    return `${base} You have ${n} ${n === 1 ? "try" : "tries"} left. ${again}`;
  }
  if (reason === "wrong_code") return `${base} ${AGAIN}`;
  if (reason === "wrong") return `${base} Type your PIN again, then press Enter.`;
  return base;
}
