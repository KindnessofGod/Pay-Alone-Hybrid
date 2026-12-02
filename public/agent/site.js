// Mounts the Pay Alone assistant (spec skill: agentify-website templates/site.js, adapted).
// Every message passes the page's guard first (guardEngine): a spoken PIN is stopped and names and amounts
// are hidden before the runtime sees anything. Every dialog speaks and says which key to press.
import { guardEngine, speak, watchReplies } from "./site-actions.js";
import { page } from "./site-actions.js";

export class AssistantMount {
  static GREETING = "Hello. I can tell you your limit, read your last receipt, check a message for scams, or get a payment ready for your approval. I never approve or send money myself, and please never say your PIN out loud.";

  static DIALOGS = {
    request_approval: {
      title: "Open the Pay Alone approval screen?",
      sentence: "A payment you asked for is ready. Pay Alone's own screen will open, and you approve it there with your fingerprint or PIN. Nothing is paid yet.",
      confirm: "Open the approval screen",
      decline: "Not now",
    },
  };

  static async start() {
    const status = document.querySelector("#assistant-status");
    const siteBase = new URL("./", import.meta.url).href;
    try {
      const { boot } = await import("./runtime/index.js");
      const booted = await boot("#agent-app", { originUrl: siteBase, sandboxWorkerUrl: new URL("runtime/sandbox-worker.js", siteBase).href });
      AssistantMount.engine = booted.engine;
      guardEngine(booted.engine, page);
      AssistantMount.defaultReview = booted.engine.onActionConfirm;
      booted.engine.onActionConfirm = AssistantMount.review;
      const needsKey = !booted.engine.mockLLM && !booted.engine.publisherFundedLLM && (!booted.engine.byokKey || booted.engine.byokKey === "demo");
      status.textContent = needsKey ? "Assistant needs your AI provider key. Add it in AI model settings below." : "Assistant connected to this page.";
      if (!needsKey) AssistantMount.greet();
      watchReplies(AssistantMount.GREETING);
      document.querySelector("#ns-input")?.focus();
      speak(needsKey ? "This page needs an AI provider key before it can chat. Press Tab to reach the settings." : "Pay Alone is ready. Type your request and press Enter.");
      return booted.engine;
    } catch (error) {
      status.textContent = "The assistant could not load. Open Pay Alone at the main address to pay.";
      speak("The assistant could not load. Open the main Pay Alone page to pay.");
      console.error("Assistant startup failed", error);
      return null;
    }
  }

  static greet() {
    const first = document.querySelector("#ns-msgs .ns-msg.bot");
    if (first) first.textContent = AssistantMount.GREETING;
  }

  static async review(items) {
    const pageOrigin = new URL(document.URL).origin;
    const own = items.length === 1 && items[0].origin === pageOrigin && Object.hasOwn(AssistantMount.DIALOGS, items[0].action);
    if (items.length > 1 && items.some((i) => i.origin === pageOrigin && Object.hasOwn(AssistantMount.DIALOGS, i.action))) {
      throw new Error("Nothing ran. Opening the approval screen needs its own confirmation, so ask for that on its own.");
    }
    let confirmed;
    if (own) {
      const content = { ...AssistantMount.DIALOGS[items[0].action], exact: `${items[0].action} on ${items[0].origin} (${items[0].effect})\n${JSON.stringify(items[0].arguments, null, 2)}` };
      confirmed = await new Promise(AssistantMount.openDialog.bind(null, content));
    } else {
      confirmed = await AssistantMount.defaultReview(items);
    }
    document.querySelector("#ns-input")?.focus();
    return confirmed;
  }

  static openDialog(content, resolve) {
    const dialog = document.createElement("dialog");
    dialog.className = "assistant-review";
    dialog.setAttribute("aria-labelledby", "assistant-review-title");
    const heading = document.createElement("h2");
    heading.id = "assistant-review-title";
    heading.textContent = content.title;
    heading.tabIndex = -1;
    heading.autofocus = true;
    const sentence = document.createElement("p");
    sentence.textContent = content.sentence;
    const keys = document.createElement("p");
    keys.textContent = "Press Enter to continue, or Escape for not now.";
    const exact = document.createElement("details");
    const label = document.createElement("summary");
    label.textContent = "Technical details";
    const pre = document.createElement("pre");
    pre.textContent = content.exact;
    exact.append(label, pre);
    const yes = document.createElement("button");
    yes.textContent = content.confirm;
    yes.addEventListener("click", () => dialog.close("confirm"));
    const no = document.createElement("button");
    no.className = "assistant-decline";
    no.textContent = content.decline;
    no.addEventListener("click", () => dialog.close("decline"));
    // Enter does the main action (no silent dead ends); Escape declines. Focus on the Not now button keeps its own meaning.
    dialog.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && document.activeElement !== no && !(document.activeElement instanceof HTMLSummaryElement)) {
        e.preventDefault();
        dialog.close("confirm");
      }
    });
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(dialog.returnValue === "confirm");
    });
    dialog.append(heading, sentence, keys, exact, yes, no);
    document.body.append(dialog);
    dialog.showModal();
    speak(`${content.title} ${content.sentence} Press Enter to continue, or Escape for not now.`);
  }
}

if (typeof window !== "undefined") {
  document.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && document.activeElement === document.body) speak("You can ask about your limit or receipts, check a message for scams, or ask to send money. Press Tab to reach the message box, type, and press Enter.");
  });
  await AssistantMount.start();
}
