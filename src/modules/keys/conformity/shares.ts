import { type EvaluableConsumer, type EvaluableIteration, type KeyType, PRORATA_SHARE } from "./types.js";

/**
 * Reading the shares of a key, for any regulator.
 *
 * An iteration's `energy_allocated_percentage` is stored as a fraction of the WHOLE
 * injection, and what an iteration leaves always goes to the next one in full. A key that
 * hands out everything it can at every iteration is therefore stored 1 / 0 / 0. People read
 * the other figure: the share of the injection still in reserve that the iteration hands
 * out, 100 % / 100 % / 100 % for that key.
 */

/** Below this, a difference is floating-point noise. */
const NOISE = 1e-6;

export function isProrata(share: number): boolean {
  return Math.abs(share - PRORATA_SHARE) < 1e-9;
}

/** Below zero, beyond what rounding explains. */
export function isBelowZero(share: number): boolean {
  return share < -NOISE;
}

/** The iterations in the order they are run. */
export function inOrder<T extends { number: number }>(iterations: T[]): T[] {
  return [...iterations].sort((a, b) => a.number - b.number);
}

/** How much of the injection has been handed out once each iteration has run. */
export function releasedShares(iterations: EvaluableIteration[]): number[] {
  let released = 0;
  return iterations.map((iteration) => (released += iteration.energy_allocated_percentage));
}

/**
 * The share of the injection still in reserve that each iteration hands out.
 * An iteration that finds the reserve empty hands out all there is: 1.
 * @param iterations - In the order they are run.
 * @param tolerance - Rounding allowed on a total.
 */
export function injectionShares(iterations: EvaluableIteration[], tolerance: number): number[] {
  const released = releasedShares(iterations);
  return iterations.map((iteration, index) => {
    const reserve = 1 - (index === 0 ? 0 : released[index - 1]);
    const share = iteration.energy_allocated_percentage;
    if (share >= 0 && Math.abs(released[index] - 1) <= tolerance) return 1;
    // Nothing left to hand out: only 0 is right, and it reads 100 %.
    if (reserve <= tolerance) return share > 0 ? 1 + share : share < 0 ? share : 1;
    return share / reserve;
  });
}

/** The fixed shares' total, prorata participants left out. */
export function fixedTotal(consumers: EvaluableConsumer[]): number {
  return consumers.reduce(
    (total, consumer) => (isProrata(consumer.energy_allocated_percentage) ? total : total + consumer.energy_allocated_percentage),
    0,
  );
}

/**
 * How an iteration shares its volume. Never stored: read from the shares.
 * @param consumers - The iteration's participants.
 * @param tolerance - Rounding allowed between two shares.
 */
export function keyTypeOf(consumers: EvaluableConsumer[], tolerance: number): KeyType {
  const shares = consumers.map((consumer) => consumer.energy_allocated_percentage);
  const prorata = shares.filter(isProrata).length;
  if (prorata > 0) return prorata === shares.length ? "PRORATA" : "MIXED";
  // A plain loop: spreading a few thousand participants into Math.max overflows the stack.
  let lowest = Infinity;
  let highest = -Infinity;
  for (const share of shares) {
    lowest = Math.min(lowest, share);
    highest = Math.max(highest, share);
  }
  return shares.length === 0 || highest - lowest <= tolerance + NOISE ? "EGALITARIAN" : "SPECIFIC";
}
