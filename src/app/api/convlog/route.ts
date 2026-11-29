import { handle, HttpError } from "@/lib/server/http";
import { appCheckGate, serverReady, verifyUser } from "@/lib/server/deps";
import { recordTurns } from "@/lib/server/convlog";
import { getStore } from "@/lib/store";

export const runtime = "nodejs";

/** Conversation turns from the app (test version: saved so the owner can read them; PINs and long digit runs are hidden, see convlog.ts). */
export async function POST(req: Request) {
  if (!serverReady()) return Response.json({ ok: false, reason: "server_not_set_up" }, { status: 503 });
  return handle(
    req,
    verifyUser,
    async (userId, body) => {
      if (typeof body.sid !== "string" || !Array.isArray(body.turns)) throw new HttpError(400, "bad_turns");
      return { ok: true, ...(await recordTurns(getStore(), userId, body.sid, body.turns)) };
    },
    appCheckGate(),
  );
}
