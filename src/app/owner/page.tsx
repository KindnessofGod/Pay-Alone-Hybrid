"use client";
// Owner-only page (no link to it anywhere): stop all bank payments, turn them back on, or show the state.
// The OWNER key is typed here and lives in this component's state only. It is never stored, logged or reported.
// The result is spoken, so nobody has to read the screen.
import { useEffect, useRef, useState } from "react";
import { say } from "@/lib/hybrid/listen";
import { ownerLine, type OwnerAction } from "@/lib/ui/ownerpage";

const WELCOME = "Owner page. Type the owner key, then press Tab to reach the buttons. Stop all payments, Turn payments back on, or Show state.";

export default function OwnerPage() {
  const [key, setKey] = useState("");
  const [line, setLine] = useState(WELCOME);
  const [busy, setBusy] = useState(false);
  const keyBox = useRef<HTMLInputElement>(null);

  const tell = (t: string) => {
    setLine(t);
    void say(t).catch(() => undefined);
  };

  useEffect(() => {
    keyBox.current?.focus();
    void say(WELCOME).catch(() => undefined);
  }, []);

  async function go(action: OwnerAction) {
    if (busy) return;
    if (!key) return tell("Type the owner key first, then press Enter.");
    setBusy(true);
    const slow = setTimeout(() => void say("One moment, I'm asking the server.").catch(() => undefined), 2000);
    let status = 0;
    let body: { ok?: boolean; paused?: boolean; mode?: string } = {};
    try {
      const url = `/api/admin/money?key=${encodeURIComponent(key)}`;
      const res = await fetch(url, action === "show" ? { method: "GET", cache: "no-store" } : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ paused: action === "stop" }) });
      status = res.status;
      body = await res.json().catch(() => ({}));
    } catch {
      status = 0;
    }
    clearTimeout(slow);
    setBusy(false);
    tell(ownerLine(action, status, body));
  }

  return (
    <main className="board" style={{ maxWidth: "46rem", margin: "0 auto", padding: "2rem 1rem" }}>
      <h1 className="welcome serif">Owner</h1>
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          void go("show");
        }}
      >
        <label htmlFor="owner-key" className="note">Owner key</label>
        <input id="owner-key" ref={keyBox} type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} className="bankinput" style={{ color: "var(--ink)", background: "#fff", borderColor: "var(--line-strong)" }} />
        <button type="button" className="btn primary" style={{ background: "var(--bad)", color: "#fff", minHeight: "5rem", fontSize: "1.3rem" }} disabled={busy} onClick={() => void go("stop")}>Stop all payments</button>
        <button type="button" className="btn primary" style={{ minHeight: "5rem", fontSize: "1.3rem" }} disabled={busy} onClick={() => void go("resume")}>Turn payments back on</button>
        <button type="submit" className="btn ghost" style={{ color: "var(--ink)", borderColor: "var(--line-strong)" }} disabled={busy}>Show state</button>
        <p className="note" role="status" aria-live="polite">{line}</p>
      </form>
    </main>
  );
}
