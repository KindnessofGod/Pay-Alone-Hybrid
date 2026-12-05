// Safe Haven MFB bank rail (sandbox first). Safe Haven is the licensed holder of the money; Pay Alone
// only sends instructions. Nothing here approves anything: callers must have passed the server-side
// approval (passkey or PIN) before calling transfer(). Amounts come in as integer kobo (bigint).
// Docs: https://safehavenmfb.readme.io  (auth = OAuth2 client credentials with a signed JWT assertion)
import { createSign } from "node:crypto";

export type RailErrorKind =
  | "invalid_request" // refused before any network call
  | "unreachable" // could not reach the bank, nothing was sent for a read call
  | "rejected" // the bank said no (bad account, no funds, ...)
  | "outcome_unknown"; // a transfer was sent and we do not know the result: check status, NEVER resend

export class SafeHavenError extends Error {
  constructor(
    public kind: RailErrorKind,
    message: string,
    public detail?: string,
  ) {
    super(message);
    this.name = "SafeHavenError";
  }
}

/** Integer kobo to the naira amount as a decimal string, e.g. 150050n -> "1500.50". No floats. */
export function koboToNaira(kobo: bigint): string {
  if (typeof kobo !== "bigint" || kobo <= 0n) throw new SafeHavenError("invalid_request", "Amount must be a positive whole number of kobo.");
  const s = kobo.toString().padStart(3, "0");
  return `${s.slice(0, -2)}.${s.slice(-2)}`;
}

/**
 * The bank reports naira as JSON numbers (e.g. 12175562.829999998). Turned into integer kobo here, at the edge,
 * by rounding the decimal text to 2 places; nothing downstream ever does arithmetic on the float.
 */
export function nairaToKobo(n: unknown): bigint {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) throw new SafeHavenError("invalid_request", "The bank sent an amount we cannot read.");
  const [whole, frac] = n.toFixed(2).split(".");
  return BigInt(whole) * 100n + BigInt(frac);
}

export type IdentityType = "BVN" | "NIN";
export type VasState = "completed" | "processing" | "failed";
export type VasPurchase =
  | { kind: "airtime"; categoryId: string; amountKobo: bigint; debitAccountNumber: string; phoneNumber: string; externalReference: string }
  | { kind: "data"; categoryId: string; bundleCode: string; amountKobo: bigint; debitAccountNumber: string; phoneNumber: string; externalReference: string }
  | { kind: "cabletv"; categoryId: string; bundleCode: string; amountKobo: bigint; debitAccountNumber: string; cardNumber: string; externalReference: string }
  | { kind: "utility"; categoryId: string; amountKobo: bigint; debitAccountNumber: string; meterNumber: string; vendType: string; externalReference: string };

export interface BankTransfer {
  id: string;
  accountId: string;
  direction: "in" | "out";
  sessionId: string;
  paymentReference: string;
  state: TransferState;
  amountKobo: bigint;
  feeKobo: bigint;
  counterpartyName: string;
  createdAt: string;
}

