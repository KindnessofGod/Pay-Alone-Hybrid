import { describe, expect, it, vi } from "vitest";
import manifest from "../../../public/agent/agent-manifest.json";
import { buildActions } from "./actions";
import type { PayAlonePage } from "./page";

const fakePage = () =>
  ({
    getState: vi.fn(() => ({ version: 3, pending: false, heard: true })),
    getLimit: vi.fn(async () => ({ ok: true, delivered: "shown_and_spoken" })),
    lastReceipt: vi.fn(async () => ({ ok: true, delivered: "shown_and_spoken" })),
    listContacts: vi.fn(() => ({ ok: true, delivered: "shown_and_spoken" })),
    history: vi.fn(async () => ({ ok: true, delivered: "shown_and_spoken" })),
    scamCheck: vi.fn(() => ({ ok: true, verdict: "clear" })),
    preparePayment: vi.fn(async () => ({ ok: true, waitingForApproval: true, version: 4 })),
    requestApproval: vi.fn(async () => ({ ok: true, opened: "approval_screen" })),
  }) as unknown as PayAlonePage;

describe("site actions", () => {
  const defs = buildActions(fakePage());
  const byName = Object.fromEntries(defs.map((d) => [d.name, d]));

  it("are the manifest's agentTools, plus the one the bridge shares with other sites (request_payment)", () => {
    expect([...defs.map((d) => d.name), "request_payment"].sort()).toEqual([...manifest.actions.agentTools].sort());
  });
  it("only request_approval is irreversible (the runtime asks the person first); prepare is a write; the rest read", () => {
    expect(byName.request_approval.effect).toBe("irreversible");
    expect(byName.prepare_payment.effect).toBe("write");
    for (const n of ["get_limit", "last_receipt", "history", "list_contacts", "scam_check"]) expect(byName[n].effect).toBe("read");
  });
  it("no action takes an amount, a name, a PIN or an approval flag from the model", () => {
    for (const d of defs) {
      const props = Object.keys((d.inputSchema as { properties?: object }).properties ?? {});
      for (const p of props) expect(p).not.toMatch(/amount|pin|password|approv|payeeId|account|card/i);
      expect((d.inputSchema as { additionalProperties?: boolean }).additionalProperties).toBe(false);
    }
  });
  it("prepare_payment only takes a payee placeholder or name, request_approval only a version", () => {
    expect(Object.keys((byName.prepare_payment.inputSchema as { properties: object }).properties)).toEqual(["payee"]);
    expect(Object.keys((byName.request_approval.inputSchema as { properties: object }).properties)).toEqual(["expectedVersion"]);
  });
  it("each execute calls the matching page method with its arguments", async () => {
    const page = fakePage();
    const d = Object.fromEntries(buildActions(page).map((x) => [x.name, x]));
    await d.prepare_payment.execute({ payee: "[CONTACT_1]" });
    expect(page.preparePayment).toHaveBeenCalledWith({ payee: "[CONTACT_1]" });
    await d.request_approval.execute({ expectedVersion: 3 });
    expect(page.requestApproval).toHaveBeenCalledWith({ expectedVersion: 3 });
    await d.get_limit.execute({});
    expect(page.getLimit).toHaveBeenCalled();
    d.scam_check.execute({});
    expect(page.scamCheck).toHaveBeenCalled();
  });
  it("descriptions tell the agent never to repeat names, amounts or balances", () => {
    expect(byName.get_limit.description).toMatch(/already (shown|said|spoken)|do not repeat/i);
  });
});

describe("schemas use only keywords the runtime supports (it refuses others, e.g. pattern)", () => {
  const ALLOWED = new Set(["type", "properties", "required", "additionalProperties", "description", "enum", "minLength", "maxLength", "minimum", "maximum", "items", "default"]);
  const walk = (o: unknown, bad: string[] = []): string[] => {
    if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) { if (!ALLOWED.has(k) && Number.isNaN(Number(k)) && !/^[a-zA-Z]+$/.test(k)) bad.push(k); walk(v, bad); }
    return bad;
  };
  it("page actions", () => {
    for (const d of buildActions(fakePage())) {
      const keys: string[] = [];
      const visit = (s: Record<string, unknown>) => { for (const [k, v] of Object.entries(s)) { keys.push(k); if (k === "properties" && v && typeof v === "object") for (const p of Object.values(v)) visit(p as Record<string, unknown>); } };
      visit(d.inputSchema);
      expect(keys.filter((k) => !ALLOWED.has(k))).toEqual([]);
    }
    void walk;
  });
  it("the bridge action source has no pattern keyword", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("src/lib/agentic/bridgeentry.ts", "utf8")).not.toMatch(/\bpattern\s*:/);
  });
});
