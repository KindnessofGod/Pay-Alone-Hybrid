import { test } from "node:test";
import assert from "node:assert/strict";
import { Shop } from "../shop.js";

test("an empty cart has total 0 and no payment request", () => {
  const s = new Shop();
  assert.equal(s.getState().totalMinor, "0");
  assert.deepEqual(s.paymentAsk(), { ok: false, reason: "cart_empty" });
});

test("adding items sums in integer kobo, never floats", () => {
  const s = new Shop();
  s.addItem("bread", 2);
  const r = s.addItem("oil", 1);
  assert.equal(r.ok, true);
  assert.equal(s.getState().totalMinor, "720000"); // 2 x 150000 + 420000
  assert.equal(typeof s.getState().totalMinor, "string");
});

test("unknown item, zero, negative, fractional and huge quantities are refused and change nothing", () => {
  const s = new Shop();
  for (const [id, q] of [["car", 1], ["bread", 0], ["bread", -1], ["bread", 1.5], ["bread", 1000]]) {
    const r = s.addItem(id, q);
    assert.equal(r.ok, false);
  }
  assert.equal(s.getState().totalMinor, "0");
  assert.equal(s.getState().version, 0);
});

test("each change bumps the version", () => {
  const s = new Shop();
  s.addItem("bread", 1);
  s.addItem("rice", 1);
  assert.equal(s.getState().version, 2);
});

test("the payment ask carries only amount, payee and a reference, with the total from the cart", () => {
  const s = new Shop();
  s.addItem("rice", 1);
  const a = s.paymentAsk();
  assert.equal(a.ok, true);
  assert.deepEqual(Object.keys(a.ask).sort(), ["amountMinor", "payee", "reference"]);
  assert.equal(a.ask.amountMinor, "650000");
  assert.equal(a.ask.payee, "Harbor Shop");
  assert.match(a.ask.reference, /^order-\d+$/);
});

test("a change after the ask invalidates the old reference", () => {
  const s = new Shop();
  s.addItem("rice", 1);
  const first = s.paymentAsk().ask.reference;
  s.addItem("bread", 1);
  assert.notEqual(s.paymentAsk().ask.reference, first);
});

test("state never contains a PIN, pay code or approval flag", () => {
  const s = new Shop();
  s.addItem("rice", 1);
  assert.doesNotMatch(JSON.stringify([s.getState(), s.paymentAsk()]), /pin|paycode|approved|paid/i);
});
