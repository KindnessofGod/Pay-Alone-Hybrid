// Mounts Harbor Shop's assistant and draws the page. Every state speaks (no silent screens).
import { App, CATALOG } from "./shop.js";

const naira = (kobo) => `₦${(BigInt(kobo) / 100n).toLocaleString("en-NG")}`;
function say(text) {
  const box = document.getElementById("pa-said");
  if (box) box.textContent = text;
  try { window.speechSynthesis.cancel(); window.speechSynthesis.speak(new SpeechSynthesisUtterance(text)); } catch { /* text is on screen */ }
}

function render() {
  const s = App.page.getState();
  const items = document.getElementById("items");
  items.replaceChildren(...CATALOG.map((i) => {
    const li = document.createElement("li");
    const n = document.createElement("span"); n.className = "n"; n.textContent = i.name;
    const p = document.createElement("span"); p.className = "p"; p.textContent = naira(i.priceMinor);
    const b = document.createElement("button"); b.textContent = "Add"; b.setAttribute("aria-label", `Add ${i.name}, ${naira(i.priceMinor)}`);
    b.addEventListener("click", () => { App.page.addItem(i.id, 1); render(); say(`Added ${i.name}. Your basket total is ${naira(App.page.getState().totalMinor)}.`); });
    li.append(n, p, b);
    return li;
  }));
  const basket = document.getElementById("basket");
  basket.replaceChildren();
  if (s.cart.length === 0) { basket.textContent = "Your basket is empty."; return; }
  const lines = s.cart.map((c) => `${c.qty} × ${CATALOG.find((i) => i.id === c.id).name}`).join(", ");
  const t = document.createElement("b"); t.textContent = naira(s.totalMinor);
  basket.append(lines, document.createElement("br"), t);
}

class Mount {
  static async start() {
    const status = document.querySelector("#assistant-status");
    const base = new URL("./", import.meta.url).href;
    try {
      const { boot } = await import("./runtime/index.js");
      const booted = await boot("#agent-app", { originUrl: base, sandboxWorkerUrl: new URL("runtime/sandbox-worker.js", base).href });
      // The page's own add buttons and the assistant share one basket: redraw after any action.
      const orig = booted.engine.onActionConfirm;
      const needsKey = !booted.engine.mockLLM && (!booted.engine.byokKey || booted.engine.byokKey === "demo");
      status.textContent = needsKey ? "Assistant needs your AI provider key. Add it in AI model settings below." : "Assistant connected to this page.";
      say(needsKey ? "This shop's assistant needs an AI provider key before it can chat. You can still add items with the buttons." : "The shop assistant is ready. Type a request and press Enter.");
      setInterval(render, 1500);
      void orig;
    } catch (e) {
      status.textContent = "The assistant could not load. You can still add items with the buttons.";
      say("The assistant could not load. You can still add items with the buttons.");
      console.error("Assistant startup failed", e);
    }
  }
}
render();
document.addEventListener("keydown", (e) => { if (e.key === "Enter" && document.activeElement === document.body) say("You can add items with the buttons, or ask the assistant. Press Tab to reach them."); });
await Mount.start();
