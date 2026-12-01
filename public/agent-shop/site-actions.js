// Harbor Shop's actions. Each wraps the page object in shop.js; no rule lives here.
import { App } from "./shop.js";

class SiteActions {
  static registerActions(actions) {
    actions.register({
      name: "get_shop",
      description: "Read the catalog, the customer's basket, its total in kobo and the basket version. Call it before answering about items, prices or the basket.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.getState(),
    });
    actions.register({
      name: "add_item",
      description: "Add items to the basket, only when the customer asks, with an id from website_get_shop. The customer can remove them on the page. Returns the updated basket, or ok false with a reason.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["id", "quantity"],
        properties: {
          id: { type: "string", enum: ["bread", "rice", "oil"], description: "Item id from website_get_shop." },
          quantity: { type: "integer", minimum: 1, maximum: 50, description: "How many to add." },
        },
      },
      execute: (args) => App.page.addItem(args.id, args.quantity),
    });
    actions.register({
      name: "payment_ask",
      description: "Get the exact amount in kobo, the shop name and the order reference to ask Pay Alone for. Changes nothing. Returns ok false when the basket is empty.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.paymentAsk(),
    });
  }
}
export const registerActions = SiteActions.registerActions;
