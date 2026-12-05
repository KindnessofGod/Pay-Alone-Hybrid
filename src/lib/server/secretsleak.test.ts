// Security gate (CLAUDE.md 15, extended): the PIN, the identity number (Bank Verification Number / National
// Identification Number) and the one-time code never appear in logs, stored state, answers to the browser, or any
// network call other than to Safe Haven itself. Runs the real flows end to end against the real Safe Haven client
// with a fake network.
import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MemoryStore } from "../store/memory";
import { createSafeHaven } from "../rails/safehaven";
import { finishOpenAccount, startOpenAccount, CONSENT_VERSION } from "./customeraccount";
import { finishBankPayment, startBankPayment } from "./bankpay";
import { finishBill, startBill } from "./billpay";
import { setUserPin } from "./payflow";

const PIN = "4826";
const IDNUM = "22298765431";
const OTP = "731905";
const SH = "https://api.sandbox.safehavenmfb.com";
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });

beforeAll(() => {
  process.env.APP_SECRET = "test-secret-test-secret-test-secret-1234";
});
afterEach(() => vi.restoreAllMocks());

function network() {
  const sent: { url: string; body: string }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    const body = String(init.body ?? "");
    sent.push({ url, body });
    const p = new URL(url).pathname;
    const ok = (data: unknown) => new Response(JSON.stringify({ statusCode: 200, data }));
    if (p === "/oauth2/token") return new Response(JSON.stringify({ access_token: "t", ibs_client_id: "c", expires_in: 3600 }));
    // The bank echoes the identity number back in its answers; it must not travel further.
    if (p === "/identity/v2") return ok({ _id: "ver1", identityNumber: IDNUM });
    if (p === "/identity/v2/validate") return ok({ _id: "ver1", identityNumber: IDNUM, providerResponse: { firstName: "Ada", lastName: "Obi", bvn: IDNUM } });
    if (p === "/accounts/v2/subaccount") return ok({ _id: "acc1", accountNumber: "0123456780", accountName: "X / ADA OBI", bvn: IDNUM });
    if (p === "/transfers/name-enquiry") return ok({ sessionId: "S1", accountName: "TUNDE", accountNumber: "0123456789", bankCode: "058" });
    if (p === "/transfers") return ok({ status: "Completed", sessionId: "N1" });
    if (p === "/vas/services") return ok([{ _id: "sA", name: "Airtime", identifier: "AIRTIME" }]);
    if (p === "/vas/service/sA/service-categories") return ok([{ _id: "cM", name: "MTN", identifier: "MTN" }]);
    if (p === "/vas/pay/airtime") return ok({ id: "v1", status: "successful" });
    return new Response(JSON.stringify({ statusCode: 404 }));
  }) as unknown as typeof fetch;
  return { sent, f };
}

describe("PIN, identity number and one-time code never leak", () => {
  it("through account opening, a bank payment and a bill", async () => {
    const logs: string[] = [];
    for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(" ")));
    const { sent, f } = network();
    const rail = createSafeHaven({ baseUrl: SH, clientId: "c", issuer: "https://payalone.tech", privateKeyPem: privateKey, fetch: f });
    const store = new MemoryStore();
    const answers: unknown[] = [];
    const base = { store, baseUrl: "https://usepayalone.tech", mode: "sandbox" as const };

    await setUserPin({ store } as any, "u1", { pin: PIN });
    const acctDeps = { ...base, rail, businessAccount: "0100000001" };
    answers.push(await startOpenAccount(acctDeps, "u1", { consent: CONSENT_VERSION, idType: "BVN", idNumber: IDNUM, phone: "08031234567", email: "ada@example.com" }));
    answers.push(await finishOpenAccount(acctDeps, "u1", { otp: OTP, idNumber: IDNUM }));
    answers.push(await finishOpenAccount(acctDeps, "u1", { otp: OTP, idNumber: IDNUM })); // a second try: still nothing leaks

    const bankDeps = { ...base, limitMinor: 5_000_000, rail, env: {}, gate: async () => ({ ok: true as const, mode: "sandbox" as const }) };
    const s = await startBankPayment(bankDeps, "u1", { bankCode: "058", accountNumber: "0123456789", amountMinor: "10000" });
    answers.push(s);
    if (s.ok) answers.push(await finishBankPayment(bankDeps, "u1", { requestId: s.requestId, proof: { method: "pin", challenge: s.challenge, pin: PIN }, newPayeeConfirmed: true }));
    const b = await startBill({ ...bankDeps, vas: rail }, "u1", { kind: "airtime", categoryId: "cM", amountMinor: "10000", phone: "08031234567" });
    answers.push(b);
    if (b.ok) answers.push(await finishBill({ ...bankDeps, vas: rail }, "u1", { requestId: b.requestId, proof: { method: "pin", challenge: b.challenge, pin: PIN } }));
    expect(answers.filter((a: any) => a.ok).length).toBeGreaterThanOrEqual(5);

    const stored = JSON.stringify([...(store as any).data.entries()].map(([k, v]: any) => [k, [...v.entries()]]));
    const said = JSON.stringify(answers);
    const logged = logs.join("\n");
    for (const secret of [PIN, IDNUM, OTP]) {
      expect(stored, `stored state contains ${secret}`).not.toContain(secret);
      expect(said, `answers contain ${secret}`).not.toContain(secret);
      expect(logged, `logs contain ${secret}`).not.toContain(secret);
    }
    // Only Safe Haven ever receives the identity number and the code, and only on the identity and account calls.
    for (const c of sent) {
      expect(c.url.startsWith(SH + "/")).toBe(true);
      expect(c.body).not.toContain(PIN);
      const p = new URL(c.url).pathname;
      if (c.body.includes(IDNUM)) expect(["/identity/v2", "/accounts/v2/subaccount"]).toContain(p);
      if (c.body.includes(OTP)) expect(p).toBe("/identity/v2/validate");
    }
  });
});
