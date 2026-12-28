import { describe, expect, it } from "@jest/globals";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { openConsumptionFile } from "../../../src/modules/sharing_operations/shared/consumption-files/detect.js";
import {
  ConsumptionFileError,
  type DsoReading,
  type OresParseResult,
  parseOresTable,
} from "../../../src/modules/sharing_operations/shared/consumption-files/ores.js";

/**
 * The files of tests/fixtures/ores (see its README): written by another program
 * than this importer, which also computed what they must give.
 */
const FIXTURES = resolve(process.cwd(), "tests", "fixtures", "ores");
const COLUMNS = ["gross", "net", "shared", "inj_gross", "inj_net", "inj_shared"] as const;

interface Expected {
  quarter_hours: number;
  first_start: string;
  last_start: string;
  damaged_cells: number;
  meters: Record<string, Record<(typeof COLUMNS)[number], string>>;
}
const expected = JSON.parse(readFileSync(resolve(FIXTURES, "ores-20250330.expected.json"), "utf8")) as Expected;

function importFixture(name: string): OresParseResult {
  const source = openConsumptionFile(readFileSync(resolve(FIXTURES, name)));
  if (source.type !== "table") throw new Error(`${name} was taken for a RESA workbook`);
  return parseOresTable(source.rows, { authorizedEans: new Set(Object.keys(expected.meters)) });
}

/** Every reading of one side, rounded to the nano-kWh: the two formats differ by a float's last digits. */
const rounded = (readings: DsoReading[]): unknown[] =>
  readings.map((reading) => [reading.ean, reading.timestamp.toISOString(), ...COLUMNS.map((column) => reading[column]?.toFixed(9))]);

function expectTotals(result: OresParseResult, columns: (typeof COLUMNS)[number][]): void {
  for (const [ean, totals] of Object.entries(expected.meters)) {
    const own = result.readings.filter((reading) => reading.ean === ean);
    for (const column of columns) {
      expect(own.reduce((sum, reading) => sum + (reading[column] ?? 0), 0)).toBeCloseTo(Number(totals[column]), 9);
    }
  }
}

describe("(Unit) Consumption files — ORES fixtures", () => {
  it.each([
    ["the CSV ORES sends", "ores-consommation-20250330.csv", 0],
    ["the same after a Belgian Excel", "ores-consommation-20250330-excel.xlsx", expected.damaged_cells],
  ])("reads a day of consumption from %s", (_label, name, restored) => {
    const result = importFixture(name);
    expect(result.kind).toBe("ores_consumption");
    expect(result.readings).toHaveLength(expected.quarter_hours * Object.keys(expected.meters).length);
    expect(result.readings[0].timestamp.toISOString()).toBe(expected.first_start);
    expect(result.readings[result.readings.length - 1].timestamp.toISOString()).toBe(expected.last_start);
    expect(result.restoredCells).toBe(restored);
    expectTotals(result, ["gross", "shared", "net"]);
  });

  it("gives the very same readings from both", () => {
    expect(expected.damaged_cells).toBeGreaterThan(100);
    expect(rounded(importFixture("ores-consommation-20250330-excel.xlsx").readings)).toEqual(
      rounded(importFixture("ores-consommation-20250330.csv").readings),
    );
  });

  it("reads the production CSV, decimal commas and windows-1252", () => {
    const result = importFixture("ores-production-20250330.csv");
    expect(result.kind).toBe("ores_production");
    expectTotals(result, ["inj_gross", "inj_shared", "inj_net"]);
  });

  it("refuses the production saved by Excel: nothing there tells 1234 from 1.234", () => {
    let refusal: unknown;
    try {
      importFixture("ores-production-20250330-excel.xlsx");
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(ConsumptionFileError);
    expect(refusal).toMatchObject({ reason: "decimal_unrecoverable", column: "Allo Production" });
  });
});
