import { handle } from "@/lib/server/http";
import { appCheckGate, serverReady, verifyUser } from "@/lib/server/deps";
import { accountDepsFromEnv } from "@/lib/server/bankconfig";
import { appOrigin } from "@/lib/server/origin";
import { moneyGate } from "@/lib/server/realmoney";
import { finishOpenAccount } from "@/lib/server/customeraccount";
import { getStore } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!serverReady()) return Response.json({ ok: false, reason: "server_not_set_up" }, { status: 503 });
  const store = getStore();
  const d = accountDepsFromEnv(process.env, store, appOrigin(req.url));
  if (!d) return Response.json({ ok: false, reason: "bank_rail_not_set_up" }, { status: 503 });
  return handle(
    req,
    verifyUser,
    async (userId, body) => {
      const g = await moneyGate(process.env, store);
      if (!g.ok) return { ok: false, reason: g.reason };
      return finishOpenAccount(d, userId, body);
    },
    appCheckGate(),
  );
}
