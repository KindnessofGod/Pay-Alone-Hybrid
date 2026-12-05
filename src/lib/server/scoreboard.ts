// The owner's scoreboard: the number we report. Built from Safe Haven's own account statements for our customers'
// LIVE accounts, never from app logs. Rules (plan v3, section 1):
// - Counts: money leaving a customer's account (transfers they approved, bills they bought), and money arriving in
//   accounts the owner marked as traders.
// - Does not count: sandbox, accounts the owner marked as test (our own test transfers), bank fees, VAT, stamp
//   duty, reversed payments, anything before the launch date. Each statement entry is counted once.
// - Reconciliation: today's REAL receipts in our database against today's debits at the bank.
import { speakPlain } from "../money";
import type { SafeHaven, StatementEntry } from "../rails/safehaven";
import type { Store } from "../store";
import type { CustomerAccount } from "./customeraccount";
import { lagosDay } from "./moneylimits";
import { ownerKeyOk } from "./realmoney";

export interface ScoreDeps {
  store: Store;
  rail: Pick<SafeHaven, "statement">;
  /** Launch date (Lagos), YYYY-MM-DD. Nothing before it counts. */
  from: string;
  now?: () => number;
}

interface Flags {
  trader?: boolean;
  test?: boolean;
}

export interface Counted {
  date: string;
  userId: string;
  kind: "out" | "in";
  amountKobo: bigint;
  entryId: string;
}

const FEE = /\b(fee|fees|charge|charges|vat|stamp ?duty|commission)\b/i;
const DAY = 86_400_000;
const MAX_PAGES = 50;
const naira = (k: bigint) => speakPlain({ value: k.toString(), assetCode: "NGN", assetScale: 2 });
const sum = (xs: Counted[]) => xs.reduce((t, x) => t + x.amountKobo, 0n);

async function allEntries(d: ScoreDeps, accountId: string, from: string, to: string): Promise<StatementEntry[]> {
  const out: StatementEntry[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const r = await d.rail.statement({ accountId, fromDate: from, toDate: to, page });
    out.push(...r.items);
    if (page + 1 >= r.pages || r.items.length === 0) break;
  }
  return out;
}

export async function buildScoreboard(d: ScoreDeps) {
  const now = d.now?.() ?? Date.now();
  const today = lagosDay(now);
  const to = lagosDay(now + DAY);
  const customers = (await d.store.list<CustomerAccount>("bank_customers", { prefix: "live|" })).filter((c) => c.mode === "live");
  const counted: Counted[] = [];
  const seen = new Set<string>();
  const bankToday = new Map<string, bigint>(); // reference -> amount, today's counted debits
  const unreferenced: Counted[] = [];
  let opened = 0;
  for (const c of customers) {
    const flags = (await d.store.get<Flags>("bank_flags", c.userId)) ?? {};
    if (flags.test) continue;
    opened++;
    const entries = await allEntries(d, c.accountId, d.from, to);
    const reversed = new Set(entries.filter((x) => x.reversal && x.reference).map((x) => x.reference));
    for (const x of entries) {
      if (x.reversal || seen.has(x.id)) continue;
      const date = x.at ? lagosDay(Date.parse(x.at)) : "";
      if (!date || date < d.from) continue;
      if (FEE.test(x.service) || FEE.test(x.narration)) continue;
      if (x.reference && reversed.has(x.reference)) continue;
      if (x.direction === "credit" && !flags.trader) continue;
      seen.add(x.id);
      const row: Counted = { date, userId: c.userId, kind: x.direction === "debit" ? "out" : "in", amountKobo: x.amountKobo, entryId: x.id };
      counted.push(row);
      if (row.kind === "out" && date === today) {
        if (x.reference) bankToday.set(x.reference, x.amountKobo);
        else unreferenced.push(row);
      }
    }
  }
  const todays = counted.filter((x) => x.date === today);
  const weekAgo = lagosDay(now - 6 * DAY);
  const users = (xs: Counted[]) => new Set(xs.map((x) => x.userId)).size;

  // Reconciliation: our REAL receipts made today against the bank's debits today.
  const ours: { ref: string; kobo: bigint }[] = [];
  for (const col of ["bank_receipts", "bill_receipts"]) {
    for (const r of await d.store.list<{ requestId: string; amount: { value: string }; state: string; real?: boolean; createdAt: string; userId: string }>(col)) {
      if (r.real !== true || r.state !== "completed" || lagosDay(Date.parse(r.createdAt)) !== today) continue;
      const flags = (await d.store.get<Flags>("bank_flags", r.userId)) ?? {};
      if (!flags.test) ours.push({ ref: r.requestId, kobo: BigInt(r.amount.value) });
    }
  }
  const matched = ours.filter((o) => bankToday.get(o.ref) === o.kobo).length;
  const onlyOurs = ours.filter((o) => bankToday.get(o.ref) !== o.kobo).map((o) => o.ref);
  const ourRefs = new Set(ours.map((o) => o.ref));
  const onlyBank = [...bankToday.keys()].filter((r) => !ourRefs.has(r)).length + unreferenced.length;
  const bankDebits = bankToday.size + unreferenced.length;
  const bankKobo = [...bankToday.values()].reduce((t, v) => t + v, 0n) + sum(unreferenced);
  const ourKobo = ours.reduce((t, o) => t + o.kobo, 0n);

  return {
    asOf: new Date(now).toISOString(),
    from: d.from,
    today: { date: today, volumeKobo: sum(todays).toString(), payments: todays.length },
    total: { volumeKobo: sum(counted).toString(), payments: counted.length, outgoingKobo: sum(counted.filter((x) => x.kind === "out")).toString(), incomingKobo: sum(counted.filter((x) => x.kind === "in")).toString() },
    customers: { opened, paidAtLeastOnce: users(counted.filter((x) => x.kind === "out")), activeLast7Days: users(counted.filter((x) => x.date >= weekAgo)) },
    reconciliation: {
      ourReceipts: ours.length,
      ourKobo: ourKobo.toString(),
      bankDebits,
      bankKobo: bankKobo.toString(),
      matched,
      onlyOurs,
      onlyBank,
      line: `${today}: our receipts ${ours.length} (${naira(ourKobo)}), bank debits ${bankDebits} (${naira(bankKobo)}), matched ${matched}, only in ours ${onlyOurs.length}, only at the bank ${onlyBank}.`,
    },
    rows: counted,
  };
}

export function scoreboardCsv(s: Awaited<ReturnType<typeof buildScoreboard>>): string {
  return ["date,customer,kind,amount_kobo,entry_id", ...s.rows.map((r) => [r.date, r.userId, r.kind, r.amountKobo.toString(), r.entryId].join(","))].join("\n");
}

/** Owner marks a customer as a trader (incoming money counts) or as a test account (nothing counts). */
export async function ownerMarkAccount(store: Store, a: { key: string | null; expected: string | undefined; userId: unknown; trader?: unknown; test?: unknown }) {
  const k = ownerKeyOk(a.key, a.expected);
  if (k === "unset") return { status: 404, body: { ok: false } };
  if (k === "bad") return { status: 403, body: { ok: false } };
  if (typeof a.userId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(a.userId)) return { status: 400, body: { ok: false } };
  const patch: Flags = {};
  if (typeof a.trader === "boolean") patch.trader = a.trader;
  if (typeof a.test === "boolean") patch.test = a.test;
  await store.update<Flags, void>("bank_flags", a.userId, (cur) => ({ doc: { ...(cur ?? {}), ...patch }, result: undefined }));
  return { status: 200, body: { ok: true } };
}
