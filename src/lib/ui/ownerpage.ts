// What the owner page says after each call to /api/admin/money. Our own wording; the key is never in it.
export type OwnerAction = "stop" | "resume" | "show";

export function ownerLine(action: OwnerAction, status: number, body: { ok?: boolean; paused?: boolean; mode?: string }): string {
  const next = "Press Tab to move to the buttons, then Enter.";
  if (status === 403) return `The owner key is not right. Nothing was changed. Type it again. ${next}`;
  if (status === 404) return `The owner key is not set up on the server. Nothing was changed. ${next}`;
  if (status === 503) return `The server is not ready. Nothing was changed. ${next}`;
  if (status < 200 || status >= 300 || !body.ok) return `I could not reach the server, or it said no. Nothing is known to have changed. Use Show state to check. ${next}`;
  if (action === "show") {
    const money = body.mode === "live" ? "Real money" : body.mode === "sandbox" ? "Sandbox, play money" : "Bank payments are off";
    const run = body.paused ? "All payments are stopped" : "Payments are running";
    return body.mode === "off" ? `${money}. ${next}` : `${money}. ${run}. ${next}`;
  }
  return body.paused ? `All payments are stopped. ${next}` : `Payments are back on. ${next}`;
}
