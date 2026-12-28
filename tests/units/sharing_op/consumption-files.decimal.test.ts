import { describe, expect, it } from "@jest/globals";
import {
  type LinearEquation,
  type NumericCell,
  parseDecimalText,
  resolveDecimalShifts,
} from "../../../src/modules/sharing_operations/shared/consumption-files/decimal.js";

describe("(Unit) Consumption files — decimals", () => {
  describe("parseDecimalText", () => {
    it.each([
      ["0.030", 0.03],
      ["0,030", 0.03],
      ["1,333333333333", 1.333333333333],
      ["33.33", 33.33],
      ["100", 100],
      ["-0,5", -0.5],
      [" 0,5 ", 0.5],
      [".5", 0.5],
      ["1.234,5", 1234.5],
      ["1,234.5", 1234.5],
      ["1 234,5", 1234.5],
      ["1 234,5", 1234.5],
      ["1.5E-3", 0.0015],
      ["0.000000000000", 0],
    ])("reads %j as %d", (text, expected) => {
      expect(parseDecimalText(text)).toBeCloseTo(expected, 12);
    });

    it.each([[""], ["   "]])("reads blank %j as null", (text) => {
      expect(parseDecimalText(text)).toBeNull();
    });

    it.each([["abc"], ["1,2,3"], ["1.2.3"], ["0,5 kWh"], ["--1"], ["1e"]])("refuses %j instead of reading part of it", (text) => {
      expect(parseDecimalText(text)).toBeNaN();
    });
  });

  describe("resolveDecimalShifts", () => {
    const trusted = (value: number): NumericCell => ({ value, suspect: false });
    const suspect = (value: number): NumericCell => ({ value, suspect: true });
    const eq = (...terms: [string, number][]): LinearEquation => ({ terms: terms.map(([cell, factor]) => ({ cell, factor })) });
    // available − covered − surplus = 0
    const surplusEquation = eq(["F", 1], ["G", -1], ["H", -1]);

    it("restores one stripped separator from the other cells of its equation", () => {
      const cells = new Map([
        ["F", suspect(1333333333333)],
        ["G", trusted(0.175)],
        ["H", trusted(1.158333333333)],
      ]);
      const result = resolveDecimalShifts(cells, [surplusEquation]);
      expect(result.values.get("F")).toBeCloseTo(1.333333333333, 12);
      expect([...result.restored]).toEqual(["F"]);
      expect(result.unresolved.size).toBe(0);
    });

    it("restores two stripped separators when one pair of readings balances", () => {
      const cells = new Map([
        ["F", suspect(1333333333333)],
        ["G", trusted(0.045)],
        ["H", suspect(1288333333333)],
      ]);
      const result = resolveDecimalShifts(cells, [surplusEquation]);
      expect(result.values.get("F")).toBeCloseTo(1.333333333333, 12);
      expect(result.values.get("H")).toBeCloseTo(1.288333333333, 12);
      expect(result.restored).toEqual(new Set(["F", "H"]));
    });

    it("leaves both cells unresolved when every equal shift balances (covered = 0)", () => {
      const cells = new Map([
        ["F", suspect(1333333333333)],
        ["G", trusted(0)],
        ["H", suspect(1333333333333)],
      ]);
      const result = resolveDecimalShifts(cells, [surplusEquation]);
      expect(result.unresolved).toEqual(new Set(["F", "H"]));
      expect(result.values.has("F")).toBe(false);
    });

    it("keeps a genuine whole number when the equation confirms it (shift 0)", () => {
      const cells = new Map([
        ["E", suspect(2)],
        ["G", trusted(0.5)],
        ["I", trusted(1.5)],
      ]);
      const result = resolveDecimalShifts(cells, [eq(["E", 1], ["G", -1], ["I", -1])]);
      expect(result.values.get("E")).toBe(2);
      expect(result.restored.size).toBe(0);
    });

    it("propagates: a cell resolved by one equation settles the next one", () => {
      // remaining@1 = gross@2, and gross@2 − covered@2 = remaining@2.
      const cells = new Map([
        ["gross@1", trusted(1.4)],
        ["covered@1", trusted(0.2)],
        ["remaining@1", suspect(12)],
        ["gross@2", suspect(12)],
        ["covered@2", trusted(0.2)],
        ["remaining@2", trusted(1)],
      ]);
      const result = resolveDecimalShifts(cells, [
        eq(["gross@1", 1], ["covered@1", -1], ["remaining@1", -1]),
        eq(["remaining@1", 1], ["gross@2", -1]),
        eq(["gross@2", 1], ["covered@2", -1], ["remaining@2", -1]),
      ]);
      expect(result.values.get("remaining@1")).toBeCloseTo(1.2, 12);
      expect(result.values.get("gross@2")).toBeCloseTo(1.2, 12);
      expect(result.unresolved.size).toBe(0);
    });

    it("never accepts a reading above the plausibility bound", () => {
      // 1333333333333 − 0 = 1333333333333 balances with shift 0, but no meter
      // draws 1.6 TWh in a quarter-hour.
      const cells = new Map([
        ["F", suspect(1333333333333)],
        ["G", trusted(0)],
        ["H", trusted(1.333333333333)],
      ]);
      const result = resolveDecimalShifts(cells, [surplusEquation]);
      expect(result.values.get("F")).toBeCloseTo(1.333333333333, 12);
    });

    it("falls back on the known decimals for what the equations leave open, then goes on with the equations", () => {
      const cells = new Map([
        ["E", suspect(1850)],
        ["G", trusted(0)],
        ["I", suspect(1850)],
      ]);
      const equations = [eq(["E", 1], ["G", -1], ["I", -1])];
      expect(resolveDecimalShifts(cells, equations).unresolved).toEqual(new Set(["E", "I"]));
      const result = resolveDecimalShifts(cells, equations, new Map([["E", 3]]));
      expect(Object.fromEntries(result.values)).toEqual({ E: 1.85, G: 0, I: 1.85 });
      expect(result.restored).toEqual(new Set(["E", "I"]));
    });

    it("does not let the known decimals overrule the equations, nor give a value below 1", () => {
      const sum = [eq(["E", 1], ["G", -1], ["I", -1])];
      const proven = new Map([
        ["E", suspect(12345)],
        ["G", trusted(0.2345)],
        ["I", trusted(1)],
      ]);
      expect(resolveDecimalShifts(proven, sum, new Map([["E", 3]])).values.get("E")).toBeCloseTo(1.2345, 12);
      const small = new Map([
        ["E", suspect(185)],
        ["G", trusted(0)],
        ["I", suspect(185)],
      ]);
      expect(resolveDecimalShifts(small, sum, new Map([["E", 3]])).unresolved).toEqual(new Set(["E", "I"]));
    });

    it("ignores an equation naming a cell the file does not have", () => {
      const cells = new Map([
        ["F", suspect(1333333333333)],
        ["G", trusted(0.045)],
      ]);
      const result = resolveDecimalShifts(cells, [surplusEquation]);
      expect(result.unresolved).toEqual(new Set(["F"]));
    });
  });
});
