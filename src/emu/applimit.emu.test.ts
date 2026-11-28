// The app's weekly limit through the real API routes, signed in through the Auth emulator, stored in the Firestore emulator.
// set_app_limit needs the PIN (server-verified) and pay/start then enforces it.
import { beforeAll, describe, expect, it } from "vitest";
import { initializeApp } from "firebase/app";
import { connectAuthEmulator, getAuth, signInAnonymously } from "firebase/auth";
import { connectFirestoreEmulator, doc, getDoc, getFirestore } from "firebase/firestore";
import { POST as setPin } from "@/app/api/pin/route";
import { POST as payStart } from "@/app/api/pay/start/route";
import { POST as payFinish } from "@/app/api/pay/finish/route";
import { POST as limitStatus } from "@/app/api/limit/status/route";
import { POST as limitStart } from "@/app/api/limit/start/route";
import { POST as limitFinish } from "@/app/api/limit/finish/route";
import { FirestoreStore } from "@/lib/store/firestore";

const app = initializeApp({ projectId: "pay-alone-hybrid", apiKey: "emulator-only" }, "applimit-test");
const auth = getAuth(app);
connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
const db = getFirestore(app);
connectFirestoreEmulator(db, "127.0.0.1", 8085);

let token = "";
let uid = "";
const call = async (route: (r: Request) => Promise<Response>, body: unknown, t = token) => {
  const res = await route(new Request("https://pay-alone-hybrid.vercel.app/api", { method: "POST", headers: { authorization: `Bearer ${t}`, "content-type": "application/json" }, body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
};

beforeAll(async () => {
  process.env.APP_SECRET = "test-secret-test-secret-test-secret-1234";
  const u = await signInAnonymously(auth);
  token = await u.user.getIdToken();
  uid = u.user.uid;
});

describe("app limit (emulators)", () => {
  it("refuses a caller who is not signed in", async () => {
    expect((await call(limitStart, { nairaKobo: "100000" }, "forged")).status).toBe(401);
    expect((await call(limitStatus, {}, "forged")).status).toBe(401);
  });

  it("set_app_limit needs approval: no PIN set, a wrong PIN and a tap change nothing; the right PIN stores it on the server", async () => {
    expect((await call(limitStart, { nairaKobo: "100000" })).body).toEqual({ ok: false, reason: "no_pin_set" });
    expect((await call(setPin, { pin: "4826" })).body).toEqual({ ok: true });
    expect((await call(limitStatus, {})).body).toMatchObject({ ok: true, appLimit: null });

    const s = (await call(limitStart, { nairaKobo: "100000" })).body; // ₦1,000 a week
    expect(s).toMatchObject({ ok: true, limit: { value: "100000", assetCode: "NGN", assetScale: 2 }, hasPasskey: false });
    expect(s.readBack).toBe("Set your Pay Alone limit to 1,000 naira a week? Type your PIN to approve, or press Escape to cancel.");

    expect((await call(limitFinish, { requestId: s.requestId, proof: { method: "confirm-button", challenge: s.challenge } })).body).toMatchObject({ ok: false, reason: "tap_not_enough" });
    const s2 = (await call(limitStart, { nairaKobo: "100000" })).body;
    const wrong = (await call(limitFinish, { requestId: s2.requestId, proof: { method: "pin", challenge: s2.challenge, pin: "9173" } })).body;
    expect(wrong).toMatchObject({ ok: false, reason: "wrong", triesLeft: 4 });
    expect((await call(limitStatus, {})).body.appLimit).toBeNull();

    const ok = (await call(limitFinish, { requestId: s2.requestId, proof: { method: "pin", challenge: wrong.challenge, pin: "4826" } })).body;
    expect(ok).toMatchObject({ ok: true, limit: { value: "100000" } });
    expect((await call(limitStatus, {})).body.appLimit).toEqual({ value: "100000", assetCode: "NGN", assetScale: 2 });
    expect(await new FirestoreStore().get("app_limits", uid)).toMatchObject({ limit: { value: "100000" } });
  });

  it("is stored by the server only: a browser cannot read it", async () => {
    await expect(getDoc(doc(db, "app_limits", uid))).rejects.toMatchObject({ code: "permission-denied" });
  });

  it("can only be lower than or equal to the wallet's limit", async () => {
    expect((await call(limitStart, { nairaKobo: "5000001" })).body).toEqual({ ok: false, reason: "over_wallet_limit" }); // the simulated voice limit is ₦50,000
  });

  it("pay/start refuses a payment over the limit with over_app_limit, and allows one up to it", async () => {
    expect((await call(payStart, { payeeId: "c2", amountMinor: "100001" })).body).toEqual({ ok: false, reason: "over_app_limit" });
    const s = (await call(payStart, { payeeId: "c2", amountMinor: "60000" })).body;
    expect(s).toMatchObject({ ok: true });
    const f = (await call(payFinish, { requestId: s.requestId, proof: { method: "pin", challenge: s.challenge, pin: "4826" } })).body;
    expect(f.ok).toBe(true);
    // ₦600 is spent this week, so ₦401 more is over the ₦1,000 limit and ₦400 is not
    expect((await call(payStart, { payeeId: "c2", amountMinor: "40001" })).body).toEqual({ ok: false, reason: "over_app_limit" });
    expect((await call(payStart, { payeeId: "c2", amountMinor: "40000" })).body).toMatchObject({ ok: true });
  });
});
