// Customer accounts, incoming money, statements and bills (VAS) on the Safe Haven rail.
import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createSafeHaven, nairaToKobo, SafeHavenError } from "./safehaven";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });

type Call = { url: string; method: string; body: any };
function make(routes: Record<string, (body: any, url: URL) => unknown>, opts: { throwOn?: string } = {}) {
  const calls: Call[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method: init.method ?? "GET", body });
    if (u.pathname === "/oauth2/token") return new Response(JSON.stringify({ access_token: "t", ibs_client_id: "c", expires_in: 3600 }));
    if (opts.throwOn && u.pathname === opts.throwOn) throw new TypeError("network");
    const r = routes[`${init.method ?? "GET"} ${u.pathname}`];
    if (!r) return new Response(JSON.stringify({ statusCode: 404 }), { status: 404 });
    return new Response(JSON.stringify(r(body, u)));
  }) as unknown as typeof fetch;
  const sh = createSafeHaven({ baseUrl: "https://api.sandbox.safehavenmfb.com", clientId: "c1", issuer: "https://payalone.tech", privateKeyPem: privateKey, fetch: fetchFn });
  return { sh, calls };
}

describe("nairaToKobo: the bank's naira numbers become integer kobo at the edge, never used as floats", () => {
  it("converts", () => {
    expect(nairaToKobo(100)).toBe(10000n);
    expect(nairaToKobo(0.75)).toBe(75n);
    expect(nairaToKobo(12175562.829999998)).toBe(1217556283n);
    expect(nairaToKobo(0)).toBe(0n);
  });
  it("refuses negatives, NaN, strings and infinity", () => {
    for (const v of [-1, NaN, Infinity, "100", null, undefined]) expect(() => nairaToKobo(v as any)).toThrow(SafeHavenError);
  });
});

describe("identity check (Bank Verification Number or National Identification Number)", () => {
  it("initiates with the number and our business account for the fee, and returns only the verification id", async () => {
    const { sh, calls } = make({ "POST /identity/v2": () => ({ statusCode: 200, data: { _id: "ver1", identityNumber: "22200000000", providerResponse: "{\"phoneNumber1\":\"+234\"}" } }) });
    const r = await sh.initiateVerification({ type: "BVN", number: "22200000000", debitAccountNumber: "0100000001" });
    expect(r).toEqual({ verificationId: "ver1" });
    expect(calls[1].body).toEqual({ type: "BVN", number: "22200000000", debitAccountNumber: "0100000001", async: false });
  });
  it("refuses a number that is not 11 digits, and a wrong type, before any network call", async () => {
    const { sh, calls } = make({});
    await expect(sh.initiateVerification({ type: "BVN", number: "123", debitAccountNumber: "0100000001" })).rejects.toMatchObject({ kind: "invalid_request" });
    await expect(sh.initiateVerification({ type: "CAC" as any, number: "22200000000", debitAccountNumber: "0100000001" })).rejects.toMatchObject({ kind: "invalid_request" });
    expect(calls).toHaveLength(0);
  });
  it("the error never carries the identity number", async () => {
    const { sh } = make({ "POST /identity/v2": () => ({ statusCode: 400, message: "Unable to verify identity 22200000000." }) });
    const e = await sh.initiateVerification({ type: "NIN", number: "22200000000", debitAccountNumber: "0100000001" }).catch((x) => x);
    expect(e).toBeInstanceOf(SafeHavenError);
    expect(JSON.stringify({ m: e.message, d: e.detail })).not.toContain("22200000000");
  });
  it("validates with the code and returns only the first and last name", async () => {
    const { sh, calls } = make({ "POST /identity/v2/validate": () => ({ statusCode: 200, data: { _id: "ver1", identityNumber: "22200000000", providerResponse: { firstName: "John", lastName: "Doe", phoneNumber1: "+2348000000000", dateOfBirth: "1990-01-01" } } }) });
    const r = await sh.validateVerification({ verificationId: "ver1", type: "BVN", otp: "123456" });
    expect(r).toEqual({ firstName: "John", lastName: "Doe" });
    expect(calls[1].body).toEqual({ identityId: "ver1", type: "BVN", otp: "123456" });
  });
  it("a wrong code is 'rejected'; a bad code shape is refused before the network", async () => {
    const { sh, calls } = make({ "POST /identity/v2/validate": () => ({ statusCode: 400, message: "Invalid OTP." }) });
    await expect(sh.validateVerification({ verificationId: "ver1", type: "BVN", otp: "123456" })).rejects.toMatchObject({ kind: "rejected" });
    await expect(sh.validateVerification({ verificationId: "ver1", type: "BVN", otp: "12a" })).rejects.toMatchObject({ kind: "invalid_request" });
    expect(calls.filter((c) => c.url.includes("/validate"))).toHaveLength(1);
  });
});

