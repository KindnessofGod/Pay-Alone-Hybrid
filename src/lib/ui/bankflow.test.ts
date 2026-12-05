import { describe, expect, it } from "vitest";
import { BANK_STAGES, describeStep, entryKind, initialState, reduce, spokenOf, topBanks, type BankState, type Ev, type Out } from "./bankflow";

const STATUS = { mode: "sandbox" as const, hasAccount: false, consentVersion: "v1", consentText: "We will check your identity with the bank. Press Enter to agree." };
const BANKS = [
  { name: "Access Bank", code: "044" }, { name: "Guaranty Trust Bank", code: "058" }, { name: "First Bank of Nigeria", code: "011" },
  { name: "United Bank For Africa", code: "033" }, { name: "Zenith Bank", code: "057" }, { name: "OPay Digital Services Limited", code: "999992" },
  { name: "Moniepoint Microfinance Bank", code: "50515" }, { name: "PalmPay Limited", code: "999991" }, { name: "Wema Bank", code: "035" }, { name: "First City Monument Bank", code: "214" },
];
const key = (k: string): Ev => ({ type: "key", key: k });
const enter = (len = 0, text?: string): Ev => ({ type: "enter", len, text });
const esc: Ev = { type: "escape" };

function run(s: BankState, ...evs: Ev[]) {
  let last: Out = { state: s, say: "" };
  for (const e of evs) last = reduce(last.state, e);
  return last;
}
const fresh = (over: Partial<typeof STATUS> = {}) => initialState({ ...STATUS, ...over });
const asResult = (of: string, res: unknown): Ev => ({ type: "result", of: of as never, res: res as never });

describe("bank card: home menu", () => {
  it("opens on home and speaks the menu with the same labels as the buttons", () => {
    const s = fresh();
    expect(s.step).toBe("home");
    const d = describeStep(s);
    expect(d.options.map((o) => o.key)).toEqual(["1", "2", "3", "4", "0"]);
    const said = spokenOf(s);
    for (const o of d.options) expect(said).toContain(o.label);
    expect(d.options[0].label).toBe("Open my account");
  });

  it("hides Open my account once there is one", () => {
    const s = initialState({ ...STATUS, hasAccount: true });
    expect(describeStep(s).options.map((o) => o.key)).toEqual(["2", "3", "4", "0"]);
    const r = reduce(s, key("1"));
    expect(r.state.step).toBe("home");
    expect(r.say).toMatch(/press/i);
  });

  it("labels the badge by mode", () => {
    expect(describeStep(fresh()).badge).toBe("SANDBOX: play money");
    expect(describeStep(initialState({ ...STATUS, mode: "live" })).badge).toBe("REAL MONEY");
  });

  it("0 and Escape on home close the card; Enter repeats the menu", () => {
    expect(reduce(fresh(), key("0")).effect).toEqual({ kind: "close" });
    expect(reduce(fresh(), esc).effect).toEqual({ kind: "close" });
    const r = reduce(fresh(), enter());
    expect(r.state.step).toBe("home");
    expect(r.say).toContain("Open my account");
  });

  it("never stays silent on a key that does nothing", () => {
    const r = reduce(fresh(), key("7"));
    expect(r.state.step).toBe("home");
    expect(r.say).toMatch(/press/i);
  });
});

