// OWNER-ONLY: GET /api/admin/conversations?key=...&limit=20 returns the newest saved conversations as JSON.
// Needs env ADMIN_READ_KEY (compared in constant time, never logged). 404 when it is not set.
import { adminRead } from "@/lib/server/convlog";
import { serverReady } from "@/lib/server/deps";
import { getStore } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const headers = { "content-type": "application/json", "cache-control": "no-store", "x-robots-tag": "noindex" };
  const expected = process.env.ADMIN_READ_KEY;
  if (!expected) return new Response(JSON.stringify({ ok: false }), { status: 404, headers });
  if (!serverReady()) return new Response(JSON.stringify({ ok: false, reason: "server_not_set_up" }), { status: 503, headers });
  const u = new URL(req.url);
  try {
    const r = await adminRead(getStore(), u.searchParams.get("key"), expected, Number(u.searchParams.get("limit") ?? 20));
    return new Response(JSON.stringify(r.body), { status: r.status, headers });
  } catch (e) {
    console.error("admin read error", e instanceof Error ? e.name : "unknown");
    return new Response(JSON.stringify({ ok: false }), { status: 500, headers });
  }
}