describe("customer account (sub-account in the customer's own name)", () => {
  const ok = () => ({ statusCode: 200, data: { _id: "acc1", accountNumber: "0123456780", accountName: "IKAN GROWTH / JOHN DOE", bvn: "22200000000" } });
  it("creates with autoSweep false, our reference, and the callback, and returns id, number and name only", async () => {
    const { sh, calls } = make({ "POST /accounts/v2/subaccount": ok });
    const r = await sh.createSubAccount({ phoneNumber: "+2348031234567", emailAddress: "a@b.co", externalReference: "pa_u1", identityType: "BVN", identityNumber: "22200000000", identityId: "ver1", callbackUrl: "https://usepayalone.tech/api/bank/webhook/abc" });
    expect(r).toEqual({ accountId: "acc1", accountNumber: "0123456780", accountName: "IKAN GROWTH / JOHN DOE" });
    expect(calls[1].body).toMatchObject({ autoSweep: false, externalReference: "pa_u1", identityType: "BVN", identityId: "ver1", phoneNumber: "+2348031234567" });
    expect(calls[1].body.autoSweepDetails).toBeUndefined();
  });
  it("refuses a phone not in +234 form, and a missing verification id", async () => {
    const { sh, calls } = make({ "POST /accounts/v2/subaccount": ok });
    await expect(sh.createSubAccount({ phoneNumber: "0803", emailAddress: "a@b.co", externalReference: "x", identityType: "BVN", identityNumber: "22200000000", identityId: "ver1" })).rejects.toMatchObject({ kind: "invalid_request" });
    await expect(sh.createSubAccount({ phoneNumber: "+2348031234567", emailAddress: "a@b.co", externalReference: "x", identityType: "BVN", identityNumber: "22200000000", identityId: "" })).rejects.toMatchObject({ kind: "invalid_request" });
    expect(calls).toHaveLength(0);
  });
  it("a lost answer while creating is outcome_unknown (check before trying again)", async () => {
    const { sh } = make({}, { throwOn: "/accounts/v2/subaccount" });
    await expect(sh.createSubAccount({ phoneNumber: "+2348031234567", emailAddress: "a@b.co", externalReference: "x", identityType: "NIN", identityNumber: "22200000000", identityId: "v" })).rejects.toMatchObject({ kind: "outcome_unknown" });
  });
  it("gets an account's balance as integer kobo", async () => {
    const { sh, calls } = make({ "GET /accounts/acc1": () => ({ statusCode: 200, data: { _id: "acc1", accountNumber: "0123456780", accountBalance: 1500.5, status: "Active" } }) });
    expect(await sh.getAccount("acc1")).toEqual({ accountId: "acc1", accountNumber: "0123456780", balanceKobo: 150050n, active: true });
    expect(calls[1].method).toBe("GET");
  });
});

describe("transfers list (incoming-money check and the owner scoreboard)", () => {
  const row = (o: object = {}) => ({ _id: "t1", account: "acc1", type: "Inwards", sessionId: "S1", paymentReference: "P1", status: "Completed", isReversed: false, amount: 5000, fees: 0, debitAccountName: "CHIDI OKAFOR", creditAccountNumber: "0123456780", narration: "x", createdAt: "2026-12-09T10:00:00.000Z", ...o });
  it("passes account, dates (always both), type and page, and normalises rows to kobo", async () => {
    const { sh, calls } = make({ "GET /transfers": () => ({ statusCode: 200, data: [row(), row({ _id: "t2", account: { _id: "acc1" }, amount: 0.5 })], pagination: { pages: 3, page: 0 } }) });
    const r = await sh.listTransfers({ accountId: "acc1", fromDate: "2026-12-09", toDate: "2026-12-10", type: "Inwards", page: 0 });
    const q = new URL(calls[1].url).searchParams;
    expect(Object.fromEntries(q)).toEqual({ accountId: "acc1", fromDate: "2026-12-09", toDate: "2026-12-10", type: "Inwards", page: "0", limit: "100" });
    expect(r.pages).toBe(3);
    expect(r.items[0]).toEqual({ id: "t1", accountId: "acc1", direction: "in", sessionId: "S1", paymentReference: "P1", state: "completed", amountKobo: 500000n, feeKobo: 0n, counterpartyName: "CHIDI OKAFOR", createdAt: "2026-12-09T10:00:00.000Z" });
    expect(r.items[1].accountId).toBe("acc1");
    expect(r.items[1].amountKobo).toBe(50n);
  });
  it("refuses a missing or malformed date (the bank would silently give only this month)", async () => {
    const { sh } = make({});
    await expect(sh.listTransfers({ fromDate: "", toDate: "2026-12-10" } as any)).rejects.toMatchObject({ kind: "invalid_request" });
    await expect(sh.listTransfers({ fromDate: "9/12/2026", toDate: "2026-12-10" })).rejects.toMatchObject({ kind: "invalid_request" });
  });
});

