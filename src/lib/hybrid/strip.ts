// What the hybrid strip shows (voice panel and Approve sheet): which part is working where, in plain words.
// Pure, from facts the app already has. Nothing here is claimed unless it happened.
import type { DeviceCheckResult } from "./nanocheck";
import type { ScamResult } from "./scamcheck";

export interface StripInput {
  mode: "cloud" | "device";
  liveActive: boolean;
  nanoUsable: boolean;
  lastCheck: DeviceCheckResult | null;
  checking: boolean;
  offer: boolean;
  /** The last scam check, and whether one is running now. Both optional. */
  lastScam?: ScamResult | null;
  scamChecking?: boolean;
}
export interface StripRow {
  label: string;
  engine: string;
  where: string;
  lit: boolean;
}
export interface Strip {
  voice: StripRow;
  money: StripRow;
  /** Scam check: runs on this device in both modes (Gemini Nano, or plain rules when Nano is not usable). */
  scam: StripRow;
  /** One line for screen readers and the offline state, e.g. "Voice · on this device". */
  text: string;
  chip: string | null;
  offer: boolean;
}

export const NANO_CHIP = "Double-checked on this device by Gemini Nano";

export function hybridStrip(i: StripInput): Strip {
  const voice: StripRow =
    i.mode === "cloud"
      ? { label: "Voice", engine: "Gemini Live", where: "cloud", lit: i.liveActive }
      : { label: "Voice", engine: "Web Speech", where: "on this device", lit: true };
  const rules = !i.nanoUsable || i.lastCheck?.source === "rules";
  const money: StripRow = {
    label: "Money check",
    engine: rules ? "rules" : "Gemini Nano",
    where: "on this device",
    lit: i.checking || i.lastCheck?.result === "agree",
  };
  const scamRules = !i.nanoUsable || i.lastScam?.source === "rules";
  const scam: StripRow = {
    label: "Scam check",
    engine: scamRules ? "rules" : "Gemini Nano",
    where: "on this device",
    lit: Boolean(i.scamChecking) || (i.lastScam != null && i.lastScam.category !== "none"),
  };
  const scamText = `Scam check · ${scam.engine} · on this device`;
  const text = i.mode === "cloud" ? `Voice · Gemini Live · cloud. Money check · ${money.engine} · on this device. ${scamText}` : `Voice · on this device. ${scamText}`;
  return { voice, money, scam, text, chip: i.lastCheck?.result === "agree" ? NANO_CHIP : null, offer: i.offer };
}