describe("bank card: opening an account", () => {
  it("goes consent, id type, id number, phone, email, waiting", () => {
    let r = run(fresh(), key("1"));
    expect(r.state.step).toBe("consent");
    expect(r.say).toContain(STATUS.consentText);
    r = run(r.state, enter());
    expect(r.state.step).toBe("idType");
    r = run(r.state, key("2"));
    expect(r.state.step).toBe("idNumber");
    expect(r.state.idType).toBe("NIN");
    r = run(r.state, enter(11));
    expect(r.state.step).toBe("phone");
    r = run(r.state, enter(11, "08012345678"));
    expect(r.state.step).toBe("email");
    r = run(r.state, enter(0, ""));
    expect(r.state.step).toBe("waiting");
    expect(r.effect).toEqual({ kind: "openStart" });
    expect(r.state.email).toBe("");
  });

  it("the identity number takes exactly 11 digits: fewer or more does nothing but speak", () => {
    const at = run(fresh(), key("1"), enter(), key("1")).state;
    expect(at.step).toBe("idNumber");
    for (const len of [0, 10, 12]) {
      const r = reduce(at, enter(len));
      expect(r.state.step).toBe("idNumber");
      expect(r.effect).toBeUndefined();
      expect(r.say).toMatch(/11 digits/);
      expect(r.say).toMatch(/Enter/);
    }
    expect(reduce(at, enter(11)).state.step).toBe("phone");
  });

  it("does not keep the identity number, and never says how many digits were typed", () => {
    const at = run(fresh(), key("1"), enter(), key("1")).state;
    const r = reduce(at, enter(11));
    expect(JSON.stringify(r)).not.toMatch(/\d{11}/);
    expect(entryKind("idNumber")).toBe("digits");
  });

  it("checks the phone number: 11 digits starting with 0", () => {
    const at = run(fresh(), key("1"), enter(), key("1"), enter(11)).state;
    for (const t of ["", "0801234567", "18012345678", "080123456789", "0801234567a"]) {
      const r = reduce(at, enter(t.length, t));
      expect(r.state.step).toBe("phone");
      expect(r.say).toMatch(/Enter/);
    }
  });

  it("email can be typed or skipped with Enter, a bad one is refused", () => {
    const at = run(fresh(), key("1"), enter(), key("1"), enter(11), enter(11, "08012345678")).state;
    expect(at.step).toBe("email");
    expect(reduce(at, enter(5, "nope")).state.step).toBe("email");
    const ok = reduce(at, enter(11, "a@example.com"));
    expect(ok.state.step).toBe("waiting");
    expect(ok.state.email).toBe("a@example.com");
    expect(ok.effect).toEqual({ kind: "openStart" });
  });

  it("when the bank needs an email, skipping is not allowed", () => {
    const waiting = run(fresh(), key("1"), enter(), key("1"), enter(11), enter(11, "08012345678"), enter(0, "")).state;
    const r = reduce(waiting, asResult("openStart", { ok: false, reason: "email_needed" }));
    expect(r.state.step).toBe("email");
    expect(r.state.emailRequired).toBe(true);
    const skip = reduce(r.state, enter(0, ""));
    expect(skip.state.step).toBe("email");
    expect(skip.effect).toBeUndefined();
  });

  const waiting = () => run(fresh(), key("1"), enter(), key("1"), enter(11), enter(11, "08012345678"), enter(0, "")).state;

  it("start ok speaks the server's line and asks for the code", () => {
    const r = reduce(waiting(), asResult("openStart", { ok: true, spoken: "A code was sent to your phone." }));
    expect(r.state.step).toBe("code");
    expect(r.say).toContain("A code was sent to your phone.");
    expect(r.say).toMatch(/press Enter/i);
    expect(r.say).not.toMatch(/\d{4,}/);
  });

  it("start failures route to the right step", () => {
    const route = (reason: string) => reduce(waiting(), asResult("openStart", { ok: false, reason })).state.step;
    expect(route("bad_id_number")).toBe("idNumber");
    expect(route("identity_not_found")).toBe("idNumber");
    expect(route("bad_phone")).toBe("phone");
    expect(route("bad_email")).toBe("email");
    expect(route("email_needed")).toBe("email");
    expect(route("consent_needed")).toBe("consent");
    for (const r of ["identity_in_use", "too_many_checks", "bank_unreachable", "paused", "real_money_off", "app_check_off", "already_open", "being_checked", "support_number_missing"]) expect(route(r), r).toBe("result");
    const t = reduce(waiting(), asResult("openStart", { ok: false, reason: "bank_unreachable" }));
    expect(t.say).toMatch(/Enter/);
    expect(t.state.canCheck).toBe(false);
  });

  it("the code step: Enter with a code asks the server, with nothing it speaks", () => {
    const code = reduce(waiting(), asResult("openStart", { ok: true, spoken: "Sent." })).state;
    const no = reduce(code, enter(2));
    expect(no.state.step).toBe("code");
    expect(no.effect).toBeUndefined();
    const go = reduce(code, enter(6));
    expect(go.effect).toEqual({ kind: "openFinish" });
    expect(go.state.step).toBe("waiting");
  });

  it("wrong code: says tries left and stays on the code step; last try leaves", () => {
    const code = reduce(waiting(), asResult("openStart", { ok: true, spoken: "Sent." })).state;
    const w = reduce(reduce(code, enter(6)).state, asResult("openFinish", { ok: false, reason: "wrong_code", triesLeft: 2 }));
    expect(w.state.step).toBe("code");
    expect(w.say).toContain("2 tries left");
    const dead = reduce(reduce(code, enter(6)).state, asResult("openFinish", { ok: false, reason: "wrong_code", triesLeft: 0 }));
    expect(dead.state.step).toBe("result");
  });

  it("account opened: speaks the server's line, then Enter returns home with an account", () => {
    const code = reduce(waiting(), asResult("openStart", { ok: true, spoken: "Sent." })).state;
    const done = reduce(reduce(code, enter(6)).state, asResult("openFinish", { ok: true, accountNumber: "0123456789", accountName: "Ada", spoken: "Your account is open." }));
    expect(done.state.step).toBe("opened");
    expect(done.state.hasAccount).toBe(true);
    expect(done.say).toContain("Your account is open.");
    const home = reduce(done.state, enter());
    expect(home.state.step).toBe("home");
    expect(describeStep(home.state).options.map((o) => o.key)).not.toContain("1");
  });

  it("other finish failures end on a result with a spoken key", () => {
    const code = reduce(waiting(), asResult("openStart", { ok: true, spoken: "Sent." })).state;
    for (const reason of ["start_again", "being_checked", "identity_in_use", "outcome_unknown", "bank_refused", "bank_unreachable"]) {
      const r = reduce(reduce(code, enter(6)).state, asResult("openFinish", { ok: false, reason }));
      expect(r.state.step, reason).toBe("result");
      expect(r.say, reason).toMatch(/press/i);
    }
  });

  it("Escape goes back one step; 0 is only back on menu steps", () => {
    const idn = run(fresh(), key("1"), enter(), key("1")).state;
    expect(reduce(idn, esc).state.step).toBe("idType");
    expect(reduce(idn, key("0")).state.step).toBe("idNumber"); // a digit, not back
    expect(reduce(reduce(idn, esc).state, key("0")).state.step).toBe("consent");
  });

  it("without consent text it cannot open and says so", () => {
    const r = reduce(initialState({ ...STATUS, consentText: null }), key("1"));
    expect(r.state.step).toBe("result");
    expect(r.say).toMatch(/Enter/);
  });
});

