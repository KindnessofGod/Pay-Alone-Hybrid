import { handle } from "@/lib/server/http";
import { appCheckGate, serverReady, verifyUser } from "@/lib/server/deps";
import { vasDepsFromEnv } from "@/lib/server/bankconfig";
import { appOrigin } from "@/lib/server/origin";
import { billProvidersRoute } from "@/lib/server/billpay";
import { getStore } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!serverReady()) return Response.json({ ok: false, reason: "server_not_set_up" }, { status: 503 });
  const d = vasDepsFromEnv(process.env, getStore(), appOrigin(req.url));
  if (!d) return Response.json({ ok: false, reason: "bank_rail_not_set_up" }, { status: 503 });
  return handle(req, verifyUser, (userId, body) => billProvidersRoute(d, userId, body), appCheckGate());
}
