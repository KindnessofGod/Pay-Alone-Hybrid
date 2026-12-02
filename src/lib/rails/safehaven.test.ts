import { generateKeyPairSync, createVerify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createSafeHaven, koboToNaira, SafeHavenError } from "./safehaven";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

type Call = { url: string; init: RequestInit };
function fakeFetch(routes: Record<string, (body: any, headers: Record<string, string>) => unknown>) {
  const calls: Call[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const path = new URL(url).pathname;
    const route = routes[path];
    if (!route) return new Response(JSON.stringify({ statusCode: 404, message: "no route" }), { status: 404 });
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    return new Response(JSON.stringify(route(body, init.headers as Record<string, string>)), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

const tokenRoute = () => ({ access_token: "tok1", ibs_client_id: "ibs9", expires_in: 3600 });

function make(routes: Record<string, (b: any, h: Record<string, string>) => unknown>, now = () => 1_700_000_000_000) {
  const f = fakeFetch({ "/oauth2/token": tokenRoute, ...routes });
  const sh = createSafeHaven({
    baseUrl: "https://api.sandbox.safehavenmfb.com",
    clientId: "client-1",
    issuer: "https://payalone.tech",
    privateKeyPem: privateKey,
    fetch: f.fetchFn,
    now,
  });
  return { sh, ...f };
}

describe("koboToNaira: integer kobo to the naira string Safe Haven wants, no floats", () => {
  it("formats", () => {
    expect(koboToNaira(150050n)).toBe("1500.50");
    expect(koboToNaira(100n)).toBe("1.00");
    expect(koboToNaira(5n)).toBe("0.05");
    expect(koboToNaira(2000000n)).toBe("20000.00");
  });
  it("refuses zero and negatives", () => {
    expect(() => koboToNaira(0n)).toThrow();
    expect(() => koboToNaira(-1n)).toThrow();
  });
});

describe("token", () => {
  it("sends a client assertion signed RS256 with the right claims, and caches the token", async () => {
    const { sh, calls } = make({ "/transfers/name-enquiry": () => ({ statusCode: 200, data: { sessionId: "S1", accountName: "TUNDE A", accountNumber: "0123456789", bankCode: "058" } }) });
    await sh.nameEnquiry({ bankCode: "058", accountNumber: "0123456789" });
    await sh.nameEnquiry({ bankCode: "058", accountNumber: "0123456789" });
    const tokenCalls = calls.filter((c) => c.url.endsWith("/oauth2/token"));
    expect(tokenCalls).toHaveLength(1);
    const body = JSON.parse(String(tokenCalls[0].init.body));
    expect(body.grant_type).toBe("client_credentials");
    expect(body.client_id).toBe("client-1");
    expect(body.client_assertion_type).toBe("urn:ietf:params:oauth:client-assertion-type:jwt-bearer");
    const [h, p, sig] = body.client_assertion.split(".");
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    const claims = JSON.parse(Buffer.from(p, "base64url").toString());
    expect(claims).toMatchObject({ iss: "https://payalone.tech", sub: "client-1", aud: "https://api.sandbox.safehavenmfb.com" });
    expect(claims.iat).toBe(1_700_000_000);
    expect(claims.exp).toBeGreaterThan(claims.iat);
    expect(Number.isInteger(claims.iat) && Number.isInteger(claims.exp)).toBe(true);
    const v = createVerify("RSA-SHA256");
    v.update(`${h}.${p}`);
    expect(v.verify(publicKey, Buffer.from(sig, "base64url"))).toBe(true);
  });

  it("uses Bearer token and the ClientID header on API calls", async () => {
    const { sh, calls } = make({ "/transfers/name-enquiry": () => ({ statusCode: 200, data: { sessionId: "S1", accountName: "X", accountNumber: "1", bankCode: "058" } }) });
    await sh.nameEnquiry({ bankCode: "058", accountNumber: "0123456789" });
    const h = calls[1].init.headers as Record<string, string>;
    expect(h.Authorization).toBe("Bearer tok1");
    expect(h.ClientID).toBe("ibs9");
  });

  it("refreshes after it expires", async () => {
    let t = 1_700_000_000_000;
    const { sh, calls } = make({ "/transfers/name-enquiry": () => ({ statusCode: 200, data: { sessionId: "S", accountName: "X", accountNumber: "1", bankCode: "058" } }) }, () => t);
    await sh.nameEnquiry({ bankCode: "058", accountNumber: "0123456789" });
    t += 3_600_000;
    await sh.nameEnquiry({ bankCode: "058", accountNumber: "0123456789" });
    expect(calls.filter((c) => c.url.endsWith("/oauth2/token"))).toHaveLength(2);
  });
});

describe("name enquiry", () => {
  it("returns the name the bank reports and the session id", async () => {
    const { sh } = make({ "/transfers/name-enquiry": (b) => ({ statusCode: 200, data: { sessionId: "S77", accountName: "TUNDE ADEYEMI", accountNumber: b.accountNumber, bankCode: b.bankCode } }) });
    expect(await sh.nameEnquiry({ bankCode: "058", accountNumber: "0123456789" })).toEqual({ accountName: "TUNDE ADEYEMI", sessionId: "S77", accountNumber: "0123456789", bankCode: "058" });
  });
  it("rejects malformed account numbers before any network call", async () => {
    const { sh, calls } = make({});
    await expect(sh.nameEnquiry({ bankCode: "058", accountNumber: "12345" })).rejects.toMatchObject({ kind: "invalid_request" });
    expect(calls).toHaveLength(0);
  });
  it("reads statusCode in the body: HTTP 200 with statusCode 400 is a failure", async () => {
    const { sh } = make({ "/transfers/name-enquiry": () => ({ statusCode: 400, message: "Invalid account" }) });
    await expect(sh.nameEnquiry({ bankCode: "058", accountNumber: "0123456789" })).rejects.toBeInstanceOf(SafeHavenError);
  });
});

describe("transfer", () => {
  const args = { debitAccountNumber: "9000000001", beneficiaryBankCode: "058", beneficiaryAccountNumber: "0123456789", amountKobo: 150050n, nameEnquiryReference: "S77", paymentReference: "pa-req-1", narration: "Pay Alone" };

  it("sends naira as a number from integer kobo, with the name-enquiry session and our reference", async () => {
    let seen: any;
    const { sh } = make({ "/transfers": (b) => ((seen = b), { statusCode: 200, message: "Approved or completed successfully", data: { sessionId: "NIP1", status: "Completed", paymentReference: b.paymentReference } }) });
    const r = await sh.transfer(args);
    expect(seen).toMatchObject({ nameEnquiryReference: "S77", debitAccountNumber: "9000000001", beneficiaryBankCode: "058", beneficiaryAccountNumber: "0123456789", amount: 1500.5, paymentReference: "pa-req-1", saveBeneficiary: false });
    expect(r).toMatchObject({ state: "completed", sessionId: "NIP1", paymentReference: "pa-req-1" });
  });

  it("202 Processing is NOT a failure and is never resent: it comes back as processing", async () => {
    const { sh, calls } = make({ "/transfers": (b) => ({ statusCode: 202, message: "Processing", data: { sessionId: "NIP2", status: "Processing", paymentReference: b.paymentReference } }) });
    const r = await sh.transfer(args);
    expect(r.state).toBe("processing");
    expect(calls.filter((c) => new URL(c.url).pathname === "/transfers")).toHaveLength(1);
  });

  it("a failed transfer is a failed state with the bank's reason", async () => {
    const { sh } = make({ "/transfers": () => ({ statusCode: 400, responseCode: "51", message: "No sufficient funds" }) });
    await expect(sh.transfer(args)).rejects.toMatchObject({ kind: "rejected", detail: expect.stringContaining("No sufficient funds") });
  });

  it("a network error during a transfer is 'unknown', so the caller checks status and never resends", async () => {
    const f = fakeFetch({ "/oauth2/token": tokenRoute });
    const boom = (async (url: string, init: RequestInit) => {
      if (url.endsWith("/transfers")) throw new Error("socket hang up");
      return f.fetchFn(url, init);
    }) as unknown as typeof fetch;
    const sh = createSafeHaven({ baseUrl: "https://api.sandbox.safehavenmfb.com", clientId: "c", issuer: "https://payalone.tech", privateKeyPem: privateKey, fetch: boom, now: () => 1_700_000_000_000 });
    await expect(sh.transfer(args)).rejects.toMatchObject({ kind: "outcome_unknown" });
  });

  it("refuses bad input before any network call: zero, missing reference, bad account", async () => {
    const { sh, calls } = make({});
    await expect(sh.transfer({ ...args, amountKobo: 0n })).rejects.toMatchObject({ kind: "invalid_request" });
    await expect(sh.transfer({ ...args, paymentReference: "" })).rejects.toMatchObject({ kind: "invalid_request" });
    await expect(sh.transfer({ ...args, beneficiaryAccountNumber: "abc" })).rejects.toMatchObject({ kind: "invalid_request" });
    expect(calls).toHaveLength(0);
  });
});

describe("transferStatus", () => {
  it.each([
    ["Completed", false, "completed"],
    ["Processing", false, "processing"],
    ["Created", false, "processing"],
    ["Failed", false, "failed"],
    ["Reversed", true, "reversed"],
  ])("maps %s to %s", async (status, isReversed, state) => {
    const { sh } = make({ "/transfers/status": () => ({ statusCode: 200, data: { status, isReversed, sessionId: "NIP1", paymentReference: "pa-req-1", amount: 1500.5 } }) });
    expect(await sh.transferStatus({ paymentReference: "pa-req-1" })).toMatchObject({ state });
  });
  it("an unknown status is treated as processing, never as success", async () => {
    const { sh } = make({ "/transfers/status": () => ({ statusCode: 200, data: { status: "Weird" } }) });
    expect((await sh.transferStatus({ paymentReference: "x" })).state).toBe("processing");
  });
});

describe("no secrets leak", () => {
  it("errors never contain the private key or the access token", async () => {
    const { sh } = make({ "/transfers/name-enquiry": () => ({ statusCode: 400, message: "bad" }) });
    try {
      await sh.nameEnquiry({ bankCode: "058", accountNumber: "0123456789" });
    } catch (e) {
      const s = JSON.stringify(e) + String((e as Error).message) + String((e as Error).stack);
      expect(s).not.toContain("PRIVATE KEY");
      expect(s).not.toContain("tok1");
    }
  });
});

describe("safeHavenFromEnv", () => {
  it("is null unless all four settings exist, so the app stays simulated", async () => {
    const { safeHavenFromEnv } = await import("./safehaven");
    expect(safeHavenFromEnv({})).toBeNull();
    expect(safeHavenFromEnv({ SAFEHAVEN_BASE_URL: "x", SAFEHAVEN_CLIENT_ID: "y", SAFEHAVEN_ISSUER: "z" })).toBeNull();
    expect(safeHavenFromEnv({ SAFEHAVEN_BASE_URL: "https://a", SAFEHAVEN_CLIENT_ID: "y", SAFEHAVEN_ISSUER: "z", SAFEHAVEN_PRIVATE_KEY: "k" })).not.toBeNull();
  });
});
