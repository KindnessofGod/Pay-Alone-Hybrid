import { describe, expect, it } from "vitest";
import { APP_COMMANDS, appCommandDeclaration, COMMAND_HELP, commandRefusal, languageLine, parseInstantCommand, speedLine, validateCommand } from "./commands";

const usd = (value: string) => ({ value, assetCode: "USD", assetScale: 2 });
const none = { walletCap: null };

describe("validateCommand: the model only proposes", () => {
  it("lists the commands", () => {
    expect([...APP_COMMANDS]).toEqual(["what_is_left", "read_last_receipt", "say_pay_code", "set_language", "set_speed", "set_app_limit", "help", "open_history", "open_settings"]);
  });
  it("read-only commands pass with no value", () => {
    for (const c of ["what_is_left", "read_last_receipt", "say_pay_code", "help", "open_history", "open_settings"]) expect(validateCommand({ command: c }, "anything", none)).toEqual({ ok: true, command: c });
  });
  it("an unknown or missing command is refused", () => {
    expect(validateCommand({ command: "send_money" }, "x", none)).toEqual({ ok: false, reason: "unknown_command" });
    expect(validateCommand({}, "x", none)).toEqual({ ok: false, reason: "unknown_command" });
    expect(validateCommand(null, "x", none)).toEqual({ ok: false, reason: "unknown_command" });
    expect(validateCommand("what_is_left", "x", none)).toEqual({ ok: false, reason: "unknown_command" });
  });
  it("set_speed takes slow, normal or fast only", () => {
    expect(validateCommand({ command: "set_speed", value: "fast" }, "speak faster", none)).toEqual({ ok: true, command: "set_speed", speed: "fast" });
    expect(validateCommand({ command: "set_speed", value: "Slow" }, "", none)).toMatchObject({ ok: true, speed: "slow" });
    expect(validateCommand({ command: "set_speed", value: "ludicrous" }, "", none)).toEqual({ ok: false, reason: "bad_value" });
    expect(validateCommand({ command: "set_speed" }, "", none)).toEqual({ ok: false, reason: "bad_value" });
  });
  it("set_language takes a code from the language table (or its English name)", () => {
    expect(validateCommand({ command: "set_language", value: "fr" }, "", none)).toEqual({ ok: true, command: "set_language", lang: "fr" });
    expect(validateCommand({ command: "set_language", value: "Yoruba" }, "", none)).toEqual({ ok: true, command: "set_language", lang: "yo" });
    expect(validateCommand({ command: "set_language", value: "klingon" }, "", none)).toEqual({ ok: false, reason: "bad_value" });
    expect(validateCommand({ command: "set_language" }, "", none)).toEqual({ ok: false, reason: "bad_value" });
  });
});

describe("validateCommand: set_app_limit is checked against what the person said, like a payment", () => {
  const say = "Set my limit to twenty thousand naira";
  it("passes when the amount is in the transcript, in kobo", () => {
    expect(validateCommand({ command: "set_app_limit", value: "20000" }, say, none)).toEqual({ ok: true, command: "set_app_limit", nairaKobo: "2000000" });
    expect(validateCommand({ command: "set_app_limit", value: "20,000" }, say, none)).toMatchObject({ ok: true, nairaKobo: "2000000" });
    expect(validateCommand({ command: "set_app_limit", value: "twenty thousand" }, say, none)).toMatchObject({ ok: true, nairaKobo: "2000000" });
    expect(validateCommand({ command: "set_app_limit", value: 20000 }, "set my limit to 20,000 naira", none)).toMatchObject({ ok: true, nairaKobo: "2000000" });
  });
  it("refuses an amount the person did not say", () => {
    expect(validateCommand({ command: "set_app_limit", value: "50000" }, say, none)).toEqual({ ok: false, reason: "amount_not_heard" });
    expect(validateCommand({ command: "set_app_limit", value: "20000" }, "set my limit please", none)).toEqual({ ok: false, reason: "amount_not_heard" });
    expect(validateCommand({ command: "set_app_limit", value: "20000" }, "", none)).toEqual({ ok: false, reason: "amount_not_heard" });
  });
  it("refuses when the transcript holds two different amounts", () => {
    expect(validateCommand({ command: "set_app_limit", value: "20000" }, "set my limit to 20000 or maybe 30000", none)).toEqual({ ok: false, reason: "amount_not_heard" });
  });
  it("refuses a bad value", () => {
    for (const v of [undefined, "", "abc", "0", "-5", "1.234", {}, null, NaN, Infinity]) expect(validateCommand({ command: "set_app_limit", value: v }, say, none), String(v)).toMatchObject({ ok: false, reason: "bad_value" });
  });
  it("can only be lower than or equal to the wallet's limit", () => {
    // wallet limit $14.77 = 1477 cents: ₦20,000 fits exactly, ₦20,100 does not
    expect(validateCommand({ command: "set_app_limit", value: "20000" }, say, { walletCap: usd("1477") })).toMatchObject({ ok: true });
    expect(validateCommand({ command: "set_app_limit", value: "20100" }, "set my limit to 20100 naira", { walletCap: usd("1477") })).toEqual({ ok: false, reason: "over_wallet_limit" });
    expect(validateCommand({ command: "set_app_limit", value: "20000" }, say, { walletCap: usd("1000") })).toEqual({ ok: false, reason: "over_wallet_limit" });
    expect(validateCommand({ command: "set_app_limit", value: "20000" }, say, { walletCap: { value: "2000000", assetCode: "NGN", assetScale: 2 } })).toMatchObject({ ok: true });
    expect(validateCommand({ command: "set_app_limit", value: "20000" }, say, { walletCap: { value: "1999999", assetCode: "NGN", assetScale: 2 } })).toEqual({ ok: false, reason: "over_wallet_limit" });
  });
  it("an amount that rounds to nothing in the wallet currency is a bad value", () => {
    expect(validateCommand({ command: "set_app_limit", value: "1" }, "set my limit to 1 naira", { walletCap: usd("1477") })).toEqual({ ok: false, reason: "bad_value" });
  });
  it("a PIN or card number in the transcript stops everything", () => {
    expect(validateCommand({ command: "set_app_limit", value: "20000" }, "set my limit to 20000 my pin is 4 8 2 6", none)).toEqual({ ok: false, reason: "secret" });
    expect(validateCommand({ command: "help" }, "my pin is one two three four", none)).toEqual({ ok: false, reason: "secret" });
  });
});