describe("bank card: arrivals", () => {
  it("asks the server, speaks the server's line, Enter goes home", () => {
    const r = reduce(fresh(), key("2"));
    expect(r.effect).toEqual({ kind: "arrivals" });
    expect(r.state.step).toBe("loading");
    const a = reduce(r.state, asResult("arrivals", { ok: true, spoken: "No money has arrived today. Your balance is 500 naira." }));
    expect(a.state.step).toBe("arrivals");
    expect(a.say).toContain("No money has arrived today.");
    expect(reduce(a.state, enter()).state.step).toBe("home");
    const f = reduce(r.state, asResult("arrivals", { ok: false, reason: "no_account" }));
    expect(f.state.step).toBe("result");
    expect(f.say).toMatch(/Enter/);
  });

  it("a wait speaks instead of ignoring keys", () => {
    const r = reduce(reduce(fresh(), key("2")).state, enter());
    expect(r.say).toMatch(/moment|wait/i);
  });
});

describe("bank card: sending to a bank account", () => {
  const atBankChoice = () => {
    const l = reduce(fresh(), key("3"));
    expect(l.effect).toEqual({ kind: "banks" });
    return reduce(l.state, asResult("banks", { ok: true, banks: BANKS })).state;
  };

  it("shows the eight common banks numbered, matched by name, skipping missing ones, plus 9 to type", () => {
    const top = topBanks(BANKS);
    expect(top.map((b) => b.label)).toEqual(["Access", "GTBank (Guaranty Trust)", "First Bank", "UBA", "Zenith", "Opay", "Moniepoint", "Palmpay"]);
    expect(top[2].code).toBe("011"); // not First City Monument
    expect(topBanks(BANKS.filter((b) => !/opay/i.test(b.name))).map((b) => b.label)).not.toContain("Opay");
    const s = atBankChoice();
    const d = describeStep(s);
    expect(d.options.map((o) => o.key)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"]);
    expect(d.options[8].label).toBe("Type the bank's name");
    const said = spokenOf(s);
    for (const o of d.options) expect(said).toContain(o.label);
  });

  it("picking a bank goes to the account number: exactly 10 digits", () => {
    const s = reduce(atBankChoice(), key("2")).state;
    expect(s.step).toBe("acct");
    expect(s.bankCode).toBe("058");
    expect(reduce(s, enter(9, "012345678")).state.step).toBe("acct");
    expect(reduce(s, enter(11, "01234567890")).state.step).toBe("acct");
    const a = reduce(s, enter(10, "0123456789"));
    expect(a.state.step).toBe("amount");
    expect(a.state.accountNumber).toBe("0123456789");
  });

  it("type the bank's name: filter then choose", () => {
    const s = reduce(atBankChoice(), key("9")).state;
    expect(s.step).toBe("bankName");
    expect(entryKind("bankName")).toBe("text");
    expect(reduce(s, enter(3, "zzz")).state.step).toBe("bankName");
    const m = reduce(s, enter(4, "wema"));
    expect(m.state.step).toBe("bankPick");
    expect(describeStep(m.state).options.map((o) => o.label)).toEqual(["Wema Bank", "Back"]);
    const p = reduce(m.state, key("1"));
    expect(p.state.step).toBe("acct");
    expect(p.state.bankCode).toBe("035");
  });

  it("an unknown number key in bank choice speaks", () => {
    const r = reduce(reduce(fresh(), key("3")).state, asResult("banks", { ok: true, banks: [{ name: "Zenith Bank", code: "057" }] }));
    const bad = reduce(r.state, key("5"));
    expect(bad.state.step).toBe("bankChoice");
    expect(bad.say).toMatch(/press/i);
  });

  it("amount is typed in naira and sent as integer kobo", () => {
    const s = reduce(reduce(atBankChoice(), key("1")).state, enter(10, "0123456789")).state;
    expect(reduce(s, enter(0, "")).state.step).toBe("amount");
    expect(reduce(s, enter(3, "abc")).state.step).toBe("amount");
    expect(reduce(s, enter(1, "0")).state.step).toBe("amount");
    expect(reduce(s, enter(5, "10.555")).state.step).toBe("amount");
    const ok = reduce(s, enter(7, "1,250.5"));
    expect(ok.state.amountMinor).toBe("125050");
    expect(ok.effect).toEqual({ kind: "sendStart" });
    expect(ok.state.step).toBe("sending");
    expect(reduce(s, enter(2, "50")).state.amountMinor).toBe("5000");
  });

  const quoted = (newPayee: boolean, hasPasskey = false) => {
    const s = reduce(reduce(atBankChoice(), key("1")).state, enter(10, "0123456789")).state;
    const sent = reduce(s, enter(2, "50")).state;
    return reduce(sent, asResult("sendStart", { ok: true, requestId: "req_abc123", challenge: "ch1", readBack: "Send 50 naira to Ada, account ending 6789.", newPayee, hasPasskey }));
  };

  it("read-back is the server's sentence, spoken as is", () => {
    const q = quoted(false);
    expect(q.say).toContain("Send 50 naira to Ada, account ending 6789.");
    expect(q.state.step).toBe("approve");
  });

  it("the new-payee step comes only when newPayee, before the PIN", () => {
    const q = quoted(true);
    expect(q.state.step).toBe("newPayee");
    expect(q.say).toContain("Send 50 naira to Ada");
    expect(q.say).toMatch(/press 1 for confirm this new person/i);
    expect(reduce(q.state, enter(4)).effect).toBeUndefined(); // no PIN yet
    const c = reduce(q.state, key("1"));
    expect(c.state.step).toBe("approve");
    expect(c.state.newPayeeOk).toBe(true);
    expect(reduce(q.state, key("0")).state.step).toBe("home");
  });

  it("approve: a PIN of 4 to 6 digits goes as pin; nothing typed with a fingerprint goes as passkey; otherwise it speaks", () => {
    const q = quoted(false, true).state;
    expect(reduce(q, enter(2)).effect).toBeUndefined();
    expect(reduce(q, enter(2)).say).toMatch(/PIN/);
    expect(reduce(q, enter(4)).effect).toEqual({ kind: "pay", method: "pin" });
    expect(reduce(q, enter(6)).effect).toEqual({ kind: "pay", method: "pin" });
    expect(reduce(q, enter(7)).effect).toBeUndefined();
    expect(reduce(q, enter(0)).effect).toEqual({ kind: "pay", method: "passkey" });
    const noKey = quoted(false, false).state;
    expect(reduce(noKey, enter(0)).effect).toBeUndefined();
    expect(reduce(noKey, enter(0)).say).toMatch(/PIN/);
  });

  it("a fingerprint attempt waits, and a failed one falls back to the PIN", () => {
    const q = quoted(false, true).state;
    const f = reduce(q, enter(0));
    expect(f.state.step).toBe("sending");
    const bad = reduce(f.state, { type: "fingerprintFailed" });
    expect(bad.state.step).toBe("approve");
    expect(bad.say).toMatch(/PIN/);
    const ok = reduce(f.state, asResult("pay", { ok: true, receipt: { state: "completed" }, spoken: "Sent." }));
    expect(ok.state.step).toBe("result");
  });

  it("wrong PIN keeps the card open with the new challenge and tries left", () => {
    const q = quoted(false).state;
    const p = reduce(q, enter(4)).state;
    const w = reduce(p, asResult("pay", { ok: false, reason: "wrong", triesLeft: 2, challenge: "ch2" }));
    expect(w.state.step).toBe("approve");
    expect(w.state.quote?.challenge).toBe("ch2");
    expect(w.say).toContain("2 tries left");
    const locked = reduce(p, asResult("pay", { ok: false, reason: "locked" }));
    expect(locked.state.step).toBe("result");
  });

  it("success speaks the server's receipt line; processing offers key 3 to check again", () => {
    const p = reduce(quoted(false).state, enter(4)).state;
    const ok = reduce(p, asResult("pay", { ok: true, receipt: { state: "completed" }, spoken: "Sent. 50 naira to Ada." }));
    expect(ok.state.step).toBe("result");
    expect(ok.say).toContain("Sent. 50 naira to Ada.");
    expect(ok.state.canCheck).toBe(false);
    const proc = reduce(p, asResult("pay", { ok: true, receipt: { state: "processing" }, spoken: "Not confirmed yet." }));
    expect(proc.state.canCheck).toBe(true);
    expect(proc.say).toMatch(/Press 3 to check again/);
    const again = reduce(proc.state, key("3"));
    expect(again.effect).toEqual({ kind: "check" });
    const unknown = reduce(p, asResult("pay", { ok: true, receipt: { state: "unknown" }, spoken: "Not confirmed." }));
    expect(unknown.state.canCheck).toBe(true);
    const done = reduce(again.state, asResult("check", { ok: true, receipt: { state: "completed" }, spoken: "Sent." }));
    expect(done.state.canCheck).toBe(false);
    expect(reduce(done.state, key("3")).effect).toBeUndefined();
    expect(reduce(done.state, enter()).state.step).toBe("home");
  });

  it("start failures end on a result with a spoken key", () => {
    const s = reduce(reduce(atBankChoice(), key("1")).state, enter(10, "0123456789")).state;
    const sent = reduce(s, enter(2, "50")).state;
    for (const reason of ["account_not_found", "over_payment_limit", "paused", "no_pin_set", "bank_unreachable"]) {
      const r = reduce(sent, asResult("sendStart", { ok: false, reason }));
      expect(r.state.step, reason).toBe("result");
      expect(r.say, reason).toMatch(/press/i);
    }
  });

  it("Escape in the approve step goes home and clears the quote", () => {
    const r = reduce(quoted(false).state, esc);
    expect(r.state.step).toBe("home");
    expect(r.state.quote).toBeNull();
  });
});

describe("bank card: airtime, data, TV, electricity", () => {
  const providers = [{ id: "p1", name: "MTN", bundles: [{ bundleCode: "b1", name: "1GB", amountMinor: "30000", duration: "30 days" }, { bundleCode: "b2", name: "2GB", amountMinor: "50000", duration: "30 days" }] }, { id: "p2", name: "Airtel", bundles: [] }];
  const toKind = (k: string) => {
    const r = reduce(fresh(), key("4"));
    expect(r.state.step).toBe("billKind");
    return reduce(r.state, key(k));
  };
  const loaded = (k: string) => reduce(toKind(k).state, asResult("providers", { ok: true, providers })).state;

  it("kind menu: 1 airtime, 2 data, 3 TV, 4 electricity, each loads providers", () => {
    expect(describeStep(reduce(fresh(), key("4")).state).options.map((o) => o.label)).toEqual(["Airtime", "Data", "Cable TV", "Electricity", "Back"]);
    expect(toKind("1").effect).toEqual({ kind: "providers", billKind: "airtime" });
    expect(toKind("2").effect).toEqual({ kind: "providers", billKind: "data" });
    expect(toKind("3").effect).toEqual({ kind: "providers", billKind: "cabletv" });
    expect(toKind("4").effect).toEqual({ kind: "providers", billKind: "utility" });
  });

  it("airtime: provider, phone, amount, then start", () => {
    let s = loaded("1");
    expect(s.step).toBe("provider");
    s = reduce(s, key("1")).state;
    expect(s.step).toBe("billTarget");
    expect(reduce(s, enter(5, "08012")).state.step).toBe("billTarget");
    s = reduce(s, enter(11, "08012345678")).state;
    expect(s.step).toBe("billAmount");
    const r = reduce(s, enter(3, "500"));
    expect(r.effect).toEqual({ kind: "billStart" });
    expect(r.state.amountMinor).toBe("50000");
  });

  it("data: provider, bundle, phone, then start with no amount typed", () => {
    let s = loaded("2");
    s = reduce(s, key("1")).state;
    expect(s.step).toBe("bundle");
    expect(describeStep(s).options.map((o) => o.label).slice(0, 2)).toEqual(["1GB", "2GB"].map((n, i) => `${n}, ${["300", "500"][i]} naira, 30 days`));
    s = reduce(s, key("2")).state;
    expect(s.bundle?.bundleCode).toBe("b2");
    expect(s.step).toBe("billTarget");
    const r = reduce(s, enter(11, "08012345678"));
    expect(r.effect).toEqual({ kind: "billStart" });
  });

  it("cable TV asks for the card number and electricity for the meter number, then the amount", () => {
    let tv = reduce(loaded("3"), key("1")).state;
    tv = reduce(tv, key("1")).state;
    expect(tv.step).toBe("billTarget");
    expect(describeStep(tv).prompt).toMatch(/card/i);
    expect(reduce(tv, enter(10, "1234567890")).effect).toEqual({ kind: "billStart" });
    let el = reduce(loaded("4"), key("1")).state;
    expect(el.step).toBe("billTarget");
    expect(describeStep(el).prompt).toMatch(/meter/i);
    el = reduce(el, enter(11, "12345678901")).state;
    expect(el.step).toBe("billAmount");
  });

  it("an empty provider list speaks and offers a way back", () => {
    const r = reduce(toKind("1").state, asResult("providers", { ok: true, providers: [] }));
    expect(r.state.step).toBe("result");
    expect(r.say).toMatch(/Enter/);
  });

  it("a bill quote then goes to approve with the server's read-back, and pays through the same pay effect", () => {
    let s = reduce(reduce(loaded("1"), key("1")).state, enter(11, "08012345678")).state;
    s = reduce(s, enter(3, "500")).state;
    const q = reduce(s, asResult("billStart", { ok: true, requestId: "req_b1", challenge: "c", readBack: "Buy 500 naira airtime.", hasPasskey: false }));
    expect(q.state.step).toBe("approve");
    expect(q.say).toContain("Buy 500 naira airtime.");
    expect(q.state.flow).toBe("bills");
    expect(reduce(q.state, enter(4)).effect).toEqual({ kind: "pay", method: "pin" });
  });
});

describe("every step is covered by the audit stage list and has something to say", () => {
  it("lists stages as short words", () => {
    for (const s of BANK_STAGES) expect(s).toMatch(/^[a-zA-Z]{3,12}$/);
  });
  it("describes each step with a prompt", () => {
    for (const step of BANK_STAGES) expect(describeStep({ ...fresh(), step }).prompt.length).toBeGreaterThan(5);
  });
});

describe("request bodies are built from state, with integer kobo", () => {
  it("builds the open, send and bill bodies", async () => {
    const { openBody, sendBody, billBody } = await import("./bankflow");
    const base = fresh();
    const s = { ...base, idType: "BVN" as const, phone: "08012345678", email: "" };
    expect(openBody(s, "12345678901")).toEqual({ consent: "v1", idType: "BVN", idNumber: "12345678901", phone: "08012345678" });
    expect(openBody({ ...s, email: "a@b.co" }, "12345678901").email).toBe("a@b.co");
    expect(sendBody({ ...base, bankCode: "058", accountNumber: "0123456789", amountMinor: "5000" })).toEqual({ bankCode: "058", accountNumber: "0123456789", amountMinor: "5000" });
    expect(billBody({ ...base, billKind: "airtime", provider: { id: "p1", name: "MTN", bundles: [] }, target: "08012345678", amountMinor: "50000" })).toEqual({ kind: "airtime", categoryId: "p1", phone: "08012345678", amountMinor: "50000" });
    expect(billBody({ ...base, billKind: "data", provider: { id: "p1", name: "MTN", bundles: [] }, bundle: { bundleCode: "b1", name: "1GB", amountMinor: "30000", duration: "30 days" }, target: "08012345678" })).toEqual({ kind: "data", categoryId: "p1", bundleCode: "b1", phone: "08012345678" });
    expect(billBody({ ...base, billKind: "utility", provider: { id: "p9", name: "IKEDC", bundles: [] }, target: "12345678901", amountMinor: "100000" })).toEqual({ kind: "utility", categoryId: "p9", meterNumber: "12345678901", amountMinor: "100000" });
    expect(billBody({ ...base, billKind: "cabletv", provider: { id: "p3", name: "DStv", bundles: [] }, bundle: { bundleCode: "b7", name: "Compact", amountMinor: "1000000", duration: "30 days" }, target: "1234567890" })).toEqual({ kind: "cabletv", categoryId: "p3", bundleCode: "b7", cardNumber: "1234567890" });
  });

  it("keeps the identity number only while it is needed", async () => {
    const { keepsIdNumber } = await import("./bankflow");
    for (const s of ["phone", "email", "waiting", "code"]) expect(keepsIdNumber(s as never)).toBe(true);
    for (const s of ["home", "idType", "idNumber", "result", "opened", "consent"]) expect(keepsIdNumber(s as never)).toBe(false);
  });
});
