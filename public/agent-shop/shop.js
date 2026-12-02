// Harbor Shop: a tiny demo shop that is its own agentic website, on a different origin from Pay Alone.
// Money is integer kobo as strings. The shop never holds a PIN, a pay code or an approval: it only ASKS.
export const CATALOG = [
  { id: "bread", name: "Fresh bread", priceMinor: "150000" },
  { id: "rice", name: "Rice, 5 kg", priceMinor: "650000" },
  { id: "oil", name: "Cooking oil, 2 L", priceMinor: "420000" },
];
export const SHOP_NAME = "Harbor Shop";

export class Shop {
  constructor() {
    this.cart = new Map();
    this.version = 0;
  }

  total() {
    let sum = 0n;
    for (const [id, qty] of this.cart) sum += BigInt(CATALOG.find((i) => i.id === id).priceMinor) * BigInt(qty);
    return sum;
  }

  getState() {
    return {
      shop: SHOP_NAME,
      version: this.version,
      catalog: CATALOG.map((i) => ({ ...i })),
      cart: [...this.cart].map(([id, qty]) => ({ id, qty })),
      totalMinor: this.total().toString(),
    };
  }

  addItem(id, qty) {
    if (!CATALOG.some((i) => i.id === id)) return { ok: false, reason: "unknown_item" };
    if (!Number.isInteger(qty) || qty < 1 || qty > 50) return { ok: false, reason: "bad_quantity" };
    this.cart.set(id, (this.cart.get(id) ?? 0) + qty);
    this.version += 1;
    return { ok: true, ...this.getState() };
  }

  /** What the shop's agent may ask Pay Alone for: amount, payee, reference. Nothing else. */
  paymentAsk() {
    if (this.cart.size === 0) return { ok: false, reason: "cart_empty" };
    return { ok: true, ask: { amountMinor: this.total().toString(), payee: SHOP_NAME, reference: `order-${this.version}` } };
  }
}
export const App = { page: new Shop() };
