import { handle } from "@/lib/server/http";
import { appCheckGate, serverReady, verifyUser } from "@/lib/server/deps";
import { accountDepsFromEnv } from "@/lib/server/bankconfig";
import { appOrigin } from "@/lib/server/origin";
import { moneyGate } from "@/lib/server/realmoney";
import { startOpenAccount } from "@/lib/server/customeraccount";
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
      // The consent must name a support number; without one, nobody can agree to it.
      if (!process.env.PAY_ALONE_SUPPORT_NUMBER) return { ok: false, reason: "support_number_missing" };
      return startOpenAccount(d, userId, body);
    },
    appCheckGate(),
  );
}
