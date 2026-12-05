// OWNER-ONLY: mark a customer as a trader (their incoming money counts) or as a test account (nothing counts).
// POST /api/admin/customer?key=<OWNER_KEY> {"userId":"...","trader":true} or {"userId":"...","test":true}
import { serverReady } from "@/lib/server/deps";
import { ownerMarkAccount } from "@/lib/server/scoreboard";
import { getStore } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "content-type": "application/json", "cache-control": "no-store", "x-robots-tag": "noindex" };

export async function POST(req: Request) {
  if (!serverReady()) return new Response("{}", { status: 503, headers });
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const r = await ownerMarkAccount(getStore(), { key: new URL(req.url).searchParams.get("key"), expected: process.env.OWNER_KEY, userId: b.userId, trader: b.trader, test: b.test });
  return new Response(JSON.stringify(r.body), { status: r.status, headers });
}
