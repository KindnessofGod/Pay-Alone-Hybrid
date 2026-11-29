import { describe, expect, it, vi } from "vitest";
import { MemoryStore } from "../store/memory";
import { cleanTurnText, readConversations, recordTurns, HIDDEN_SECRET, HIDDEN_DIGITS, MAX_TURNS_PER_SESSION, adminRead } from "./convlog";

const turn = (text: string, who = "you", source = "live") => ({ who, text, source });

describe("cleanTurnText: what may be stored", () => {
  it("keeps ordinary sentences", () => {
    expect(cleanTurnText("Send two thousand naira to Tunde")).toBe("Send two thousand naira to Tunde");
  });
  it("hides anything the PIN tripwire trips on", () => {
    for (const t of ["my pin is one two three four", "my pin is 4826", "the code na 4826", "pin 4 8 2 6", "one two three four", "4111 1111 1111 1111"]) {
      expect(cleanTurnText(t)).toBe(HIDDEN_SECRET);
    }
  });
  it("hides a run of 4 or more digits that is not an amount", () => {
    expect(cleanTurnText("4826")).toBe(HIDDEN_DIGITS);
    expect(cleanTurnText("my number is 08012345678")).toBe(`my number is ${HIDDEN_DIGITS}`);
    expect(cleanTurnText("123456")).toBe(HIDDEN_DIGITS);
    expect(cleanTurnText("your pay code is 123456")).not.toMatch(/123456/); // the tripwire or the digit rule: either way it is hidden
    expect(cleanTurnText("ref 99887 and 1234")).toBe(`ref ${HIDDEN_DIGITS} and ${HIDDEN_DIGITS}`);
  });
  it("keeps amounts followed by a currency word", () => {
    expect(cleanTurnText("send 5000 naira to Tunde")).toBe("send 5000 naira to Tunde");
    expect(cleanTurnText("You are paying 12500 Naira")).toBe("You are paying 12500 Naira");
    expect(cleanTurnText("it is 2000 dollars")).toBe("it is 2000 dollars");
    expect(cleanTurnText("about 1500 dollar")).toBe("about 1500 dollar");
    expect(cleanTurnText("10000 kobo")).toBe("10000 kobo");
    expect(cleanTurnText("2000 cents")).toBe("2000 cents");
    expect(cleanTurnText("20000k")).toBe("20000k");
  });
  it("does not let a currency word rescue a number said next to a secret word", () => {
    expect(cleanTurnText("my password is 5555 naira")).toBe(HIDDEN_SECRET);
  });
  it("keeps short numbers", () => {
    expect(cleanTurnText("Send 500 to Tunde, 3 times")).toBe("Send 500 to Tunde, 3 times");
    expect(cleanTurnText("50,000 naira")).toBe("50,000 naira");
  });
  it("hides long token-like strings", () => {
    expect(cleanTurnText("token eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9abc")).not.toMatch(/eyJ/);
    expect(cleanTurnText("abcdefghijklmnopqrstuvwxyz0123456789")).not.toMatch(/abcdefghij/);
  });
  it("caps text at 500 characters", () => {
    expect(cleanTurnText("a ".repeat(400)).length).toBeLessThanOrEqual(500);
  });
  it("returns empty text for empty or non-string", () => {
    expect(cleanTurnText("   ")).toBe("");
    expect(cleanTurnText(5 as never)).toBe("");
  });
});

