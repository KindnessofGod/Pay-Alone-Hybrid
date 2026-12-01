// End-to-end check of the cross-site flow with a SCRIPTED model (no real model, no real money, no Firebase).
//   shop (localhost:8090) -> consent card -> Pay Alone network (localhost:8089) in the shop visitor's browser
//   -> request_payment opens Pay Alone's window -> /api/* answered by this script.
// Run: serve /tmp/pa-local on 8089 and /tmp/shop-local on 8090 (see the build log), then
//   NODE_PATH=$(npm root -g) node scripts/e2e-agent.cjs
const { chromium } = require("playwright");

const jwt = (() => {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b({ alg: "none", typ: "JWT" })}.${b({ user_id: "u1", sub: "u1", exp: Math.floor(Date.now() / 1000) + 3000, iat: Math.floor(Date.now() / 1000) })}.sig`;
})();

const llmBodies = [];
const apiCalls = [];

function sse(res) {
  const chunks = [];
  if (res.tool) chunks.push({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_" + Math.random().toString(36).slice(2, 8), type: "function", function: { name: res.tool, arguments: JSON.stringify(res.args) } }] } }], model: "scripted" });
  else chunks.push({ choices: [{ index: 0, delta: { content: res.text } }], model: "scripted" });
  chunks.push({ choices: [{ index: 0, delta: {}, finish_reason: res.tool ? "tool_calls" : "stop" }], model: "scripted", usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
  return chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
}

const text = (m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content));
function script(body) {
  const msgs = body.messages || [];
  const system = msgs.filter((m) => m.role === "system").map(text).join(" ");
  const tools = (body.tools || []).map((t) => t.function.name);
  const toolResults = msgs.filter((m) => m.role === "tool");
  const lastUser = [...msgs].reverse().find((m) => m.role === "user");
  const lastTool = toolResults[toolResults.length - 1];
  if (system.includes("assistant on the Harbor Shop")) {
    // One scripted step per tool result: add rice, read the payment ask, ask Pay Alone, then answer.
    const steps = [
      { tool: "website_add_item", args: { id: "rice", quantity: 1 } },
      { tool: "website_payment_ask", args: {} },
      { tool: "pay_alone", args: { request: "Please request a payment: amountMinor 650000, payee Harbor Shop, reference order-1" } },
    ];
    return steps[toolResults.length] || { text: "Pay Alone has your request. Open Pay Alone and approve it with your fingerprint or PIN. Nothing is paid yet." };
  }
  if (system.includes("assistant on the Pay Alone")) {
    if (!lastTool) return { tool: "payment_helper", args: { request: lastUser ? text(lastUser) : "request a payment" } };
    return { text: "The request was sent and waits for the customer's own approval." };
  }
  if (system.includes("prepare a payment")) {
    if (!lastTool) return { tool: "website_request_payment", args: { amountMinor: "650000", payee: "Harbor Shop", reference: "order-1" } };
    return { text: "Request sent. It still waits for the person's own approval; no money has moved." };
  }
  return { text: "ok" };
}

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext();
  // The visitor's own key lives in this tab's session only (spec check 5: the peer never receives it).
  await ctx.addInitScript(() => {
    sessionStorage.setItem("nsweb-byok-tab-key", "VISITOR-SECRET-KEY");
    sessionStorage.setItem("nsweb-byok-router", "https://api.otari.ai/api/v1");
    sessionStorage.setItem("nsweb-byok-model", "alibaba/qwen3.8-flash");
  });
  await ctx.route("https://api.otari.ai/**", async (route) => {
    const req = route.request();
    if (req.url().endsWith("/chat/completions")) {
      const body = JSON.parse(req.postData() || "{}");
      llmBodies.push(req.postData());
      // Count how many shop steps we have scripted so far to add the first item once.
      const r = script(body);
      return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*" }, body: sse(r) });
    }
    return route.fulfill({ status: 200, headers: { "content-type": "application/json", "access-control-allow-origin": "*" }, body: JSON.stringify({ data: [{ id: "alibaba/qwen3.8-flash" }] }) });
  });
  await ctx.route("https://identitytoolkit.googleapis.com/**", (route) => {
    const lookup = route.request().url().includes(":lookup");
    const body = lookup ? { users: [{ localId: "u1", createdAt: "1", lastLoginAt: "1", providerUserInfo: [] }] } : { idToken: jwt, refreshToken: "r", expiresIn: "3600", localId: "u1", kind: "x" };
    route.fulfill({ status: 200, headers: { "content-type": "application/json", "access-control-allow-origin": "*" }, body: JSON.stringify(body) });
  });
  await ctx.route("https://securetoken.googleapis.com/**", (route) => route.fulfill({ status: 200, headers: { "content-type": "application/json", "access-control-allow-origin": "*" }, body: JSON.stringify({ id_token: jwt, refresh_token: "r", expires_in: "3600", user_id: "u1" }) }));
  await ctx.route("http://localhost:8089/api/**", async (route) => {
    const u = new URL(route.request().url());
    apiCalls.push({ path: u.pathname, body: route.request().postData(), referer: route.request().headers()["referer"] });
    const json = u.pathname === "/api/paycode" ? { ok: true, code: "123456" } : u.pathname === "/api/shop/ask" ? { ok: true, request: { id: "sr_test", ref: "42", expiresAt: Date.now() + 300000 } } : { ok: false, reason: "unexpected" };
    route.fulfill({ status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(json) });
  });

  const shop = await ctx.newPage();
  const errors = [];
  shop.on("pageerror", (e) => errors.push("shop: " + e.message));
  shop.on("console", (m) => m.type() === "error" && errors.push("shop console: " + m.text()));
  await shop.goto("http://localhost:8090/index.html");
  await shop.waitForSelector("#ns-input");
  console.log("shop status:", await shop.textContent("#assistant-status"));
  await shop.fill("#ns-input", "I want to buy rice and pay now");
  await shop.click("#ns-send");

  // Consent card for the partner (Pay Alone).
  const card = shop.locator(".ns-consent");
  await card.waitFor({ timeout: 30000 });
  console.log("consent card:", (await card.innerText()).replace(/\s+/g, " ").slice(0, 200));
  const before = apiCalls.length;
  await shop.getByRole("button", { name: /^Allow$/i }).first().click();

  // The write opens Pay Alone's own window.
  const popupPromise = ctx.waitForEvent("page", { timeout: 30000 });
  const openBtn = shop.getByRole("button", { name: /open/i }).first();
  await openBtn.waitFor({ timeout: 30000 });
  await openBtn.click();
  const popup = await popupPromise;
  popup.on("console", (m) => console.log("popup console:", m.type(), m.text().slice(0, 200)));
  popup.on("pageerror", (e) => console.log("popup pageerror:", e.message));
  console.log("popup url:", popup.url());
  await popup.waitForTimeout(4000);
  console.log("popup body:", (await popup.evaluate(() => document.body.innerText)).slice(0, 300));
  await popup.waitForSelector("main", { timeout: 20000 });
  console.log("window:", (await popup.innerText("main")).replace(/\s+/g, " ").slice(0, 220));
  console.log("api calls before confirm:", apiCalls.length - before);
  await popup.screenshot({ path: "/tmp/bridge-window.png" });
  await popup.keyboard.press("Enter");
  await popup.waitForFunction(() => /Request sent|Nothing was sent/.test(document.body.innerText), null, { timeout: 20000 });
  console.log("window after:", (await popup.innerText("main")).replace(/\s+/g, " ").slice(0, 200));
  await popup.screenshot({ path: "/tmp/bridge-window-sent.png" });
  const newTab = ctx.waitForEvent("page", { timeout: 10000 }).catch(() => null);
  await popup.keyboard.press("Enter");
  const t = await newTab;
  console.log("Open Pay Alone tab:", t ? t.url() : "none");
  await shop.waitForTimeout(4000);
  const msgs = await shop.locator("#ns-msgs .ns-msg.bot").allInnerTexts();
  console.log("last shop reply:", msgs[msgs.length - 1]?.replace(/\s+/g, " ").slice(0, 220));
  await shop.screenshot({ path: "/tmp/shop-after.png", fullPage: true });

  console.log("api calls:", JSON.stringify(apiCalls.map((c) => ({ p: c.path, ref: c.referer, b: c.body }))));
  const all = llmBodies.join("\n");
  console.log("LLM calls:", llmBodies.length, "| visitor key in any LLM body:", all.includes("VISITOR-SECRET-KEY"), "| pay code in LLM bodies:", all.includes("123456"), "| backend_token (sly_data) in LLM bodies:", all.includes("demo-customer-token"));
  console.log("errors:", errors.slice(0, 5));
  await b.close();
})().catch((e) => { console.error("E2E FAILED", e.message); process.exit(1); });
