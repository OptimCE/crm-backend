import { describe, expect, it } from "@jest/globals";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { assertKeyRules, blockingReasons, evaluateKey, keyRulesOf } from "../../../../src/modules/keys/conformity/registry.js";
import { cwapeRuleset } from "../../../../src/modules/keys/conformity/rulesets/cwape.js";
import { injectionShares, keyTypeOf } from "../../../../src/modules/keys/conformity/shares.js";
import type { EvaluableIteration, KeyRules } from "../../../../src/modules/keys/conformity/types.js";

interface ConformityCase {
  name: string;
  regulator: string | null;
  iterations: EvaluableIteration[];
  status: string;
  reasons: { code: string; iteration?: number }[];
}

const CWAPE = "BE-WAL-CWAPE";
const FIXTURE = resolve(process.cwd(), "tests/fixtures/key-rules.json");
const SHARED = resolve(process.cwd(), "../reference/key-rules.json");
const cases = JSON.parse(readFileSync(resolve(process.cwd(), "tests/units/key/conformity/cases.json"), "utf-8")) as ConformityCase[];
const byCode = (a: { code: string; iteration?: number }, b: { code: string; iteration?: number }): number =>
  `${a.code}${a.iteration ?? 0}`.localeCompare(`${b.code}${b.iteration ?? 0}`);

const iteration = (number: number, share: number, shares: number[]): EvaluableIteration => ({
  number,
  energy_allocated_percentage: share,
  consumers: shares.map((energy_allocated_percentage, index) => ({ name: `P${index + 1}`, energy_allocated_percentage })),
});

describe("(Unit) Key conformity", () => {
  it.each(cases)("$name: $status", ({ regulator, iterations, status, reasons }) => {
    const conformity = evaluateKey({ iterations }, regulator);
    expect(conformity.status).toBe(status);
    expect(conformity.regulator).toBe(regulator);
    const found = conformity.reasons.map(({ code, iteration }) => ({ code, ...(iteration !== undefined && { iteration }) }));
    expect(found.sort(byCode)).toEqual([...reasons].sort(byCode));
  });

  it("names the participant, the figures and the iteration compared with", () => {
    const negative = evaluateKey({ iterations: [iteration(1, 1, [-0.5, 1.5])] }, CWAPE).reasons;
    expect(negative).toContainEqual({ code: "NEGATIVE_SHARE", severity: "INVALID", iteration: 1, participant: "P1", params: { share: -0.5 } });

    const differ = evaluateKey({ iterations: [iteration(1, 1, [0.5, 0.3, 0.2]), iteration(2, 0, [0.4, 0.4, 0.2])] }, CWAPE).reasons;
    expect(differ).toEqual([
      { code: "SPECIFIC_SHARES_DIFFER", severity: "NON_STANDARD", iteration: 2, params: { other: 1, participants: ["P1", "P2"] } },
    ]);
  });

  it("counts an absent participant for 0 %", () => {
    const key = { iterations: [iteration(1, 1, [0.6, 0.4, 0]), iteration(2, 0, [0.6, 0.4])] };
    expect(evaluateKey(key, CWAPE).status).toBe("STANDARD");
  });

  it("runs the iterations in the order of their numbers", () => {
    const key = { iterations: [iteration(2, 0, [-1, -1]), iteration(1, 1, [0.5, 0.5])] };
    expect(evaluateKey(key, CWAPE)).toMatchObject({ status: "STANDARD", iterations: [{ number: 1 }, { number: 2 }] });
  });

  it("forgives a solver's noise, not a rounding error", () => {
    expect(evaluateKey({ iterations: [iteration(1, 1, [1 + 1e-12, -1e-12])] }, CWAPE).status).toBe("STANDARD");
    expect(evaluateKey({ iterations: [iteration(1, 1, [1.01, -0.01])] }, CWAPE).status).toBe("INVALID");
  });

  describe("injection as people read it", () => {
    it.each([
      { stored: [1, 0, 0], read: [1, 1, 1] },
      { stored: [0.6, 0.4], read: [0.6, 1] },
      { stored: [0.5, 0.25, 0.25], read: [0.5, 0.5, 1] },
      { stored: [0.7], read: [0.7] },
      { stored: [0, 1], read: [0, 1] },
      { stored: [0.333, 0.333, 0.333], read: [0.333, 0.333 / 0.667, 1] },
    ])("$stored is read $read", ({ stored, read }) => {
      const shares = injectionShares(
        stored.map((share, index) => iteration(index + 1, share, [1])),
        0.001,
      );
      expect(shares).toHaveLength(read.length);
      shares.forEach((share, index) => expect(share).toBeCloseTo(read[index], 6));
    });
  });

  it("recognises the type of an iteration, even with thousands of participants", () => {
    const of = (shares: number[]): string => keyTypeOf(iteration(1, 1, shares).consumers, 0.0002);
    expect(of([0.3333, 0.3333, 0.3334])).toBe("EGALITARIAN");
    expect(of([0.33, 0.33, 0.34])).toBe("SPECIFIC");
    expect(of([-1, -1])).toBe("PRORATA");
    expect(of([-1, 0])).toBe("MIXED");
    expect(of(Array.from({ length: 200_000 }, () => 1 / 200_000))).toBe("EGALITARIAN");
  });

  describe("the rules come from the parameters", () => {
    const rules = keyRulesOf(CWAPE) as KeyRules;
    const codes = (iterations: EvaluableIteration[], change: Partial<KeyRules>): string[] =>
      cwapeRuleset({ iterations }, { ...rules, ...change }).map((reason) => reason.code);

    it("has no limit on iterations when the maximum is null", () => {
      const five = [1, 2, 3, 4, 5].map((number) => iteration(number, number === 1 ? 1 : 0, [0.5, 0.5]));
      expect(codes(five, {})).toEqual(["TOO_MANY_ITERATIONS"]);
      expect(codes(five, { max_iterations: null })).toEqual([]);
    });

    it("refuses a type the regulator does not allow", () => {
      expect(codes([iteration(1, 1, [-1, -1])], { key_types: ["EGALITARIAN"] })).toEqual(["KEY_TYPE_NOT_ALLOWED"]);
    });
  });

  describe("a regulator without rules", () => {
    it("never borrows another's", () => {
      for (const regulator of ["BE-BRU-BRUGEL", "BE-VLA-VREG", "toString", null]) {
        expect(keyRulesOf(regulator)).toBeNull();
      }
    });

    it("still refuses what no key can do, and nothing else", () => {
      const blocking = (iterations: EvaluableIteration[]): string[] => {
        const key = { iterations };
        return blockingReasons(key, evaluateKey(key, "BE-BRU-BRUGEL")).map((reason) => reason.code);
      };
      expect(blocking([1, 2, 3, 4, 5].map((number) => iteration(number, 0.1, [0.9, 0])))).toEqual([]);
      expect(blocking([iteration(1, 1, [0.9, 0.2])])).toEqual(["FIXED_TOTAL_ABOVE_100"]);
      expect(blocking([])).toEqual(["NO_ITERATION"]);
      expect(blocking([iteration(1, 1, [])])).toEqual(["NO_PARTICIPANT"]);
    });
  });

  it("has a ruleset for each regulator with parameters", () => {
    expect(assertKeyRules).not.toThrow();
  });

  // The monorepo's CI does not check submodules out: elsewhere there is nothing to compare with.
  (existsSync(SHARED) ? it : it.skip)("tests against the shared rules", () => {
    expect(JSON.parse(readFileSync(FIXTURE, "utf-8"))).toEqual(JSON.parse(readFileSync(SHARED, "utf-8")));
  });
});
