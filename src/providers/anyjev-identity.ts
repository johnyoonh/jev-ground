import { createHash, randomUUID } from "node:crypto";
import { InvalidAnyJevResponseError } from "./anyjev-transport.js";

export interface DecisionItem {
  state: string;
  question: string;
  options: readonly string[];
  kind: string;
}
export interface IdentifiedDecisionItem extends DecisionItem {
  decisionId: string;
  inputSha256: string;
}
export function identifyDecisionItems(items: readonly DecisionItem[]): IdentifiedDecisionItem[] {
  return items.map(item => ({
    ...item,
    decisionId: randomUUID(),
    // Fingerprint the exact serialized state plus rubric/options, not raw text alone.
    inputSha256: createHash("sha256").update(JSON.stringify([item.state, item.question, item.options, item.kind])).digest("hex"),
  }));
}
/** The trusted local gateway echoes request identities; this is not model attestation. */
export function correlateDecisions(items: readonly IdentifiedDecisionItem[], decisions: unknown[]): Record<string, unknown>[] {
  if (items.length !== decisions.length) throw new InvalidAnyJevResponseError("Decision count mismatch");
  const expected = new Map(items.map(item => [item.decisionId, item.inputSha256]));
  const found = new Map<string, Record<string, unknown>>();
  for (const entry of decisions) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new InvalidAnyJevResponseError("Invalid identified decision");
    const row = entry as Record<string, unknown>;
    if (typeof row.decisionId !== "string" || !expected.has(row.decisionId) ||
        found.has(row.decisionId) || row.inputSha256 !== expected.get(row.decisionId)) {
      throw new InvalidAnyJevResponseError("Decision identity mismatch");
    }
    found.set(row.decisionId, row);
  }
  return items.map(item => found.get(item.decisionId)!);
}
