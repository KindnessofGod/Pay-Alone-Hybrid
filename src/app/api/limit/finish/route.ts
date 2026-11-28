import { handle } from "@/lib/server/http";
import { appCheckGate, payDeps, serverReady, verifyUser } from "@/lib/server/deps";
import { finishLimitChange } from "@/lib/server/applimit";

export const runtime = "nodejs";

/** The app's own weekly limit (applimit.ts). Changing it needs the same approval as a payment, checked on the server. */
export async function POST(req: Request) {
  if (!serverReady()) return Response.json({ ok: false, reason: "server_not_set_up" }, { status: 503 });
  return handle(req, verifyUser, (userId, body) => finishLimitChange(payDeps(req), userId, body), appCheckGate());
}
