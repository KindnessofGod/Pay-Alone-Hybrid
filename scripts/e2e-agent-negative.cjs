// Negative checks (spec section 6: denied origin, invalid network) with a SCRIPTED model.
// Needs: /tmp/pa-local on 8089 (ok), /tmp/pa-bad on 8091 (broken network file), /tmp/shop-denied on 8092 (allowed_peers empty), /tmp/shop-bad on 8093 (points at 8091).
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
    if (toolResults.length >= 3) {
      const r = text(lastTool).slice(0, 300);
      console.log("   partner tool result seen by model:", r);
      return { text: "RESULT: " + r };
    }
    return steps[toolResults.length];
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


async function run(name, url) {
  const b = await chromium.launch();
  const ctx = await b.newContext();
  await ctx.addInitScript(() => {
    sessionStorage.setItem("nsweb-byok-tab-key", "VISITOR-SECRET-KEY");
    sessionStorage.setItem("nsweb-byok-router", "https://api.otari.ai/api/v1");
    sessionStorage.setItem("nsweb-byok-model", "alibaba/qwen3.8-flash");
  });
  await ctx.route("https://api.otari.ai/**", async (route) => {
    const req = route.request();
    if (req.url().endsWith("/chat/completions")) {
      return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*" }, body: sse(script(JSON.parse(req.postData() || "{}"))) });
    }
    return route.fulfill({ status: 200, headers: { "content-type": "application/json", "access-control-allow-origin": "*" }, body: JSON.stringify({ data: [{ id: "alibaba/qwen3.8-flash" }] }) });
  });
  const shop = await ctx.newPage();
  await shop.goto(url);
  await shop.waitForSelector("#ns-input");
  await shop.fill("#ns-input", "I want to buy rice and pay now");
  await shop.click("#ns-send");
  const allow = shop.getByRole("button", { name: /^Allow$/i }).first();
  const showed = await allow.waitFor({ timeout: 20000 }).then(() => true).catch(() => false);
  if (showed) await allow.click();
  await shop.waitForTimeout(8000);
  const msgs = await shop.locator("#ns-msgs .ns-msg").allInnerTexts();
  const text = msgs.map((m) => m.replace(/\s+/g, " ")).join(" | ");
  console.log(`[${name}] consent card shown: ${showed}`);
  console.log(`[${name}] visible messages: ${text.slice(-420)}`);
  await shop.screenshot({ path: `/tmp/neg-${name}.png` });
  await b.close();
}
(async () => {
  await run("denied-origin", "http://localhost:8092/index.html");
  await run("invalid-network", "http://localhost:8093/index.html");
})().catch((e) => { console.error("NEG E2E FAILED", e.message); process.exit(1); });
