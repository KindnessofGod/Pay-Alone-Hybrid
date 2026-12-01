import { describe, expect, it } from "vitest";
import { consumeHandoff, writeHandoff, HANDOFF_TTL_MS, type KV } from "./handoff";

const mem = (): KV & { data: Record<string, string> } => {
  const data: Record<string, string> = {};
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => void (data[k] = v), removeItem: (k) => void delete data[k] };
};
const contacts = [{ id: "c2", name: "Tunde" }];

describe("agent handoff: a prepared payment crosses from the agent page to the approval screen, same origin only", () => {
  it("is consumed exactly once", () => {
    const kv = mem();
    writeHandoff(kv, { payeeId: "c2", amountMinor: "200000" }, 1000);
    expect(consumeHandoff(kv, contacts, 2000)).toEqual({ payeeId: "c2", amountMinor: "200000" });
    expect(consumeHandoff(kv, contacts, 2001)).toBeNull();
  });
  it("expires", () => {
    const kv = mem();
    writeHandoff(kv, { payeeId: "c2", amountMinor: "200000" }, 1000);
    expect(consumeHandoff(kv, contacts, 1000 + HANDOFF_TTL_MS + 1)).toBeNull();
    expect(kv.data).toEqual({});
  });
  it("rejects a payee that is not a saved contact, a float or zero amount, and junk", () => {
    for (const bad of [
      { payeeId: "zz", amountMinor: "200000" },
      { payeeId: "c2", amountMinor: "20.5" },
      { payeeId: "c2", amountMinor: "0" },
      { payeeId: "c2", amountMinor: 200000 },
    ]) {
      const kv = mem();
      kv.setItem("payalone.agentHandoff", JSON.stringify({ ...bad, at: 1000 }));
      expect(consumeHandoff(kv, contacts, 1500)).toBeNull();
      expect(kv.data).toEqual({});
    }
    const kv = mem();
    kv.setItem("payalone.agentHandoff", "not json");
    expect(consumeHandoff(kv, contacts, 1500)).toBeNull();
  });
  it("never stores a PIN or approval flag: only payee id and amount", () => {
    const kv = mem();
    writeHandoff(kv, { payeeId: "c2", amountMinor: "200000", pin: "1234", approved: true } as never, 1000);
    expect(JSON.stringify(kv.data)).not.toMatch(/1234|approved|pin/);
  });
});
