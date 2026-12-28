import { describe, expect, it } from "@jest/globals";
import xlsx from "xlsx";
import { parseResaTimestamp, readResaSheet, readResaValue } from "../../../src/modules/sharing_operations/shared/consumption-files/resa.js";

const EAN_1 = "541448200000000001";
const EAN_2 = "541448200000000002";

/** RESA's layout: headers, EANs, units, the month's totals, then the readings. */
const ROWS: unknown[][] = [
  ["BRUT", "Prélèvement 1", "Injection 1", "Remarque", "Prélèvement 2"],
  ["EAN", EAN_1, ` ${EAN_2} `, null, null],
  ["Date/heure", "A+ (kWh)", "A- (kWh)"],
  [null, 243.8, 625.6],
  ["2025-02-01T00:00:00+01:00", 0.0325, 0, "x", 1],
  [null, 99, 99],
  ["2025-02-01T00:15:00+01:00", "0,5", null],
];

describe("(Unit) Consumption files — RESA sheet", () => {
  it("finds the data columns with the EAN of each", () => {
    const sheet = readResaSheet(xlsx.utils.aoa_to_sheet(ROWS));
    expect(sheet?.columns).toEqual([
      { index: 1, header: "Prélèvement 1", type: "consumption", ean: EAN_1, numericEan: false },
      { index: 2, header: "Injection 1", type: "injection", ean: EAN_2, numericEan: false },
      { index: 4, header: "Prélèvement 2", type: "consumption", ean: null, numericEan: false },
    ]);
  });

  it("gives the dated rows from the fifth one, with their line: the totals are not readings", () => {
    const rows = readResaSheet(xlsx.utils.aoa_to_sheet(ROWS))!.rows;
    expect(rows.map((row) => [row.line, row.cells[0]])).toEqual([
      [5, "2025-02-01T00:00:00+01:00"],
      [7, "2025-02-01T00:15:00+01:00"],
    ]);
  });

  it("tells an EAN stored as a number, whose last digits are gone", () => {
    const sheet = xlsx.utils.aoa_to_sheet([
      ["BRUT", "Prélèvement 1"],
      ["EAN", Number(EAN_1)],
    ]);
    expect(readResaSheet(sheet)?.columns).toEqual([
      { index: 1, header: "Prélèvement 1", type: "consumption", ean: Number(EAN_1).toFixed(0), numericEan: true },
    ]);
  });

  it("is null for a sheet with nothing under its header", () => {
    expect(readResaSheet(xlsx.utils.aoa_to_sheet([["BRUT", "Prélèvement 1"]]))).toBeNull();
    expect(readResaSheet(xlsx.utils.aoa_to_sheet([]))).toBeNull();
  });

  it("reads ISO timestamps, and nothing else: an Excel date has no zone", () => {
    expect(parseResaTimestamp("2025-02-01T00:00:00+01:00")?.toISOString()).toBe("2025-01-31T23:00:00.000Z");
    expect(parseResaTimestamp(45689.25)).toBeNull();
    expect(parseResaTimestamp("total")).toBeNull();
  });

  const column = { index: 1, header: "Prélèvement 1", type: "consumption", ean: EAN_1, numericEan: false } as const;

  it.each([
    [0.5, 0.5],
    ["0,5", 0.5],
    ["0.5", 0.5],
    ["", null],
    [null, null],
    [undefined, null],
  ])("reads the value %p as %p", (cell, value) => {
    expect(readResaValue({ cells: ["", cell], line: 5 }, column)).toEqual(value);
  });

  it.each(["12 kWh", "n/a", "1.234.567", true])("refuses %p, saying where it is, instead of skipping it", (cell) => {
    expect(() => readResaValue({ cells: ["", cell], line: 5 }, column)).toThrow("invalid_number at line 5 (Prélèvement 1)");
  });
});
