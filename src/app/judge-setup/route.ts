// OWNER-ONLY, one time: connect the shared JUDGE test wallet. Same interactive grant as a normal wallet
// connection, but the grant is saved as the judge wallet (judge.ts) and the setup then locks.
// Protected by env JUDGE_SETUP_KEY, compared in constant time on the server; the key is never logged.
import { gateway } from "@/lib/op";
import { payerUrl, realRail, serverReady } from "@/lib/server/deps";
import { JUDGE_CAP_MINOR, judgeSaved, setupKeyOk } from "@/lib/server/judge";
import { appOrigin } from "@/lib/server/origin";
import { startWalletConnect } from "@/lib/server/walletgrant";
import { getStore } from "@/lib/store";

export const runtime = "nodejs";

const page = (status: number, body: string) =>
  new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Judge wallet setup</title><body style="font:18px/1.5 system-ui;max-width:36rem;margin:2rem auto;padding:0 1rem">${body}</body>`, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });

export async function GET(req: Request) {
  const u = new URL(req.url);
  const result = u.searchParams.get("result");
  // Where the wallet sends the owner back to. Says only what happened; needs no key and shows nothing secret.
  if (result === "saved") return page(200, "<h1>Judge wallet saved</h1><p>The shared judge test wallet is connected and setup is now locked. To redo it, delete the Firestore document config/judgeWallet.</p>");
  if (result === "failed") return page(200, "<h1>Judge wallet not saved</h1><p>Nothing was changed (the wallet refused, the page timed out, or setup is already locked). Try the setup link again.</p>");

  const expected = process.env.JUDGE_SETUP_KEY;
  if (!expected) return page(404, "<h1>Not available</h1>");
  if (!setupKeyOk(u.searchParams.get("key"), expected)) return page(403, "<h1>Not allowed</h1>");
  if (!serverReady()) return page(503, "<h1>Not ready</h1><p>The database is not set up on this server.</p>");
  const store = getStore();
  if (await judgeSaved(store)) return page(200, "<h1>Setup is locked</h1><p>The judge wallet is already saved. To redo it, delete the Firestore document config/judgeWallet.</p>");

  if (!realRail()) return page(503, "<h1>Not ready</h1><p>The real Open Payments rail is not configured on this server.</p>");

  const dollars = (JUDGE_CAP_MINOR / 100).toLocaleString("en-US", { minimumFractionDigits: 2 }); // display only; the cap itself is the integer JUDGE_CAP_MINOR
  if (u.searchParams.get("go") !== "1") {
    const go = `/judge-setup?key=${encodeURIComponent(u.searchParams.get("key") ?? "")}&go=1`;
    return page(200, `<h1>Connect the judge test wallet</h1><p>This opens your Open Payments TEST wallet's own consent page. Approve a weekly limit of about <b>$${dollars}</b> (test money). Every judge without their own wallet will pay from it, at most $20.00 per payment.</p><p><a href="${go}">Connect the judge wallet</a></p>`);
  }
  const r = await startWalletConnect({ store, wallet: gateway("wallet"), payerUrl: payerUrl(), userId: "judge_setup", origin: appOrigin(req.url), capMinor: JUDGE_CAP_MINOR, target: "judge" });
  if (!r.ok) return page(502, "<h1>Could not reach the wallet</h1><p>Nothing was changed. Try again.</p>");
  return new Response(null, { status: 303, headers: { location: r.redirectUrl, "cache-control": "no-store" } });
}
