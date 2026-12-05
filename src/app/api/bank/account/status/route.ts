// Where this person stands with the bank: which money mode the server is in, whether they have an account,
// and the consent text to speak before opening one. Never returns an identity number or a code.
import { handle } from "@/lib/server/http";
import { appCheckGate, serverReady, verifyUser } from "@/lib/server/deps";
import { consentText, CONSENT_VERSION, customerAccountOf } from "@/lib/server/customeraccount";
import { isPaused, moneyModeFromEnv } from "@/lib/server/realmoney";
import { getStore } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!serverReady()) return Response.json({ ok: false, reason: "server_not_set_up" }, { status: 503 });
  const store = getStore();
  return handle(
    req,
    verifyUser,
    async (userId) => {
      const mode = moneyModeFromEnv(process.env);
      if (mode === "off") return { ok: true, mode, hasAccount: false };
      const acct = await customerAccountOf(store, userId, mode);
      const support = process.env.PAY_ALONE_SUPPORT_NUMBER ?? "";
      return {
        ok: true,
        mode,
        paused: await isPaused(store),
        hasAccount: !!acct,
        ...(acct ? { accountNumber: acct.accountNumber, accountName: acct.accountName } : {}),
        consentVersion: CONSENT_VERSION,
        consentText: support ? consentText({ supportNumber: support }) : null,
      };
    },
    appCheckGate(),
  );
}
