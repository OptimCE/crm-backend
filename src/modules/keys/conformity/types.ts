/**
 * What every regulator's evaluation of an allocation key has in common.
 *
 * Nothing here knows a regulator: how many iterations a key may have, which keys are
 * standard and why belong to a ruleset (`rulesets/`) and to its parameters
 * (`reference/key-rules.json`).
 */

/** The share stored for a participant served pro rata to its consumption. */
export const PRORATA_SHARE = -1;

/** The part of a key an evaluation reads. Shares are fractions, as stored (see `shares.ts`). */
export interface EvaluableConsumer {
  name: string;
  energy_allocated_percentage: number;
}
export interface EvaluableIteration {
  number: number;
  energy_allocated_percentage: number;
  consumers: EvaluableConsumer[];
}
export interface EvaluableKey {
  iterations: EvaluableIteration[];
}

/** How an iteration shares its volume. MIXED: fixed shares and prorata side by side. */
export const KEY_TYPES = ["EGALITARIAN", "SPECIFIC", "PRORATA", "MIXED"] as const;
export type KeyType = (typeof KEY_TYPES)[number];

export const CONFORMITY_STATUSES = ["INVALID", "STANDARD", "NON_STANDARD", "NOT_EVALUATED"] as const;
export type ConformityStatus = (typeof CONFORMITY_STATUSES)[number];

/** What a reason does to the key: refuse it, or take it off the regulator's list. */
export type ReasonSeverity = "INVALID" | "NON_STANDARD";

/**
 * One reason behind a status. The frontend holds the sentence of each code, so an answer
 * kept in the cache never comes back in another user's language.
 */
export interface ConformityReason {
  code: string;
  severity: ReasonSeverity;
  /** `number` of the iteration concerned; absent when the whole key is. */
  iteration?: number;
  /** Name of the participant concerned. */
  participant?: string;
  /** What the sentence quotes. Shares are fractions. */
  params?: Record<string, number | string | string[]>;
}

/** An iteration as a person reads it. */
export interface EvaluatedIteration {
  number: number;
  type: KeyType;
  /** Share of the injection still in reserve that this iteration hands out (1 = all of it). */
  injection_share: number;
}

export interface KeyConformity {
  status: ConformityStatus;
  /** The community's regulator, whether or not it has rules. */
  regulator: string | null;
  /** Every reason, never only the first one. Empty for a standard key. */
  reasons: ConformityReason[];
  iterations: EvaluatedIteration[];
}

/** A regulator's parameters, one entry of `reference/key-rules.json`. */
export interface KeyRules {
  reference: { document: string; date: string; url: string };
  /** null: no limit. */
  max_iterations: number | null;
  key_types: KeyType[];
  /** What a key of the regulator's list always does. Read by the key generator as well. */
  standard: { full_injection: boolean; full_fixed_total: boolean; same_specific_shares: boolean };
  /** Rounding allowed, as fractions: on a total, and between two shares. */
  tolerance: { total: number; share: number };
  /** How the energy is computed. Read by simulation-key. */
  calculation: { prorata_base: string; egalitarian_counts: string };
}

/** A regulator's rules: every reason a key is invalid or not standard. */
export type KeyRuleset = (key: EvaluableKey, rules: KeyRules) => ConformityReason[];
