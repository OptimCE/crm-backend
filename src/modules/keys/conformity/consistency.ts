import { fixedTotal, inOrder, isBelowZero, isProrata, releasedShares } from "./shares.js";
import type { ConformityReason, EvaluableKey } from "./types.js";

/** Rounding allowed on a total when no regulator says otherwise. */
export const DEFAULT_TOTAL_TOLERANCE = 0.001;

/**
 * What no key can do, whoever regulates it: share nothing, take energy from a participant, or
 * hand out more than there is. Every ruleset starts from these; a community whose regulator
 * has no rules is held to these alone.
 * @param key - The key.
 * @param tolerance - Rounding allowed on a total.
 */
export function consistencyReasons(key: EvaluableKey, tolerance: number = DEFAULT_TOTAL_TOLERANCE): ConformityReason[] {
  if (key.iterations.length === 0) return [{ code: "NO_ITERATION", severity: "INVALID" }];

  const iterations = inOrder(key.iterations);
  const released = releasedShares(iterations);
  const reasons: ConformityReason[] = [];
  iterations.forEach((iteration, index) => {
    const share = iteration.energy_allocated_percentage;
    // Only the iteration that goes over is at fault, not the ones that follow it with 0.
    if (isBelowZero(share) || (share > 0 && released[index] > 1 + tolerance)) {
      reasons.push({ code: "INJECTION_OUT_OF_RANGE", severity: "INVALID", iteration: iteration.number });
    }
    if (iteration.consumers.length === 0) {
      reasons.push({ code: "NO_PARTICIPANT", severity: "INVALID", iteration: iteration.number });
      return;
    }
    for (const consumer of iteration.consumers) {
      if (isBelowZero(consumer.energy_allocated_percentage) && !isProrata(consumer.energy_allocated_percentage)) {
        reasons.push({
          code: "NEGATIVE_SHARE",
          severity: "INVALID",
          iteration: iteration.number,
          participant: consumer.name,
          params: { share: consumer.energy_allocated_percentage },
        });
      }
    }
    const total = fixedTotal(iteration.consumers);
    if (total > 1 + tolerance) {
      reasons.push({ code: "FIXED_TOTAL_ABOVE_100", severity: "INVALID", iteration: iteration.number, params: { total } });
    }
  });
  return reasons;
}
