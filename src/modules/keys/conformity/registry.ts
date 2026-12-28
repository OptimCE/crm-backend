import { isKnownRegulator } from "../../communities/shared/regulator.js";
import { consistencyReasons, DEFAULT_TOTAL_TOLERANCE } from "./consistency.js";
import { getKeyRules } from "./key-rules.js";
import { cwapeRuleset } from "./rulesets/cwape.js";
import { injectionShares, inOrder, keyTypeOf } from "./shares.js";
import type { ConformityReason, EvaluableKey, KeyConformity, KeyRules, KeyRuleset } from "./types.js";

/**
 * The one place that says whether a key respects its regulator's rules. Creating, updating,
 * listing, simulating and generating a key all ask here.
 *
 * To add a regulator: its ruleset in `rulesets/`, a line here, its entry in
 * `reference/key-rules.json`, and its sentences in the frontend's translations.
 */
const RULESETS: Record<string, KeyRuleset> = {
  "BE-WAL-CWAPE": cwapeRuleset,
};

const DEFAULT_SHARE_TOLERANCE = 0.0002;

/**
 * Checks at start-up that each regulator with parameters has a ruleset, and the reverse.
 * @throws If one goes without the other.
 */
export function assertKeyRules(): void {
  const configured = Object.keys(getKeyRules());
  const implemented = Object.keys(RULESETS);
  const orphans = [
    ...configured.filter((code) => !implemented.includes(code) || !isKnownRegulator(code)),
    ...implemented.filter((code) => !configured.includes(code)),
  ];
  if (orphans.length > 0) {
    throw new Error(`Key rules and rulesets disagree about: ${[...new Set(orphans)].join(", ")}.`);
  }
}

/** The parameters of a regulator's rules; null when it has none. No regulator stands in for another. */
export function keyRulesOf(regulator: string | null): KeyRules | null {
  if (regulator === null || !Object.hasOwn(RULESETS, regulator)) return null;
  return getKeyRules()[regulator] ?? null;
}

/**
 * Evaluates a key against the rules of its community's regulator.
 * @param key - The key, its shares as stored.
 * @param regulator - The community's regulator.
 */
export function evaluateKey(key: EvaluableKey, regulator: string | null): KeyConformity {
  const rules = keyRulesOf(regulator);
  const iterations = inOrder(key.iterations);
  const handedOut = injectionShares(iterations, rules?.tolerance.total ?? DEFAULT_TOTAL_TOLERANCE);
  const described = iterations.map((iteration, index) => ({
    number: iteration.number,
    type: keyTypeOf(iteration.consumers, rules?.tolerance.share ?? DEFAULT_SHARE_TOLERANCE),
    injection_share: handedOut[index],
  }));
  if (rules === null || regulator === null) {
    return { status: "NOT_EVALUATED", regulator, reasons: [], iterations: described };
  }
  const reasons = RULESETS[regulator](key, rules);
  const status = reasons.some((reason) => reason.severity === "INVALID") ? "INVALID" : reasons.length > 0 ? "NON_STANDARD" : "STANDARD";
  return { status, regulator, reasons, iterations: described };
}

/**
 * Why a key cannot be saved; empty when it can. Without rules, only what no key can do counts.
 */
export function blockingReasons(key: EvaluableKey, conformity: KeyConformity): ConformityReason[] {
  if (conformity.status === "NOT_EVALUATED") return consistencyReasons(key);
  return conformity.reasons.filter((reason) => reason.severity === "INVALID");
}
