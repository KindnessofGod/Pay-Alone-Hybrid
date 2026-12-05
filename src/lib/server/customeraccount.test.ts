import { beforeAll, describe, expect, it } from "vitest";
import { MemoryStore } from "../store/memory";
import { SafeHavenError } from "../rails/safehaven";
import { CONSENT_VERSION, consentText, customerAccountOf, finishOpenAccount, startOpenAccount, type AccountDeps } from "./customeraccount";

beforeAll(() => {
  process.env.APP_SECRET = "test-secret-test-secret-test-secret-1234";
});

const BVN = "22212345678";
function fake(over: Partial<AccountDeps["rail"]> = {}) {
  const calls: Record<string, any[]> = { init: [], validate: [], create: [] };
  const rail: AccountDeps["rail"] = {
    initiateVerification: async (a) => (calls.init.push(a), { verificationId: "ver1" }),
    validateVerification: async (a) => (calls.validate.push(a), { firstName: "Ada", lastName: "Obi" }),
    createSubAccount: async (a) => (calls.create.push(a), { accountId: "acc1", accountNumber: "0123456780", accountName: "IKAN GROWTH / ADA OBI" }),
    ...over,
  };
  return { rail, calls };
}
function deps(rail: AccountDeps["rail"], over: Partial<AccountDeps> = {}): AccountDeps {
  return { store: new MemoryStore(), rail, mode: "sandbox", businessAccount: "0100000001", baseUrl: "https://usepayalone.tech", ...over };
}
const startBody = { consent: CONSENT_VERSION, idType: "BVN", idNumber: BVN, phone: "08031234567", email: "ada@example.com" };

describe("consent", () => {
  it("says the bank holds the money in the customer's own name, Pay Alone never holds it, the daily limit, and how to get help", () => {
    const t = consentText({ supportNumber: "0810 301 6096" });
    expect(t).toContain("Safe Haven Microfinance Bank");
    expect(t).toContain("your own name");
    expect(t).toContain("Pay Alone never holds your money");
    expect(t).toContain("50,000 naira a day");
    expect(t).toContain("0810 301 6096");
    expect(t).toMatch(/press 1/i);
  });
  it("nothing starts without the current consent", async () => {
    const { rail, calls } = fake();
    const d = deps(rail);
    expect(await startOpenAccount(d, "u1", { ...startBody, consent: undefined })).toMatchObject({ ok: false, reason: "consent_needed" });
    expect(await startOpenAccount(d, "u1", { ...startBody, consent: "old" })).toMatchObject({ ok: false, reason: "consent_needed" });
    expect(calls.init).toHaveLength(0);
  });
});

describe("open an account: start", () => {
  it("checks the identity number with the bank (fee from our business account) and asks for the code", async () => {
    const { rail, calls } = fake();
    const d = deps(rail);
    const r = await startOpenAccount(d, "u1", startBody);
    expect(r).toMatchObject({ ok: true });
    expect(calls.init).toEqual([{ type: "BVN", number: BVN, debitAccountNumber: "0100000001" }]);
    if (r.ok) expect(r.spoken).toMatch(/code/i);
  });
  it("refuses bad input before any bank call", async () => {
    const { rail, calls } = fake();
    const d = deps(rail);
    for (const b of [{ idType: "CAC" }, { idNumber: "123" }, { idNumber: "2221234567a" }, { phone: "0803" }, { phone: "+2348031234567" }, { email: "nope" }])
      expect(await startOpenAccount(d, "u1", { ...startBody, ...b })).toMatchObject({ ok: false });
    expect(calls.init).toHaveLength(0);
  });
  it("no email: refused unless the owner set a no-inbox domain (decided with Safe Haven)", async () => {
    const { rail } = fake();
    expect(await startOpenAccount(deps(rail), "u1", { ...startBody, email: "" })).toMatchObject({ ok: false, reason: "email_needed" });
    const d2 = deps(rail, { noEmailDomain: "noinbox.payalone.tech" });
    expect(await startOpenAccount(d2, "u1", { ...startBody, email: "" })).toMatchObject({ ok: true });
  });
  it("one account per person: refuses if this user already has one, or if the identity number is already used by another user", async () => {
    const { rail } = fake();
    const d = deps(rail);
    await startOpenAccount(d, "u1", startBody);
    await finishOpenAccount(d, "u1", { otp: "123456", idNumber: BVN });
    expect(await startOpenAccount(d, "u1", startBody)).toMatchObject({ ok: false, reason: "already_open" });
    expect(await startOpenAccount(d, "u2", startBody)).toMatchObject({ ok: false, reason: "identity_in_use" });
  });
  it("at most 3 identity checks a day per user (each one costs a fee)", async () => {
    const { rail, calls } = fake();
    const d = deps(rail);
    for (let i = 0; i < 3; i++) expect(await startOpenAccount(d, "u1", startBody)).toMatchObject({ ok: true });
    expect(await startOpenAccount(d, "u1", startBody)).toMatchObject({ ok: false, reason: "too_many_checks" });
    expect(calls.init).toHaveLength(3);
  });
  it("the bank refusing or unreachable is said plainly", async () => {
    const d1 = deps(fake({ initiateVerification: async () => { throw new SafeHavenError("rejected", "x"); } }).rail);
    expect(await startOpenAccount(d1, "u1", startBody)).toMatchObject({ ok: false, reason: "identity_not_found" });
    const d2 = deps(fake({ initiateVerification: async () => { throw new SafeHavenError("unreachable", "x"); } }).rail);
    expect(await startOpenAccount(d2, "u1", startBody)).toMatchObject({ ok: false, reason: "bank_unreachable" });
  });
});

