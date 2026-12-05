// OWNER-ONLY: raise or set one customer's limits (verified traders).
// POST /api/admin/limits?key=<OWNER_KEY> {"userId":"...","dailyKobo":"50000000","perPaymentKobo":"20000000"}
import { serverReady } from "@/lib/server/deps";
import { ownerSetLimits } from "@/lib/server/moneylimits";
import { getStore } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "content-type": "application/json", "cache-control": "no-store", "x-robots-tag": "noindex" };

export async function POST(req: Request) {
  if (!serverReady()) return new Response("{}", { status: 503, headers });
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const r = await ownerSetLimits(getStore(), { key: new URL(req.url).searchParams.get("key"), expected: process.env.OWNER_KEY, userId: b.userId, dailyKobo: b.dailyKobo, perPaymentKobo: b.perPaymentKobo });
  return new Response(JSON.stringify(r.body), { status: r.status, headers });
}
