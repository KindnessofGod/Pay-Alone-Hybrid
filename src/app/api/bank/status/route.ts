import { handle } from "@/lib/server/http";
import { appCheckGate, serverReady, verifyUser } from "@/lib/server/deps";
import { bankDepsFromEnv } from "@/lib/server/bankconfig";
import { appOrigin } from "@/lib/server/origin";
import { statusBankPayment } from "@/lib/server/bankpay";
import { getStore } from "@/lib/store";

export const runtime = "nodejs";

export async function POST(req: Request) {
  if (!serverReady()) return Response.json({ ok: false, reason: "server_not_set_up" }, { status: 503 });
  const d = bankDepsFromEnv(process.env, getStore(), appOrigin(req.url));
  if (!d) return Response.json({ ok: false, reason: "bank_rail_not_set_up" }, { status: 503 });
  return handle(req, verifyUser, (userId, body) => statusBankPayment(d, userId, body), appCheckGate());
}