describe("open an account: finish", () => {
  it("validates the code, opens the account in the customer's own name with no sweep, and reads the number back from OUR template", async () => {
    const { rail, calls } = fake();
    const d = deps(rail);
    await startOpenAccount(d, "u1", startBody);
    const r = await finishOpenAccount(d, "u1", { otp: "123456", idNumber: BVN });
    expect(r).toMatchObject({ ok: true, accountNumber: "0123456780" });
    expect(calls.validate).toEqual([{ verificationId: "ver1", type: "BVN", otp: "123456" }]);
    expect(calls.create[0]).toMatchObject({ phoneNumber: "+2348031234567", emailAddress: "ada@example.com", identityType: "BVN", identityNumber: BVN, identityId: "ver1" });
    expect(calls.create[0].externalReference).toMatch(/^pa_/);
    if (r.ok) {
      expect(r.spoken).toContain("0 1 2 3 4 5 6 7 8 0");
      expect(r.spoken).toContain("Safe Haven Microfinance Bank");
      expect(r.spoken).toContain("sandbox");
    }
  });
  it("stores only: account id and number, last 4 of the identity number, verification id, mode. Never the full number, code or phone", async () => {
    const { rail } = fake();
    const d = deps(rail);
    await startOpenAccount(d, "u1", startBody);
    await finishOpenAccount(d, "u1", { otp: "123456", idNumber: BVN });
    const acct = await customerAccountOf(d.store, "u1");
    expect(acct).toMatchObject({ accountId: "acc1", accountNumber: "0123456780", idLast4: "5678", idType: "BVN", verificationId: "ver1", mode: "sandbox" });
    const everything = JSON.stringify((d.store as any).data ? [...(d.store as any).data.entries()].map(([k, v]: any) => [k, [...v.entries()]]) : {});
    expect(everything).not.toContain(BVN);
    expect(everything).not.toContain("123456\"");
    expect(everything).not.toContain("8031234567");
  });
  it("a live account is never mixed with a sandbox one", async () => {
    const { rail } = fake();
    const d = deps(rail);
    await startOpenAccount(d, "u1", startBody);
    await finishOpenAccount(d, "u1", { otp: "123456", idNumber: BVN });
    expect(await customerAccountOf(d.store, "u1", "live")).toBeNull();
    expect(await customerAccountOf(d.store, "u1", "sandbox")).not.toBeNull();
  });
  it("the identity number at finish must be the same one that was checked", async () => {
    const { rail, calls } = fake();
    const d = deps(rail);
    await startOpenAccount(d, "u1", startBody);
    expect(await finishOpenAccount(d, "u1", { otp: "123456", idNumber: "22299999999" })).toMatchObject({ ok: false, reason: "start_again" });
    expect(calls.create).toHaveLength(0);
  });
  it("a wrong code says how many tries are left; after 5 the start is cancelled", async () => {
    const { rail } = fake({ validateVerification: async () => { throw new SafeHavenError("rejected", "Invalid OTP."); } });
    const d = deps(rail);
    await startOpenAccount(d, "u1", startBody);
    for (let i = 4; i >= 1; i--) expect(await finishOpenAccount(d, "u1", { otp: "111111", idNumber: BVN })).toMatchObject({ ok: false, reason: "wrong_code", triesLeft: i });
    expect(await finishOpenAccount(d, "u1", { otp: "111111", idNumber: BVN })).toMatchObject({ ok: false, reason: "start_again" });
    expect(await finishOpenAccount(d, "u1", { otp: "111111", idNumber: BVN })).toMatchObject({ ok: false, reason: "start_again" });
  });
  it("an expired start (over 15 minutes) must begin again", async () => {
    let t = 1_000_000;
    const { rail } = fake();
    const d = deps(rail, { now: () => t });
    await startOpenAccount(d, "u1", startBody);
    t += 15 * 60_000 + 1;
    expect(await finishOpenAccount(d, "u1", { otp: "123456", idNumber: BVN })).toMatchObject({ ok: false, reason: "start_again" });
  });
  it("a lost answer while opening: not retried blindly; marked for the owner to check", async () => {
    const { rail, calls } = fake({ createSubAccount: async () => { throw new SafeHavenError("outcome_unknown", "lost"); } });
    const d = deps(rail);
    await startOpenAccount(d, "u1", startBody);
    expect(await finishOpenAccount(d, "u1", { otp: "123456", idNumber: BVN })).toMatchObject({ ok: false, reason: "outcome_unknown" });
    expect(await finishOpenAccount(d, "u1", { otp: "123456", idNumber: BVN })).toMatchObject({ ok: false, reason: "being_checked" });
    expect(await startOpenAccount(d, "u1", startBody)).toMatchObject({ ok: false, reason: "being_checked" });
  });
});
