// Builds the bank rail for the routes, or null when it is not set up. Server side only.
// Two paths, decided by realmoney.ts:
// - sandbox: SAFEHAVEN_BASE_URL is the sandbox. Play money; payments may leave the shared SAFEHAVEN_DEBIT_ACCOUNT.
// - live:    production address AND REAL_MONEY_ENABLED=true AND our business account set. Money can only leave
//            a customer's own sub-account; there is no shared debit account in live mode.
// Any other address is refused. The kill switch (config/realmoney) is checked on every call through `gate`.
import { safeHavenFromEnv } from "../rails/safehaven";
import type { Store } from "../store";
import type { BankDeps } from "./bankpay";
import type { BillDeps } from "./billpay";
import type { AccountDeps } from "./customeraccount";
import type { IncomingDeps } from "./incoming";
import { storedPasskeys } from "./passkeystore";
import { moneyGate, moneyModeFromEnv } from "./realmoney";

type Env = Record<string, string | undefined>;
const ACCT = /^\d{10}$/;

export function bankDepsFromEnv(env: Env, store: Store, baseUrl: string): BankDeps | null {
  const mode = moneyModeFromEnv(env);
  if (mode === "off") return null;
  const rail = safeHavenFromEnv(env);
  if (!rail) return null;
  const common = {
    store,
    baseUrl,
    limitMinor: Number(env.VOICE_LIMIT_MINOR ?? 5_000_000),
    rail,
    env,
    gate: () => moneyGate(env, store),
    passkeys: (userId: string) => storedPasskeys(store, userId),
  };
  if (mode === "sandbox") {
    const debit = env.SAFEHAVEN_DEBIT_ACCOUNT;
    if (!debit || !ACCT.test(debit)) return null;
    return { ...common, mode, debitAccount: debit };
  }
  if (!env.SAFEHAVEN_BUSINESS_ACCOUNT || !ACCT.test(env.SAFEHAVEN_BUSINESS_ACCOUNT)) return null;
  return { ...common, mode };
}

export const MIN_WEBHOOK_SECRET = 24;

export function webhookSecret(env: Env): string | null {
  const s = env.SAFEHAVEN_WEBHOOK_SECRET;
  return s && s.length >= MIN_WEBHOOK_SECRET && /^[A-Za-z0-9_-]+$/.test(s) ? s : null;
}

export function accountDepsFromEnv(env: Env, store: Store, baseUrl: string): AccountDeps | null {
  const mode = moneyModeFromEnv(env);
  if (mode === "off") return null;
  const rail = safeHavenFromEnv(env);
  if (!rail) return null;
  const business = env.SAFEHAVEN_BUSINESS_ACCOUNT ?? (mode === "sandbox" ? env.SAFEHAVEN_DEBIT_ACCOUNT : undefined);
  if (!business || !ACCT.test(business)) return null;
  const secret = webhookSecret(env);
  return {
    store,
    rail,
    mode,
    businessAccount: business,
    baseUrl,
    ...(secret ? { callbackUrl: `${baseUrl}/api/bank/webhook/${secret}` } : {}),
    ...(env.SAFEHAVEN_NO_EMAIL_DOMAIN ? { noEmailDomain: env.SAFEHAVEN_NO_EMAIL_DOMAIN } : {}),
  };
}

export function incomingDepsFromEnv(env: Env, store: Store): IncomingDeps | null {
  const mode = moneyModeFromEnv(env);
  if (mode === "off") return null;
  const rail = safeHavenFromEnv(env);
  if (!rail) return null;
  return { store, mode, rail };
}

export function vasDepsFromEnv(env: Env, store: Store, baseUrl: string): BillDeps | null {
  const b = bankDepsFromEnv(env, store, baseUrl);
  const rail = safeHavenFromEnv(env);
  if (!b || !rail) return null;
  return { ...b, vas: rail };
}
