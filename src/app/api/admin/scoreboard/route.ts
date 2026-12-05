// OWNER-ONLY scoreboard. GET /api/admin/scoreboard?key=<ADMIN_READ_KEY> (JSON) or &format=csv.
// Built from Safe Haven's own statements for LIVE customer accounts (scoreboard.ts). 404 when the key is not set.
import { safeHavenFromEnv } from "@/lib/rails/safehaven";
import { serverReady } from "@/lib/server/deps";
import { moneyModeFromEnv, ownerKeyOk } from "@/lib/server/realmoney";
import { buildScoreboard, scoreboardCsv } from "@/lib/server/scoreboard";
import { getStore } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const headers = { "content-type": "application/json", "cache-control": "no-store", "x-robots-tag": "noindex" };

export async function GET(req: Request) {
  const u = new URL(req.url);
  const k = ownerKeyOk(u.searchParams.get("key"), process.env.ADMIN_READ_KEY);
  if (k === "unset") return new Response("{}", { status: 404, headers });
  if (k === "bad") return new Response("{}", { status: 403, headers });
  if (!serverReady()) return new Response("{}", { status: 503, headers });
  const rail = safeHavenFromEnv(process.env);
  if (!rail || moneyModeFromEnv(process.env) !== "live") return new Response(JSON.stringify({ ok: false, reason: "not_live" }), { status: 200, headers });
  try {
    const s = await buildScoreboard({ store: getStore(), rail, from: process.env.SCOREBOARD_FROM ?? "2026-12-09" });
    if (u.searchParams.get("format") === "csv") return new Response(scoreboardCsv(s), { headers: { ...headers, "content-type": "text/csv" } });
    const { rows, ...summary } = s;
    return new Response(JSON.stringify({ ok: true, ...summary, rowCount: rows.length }), { headers });
  } catch (e) {
    console.error("scoreboard error", e instanceof Error ? e.name : "unknown");
    return new Response(JSON.stringify({ ok: false, reason: "bank_unreachable" }), { status: 502, headers });
  }
}