describe("bills (VAS): services, categories, products, verify, purchase, status", () => {
  it("lists services, categories and products in plain shapes, with product prices in kobo", async () => {
    const { sh } = make({
      "GET /vas/services": () => ({ statusCode: 200, data: [{ _id: "s1", name: "Mobile Recharge", identifier: "AIRTIME" }] }),
      "GET /vas/service/s1/service-categories": () => ({ statusCode: 200, data: [{ _id: "c1", name: "MTN", identifier: "MTN", isFixedAmount: false }] }),
      "GET /vas/service-category/c1/products": () => ({ statusCode: 200, data: [{ name: "Gotv Max", bundleCode: "gb3", amount: 7200, duration: "1 month", isAmountFixed: true }] }),
    });
    expect(await sh.vasServices()).toEqual([{ id: "s1", name: "Mobile Recharge", identifier: "AIRTIME" }]);
    expect(await sh.vasCategories("s1")).toEqual([{ id: "c1", name: "MTN", identifier: "MTN", fixedAmount: false }]);
    expect(await sh.vasProducts("c1")).toEqual([{ name: "Gotv Max", bundleCode: "gb3", amountKobo: 720000n, duration: "1 month", fixedAmount: true }]);
  });
  it("refuses ids that could change the path", async () => {
    const { sh, calls } = make({});
    await expect(sh.vasCategories("../accounts")).rejects.toMatchObject({ kind: "invalid_request" });
    await expect(sh.getAccount("a/b")).rejects.toMatchObject({ kind: "invalid_request" });
    expect(calls).toHaveLength(0);
  });
  it("verifies a meter or card and returns the name the provider has, plus vend type and limits in kobo", async () => {
    const { sh, calls } = make({ "POST /vas/verify": () => ({ statusCode: 200, data: { name: "JOHN DOE", vendType: "PREPAID", minVendAmount: 500, maxVendAmount: 1000000, address: "1 Street", meterNo: "01234567891" } }) });
    expect(await sh.vasVerify({ categoryId: "c9", entityNumber: "01234567891" })).toEqual({ name: "JOHN DOE", vendType: "PREPAID", minKobo: 50000n, maxKobo: 100000000n });
    expect(calls[1].body).toEqual({ serviceCategoryId: "c9", entityNumber: "01234567891" });
  });
  it("buys airtime from the given account with our reference; amount sent as naira from integer kobo", async () => {
    const { sh, calls } = make({ "POST /vas/pay/airtime": () => ({ statusCode: 200, data: { id: "v1", reference: "r1", status: "successful" } }) });
    const r = await sh.vasPurchase({ kind: "airtime", categoryId: "c1", amountKobo: 50000n, debitAccountNumber: "0123456780", phoneNumber: "08031234567", externalReference: "vas_1" });
    expect(r).toEqual({ state: "completed", vasId: "v1" });
    expect(calls[1].body).toEqual({ serviceCategoryId: "c1", amount: 500, channel: "WEB", debitAccountNumber: "0123456780", phoneNumber: "08031234567", externalReference: "vas_1" });
  });
  it("data, cable TV and electricity send their own fields", async () => {
    const { sh, calls } = make({
      "POST /vas/pay/data": () => ({ statusCode: 200, data: { id: "v2", status: "processing" } }),
      "POST /vas/pay/cable-tv": () => ({ statusCode: 200, data: { id: "v3", status: "successful" } }),
      "POST /vas/pay/utility": () => ({ statusCode: 200, data: { id: "v4", status: "successful", utilityToken: "1234-5678" } }),
    });
    expect(await sh.vasPurchase({ kind: "data", categoryId: "c1", bundleCode: "d1", amountKobo: 100000n, debitAccountNumber: "0123456780", phoneNumber: "08031234567", externalReference: "a" })).toEqual({ state: "processing", vasId: "v2" });
    expect(calls[1].body).toMatchObject({ bundleCode: "d1", amount: 1000 });
    expect(await sh.vasPurchase({ kind: "cabletv", categoryId: "c2", bundleCode: "gb3", amountKobo: 720000n, debitAccountNumber: "0123456780", cardNumber: "1234567890", externalReference: "b" })).toEqual({ state: "completed", vasId: "v3" });
    expect(calls[2].body).toMatchObject({ cardNumber: "1234567890", bundleCode: "gb3", amount: 7200 });
    expect(await sh.vasPurchase({ kind: "utility", categoryId: "c3", amountKobo: 200000n, debitAccountNumber: "0123456780", meterNumber: "01234567891", vendType: "PREPAID", externalReference: "c" })).toEqual({ state: "completed", vasId: "v4", token: "1234-5678" });
    expect(calls[3].body).toMatchObject({ meterNumber: "01234567891", vendType: "PREPAID", amount: 2000 });
  });
  it("a refusal is rejected; a lost answer is outcome_unknown (never buy again blindly)", async () => {
    const { sh } = make({ "POST /vas/pay/airtime": () => ({ statusCode: 400, message: "Insufficient funds." }) });
    await expect(sh.vasPurchase({ kind: "airtime", categoryId: "c1", amountKobo: 100n, debitAccountNumber: "0123456780", phoneNumber: "08031234567", externalReference: "x" })).rejects.toMatchObject({ kind: "rejected" });
    const b = make({}, { throwOn: "/vas/pay/airtime" });
    await expect(b.sh.vasPurchase({ kind: "airtime", categoryId: "c1", amountKobo: 100n, debitAccountNumber: "0123456780", phoneNumber: "08031234567", externalReference: "x" })).rejects.toMatchObject({ kind: "outcome_unknown" });
  });
  it("reads a purchase's status", async () => {
    const { sh } = make({ "GET /vas/transaction/v1": () => ({ statusCode: 200, data: { _id: "v1", status: "successful", utilityToken: "9" } }) });
    expect(await sh.vasStatus("v1")).toEqual({ state: "completed", vasId: "v1", token: "9" });
  });
});

