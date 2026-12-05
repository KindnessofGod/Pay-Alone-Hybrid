// Safe Haven's webhook (credit alerts). The path holds a long secret (SAFEHAVEN_WEBHOOK_SECRET), but the payload is
// still never trusted: incoming.ts finds the payment again in the bank's own records before anything is announced.
// Always answers 200 quickly for a well-formed call so the bank does not keep retrying; nothing in the answer
// says whether an account exists.
import { timingSafeEqual } from "node:crypto";
import { incomingDepsFromEnv, webhookSecret } from "@/lib/server/bankconfig";
import { serverReady } from "@/lib/server/deps";
import { receiveWebhook } from "@/lib/server/incoming";
import { getStore } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ secret: string }> }) {
  const want = webhookSecret(process.env);
  const { secret } = await ctx.params;
  const a = Buffer.from(String(secret ?? ""));
  const b = Buffer.from(want ?? "");
  if (!want || a.length !== b.length || !timingSafeEqual(a, b)) return new Response("not found", { status: 404 });
  if (!serverReady()) return new Response("not ready", { status: 503 });
  const store = getStore();
  const d = incomingDepsFromEnv(process.env, store);
  if (!d) return new Response("not set up", { status: 503 });
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: true });
  }
  try {
    const r = await receiveWebhook(d, body);
    console.info(`webhook ${r.result}`);
  } catch (e) {
    console.error("webhook error", e instanceof Error ? e.name : "unknown");
    return new Response("retry", { status: 500 }); // the bank retries; duplicates are ignored
  }
  return Response.json({ ok: true });
}
