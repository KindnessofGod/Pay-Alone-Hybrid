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

  /** POST to the bank. `sent` tells the caller whether a network failure leaves the outcome unknown. */
  async function post(path: string, body: object, opts: { moneyMoves: boolean }) {
    const t = await getToken();
    let res: Response;
    try {
      res = await f(`${cfg.baseUrl}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${t.access}`, ClientID: t.clientHeader },
        body: JSON.stringify(body),
      });
    } catch {
      throw opts.moneyMoves
        ? new SafeHavenError("outcome_unknown", "The transfer was sent but the answer was lost. Check its status before doing anything else.")
        : new SafeHavenError("unreachable", "Could not reach the bank.");
    }
    const j = (await res.json().catch(() => ({}))) as { statusCode?: number; message?: string; data?: any };
    return j;
  }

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
  };
}

export type SafeHaven = ReturnType<typeof createSafeHaven>;

/** Builds the client from env, or null when it is not configured (the app then stays on its simulated rails). */
export function safeHavenFromEnv(env: Record<string, string | undefined> = process.env, f?: typeof fetch): SafeHaven | null {
  const { SAFEHAVEN_BASE_URL: baseUrl, SAFEHAVEN_CLIENT_ID: clientId, SAFEHAVEN_ISSUER: issuer, SAFEHAVEN_PRIVATE_KEY: key } = env;
  if (!baseUrl || !clientId || !issuer || !key) return null;
  return createSafeHaven({ baseUrl, clientId, issuer, privateKeyPem: key.replace(/\\n/g, "\n"), fetch: f });
}
