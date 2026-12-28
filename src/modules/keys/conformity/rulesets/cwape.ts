import { consistencyReasons } from "../consistency.js";
import { fixedTotal, injectionShares, inOrder, isBelowZero, keyTypeOf, releasedShares } from "../shares.js";
import type { ConformityReason, EvaluableIteration, KeyRuleset } from "../types.js";

/**
 * The CWaPE's rules, from its list of standard allocation keys (CD-23d27-CWaPE-0928,
 * 27 April 2023). Its figures and its assumptions are in `reference/key-rules.json`.
 *
 * - Section 4.1: at most 3 iterations, one of the three keys for each, in any combination.
 * - Section 3: a key shares the whole volume, so its shares add up to 100 %.
 * - Section 4.2: a fixed specific key used at several iterations keeps its percentages.
 * - Nothing in the list limits how much of the injection an iteration hands out: a key that
 *   holds some back is not on it.
 *
 * "Fixed specific" is the name of a STANDARD key: percentages the participants choose.
 */

/** Participants whose share differs, one that is absent from an iteration counting for 0 %. */
function differingParticipants(a: EvaluableIteration, b: EvaluableIteration, tolerance: number): string[] {
  const shares = (iteration: EvaluableIteration): Map<string, number> => {
    const byName = new Map<string, number>();
    for (const { name, energy_allocated_percentage } of iteration.consumers) {
      byName.set(name, (byName.get(name) ?? 0) + energy_allocated_percentage);
    }
    return byName;
  };
  const inA = shares(a);
  const inB = shares(b);
  // The noise allowance keeps a difference of exactly the tolerance within it.
  return [...new Set([...inA.keys(), ...inB.keys()])].filter((name) => Math.abs((inA.get(name) ?? 0) - (inB.get(name) ?? 0)) > tolerance + 1e-6);
}

export const cwapeRuleset: KeyRuleset = (key, rules) => {
  const { tolerance, standard, max_iterations } = rules;
  const reasons: ConformityReason[] = consistencyReasons(key, tolerance.total);
  const iterations = inOrder(key.iterations);

  if (max_iterations !== null && iterations.length > max_iterations) {
    reasons.unshift({ code: "TOO_MANY_ITERATIONS", severity: "INVALID", params: { count: iterations.length, max: max_iterations } });
  }

  const released = releasedShares(iterations);
  const handedOut = injectionShares(iterations, tolerance.total);
  let firstSpecific: EvaluableIteration | null = null;

  for (const [index, iteration] of iterations.entries()) {
    if (standard.full_injection && !isBelowZero(iteration.energy_allocated_percentage) && released[index] < 1 - tolerance.total) {
      reasons.push({ code: "INJECTION_NOT_FULL", severity: "NON_STANDARD", iteration: iteration.number, params: { share: handedOut[index] } });
    }
    if (iteration.consumers.length === 0) continue;

    const type = keyTypeOf(iteration.consumers, tolerance.share);
    if (type === "MIXED") {
      reasons.push({ code: "MIXED_ITERATION", severity: "INVALID", iteration: iteration.number });
      continue;
    }
    if (!rules.key_types.includes(type)) {
      reasons.push({ code: "KEY_TYPE_NOT_ALLOWED", severity: "INVALID", iteration: iteration.number, params: { type } });
    }
    if (type === "PRORATA") continue;

    const total = fixedTotal(iteration.consumers);
    if (standard.full_fixed_total && total < 1 - tolerance.total) {
      reasons.push({ code: "FIXED_TOTAL_BELOW_100", severity: "NON_STANDARD", iteration: iteration.number, params: { total } });
    }
    if (type !== "SPECIFIC" || !standard.same_specific_shares) continue;
    if (firstSpecific === null) {
      firstSpecific = iteration;
      continue;
    }
    const participants = differingParticipants(firstSpecific, iteration, tolerance.share);
    if (participants.length > 0) {
      reasons.push({
        code: "SPECIFIC_SHARES_DIFFER",
        severity: "NON_STANDARD",
        iteration: iteration.number,
        params: { other: firstSpecific.number, participants },
      });
    }
  }
  return reasons;
};