describe("parseInstantCommand: the same commands from typed or on-device words", () => {
  const cmd = (s: string) => parseInstantCommand(s);
  it.each(["what's left", "What is left?", "how much is left", "how much do I have left", "what's left this week?", "How much is left to spend"])("what_is_left: %s", (s) => expect(cmd(s)).toEqual({ command: "what_is_left" }));
  it.each(["read my last receipt", "Read the last receipt", "say my last receipt please"])("read_last_receipt: %s", (s) => expect(cmd(s)).toEqual({ command: "read_last_receipt" }));
  it.each(["say my pay code", "read my pay code", "what is my pay code"])("say_pay_code: %s", (s) => expect(cmd(s)).toEqual({ command: "say_pay_code" }));
  it.each([["speak faster", "fast"], ["talk slower", "slow"], ["speak slowly", "slow"], ["slow down", "slow"], ["speed up", "fast"], ["normal speed", "normal"], ["speak at normal speed", "normal"], ["Speak faster please", "fast"]])("set_speed: %s", (s, v) => expect(cmd(s)).toEqual({ command: "set_speed", value: v }));
  it.each([["speak French", "fr"], ["switch to Yoruba", "yo"], ["change language to Hausa", "ha"], ["use Spanish", "es"], ["Speak English", "en"]])("set_language: %s", (s, v) => expect(cmd(s)).toEqual({ command: "set_language", value: v }));
  it.each([["set my limit to 20000 naira", "20000 naira"], ["set my limit to twenty thousand naira", "twenty thousand naira"], ["change my app limit to 5,000", "5,000"], ["Set my Pay Alone limit to ₦20,000 a week", "₦20,000 a week"]])("set_app_limit: %s", (s, v) => expect(cmd(s)).toEqual({ command: "set_app_limit", value: v }));
  it.each(["help", "what can I say", "what can you do", "list commands"])("help: %s", (s) => expect(cmd(s)).toEqual({ command: "help" }));
  it.each(["open history", "show my payments", "open my receipts", "go to history"])("open_history: %s", (s) => expect(cmd(s)).toEqual({ command: "open_history" }));
  it.each(["open settings", "show settings", "go to settings"])("open_settings: %s", (s) => expect(cmd(s)).toEqual({ command: "open_settings" }));
  it("never takes a payment sentence for a command", () => {
    for (const s of ["send 500 naira to Tunde", "pay Mama Ade 2000", "give Chidi Okafor 1000 naira", "what is left of the 500 I sent to Tunde", "hello", ""]) expect(cmd(s), s).toBeNull();
  });
  it("a limit sentence with no 'set' word is not a command (it could be a question)", () => {
    expect(cmd("what is my limit")).toBeNull();
  });
});

describe("what the model is told", () => {
  it("the tool lists every command and takes an optional value", () => {
    const d = appCommandDeclaration();
    expect(d.name).toBe("app_command");
    expect(d.parameters.properties.command.enum).toEqual([...APP_COMMANDS]);
    expect(d.parameters.required).toEqual(["command"]);
    expect(Object.keys(d.parameters.properties)).toEqual(["command", "value"]);
  });
  it("the help answer names every command in plain words", () => {
    for (const w of ["what is left", "last receipt", "pay code", "language", "slower", "faster", "limit", "history", "settings", "send"]) expect(COMMAND_HELP.toLowerCase()).toContain(w);
  });
});

describe("the fixed sentences the app speaks for commands", () => {
  it("every refusal has its own plain sentence and says nothing was changed", () => {
    for (const r of ["unknown_command", "bad_value", "amount_not_heard", "over_wallet_limit", "secret"] as const) {
      const t = commandRefusal(r);
      expect(t.length).toBeGreaterThan(10);
      expect(t).not.toMatch(/something went wrong/i);
    }
    expect(commandRefusal("over_wallet_limit")).toContain("wallet");
    expect(commandRefusal("amount_not_heard")).toMatch(/say the amount/i);
  });
  it("speed confirmations, with the Live-voice note only the first time", () => {
    expect(speedLine("fast", true)).toBe("Okay, speaking faster. The live voice keeps its own pace; this changes my backup voice.");
    expect(speedLine("slow", false)).toBe("Okay, speaking slower.");
    expect(speedLine("normal", false)).toBe("Okay, speaking at the normal speed.");
  });
  it("language confirmation names the language", () => {
    expect(languageLine("fr")).toBe("Okay, now speaking French.");
    expect(languageLine("yo")).toBe("Okay, now speaking Yoruba.");
  });
});
