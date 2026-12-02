import { createLlmProxy } from "../../../../../../lib/agentic/llmproxy";

// Publisher-funded model route for /agent/. Needs AGENT_LLM_KEY (server only). Without it the route answers
// in plain text that no model is set up. Optional: AGENT_LLM_UPSTREAM, AGENT_LLM_DAILY_CAP.
export const runtime = "nodejs";
export const maxDuration = 60;

const ORIGINS = ["https://usepayalone.tech", "https://www.usepayalone.tech", ...(process.env.APP_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean)];
const proxy = createLlmProxy({
  key: process.env.AGENT_LLM_KEY ?? "",
  upstream: process.env.AGENT_LLM_UPSTREAM ?? "https://api.otari.ai/api/v1",
  models: ["alibaba/qwen3.8-flash"],
  origins: ORIGINS,
  maxBodyBytes: 60_000,
  maxTokens: 800,
  perIpPerMinute: 12,
  dailyCap: Number(process.env.AGENT_LLM_DAILY_CAP) || 400,
  now: () => Date.now(),
  fetch: (url, init) => fetch(url, init),
  log: (m) => console.error(m),
});

export function OPTIONS(req: Request) {
  return new Response(null, { status: 204, headers: proxy.cors(req.headers.get("origin")) });
}

export async function POST(req: Request) {
  const origin = req.headers.get("origin");
  const ip = (req.headers.get("x-forwarded-for") ?? "unknown").split(",")[0].trim();
  const r = await proxy.chat({ body: await req.text(), ip, origin, headers: {} });
  const headers = { "content-type": r.contentType, "cache-control": "no-store", ...proxy.cors(origin) };
  return new Response(r.stream ?? r.text ?? "", { status: r.status, headers });
}
