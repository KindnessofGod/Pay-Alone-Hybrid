// SIMULATED test contacts until the saved-contacts screen exists. Shared by the page and the server,
// so the server re-checks the payee against the same list the person sees.
// The bank and account numbers are made up (all start with zeros) and flagged demo, so nobody reads them as real people.
export const DEMO_CONTACTS = [
  { id: "c1", name: "Mama Ade", bank: "Demo Bank", account: "0000004521", demo: true },
  { id: "c2", name: "Tunde", bank: "Demo Bank", account: "0000008830", demo: true },
  { id: "c3", name: "Chidi Okafor", bank: "Demo Bank", account: "0000001297", demo: true },
] as const;

export interface ContactDetails {
  name: string;
  bank?: string;
  account?: string;
  demo?: boolean;
}

/** The last four digits only: enough to check a recipient without writing the whole number on screen. */
export const maskAccount = (account: string): string => `••••${account.slice(-4)}`;

/** One line for the screen: bank, masked account, and the demo label when it applies. */
export function accountLine(c: ContactDetails): string {
  if (!c.bank || !c.account) return "No bank details saved";
  return `${c.bank} ${maskAccount(c.account)}${c.demo ? " (demo, not a real account)" : ""}`;
}

/** One short phrase for the voice: the name and the last four digits. */
export function voiceLine(c: ContactDetails): string {
  return c.account ? `${c.name}, ending ${c.account.slice(-4)}` : c.name;
}

/** How the live voice should say each saved name (plain letters, stress in capitals). A new contact can carry one too. */
export const CONTACT_PRONUNCIATION: Record<string, string> = {
  Tunde: "TOON-day",
  "Mama Ade": "MAH-mah AH-day",
  "Chidi Okafor": "CHEE-dee oh-KAH-for",
};
