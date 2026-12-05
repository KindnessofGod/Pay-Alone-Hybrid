// OWNER-ONLY kill switch. POST /api/admin/money?key=<OWNER_KEY> with {"paused": true} stops every bank call within
// seconds; {"paused": false} resumes. GET shows the state. 404 when OWNER_KEY is not set (or is under 24 characters).
import { serverReady } from "@/lib/server/deps";
import { isPaused, moneyModeFromEnv, ownerKeyOk, ownerSetPause } from "@/lib/server/realmoney";
import { getStore } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "content-type": "application/json", "cache-control": "no-store", "x-robots-tag": "noindex" };

export async function GET(req: Request) {
  const k = ownerKeyOk(new URL(req.url).searchParams.get("key"), process.env.OWNER_KEY);
  if (k === "unset") return new Response("{}", { status: 404, headers });
  if (k === "bad") return new Response("{}", { status: 403, headers });
  if (!serverReady()) return new Response("{}", { status: 503, headers });
  return new Response(JSON.stringify({ ok: true, mode: moneyModeFromEnv(process.env), paused: await isPaused(getStore()) }), { headers });
}

export async function POST(req: Request) {
  if (!serverReady()) return new Response("{}", { status: 503, headers });
  const body = (await req.json().catch(() => ({}))) as { paused?: unknown };
  const r = await ownerSetPause(getStore(), { key: new URL(req.url).searchParams.get("key"), expected: process.env.OWNER_KEY, paused: body.paused });
  return new Response(JSON.stringify(r.body), { status: r.status, headers });
}