export interface StatementEntry {
  id: string;
  direction: "credit" | "debit";
  amountKobo: bigint;
  service: string;
  narration: string;
  reference: string;
  at: string;
  reversal: boolean;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const PHONE_INTL = /^\+234\d{10}$/;
const PHONE_LOCAL = /^0\d{10}$/;
const bad = (m: string) => new SafeHavenError("invalid_request", m);

function vasState(s: unknown): VasState {
  const v = String(s ?? "").toLowerCase();
  if (v === "successful" || v === "success" || v === "completed") return "completed";
  if (v === "failed" || v === "reversed" || v === "declined") return "failed";
  return "processing";
}

export interface SafeHavenConfig {
  baseUrl: string; // https://api.sandbox.safehavenmfb.com or https://api.safehavenmfb.com
  clientId: string; // OAuth Client ID from the Safe Haven dashboard
  issuer: string; // your company URL, e.g. https://payalone.tech
  privateKeyPem: string; // RSA private key, from env only, never logged
  fetch?: typeof fetch;
  now?: () => number;
}

export type TransferState = "completed" | "processing" | "failed" | "reversed";

export interface TransferResult {
  state: TransferState;
  sessionId?: string;
  paymentReference?: string;
  message?: string;
}

const ACCOUNT = /^\d{10}$/;
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const TOKEN_EARLY_MS = 60_000;

function mapStatus(status: unknown, isReversed: unknown): TransferState {
  if (status === "Completed") return "completed";
  if (status === "Failed") return "failed";
  if (status === "Reversed" || isReversed === true) return "reversed";
  return "processing"; // Created, Processing, or anything unknown: never assume success
}

export function createSafeHaven(cfg: SafeHavenConfig) {
  const f = cfg.fetch ?? fetch;
  const now = cfg.now ?? Date.now;
  let token: { access: string; clientHeader: string; until: number } | null = null;

  function assertion(): string {
    const iat = Math.floor(now() / 1000);
    const head = b64({ alg: "RS256", typ: "JWT" });
    const body = b64({ iss: cfg.issuer, sub: cfg.clientId, aud: cfg.baseUrl, iat, exp: iat + 3600 });
    const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(cfg.privateKeyPem).toString("base64url");
    return `${head}.${body}.${sig}`;
  }

  async function getToken() {
    if (token && now() < token.until) return token;
    let res: Response;
    try {
      res = await f(`${cfg.baseUrl}/oauth2/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          grant_type: "client_credentials",
          client_id: cfg.clientId,
          client_assertion: assertion(),
          client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
        }),
      });
    } catch {
      throw new SafeHavenError("unreachable", "Could not reach the bank to sign in.");
    }
    const j = (await res.json().catch(() => ({}))) as { access_token?: string; ibs_client_id?: string; expires_in?: number };
    if (!res.ok || !j.access_token || !j.ibs_client_id) throw new SafeHavenError("unreachable", "The bank did not accept our sign-in.");
    token = { access: j.access_token, clientHeader: j.ibs_client_id, until: now() + Math.max(0, (j.expires_in ?? 0) * 1000 - TOKEN_EARLY_MS) };
    return token;
  }

  /** One call to the bank. `moneyMoves` tells the caller whether a network failure leaves the outcome unknown. */
  async function call(method: "GET" | "POST", path: string, body: object | undefined, opts: { moneyMoves: boolean; query?: Record<string, string> }) {
    const t = await getToken();
    let res: Response;
    const q = opts.query ? `?${new URLSearchParams(opts.query).toString()}` : "";
    try {
      res = await f(`${cfg.baseUrl}${path}${q}`, {
        method,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${t.access}`, ClientID: t.clientHeader },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw opts.moneyMoves
        ? new SafeHavenError("outcome_unknown", "The request was sent but the answer was lost. Check its status before doing anything else.")
        : new SafeHavenError("unreachable", "Could not reach the bank.");
    }
    const j = (await res.json().catch(() => ({}))) as { statusCode?: number; message?: string; data?: any; pagination?: any };
    return j;
  }
  const post = (path: string, body: object, opts: { moneyMoves: boolean }) => call("POST", path, body, opts);
  const get = (path: string, query?: Record<string, string>) => call("GET", path, undefined, { moneyMoves: false, query });

  return {
    async nameEnquiry(a: { bankCode: string; accountNumber: string }) {
      if (!ACCOUNT.test(a.accountNumber) || !/^\d{3,6}$/.test(a.bankCode)) throw new SafeHavenError("invalid_request", "Bank code or account number looks wrong.");
      const j = await post("/transfers/name-enquiry", { bankCode: a.bankCode, accountNumber: a.accountNumber }, { moneyMoves: false });
      if (j.statusCode !== 200 || !j.data?.sessionId || !j.data?.accountName) throw new SafeHavenError("rejected", "The bank could not find that account.", j.message);
      return { accountName: String(j.data.accountName), sessionId: String(j.data.sessionId), accountNumber: String(j.data.accountNumber), bankCode: String(j.data.bankCode) };
    },

    async transfer(a: {
      debitAccountNumber: string;
      beneficiaryBankCode: string;
      beneficiaryAccountNumber: string;
      amountKobo: bigint;
      nameEnquiryReference: string;
      paymentReference: string;
      narration?: string;
    }): Promise<TransferResult> {
      if (!a.paymentReference || !a.nameEnquiryReference) throw new SafeHavenError("invalid_request", "A payment reference and a name check are required.");
      if (!ACCOUNT.test(a.beneficiaryAccountNumber) || !ACCOUNT.test(a.debitAccountNumber)) throw new SafeHavenError("invalid_request", "Account number looks wrong.");
      const naira = koboToNaira(a.amountKobo); // throws on zero or negative
      const j = await post(
        "/transfers",
        {
          nameEnquiryReference: a.nameEnquiryReference,
          debitAccountNumber: a.debitAccountNumber,
          beneficiaryBankCode: a.beneficiaryBankCode,
          beneficiaryAccountNumber: a.beneficiaryAccountNumber,
          amount: Number(naira), // the API takes a JSON number; derived from integer kobo, 2 decimals
          saveBeneficiary: false,
          narration: a.narration ?? "Pay Alone",
          paymentReference: a.paymentReference,
        },
        { moneyMoves: true },
      );
      if (j.statusCode === 200 || j.statusCode === 202) {
        const state = j.statusCode === 202 ? "processing" : mapStatus(j.data?.status, j.data?.isReversed);
        return { state, sessionId: j.data?.sessionId, paymentReference: j.data?.paymentReference ?? a.paymentReference, message: j.message };
      }
      throw new SafeHavenError("rejected", "The bank did not accept the transfer.", j.message);
    },

    async transferStatus(a: { paymentReference?: string; sessionId?: string }): Promise<TransferResult> {
      if (!a.paymentReference && !a.sessionId) throw new SafeHavenError("invalid_request", "Give a payment reference or a session id.");
      const j = await post("/transfers/status", a.paymentReference ? { paymentReference: a.paymentReference } : { sessionId: a.sessionId }, { moneyMoves: false });
      if (j.statusCode !== 200 || !j.data) throw new SafeHavenError("rejected", "The bank has no record of that transfer.", j.message);
      return { state: mapStatus(j.data.status, j.data.isReversed), sessionId: j.data.sessionId, paymentReference: j.data.paymentReference, message: j.data.responseMessage ?? j.message };
    },

    /** Starts a Bank Verification Number / National Identification Number check. A code goes to the customer's phone. The fee leaves debitAccountNumber (our business account). */
    async initiateVerification(a: { type: IdentityType; number: string; debitAccountNumber: string }) {
      if (a.type !== "BVN" && a.type !== "NIN") throw bad("Only BVN or NIN.");
      if (!/^\d{11}$/.test(a.number)) throw bad("The identity number must be 11 digits.");
      if (!ACCOUNT.test(a.debitAccountNumber)) throw bad("Account number looks wrong.");
      const j = await post("/identity/v2", { type: a.type, number: a.number, debitAccountNumber: a.debitAccountNumber, async: false }, { moneyMoves: false });
      // The bank's message is not passed on: it may repeat the number.
      if (j.statusCode !== 200 || !j.data?._id) throw new SafeHavenError("rejected", "The bank could not start the identity check.");
      return { verificationId: String(j.data._id) };
    },

    /** Completes the check with the code the customer received. Returns only the name, for our read-back. */
    async validateVerification(a: { verificationId: string; type: IdentityType; otp: string }) {
      if (!ID.test(a.verificationId) || (a.type !== "BVN" && a.type !== "NIN")) throw bad("Verification id looks wrong.");
      if (!/^\d{4,8}$/.test(a.otp)) throw bad("The code must be 4 to 8 digits.");
      const j = await post("/identity/v2/validate", { identityId: a.verificationId, type: a.type, otp: a.otp }, { moneyMoves: false });
      if (j.statusCode !== 200 || !j.data) throw new SafeHavenError("rejected", "The code was not accepted.");
      let p = j.data.providerResponse;
      if (typeof p === "string") p = JSON.parse(p || "{}");
      return { firstName: String(p?.firstName ?? ""), lastName: String(p?.lastName ?? "") };
    },

    /** Opens an account in the customer's own name (sub-account, Individual). Money is never swept to us. */
    async createSubAccount(a: { phoneNumber: string; emailAddress: string; externalReference: string; identityType: IdentityType; identityNumber: string; identityId: string; callbackUrl?: string }) {
      if (!PHONE_INTL.test(a.phoneNumber)) throw bad("Phone must be +234 and 10 digits.");
      if (!a.identityId || !ID.test(a.identityId)) throw bad("A completed identity check is required.");
      if (!/^\d{11}$/.test(a.identityNumber) || !a.externalReference || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.emailAddress)) throw bad("Account details look wrong.");
      const j = await post(
        "/accounts/v2/subaccount",
        {
          phoneNumber: a.phoneNumber,
          emailAddress: a.emailAddress,
          externalReference: a.externalReference,
          identityType: a.identityType,
          identityNumber: a.identityNumber,
          identityId: a.identityId,
          ...(a.callbackUrl ? { callbackUrl: a.callbackUrl } : {}),
          autoSweep: false,
        },
        { moneyMoves: true }, // creates something at the bank: a lost answer must be checked, not repeated blindly
      );
      if (j.statusCode !== 200 || !j.data?._id || !ACCOUNT.test(String(j.data.accountNumber ?? ""))) throw new SafeHavenError("rejected", "The bank did not open the account.");
      return { accountId: String(j.data._id), accountNumber: String(j.data.accountNumber), accountName: String(j.data.accountName ?? "") };
    },

    async getAccount(accountId: string) {
      if (!ID.test(accountId)) throw bad("Account id looks wrong.");
      const j = await get(`/accounts/${accountId}`);
      if (j.statusCode !== 200 || !j.data) throw new SafeHavenError("rejected", "The bank could not find that account.");
      return { accountId: String(j.data._id), accountNumber: String(j.data.accountNumber), balanceKobo: nairaToKobo(j.data.accountBalance), active: j.data.status === "Active" };
    },

    /** One page (up to 100) of transfers. Both dates are required: without them the bank returns only this month. */
    async listTransfers(a: { accountId?: string; fromDate: string; toDate: string; type?: "Inwards" | "Outwards"; page?: number }): Promise<{ items: BankTransfer[]; pages: number }> {
      if (!DAY.test(a.fromDate ?? "") || !DAY.test(a.toDate ?? "")) throw bad("Dates must be YYYY-MM-DD.");
      if (a.accountId !== undefined && !ID.test(a.accountId)) throw bad("Account id looks wrong.");
      const query: Record<string, string> = {};
      if (a.accountId) query.accountId = a.accountId;
      query.fromDate = a.fromDate;
      query.toDate = a.toDate;
      if (a.type) query.type = a.type;
      query.page = String(a.page ?? 0);
      query.limit = "100";
      const j = await get("/transfers", query);
      if (j.statusCode !== 200 || !Array.isArray(j.data)) throw new SafeHavenError("unreachable", "The bank did not return the transfers.");
      const items = j.data.map((t: any): BankTransfer => {
        const inward = t.type === "Inwards";
        return {
          id: String(t._id),
          accountId: String(typeof t.account === "object" && t.account ? t.account._id : t.account),
          direction: inward ? "in" : "out",
          sessionId: String(t.sessionId ?? ""),
          paymentReference: String(t.paymentReference ?? ""),
          state: mapStatus(t.status, t.isReversed),
          amountKobo: nairaToKobo(t.amount),
          feeKobo: nairaToKobo(Number(t.fees ?? 0)),
          counterpartyName: String((inward ? t.debitAccountName : t.creditAccountName) ?? ""),
          createdAt: String(t.createdAt ?? ""),
        };
      });
      return { items, pages: Number(j.pagination?.pages ?? 1) };
    },

    /** One page (up to 100) of an account's statement: every credit and debit, including bills and fees. */
    async statement(a: { accountId: string; fromDate: string; toDate: string; page?: number }): Promise<{ items: StatementEntry[]; pages: number }> {
      if (!ID.test(a.accountId)) throw bad("Account id looks wrong.");
      if (!DAY.test(a.fromDate ?? "") || !DAY.test(a.toDate ?? "")) throw bad("Dates must be YYYY-MM-DD.");
      const j = await get(`/accounts/${a.accountId}/statement`, { fromDate: a.fromDate, toDate: a.toDate, page: String(a.page ?? 0), limit: "100" });
      if (j.statusCode !== 200 || !Array.isArray(j.data)) throw new SafeHavenError("unreachable", "The bank did not return the statement.");
      const items = j.data.map((e: any): StatementEntry => ({
        id: String(e._id),
        direction: e.type === "Credit" ? "credit" : "debit",
        amountKobo: nairaToKobo(e.amount),
        service: String(e.paymentServices ?? ""),
        narration: String(e.narration ?? ""),
        reference: String(e.paymentReference ?? ""),
        at: String(e.transactionDate ?? e.valueDate ?? ""),
        reversal: e.isReversal === true,
      }));
      return { items, pages: Number(j.pagination?.pages ?? 1) };
    },

    /** Nigerian banks the transfer can reach: name and NIP code. */
    async bankList(): Promise<{ name: string; code: string }[]> {
      const j = await get("/transfers/banks");
      if (j.statusCode !== 200 || !Array.isArray(j.data)) throw new SafeHavenError("unreachable", "The bank did not return the bank list.");
      return j.data
        .filter((b: any) => typeof b?.name === "string" && /^\d{3,6}$/.test(String(b?.bankCode ?? "")))
        .map((b: any) => ({ name: String(b.name).trim(), code: String(b.bankCode) }))
        .sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name));
    },

    async vasServices() {
      const j = await get("/vas/services");
      if (j.statusCode !== 200 || !Array.isArray(j.data)) throw new SafeHavenError("unreachable", "The bank did not return its services.");
      return j.data.map((s: any) => ({ id: String(s._id), name: String(s.name), identifier: String(s.identifier) }));
    },

    async vasCategories(serviceId: string) {
      if (!ID.test(serviceId)) throw bad("Service id looks wrong.");
      const j = await get(`/vas/service/${serviceId}/service-categories`);
      if (j.statusCode !== 200 || !Array.isArray(j.data)) throw new SafeHavenError("unreachable", "The bank did not return the providers.");
      return j.data.map((c: any) => ({ id: String(c._id), name: String(c.name), identifier: String(c.identifier), fixedAmount: c.isFixedAmount === true }));
    },

    async vasProducts(categoryId: string) {
      if (!ID.test(categoryId)) throw bad("Category id looks wrong.");
      const j = await get(`/vas/service-category/${categoryId}/products`);
      if (j.statusCode !== 200 || !Array.isArray(j.data)) throw new SafeHavenError("unreachable", "The bank did not return the products.");
      return j.data.map((p: any) => ({ name: String(p.name), bundleCode: String(p.bundleCode), amountKobo: nairaToKobo(p.amount), duration: String(p.duration ?? ""), fixedAmount: p.isAmountFixed === true }));
    },

    /** Checks a meter or decoder card number and returns the name the provider has for it. */
    async vasVerify(a: { categoryId: string; entityNumber: string }) {
      if (!ID.test(a.categoryId) || !/^\d{6,20}$/.test(a.entityNumber)) throw bad("Meter or card number looks wrong.");
      const j = await post("/vas/verify", { serviceCategoryId: a.categoryId, entityNumber: a.entityNumber }, { moneyMoves: false });
      if (j.statusCode !== 200 || !j.data) throw new SafeHavenError("rejected", "The provider could not find that number.");
      const d = j.data;
      return {
        name: String(d.name ?? ""),
        vendType: String(d.vendType ?? ""),
        ...(typeof d.minVendAmount === "number" ? { minKobo: nairaToKobo(d.minVendAmount) } : {}),
        ...(typeof d.maxVendAmount === "number" ? { maxKobo: nairaToKobo(d.maxVendAmount) } : {}),
      };
    },

    /** Buys airtime, data, TV or electricity from the given account. The caller must have passed server approval. */
    async vasPurchase(p: VasPurchase): Promise<{ state: VasState; vasId: string; token?: string }> {
      if (!ID.test(p.categoryId) || !ACCOUNT.test(p.debitAccountNumber) || !p.externalReference) throw bad("Purchase details look wrong.");
      const amount = Number(koboToNaira(p.amountKobo)); // throws on zero or negative
      const base = { serviceCategoryId: p.categoryId, amount, channel: "WEB", debitAccountNumber: p.debitAccountNumber };
      let path: string;
      let body: object;
      if (p.kind === "airtime" || p.kind === "data") {
        if (!PHONE_LOCAL.test(p.phoneNumber)) throw bad("Phone number looks wrong.");
        path = p.kind === "airtime" ? "/vas/pay/airtime" : "/vas/pay/data";
        body = p.kind === "data" ? { ...base, bundleCode: p.bundleCode, phoneNumber: p.phoneNumber, externalReference: p.externalReference } : { ...base, phoneNumber: p.phoneNumber, externalReference: p.externalReference };
      } else if (p.kind === "cabletv") {
        if (!/^\d{6,20}$/.test(p.cardNumber) || !p.bundleCode) throw bad("Card number looks wrong.");
        path = "/vas/pay/cable-tv";
        body = { ...base, bundleCode: p.bundleCode, cardNumber: p.cardNumber, externalReference: p.externalReference };
      } else {
        if (!/^\d{6,20}$/.test(p.meterNumber) || !p.vendType) throw bad("Meter number looks wrong.");
        path = "/vas/pay/utility";
        body = { ...base, meterNumber: p.meterNumber, vendType: p.vendType, externalReference: p.externalReference };
      }
      const j = await post(path, body, { moneyMoves: true });
      if (j.statusCode !== 200 || !j.data) throw new SafeHavenError("rejected", "The purchase was not accepted.", j.message);
      const state = vasState(j.data.status);
      if (state === "failed") throw new SafeHavenError("rejected", "The purchase failed.", j.message);
      return { state, vasId: String(j.data.id ?? j.data._id ?? ""), ...(j.data.utilityToken ? { token: String(j.data.utilityToken) } : {}) };
    },

    async vasStatus(vasId: string): Promise<{ state: VasState; vasId: string; token?: string }> {
      if (!ID.test(vasId)) throw bad("Purchase id looks wrong.");
      const j = await get(`/vas/transaction/${vasId}`);
      if (j.statusCode !== 200 || !j.data) throw new SafeHavenError("rejected", "The bank has no record of that purchase.");
      return { state: vasState(j.data.status), vasId: String(j.data._id ?? vasId), ...(j.data.utilityToken ? { token: String(j.data.utilityToken) } : {}) };
    },
  };
}

export type SafeHaven = ReturnType<typeof createSafeHaven>;

/** Builds the client from env, or null when it is not configured (the app then stays on its simulated rails). */
export function safeHavenFromEnv(env: Record<string, string | undefined> = process.env, f?: typeof fetch): SafeHaven | null {
  const { SAFEHAVEN_BASE_URL: baseUrl, SAFEHAVEN_CLIENT_ID: clientId, SAFEHAVEN_ISSUER: issuer, SAFEHAVEN_PRIVATE_KEY: key } = env;
  if (!baseUrl || !clientId || !issuer || !key) return null;
  return createSafeHaven({ baseUrl, clientId, issuer, privateKeyPem: key.replace(/\\n/g, "\n"), fetch: f });
}
