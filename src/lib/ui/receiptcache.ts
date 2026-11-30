// A small copy of the person's receipts kept ON THIS DEVICE (localStorage), so "what did I spend this week?" works
// with no internet. Only the fields listed in CachedReceipt are kept: no tokens, no user ids, no method. Every storage
// call is wrapped: private windows and blocked storage must never break the app.
import type { Amount } from "../money";

export const CACHE_KEY = "payalone_receipts_v1";
export const MAX_CACHED = 50;

export interface CachedReceipt {
  id: string;
  payeeName: string;
  debit: Amount;
  createdAt: string;
  simulated: boolean;
  ref?: string;
}
type Store = Pick<Storage, "getItem" | "setItem">;
type Loose = { id: string; payeeName: string; debit: Amount; createdAt: string; simulated: boolean; ref?: string };

const at = (r: { createdAt: string }): number => {
  const t = Date.parse(r.createdAt);
  return Number.isNaN(t) ? 0 : t;
};

/** Keep only the allowed fields of the newest MAX_CACHED receipts. */
export function toCached(receipts: Loose[]): CachedReceipt[] {
  return [...receipts]
    .sort((a, b) => at(b) - at(a))
    .slice(0, MAX_CACHED)
    .map((r) => ({ id: r.id, payeeName: r.payeeName, debit: { value: r.debit.value, assetCode: r.debit.assetCode, assetScale: r.debit.assetScale }, createdAt: r.createdAt, simulated: Boolean(r.simulated), ...(typeof r.ref === "string" ? { ref: r.ref } : {}) }));
}

export function saveCachedReceipts(store: Store | null, receipts: Loose[]): void {
  try {
    store?.setItem(CACHE_KEY, JSON.stringify(toCached(receipts)));
  } catch {
    /* no storage: the app works as before, online */
  }
}

const valid = (v: unknown): v is CachedReceipt => {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  const d = o.debit as Record<string, unknown> | undefined;
  return (
    typeof o.id === "string" &&
    typeof o.payeeName === "string" &&
    typeof o.createdAt === "string" &&
    !Number.isNaN(Date.parse(o.createdAt)) &&
    typeof o.simulated === "boolean" &&
    !!d &&
    typeof d.value === "string" &&
    /^\d{1,20}$/.test(d.value) &&
    typeof d.assetCode === "string" &&
    typeof d.assetScale === "number" &&
    Number.isInteger(d.assetScale)
  );
};

export function loadCachedReceipts(store: Store | null): CachedReceipt[] {
  try {
    const text = store?.getItem(CACHE_KEY);
    if (!text) return [];
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) ? toCached(v.filter(valid)) : [];
  } catch {
    return [];
  }
}
