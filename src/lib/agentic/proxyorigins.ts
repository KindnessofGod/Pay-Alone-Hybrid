// Sites allowed to use the publisher-funded model route: this app and the original Pay Alone app (payalone.tech/demo).
const BASE = ["https://usepayalone.tech", "https://www.usepayalone.tech", "https://payalone.tech", "https://www.payalone.tech", "https://pay-alone.vercel.app"];

export function proxyOrigins(extra: string | undefined): string[] {
  return [...BASE, ...(extra ?? "").split(",").map((s) => s.trim()).filter(Boolean)];
}
