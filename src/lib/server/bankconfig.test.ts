import { describe, expect, it } from "vitest";
import { bankDepsFromEnv } from "./bankconfig";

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
