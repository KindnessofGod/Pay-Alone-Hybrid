// Wraps the runtime engine's entry points so every message from the person passes the page's guard first:
// spoken-PIN tripwire, then redaction. The runtime then only ever holds redacted text. The runtime files
// themselves stay unchanged (skills/agentify-website/runtime/README.md says not to edit them on a site).
import { NEVER_SAY_PIN, type PayAlonePage } from "./page";

type Stream = { steer?: (t: string) => boolean } & Partial<AsyncIterable<unknown>>;
export interface GuardableEngine {
  streamTurn: (text: string, options?: unknown) => unknown;
  run: (text: string, options?: unknown) => Promise<unknown>;
}

/** A stream that ends at once with our own sentence, for a message that was stopped. Nothing is sent anywhere. */
function stoppedStream(): Stream {
  return {
    steer: () => true, // swallowed: a stopped message is not forwarded, and the input should clear
    async *[Symbol.asyncIterator]() {
      yield { type: "turn.completed", result: { text: NEVER_SAY_PIN, presentation: null, turnId: "stopped" } };
    },
  };
}

export function guardEngine(engine: GuardableEngine, page: PayAlonePage): void {
  const streamTurn = engine.streamTurn.bind(engine);
  const run = engine.run.bind(engine);

  engine.streamTurn = (text, options) => {
    const g = page.hear(text);
    if (!g.ok) return stoppedStream();
    const stream = streamTurn(g.forModel, options) as Stream;
    const steer = stream.steer?.bind(stream);
    if (steer) {
      stream.steer = (t: string) => {
        const s = page.hear(t);
        return s.ok ? steer(s.forModel) : true;
      };
    }
    return stream;
  };

  engine.run = async (text, options) => {
    const g = page.hear(text);
    return g.ok ? run(g.forModel, options) : NEVER_SAY_PIN;
  };
}