describe("recordTurns", () => {
  it("saves turns of one session in order, with who, text, at and source", async () => {
    const store = new MemoryStore();
    await recordTurns(store, "u1", "abcdefgh", [turn("hello"), turn("Hi, how can I help?", "assistant")], 1000);
    await recordTurns(store, "u1", "abcdefgh", [turn("Pay Tunde 500 naira", "you", "local")], 2000);
    const s = await readConversations(store, 10);
    expect(s).toHaveLength(1);
    expect(s[0].userId).toBe("u1");
    expect(s[0].sid).toBe("abcdefgh");
    expect(s[0].turns.map((t) => [t.who, t.text, t.source])).toEqual([
      ["you", "hello", "live"],
      ["assistant", "Hi, how can I help?", "live"],
      ["you", "Pay Tunde 500 naira", "local"],
    ]);
    expect(s[0].turns[0]).toMatchObject({ sid: "abcdefgh", at: new Date(1000).toISOString() });
  });
  it("drops turns with a bad who, source or empty text, and a bad session id", async () => {
    const store = new MemoryStore();
    const r = await recordTurns(store, "u1", "abcdefgh", [turn("ok"), turn("x", "robot"), turn("y", "you", "magic"), turn("   "), { who: "you" } as never, null as never]);
    expect(r.stored).toBe(1);
    expect((await recordTurns(store, "u1", "BAD SID 12", [turn("z")])).stored).toBe(0);
    expect((await recordTurns(store, "u1", "abcdefgh", "no" as never)).stored).toBe(0);
  });
  it("hides PINs before saving: nothing of a spoken PIN is in the database", async () => {
    const store = new MemoryStore();
    await recordTurns(store, "u1", "abcdefgh", [turn("my pin is one two three four"), turn("4826"), turn("pin 4 8 2 6"), turn("send 5000 naira to Tunde")]);
    const raw = JSON.stringify(await store.list("conversations"));
    expect(raw).not.toMatch(/4826|one two three four|4 8 2 6/i);
    expect(raw).toContain(HIDDEN_SECRET);
    expect(raw).toContain("send 5000 naira to Tunde");
  });
  it("keeps at most 200 turns per session", async () => {
    const store = new MemoryStore();
    for (let i = 0; i < 12; i++) await recordTurns(store, "u1", "abcdefgh", Array.from({ length: 20 }, (_, j) => turn(`line ${i * 20 + j}`)));
    const [s] = await readConversations(store, 5);
    expect(s.turns).toHaveLength(MAX_TURNS_PER_SESSION);
    expect(s.turns[0].text).toBe("line 0");
  });
  it("takes at most 20 turns in one call", async () => {
    const store = new MemoryStore();
    const r = await recordTurns(store, "u1", "abcdefgh", Array.from({ length: 30 }, (_, i) => turn(`t${i}`)));
    expect(r.stored).toBe(20);
  });
  it("a person's sessions are separate from another's, even with the same session id", async () => {
    const store = new MemoryStore();
    await recordTurns(store, "u1", "abcdefgh", [turn("one")]);
    await recordTurns(store, "u2", "abcdefgh", [turn("two")]);
    expect((await readConversations(store, 10)).map((s) => s.userId).sort()).toEqual(["u1", "u2"]);
  });
  it("a database error reaches the caller, and the text is never logged", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const broken = { ...new MemoryStore(), update: async () => { throw new Error("db down"); } } as never;
    await expect(recordTurns(broken, "u1", "abcdefgh", [turn("secret words")])).rejects.toThrow();
    for (const spy of [log, err]) for (const c of spy.mock.calls) expect(JSON.stringify(c)).not.toMatch(/secret words/);
    vi.restoreAllMocks();
  });
});

describe("readConversations", () => {
  it("returns the newest sessions first and respects the limit", async () => {
    const store = new MemoryStore();
    await recordTurns(store, "u1", "aaaaaaaa", [turn("old")], 1000);
    await recordTurns(store, "u1", "bbbbbbbb", [turn("mid")], 2000);
    await recordTurns(store, "u2", "cccccccc", [turn("new")], 3000);
    await recordTurns(store, "u1", "aaaaaaaa", [turn("old again")], 4000); // the oldest session just got a turn: now the newest
    const s = await readConversations(store, 2);
    expect(s.map((x) => x.sid)).toEqual(["aaaaaaaa", "cccccccc"]);
  });
});

describe("adminRead: the owner-only reader", () => {
  const store = async () => {
    const s = new MemoryStore();
    await recordTurns(s, "u1", "aaaaaaaa", [turn("hello")]);
    return s;
  };
  it("is 404 when ADMIN_READ_KEY is not set, whatever key is sent", async () => {
    expect((await adminRead(await store(), "anything", undefined, 20)).status).toBe(404);
    expect((await adminRead(await store(), "", "", 20)).status).toBe(404);
  });
  it("is 403 for a missing or wrong key", async () => {
    expect((await adminRead(await store(), null, "s3cret", 20)).status).toBe(403);
    expect((await adminRead(await store(), "s3cre", "s3cret", 20)).status).toBe(403);
  });
  it("returns the sessions for the right key", async () => {
    const r = await adminRead(await store(), "s3cret", "s3cret", 20);
    expect(r.status).toBe(200);
    expect((r.body as { sessions: { turns: unknown[] }[] }).sessions[0].turns).toHaveLength(1);
  });
  it("clamps the limit to 1..50 and never echoes the key", async () => {
    const r = await adminRead(await store(), "s3cret", "s3cret", 9999);
    expect(JSON.stringify(r.body)).not.toContain("s3cret");
    expect((await adminRead(await store(), "s3cret", "s3cret", 0)).status).toBe(200);
  });
});
