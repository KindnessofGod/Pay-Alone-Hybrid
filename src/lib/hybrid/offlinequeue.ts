// A payment asked for while offline. The wallet needs the internet (quote, consent, payment), so nothing can be
// sent offline. The request is kept on this device (memory only) and brought back as a normal payment card when the
// connection returns: the wallet's quote then gives the exact amount, and the person approves as usual.
// The spoken lines are fixed templates. The saved line names the person but never an amount: amounts are only
// spoken from the wallet's quote.

export function createOfflineQueue<T>() {
  let item: T | null = null;
  return {
    put(x: T) {
      item = x; // one at a time: the newest request is the one the person meant
    },
    peek: () => item,
    take(): T | null {
      const x = item;
      item = null;
      return x;
    },
  };
}

export function queuedSay(payeeName: string): string {
  return `I have saved your payment to ${payeeName}. Your wallet needs the internet, so nothing has been sent. When you are back online, I will read you the exact amount and ask you to approve.`;
}

export const RESUME_SAY = "You are back online. Here is the payment you saved.";
