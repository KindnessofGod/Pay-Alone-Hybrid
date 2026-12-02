// Publisher-funded model proxy for the agent page (Open Agentic Web spec 4, "Default inference").
// The browser sends no key. The server adds its own, allows only the models in the network file,
// sets max_tokens, limits each address and the whole site per day, and answers limits in plain text.
// The money rules do not depend on this: it only carries chat text that the page already redacted.
export interface ProxyConfig {
  key: string;
  upstream: string;
  models: string[];
  origins: string[];
  maxBodyBytes: number;
  maxTokens: number;
  perIpPerMinute: number;
  dailyCap: number;
  now: () => number;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  log?: (message: string) => void;
  retryDelayMs?: number;
}
export interface ProxyRequest { body: string; ip: string; origin: string | null; headers: Record<string, string> }
export interface ProxyReply { status: number; contentType: string; text?: string; stream?: ReadableStream<Uint8Array> | null }

// The provider fails about half of identical calls, sometimes for several seconds in a row ("All upstream
// providers failed"), so tries back off: 0.5, 1, 2, 4, 4, 4 s (15.5 s at most, inside the 60 s limit).
const ATTEMPTS = 7;
export function retryDelay(attempt: number, baseMs: number): number {
  return Math.min(baseMs * 2 ** (attempt - 1), 4000);
}
const OWN_KEY = "Today's free allowance on this site is used up. To keep going, add your own key in AI model settings.";

export function createLlmProxy(cfg: ProxyConfig) {
  const perIp = new Map<string, number[]>();
  let day = Math.floor(cfg.now() / 86_400_000);
  let used = 0;
  const plain = (status: number, text: string): ProxyReply => ({ status, contentType: "text/plain", text });

  function cors(origin: string | null): Record<string, string> {
    if (!origin || !cfg.origins.includes(origin)) return {};
    return {
      "access-control-allow-origin": origin,
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": "content-type",
      vary: "Origin",
    };
  }

  async function chat(r: ProxyRequest): Promise<ProxyReply> {
    if (!r.origin || !cfg.origins.includes(r.origin)) return plain(403, "This model service only answers Pay Alone's own pages.");
    if (!cfg.key) return plain(503, "No model is set up on this site yet. Please add your own key in AI model settings.");
    if (r.body.length > cfg.maxBodyBytes) return plain(413, "That message is too long.");
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(r.body);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("shape");
    } catch {
      return plain(400, "That request could not be read.");
    }
    if (typeof parsed.model !== "string" || !cfg.models.includes(parsed.model)) return plain(400, "That model is not available here.");

    const now = cfg.now();
    const today = Math.floor(now / 86_400_000);
    if (today !== day) { day = today; used = 0; }
    if (used >= cfg.dailyCap) return plain(429, OWN_KEY);
    const recent = (perIp.get(r.ip) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= cfg.perIpPerMinute) return plain(429, "Too many messages too fast. Wait a minute, or add your own key in AI model settings.");
    recent.push(now);
    perIp.set(r.ip, recent);
    if (perIp.size > 5000) for (const [k, v] of perIp) if (v.every((t) => now - t >= 60_000)) perIp.delete(k);
    used += 1;

    const out = { ...parsed, max_tokens: Math.min(Number(parsed.max_tokens) || cfg.maxTokens, cfg.maxTokens) };
    let res: Response | null = null;
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      try {
        res = await cfg.fetch(`${cfg.upstream.replace(/\/$/, "")}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${cfg.key}` },
          body: JSON.stringify(out),
        });
      } catch {
        res = null;
      }
      // Only a failure before any answer streams is retried, and only server-side ones.
      if (res && (res.ok || res.status < 500)) break;
      if (attempt < ATTEMPTS) {
        if (res) cfg.log?.(`llm proxy: upstream ${res.status}, retry ${attempt}`);
        await new Promise((r) => setTimeout(r, retryDelay(attempt, cfg.retryDelayMs ?? 500)));
      }
    }
    if (!res) return plain(502, "The model service could not be reached. Please try again, or add your own key in AI model settings.");
    if (!res.ok) {
      let snippet = "";
      try { snippet = (await res.text()).slice(0, 300).split(cfg.key).join("[key]"); } catch { /* no body */ }
      cfg.log?.(`llm proxy: upstream ${res.status} ${snippet}`);
      return plain(502, "The model service refused the request. Please try again, or add your own key in AI model settings.");
    }
    return { status: 200, contentType: res.headers.get("content-type") ?? "text/event-stream", stream: res.body };
  }

  return { chat, cors };
}
