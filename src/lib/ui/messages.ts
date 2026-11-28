// Fixed sentences for approval results. Success speaks the server's own template sentence.
type Result = { ok: true; spoken: string } | { ok: false; reason: string; triesLeft?: number; resetsOn?: string };

const FIXED: Record<string, string> = {
  locked: "Too many wrong tries. Payments are locked for 15 minutes. Nothing was sent.",
  tap_not_enough: "A tap is not enough. Type your PIN to approve.",
  server_not_set_up: "The approval server is not set up yet. Nothing was sent.",
  no_pin_set: "You have not set a PIN yet. Please set one first.",
  not_found: "That payment has expired or was cancelled. Nothing was sent. Please start again.",
  bad_challenge: "That approval has expired. Nothing was sent. Please start again.",
  bad_passkey: "Fingerprint did not work. You can try again or type your PIN.",
  bad_registration: "I could not save your fingerprint. Nothing was changed. You can still use your PIN.",
  no_pending: "That fingerprint set-up expired. Nothing was changed. You can still use your PIN.",
  too_many: "You already have the most fingerprints saved. Nothing was changed.",
  bad_pin: "A PIN has 4 to 6 digits.",
  unreachable: "I could not reach the approval server. Nothing was sent. Please try again.",
  wallet_not_connected: "First, connect your wallet once and set a weekly spending limit.",
  over_cap: "That is more than the weekly limit you set in your wallet. Nothing was sent.",
  over_app_limit: "That is more than the weekly limit you set in Pay Alone. Nothing was sent.",
  over_wallet_limit: "That is more than the weekly limit in your wallet. Nothing was changed.",
  unsupported_asset: "I cannot set a limit for this wallet's currency. Nothing was changed.",
  bad_amount: "I could not use that amount. Nothing was changed.",
  quote_failed: "The wallet could not price this payment. Nothing was sent. Please try again.",
  payment_failed: "The wallet could not send it. Nothing was sent. Please try again.",
  request_gone: "That payment request is no longer there. Nothing was sent.",
  request_expired: "That payment request has run out of time. Nothing was sent. Ask the shop to send it again.",
  request_closed: "That payment request is already finished. Nothing was sent.",
  judge_over_payment: "The judge wallet allows up to $20 per payment. Nothing was sent.",
  judge_user_day: "The judge wallet allows 5 payments a day for each person. Nothing was sent.",
  judge_hour: "The shared judge wallet is busy right now. Please try again in a little while. Nothing was sent.",
  signed_out: "You are signed out. Please reload the page. Nothing was sent.",
};

export function approvalMessage(r: Result): string {
  if (r.ok) return r.spoken;
  if (r.reason === "wrong") return `That PIN is not right. You have ${r.triesLeft} tries left. Type it again, or say no to cancel.`;
  if (r.reason === "judge_week") return `The shared judge wallet has used its weekly limit.${r.resetsOn ? ` It resets on ${r.resetsOn}.` : ""} Nothing was sent.`;
  return FIXED[r.reason] ?? "Something went wrong. Nothing was sent.";
}
