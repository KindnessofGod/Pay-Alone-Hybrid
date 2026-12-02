// Action definitions for the Open Agentic Web runtime (skills/agentify-website site_actions.md).
// Each wraps one PayAlonePage method; no business rule lives here. No action takes an amount, a PIN or an
// approval flag from the model: the page keeps the person's real words and checks them with plain code.
import type { PayAlonePage } from "./page";

export interface ActionDef {
  name: string;
  description: string;
  effect: "read" | "write" | "irreversible";
  inputSchema: Record<string, unknown>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  execute: (args: any) => unknown;
}

const none = { type: "object", properties: {}, additionalProperties: false };
const DELIVERED = "The page has already shown and spoken the answer to the person in its own words. Do not repeat or guess any numbers, names or amounts; just say it is on screen.";

export function buildActions(page: PayAlonePage): ActionDef[] {
  return [
    {
      name: "get_limit",
      description: `Tell the person their Pay Alone weekly spending limit. ${DELIVERED}`,
      effect: "read",
      inputSchema: none,
      execute: () => page.getLimit(),
    },
    {
      name: "last_receipt",
      description: `Read the person's latest payment receipt to them. ${DELIVERED}`,
      effect: "read",
      inputSchema: none,
      execute: () => page.lastReceipt(),
    },
    {
      name: "history",
      description: `Read the person's last few payments to them. ${DELIVERED}`,
      effect: "read",
      inputSchema: none,
      execute: () => page.history(),
    },
    {
      name: "list_contacts",
      description: `Tell the person which saved contacts they can send to. ${DELIVERED}`,
      effect: "read",
      inputSchema: none,
      execute: () => page.listContacts(),
    },
    {
      name: "scam_check",
      description: "Check the person's latest message for scam signs with plain rules. Returns verdict stop or clear. When it says stop, the page has already warned the person in its own words: tell them not to send anything.",
      effect: "read",
      inputSchema: none,
      execute: () => page.scamCheck(),
    },
    {
      name: "prepare_payment",
      description: "Prepare a payment from what the person just said. Pass the payee exactly as written in the text you received, such as [CONTACT_1]. The page checks the payee and amount against the person's real words and their limit. Nothing is paid: this only gets it ready for the person's own approval. Returns the version to pass to website_request_approval.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["payee"],
        properties: { payee: { type: "string", minLength: 1, maxLength: 80, description: "The payee placeholder, such as [CONTACT_1], exactly as in the text you received." } },
      },
      execute: (a: { payee: string }) => page.preparePayment(a),
    },
    {
      name: "request_approval",
      description: "Open Pay Alone's own approval screen for the payment prepared in this turn. The person approves there with fingerprint or PIN; you never see or handle either. First call website_prepare_payment in this turn and pass its version. Returns whether the screen opened. It does not mean any money moved.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["expectedVersion"],
        properties: { expectedVersion: { type: "integer", minimum: 0, description: "The version returned by website_prepare_payment in this turn." } },
      },
      execute: (a: { expectedVersion: number }) => page.requestApproval(a),
    },
  ];
}
