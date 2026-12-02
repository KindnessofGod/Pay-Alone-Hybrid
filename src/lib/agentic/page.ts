// The page object behind the Open Agentic Web site actions (skills/agentify-website, site_actions.md).
// The person's real words stay HERE. The agents only see redacted text and results with no names, amounts or
// balances: the page says those out loud and on screen in our own sentences (CLAUDE.md rules 2, 3, 5).
// Nothing in this file approves or pays. requestApproval only opens Pay Alone's own approval screen, where
// the person uses fingerprint or PIN and the server checks it.
import { formatAmount, isAmount } from "../money";
import { crossCheck, type CheckReason, type Contact } from "../hybrid/crosscheck";
import { yesNo } from "../hybrid/confirm";
import { scamRules, scamWarning } from "../hybrid/scamcheck";
import { receiptSentence, type ReceiptView } from "../ui/history";
import { guardUserMessage, type Guarded } from "./guard";
import { accountLine, voiceLine, type ContactDetails } from "../demo/contacts";

type ApiResult = { ok: boolean; reason?: string; [k: string]: unknown };

export interface PageDeps {
  /** Calls one of our API routes as the signed-in person (src/lib/firebase/client.ts api()). */
  api: (path: string, body: unknown) => Promise<ApiResult>;
  contacts: (Contact & Omit<ContactDetails, "name">)[];
  /** Shows a list on screen, one line per row (the contacts with their bank details). */
  showList?: (lines: string[]) => void;
  /** The spending limit in naira kobo, from Remote Config. */
  limitMinor: () => Promise<string>;
  /** Shows and speaks one of OUR sentences to the person. */
  say: (text: string) => void;
  /** Saves the prepared payment where Pay Alone's own approval screen will find it (same origin only). */
  writeHandoff: (h: { payeeId: string; amountMinor: string }) => void;
  /** Opens Pay Alone's own approval screen. */
  openApproval: () => void;
}

export type Delivered = { ok: true; delivered: "shown_and_spoken" } | { ok: false; reason: "could_not_read" };
export type PrepareResult = { ok: true; waitingForApproval: true; version: number } | { ok: false; reason: Exclude<CheckReason, "not_send" | "payee_not_said"> | "nothing_heard" | "payee_not_said" };
export type ApprovalResult = { ok: true; opened: "approval_screen" } | { ok: false; reason: "nothing_prepared" | "stale_version" };

export const NEVER_SAY_PIN = "Please never say your PIN, password or card number out loud. I did not keep it. You will type your PIN on the Pay Alone keypad.";
const NOTHING_HEARD: PrepareResult = { ok: false, reason: "nothing_heard" };

export class PayAlonePage {
  private said = "";
  private cloudContacts: string[] = [];
  private pending: { payeeId: string; amountMinor: string } | null = null;
  private version = 0;

  constructor(private readonly deps: PageDeps) {}

  /** Every message from the person goes through here first. Returns what the agents may see. */
  hear(said: string): Guarded {
    const answer = yesNo(said);
    this.pending = null; // a new message always cancels anything prepared before it
    this.version += 1;
    const g = guardUserMessage(said, this.deps.contacts.map((c) => c.name));
    if (!g.ok) {
      this.said = "";
      this.cloudContacts = [];
      this.deps.say(NEVER_SAY_PIN);
      return g;
    }
    if (answer === "no") {
      // "No, don't send it": cancel, keep nothing to pay with.
      this.said = "";
      this.cloudContacts = [];
    } else {
      this.said = said;
      this.cloudContacts = g.contacts;
    }
    return g;
  }

  /** What the agents may read: no names, amounts or balances. */
  getState(): { version: number; pending: boolean; heard: boolean } {
    return { version: this.version, pending: this.pending !== null, heard: this.said !== "" };
  }

