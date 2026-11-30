// Input filter for the Open Agentic Web build. Every message goes through here BEFORE any agent,
// model or network call (CLAUDE.md rules 3 and 4): the spoken-PIN tripwire first, then redaction.
// The result never holds the raw sentence: page code keeps that and resolves placeholders itself.
import { spokenSecret, type SecretKind } from "../hybrid/tripwire";
import { redactForCloud } from "../hybrid/redact";

export type Guarded =
  | { ok: false; secret: SecretKind }
  | { ok: true; forModel: string; /** Saved names behind [CONTACT_1], [CONTACT_2]... in order. */ contacts: string[] };

export function guardUserMessage(said: string, savedNames: string[]): Guarded {
  const trip = spokenSecret(said);
  if (trip.tripped) return { ok: false, secret: trip.kind ?? "pin" };
  const r = redactForCloud(said, savedNames);
  return { ok: true, forModel: r.text, contacts: r.contacts };
}