describe("account statement (the scoreboard's source of truth)", () => {
  it("normalises entries to kobo, credit/debit, service, reversal; both dates required", async () => {
    const { sh, calls } = make({ "GET /accounts/acc1/statement": () => ({ statusCode: 200, data: [{ _id: "e1", type: "Debit", amount: 1500.5, paymentServices: "Transfer", narration: "x", paymentReference: "req_1", transactionDate: "2026-12-09T10:00:00Z", isReversal: false }], pagination: { pages: 1 } }) });
    const r = await sh.statement({ accountId: "acc1", fromDate: "2026-12-09", toDate: "2026-12-10", page: 0 });
    expect(r.items).toEqual([{ id: "e1", direction: "debit", amountKobo: 150050n, service: "Transfer", narration: "x", reference: "req_1", at: "2026-12-09T10:00:00Z", reversal: false }]);
    expect(Object.fromEntries(new URL(calls[1].url).searchParams)).toEqual({ fromDate: "2026-12-09", toDate: "2026-12-10", page: "0", limit: "100" });
    await expect(sh.statement({ accountId: "acc1", fromDate: "", toDate: "2026-12-10" })).rejects.toMatchObject({ kind: "invalid_request" });
  });
});

describe("bank list", () => {
  it("returns name and code, sorted by name, dropping malformed rows", async () => {
    const { sh } = make({ "GET /transfers/banks": () => ({ statusCode: 200, data: [{ name: "STERLING BANK", bankCode: "000001" }, { name: "ACCESS BANK", bankCode: "000014" }, { name: "BAD", bankCode: "x/y" }] }) });
    expect(await sh.bankList()).toEqual([{ name: "ACCESS BANK", code: "000014" }, { name: "STERLING BANK", code: "000001" }]);
  });
});
