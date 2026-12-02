// Builds the bank rail for the routes, or null when it is not set up. Server side only.
// SANDBOX ONLY for now: any other bank address is refused, so no real naira can move until this is
// changed on purpose in a later reviewed change.
import { safeHavenFromEnv } from "../rails/safehaven";
import type { Store } from "../store";
import type { BankDeps } from "./bankpay";
import { storedPasskeys } from "./passkeystore";

export function bankDepsFromEnv(env: Record<string, string | undefined>, store: Store, baseUrl: string): BankDeps | null {
  if (env.SAFEHAVEN_BASE_URL !== "https://api.sandbox.safehavenmfb.com") return null;
  const debit = env.SAFEHAVEN_DEBIT_ACCOUNT;
  if (!debit || !/^\d{10}$/.test(debit)) return null;
  const rail = safeHavenFromEnv(env);
  if (!rail) return null;
  return {
    store,
    baseUrl,
    limitMinor: Number(env.VOICE_LIMIT_MINOR ?? 5_000_000),
    rail,
    debitAccount: debit,
    passkeys: (userId) => storedPasskeys(store, userId),
  };
}