  async getLimit(): Promise<Delivered> {
    const r = await this.safe("/api/limit/status");
    if (!r.ok) return { ok: false, reason: "could_not_read" };
    this.deps.say(isAmount(r.appLimit) ? `Your Pay Alone weekly limit is ${formatAmount(r.appLimit)}.` : "You have not set a Pay Alone weekly limit yet. You can set one on the main Pay Alone screen.");
    return { ok: true, delivered: "shown_and_spoken" };
  }

  async lastReceipt(): Promise<Delivered> {
    const rows = await this.receipts();
    if (!rows) return { ok: false, reason: "could_not_read" };
    this.deps.say(rows.length === 0 ? "You have no payments yet." : receiptSentence(rows[0]));
    return { ok: true, delivered: "shown_and_spoken" };
  }

  async history(): Promise<Delivered> {
    const rows = await this.receipts();
    if (!rows) return { ok: false, reason: "could_not_read" };
    this.deps.say(rows.length === 0 ? "You have no payments yet." : rows.slice(0, 3).map((r) => receiptSentence(r)).join(" "));
    return { ok: true, delivered: "shown_and_spoken" };
  }

  /** The saved names are said by the page itself. The agents only learn that it was said, never the names. */
  listContacts(): { ok: true; delivered: "shown_and_spoken" } {
    const cs = this.deps.contacts;
    if (cs.length === 0) {
      this.deps.say("You have no saved contacts yet.");
      return { ok: true, delivered: "shown_and_spoken" };
    }
    const parts = cs.map((c) => voiceLine(c));
    const list = parts.length === 1 ? parts[0] : parts.length === 2 ? parts.join(", and ") : `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`;
    this.deps.say(`Your saved contacts are ${list}. The full details are on screen.${cs.some((c) => c.demo) ? " These are demo contacts." : ""}`);
    this.deps.showList?.(cs.map((c) => `${c.name}: ${accountLine(c)}`)); // after say(), which writes the spoken sentence into the same box
    return { ok: true, delivered: "shown_and_spoken" };
  }

  /** Plain rules on the real words. The warning is one of our own sentences. */
  scamCheck(): { ok: true; verdict: "stop" | "clear" } {
    const category = scamRules(this.said);
    if (category === "none") return { ok: true, verdict: "clear" };
    this.deps.say(scamWarning(category));
    return { ok: true, verdict: "stop" };
  }

  /** Checks the payee and amount against what the person actually said, by plain code. Pays nothing. */
  async preparePayment(args: { payee: string }): Promise<PrepareResult> {
    if (this.said === "") return NOTHING_HEARD;
    const limit = await this.deps.limitMinor();
    const check = crossCheck({ action: "send", amountMinor: null, payee: args.payee }, this.said, this.deps.contacts, limit, this.cloudContacts);
    if (!check.ok) return { ok: false, reason: check.reason as Exclude<CheckReason, "not_send"> };
    this.pending = { payeeId: check.proposal.payeeId, amountMinor: check.proposal.amountMinor };
    this.version += 1;
    return { ok: true, waitingForApproval: true, version: this.version };
  }

  /** Irreversible for the agent: opens Pay Alone's own approval screen. The person approves there, not here. */
  async requestApproval(args: { expectedVersion: number }): Promise<ApprovalResult> {
    if (!this.pending) return { ok: false, reason: "nothing_prepared" };
    if (args.expectedVersion !== this.version) return { ok: false, reason: "stale_version" };
    const p = this.pending;
    this.pending = null; // one approval screen per prepared payment
    this.deps.writeHandoff({ payeeId: p.payeeId, amountMinor: p.amountMinor });
    this.deps.openApproval();
    return { ok: true, opened: "approval_screen" };
  }

  private async safe(path: string): Promise<ApiResult> {
    try {
      return await this.deps.api(path, {});
    } catch {
      return { ok: false, reason: "network" };
    }
  }

  private async receipts(): Promise<ReceiptView[] | null> {
    const r = await this.safe("/api/history");
    return r.ok && Array.isArray(r.receipts) ? (r.receipts as ReceiptView[]) : null;
  }
}
