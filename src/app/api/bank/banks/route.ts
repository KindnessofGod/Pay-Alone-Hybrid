import { handle } from "@/lib/server/http";
import { appCheckGate, serverReady, verifyUser } from "@/lib/server/deps";
import { safeHavenFromEnv } from "@/lib/rails/safehaven";
import { moneyModeFromEnv } from "@/lib/server/realmoney";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!serverReady()) return Response.json({ ok: false, reason: "server_not_set_up" }, { status: 503 });
  const rail = safeHavenFromEnv(process.env);
  if (!rail || moneyModeFromEnv(process.env) === "off") return Response.json({ ok: false, reason: "bank_rail_not_set_up" }, { status: 503 });
  return handle(
    req,
    verifyUser,
    async () => {
      try {
        return { ok: true, banks: await rail.bankList() };
      } catch {
        return { ok: false, reason: "bank_unreachable" };
      }
    },
    appCheckGate(),
  );
}
