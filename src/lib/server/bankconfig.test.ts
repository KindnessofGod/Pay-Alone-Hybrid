import { describe, expect, it } from "vitest";
import { accountDepsFromEnv, bankDepsFromEnv } from "./bankconfig";

const store = {} as never;
const ok = { SAFEHAVEN_BASE_URL: "https://api.sandbox.safehavenmfb.com", SAFEHAVEN_CLIENT_ID: "c", SAFEHAVEN_ISSUER: "https://payalone.tech", SAFEHAVEN_PRIVATE_KEY: "k", SAFEHAVEN_DEBIT_ACCOUNT: "9000000001" };

describe("bank rail config", () => {
  it("is null when anything is missing", () => {
    expect(bankDepsFromEnv({}, store, "https://x")).toBeNull();
    expect(bankDepsFromEnv({ ...ok, SAFEHAVEN_DEBIT_ACCOUNT: undefined }, store, "https://x")).toBeNull();
    expect(bankDepsFromEnv({ ...ok, SAFEHAVEN_PRIVATE_KEY: undefined }, store, "https://x")).toBeNull();
  });
  it("refuses anything that is not the sandbox, so no real naira can move yet", () => {
    expect(bankDepsFromEnv({ ...ok, SAFEHAVEN_BASE_URL: "https://api.safehavenmfb.com" }, store, "https://x")).toBeNull();
    expect(bankDepsFromEnv({ ...ok, SAFEHAVEN_BASE_URL: "https://sandbox.evil.com" }, store, "https://x")).toBeNull();
  });
  it("is built for the sandbox with a valid debit account only", () => {
    expect(bankDepsFromEnv(ok, store, "https://x")).not.toBeNull();
    expect(bankDepsFromEnv({ ...ok, SAFEHAVEN_DEBIT_ACCOUNT: "12" }, store, "https://x")).toBeNull();
  });
});

describe("live (real money) config", () => {
  const live = { ...ok, SAFEHAVEN_BASE_URL: "https://api.safehavenmfb.com", REAL_MONEY_ENABLED: "true", SAFEHAVEN_BUSINESS_ACCOUNT: "0100000001" };
  it("needs the production address, REAL_MONEY_ENABLED=true and our business account", () => {
    expect(bankDepsFromEnv(live, store, "https://x")).not.toBeNull();
    expect(bankDepsFromEnv({ ...live, REAL_MONEY_ENABLED: "1" }, store, "https://x")).toBeNull();
    expect(bankDepsFromEnv({ ...live, SAFEHAVEN_BUSINESS_ACCOUNT: undefined }, store, "https://x")).toBeNull();
  });
  it("live never uses a shared debit account: money can only leave a customer's own account", () => {
    const d = bankDepsFromEnv(live, store, "https://x");
    expect(d?.mode).toBe("live");
    expect(d?.debitAccount).toBeUndefined();
    expect(typeof d?.gate).toBe("function");
    expect(d?.env).toBeDefined();
  });
  it("sandbox keeps its shared play account and is labelled sandbox", () => {
    expect(bankDepsFromEnv(ok, store, "https://x")?.mode).toBe("sandbox");
  });
  it("account opening: fee from our business account (sandbox may use the debit account), secret webhook path when set", () => {
    const a = accountDepsFromEnv({ ...live, SAFEHAVEN_WEBHOOK_SECRET: "w".repeat(32) }, store, "https://usepayalone.tech");
    expect(a).toMatchObject({ mode: "live", businessAccount: "0100000001", callbackUrl: `https://usepayalone.tech/api/bank/webhook/${"w".repeat(32)}` });
    expect(accountDepsFromEnv(ok, store, "https://x")).toMatchObject({ mode: "sandbox", businessAccount: "9000000001" });
    expect(accountDepsFromEnv({ ...live, SAFEHAVEN_WEBHOOK_SECRET: "short" }, store, "https://x")?.callbackUrl).toBeUndefined();
    expect(accountDepsFromEnv({ ...live, REAL_MONEY_ENABLED: undefined }, store, "https://x")).toBeNull();
  });
});
