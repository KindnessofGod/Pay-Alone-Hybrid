// Batches conversation turns for /api/convlog (convlog.ts hides PINs and long digit runs again on the server).
// Pure: the timer and the send are passed in, so it is tested without a browser.
export interface QueuedTurn {
  who: "you" | "assistant" | "app";
  text: string;
  source: "live" | "local";
}
export interface TurnQueueDeps {
  send: (turns: QueuedTurn[], o: { unloading: boolean }) => void;
  schedule: (fn: () => void, ms: number) => unknown;
  cancel: (handle: unknown) => void;
  sid: string;
  maxBatch?: number; // flush at once at this many turns (default 20)
  intervalMs?: number; // flush this long after the first turn (default 1500)
}

export function createTurnQueue(d: TurnQueueDeps) {
  const maxBatch = d.maxBatch ?? 20;
  let items: QueuedTurn[] = [];
  let timer: unknown;
  let timerOn = false;
  function flush(unloading = false) {
    if (timerOn) d.cancel(timer);
    timerOn = false;
    const all = items;
    items = [];
    for (let i = 0; i < all.length; i += 20) {
      try {
        d.send(all.slice(i, i + 20), { unloading });
      } catch {
        // logging never breaks the app
      }
    }
  }
  return {
    sid: d.sid,
    size: () => items.length,
    flush,
    push(t: QueuedTurn) {
      if (!t.text || !t.text.trim()) return;
      items.push(t);
      if (items.length > 200) items = items.slice(items.length - 200);
      if (items.length >= maxBatch) return flush();
      if (!timerOn) {
        timer = d.schedule(() => {
          timerOn = false;
          flush();
        }, d.intervalMs ?? 1500);
        timerOn = true;
      }
    },
  };
}
