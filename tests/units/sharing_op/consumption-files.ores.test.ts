import { describe, expect, it } from "@jest/globals";
import * as xlsx from "xlsx";
import {
  classifyOresHeader,
  ConsumptionFileError,
  type ConsumptionFileErrorReason,
  type DsoReading,
  parseOresInstant,
  parseOresTable,
  type TableRow,
} from "../../../src/modules/sharing_operations/shared/consumption-files/ores.js";
import { csvRows } from "../../../src/modules/sharing_operations/shared/consumption-files/csv.js";
import { openConsumptionFile } from "../../../src/modules/sharing_operations/shared/consumption-files/detect.js";

const EAN_1 = "541448200000000001";
const EAN_2 = "541448200000000002";
const EAN_3 = "541448200000000003";
const ALL_EANS = new Set([EAN_1, EAN_2, EAN_3]);

/** ORES's consumption header, the timestamps under another name than the guide's « Timestamp ». */
const CONSUMPTION_HEADER = [
  "Horodatage",
  "EAN",
  "Itération",
  "Coefficient",
  "Prélèvement brut",
  "Production mise à disposition par le partage",
  "Prélèvement couvert par le partage",
  "Surplus de production",
  "Allo Consommation",
];

const PRODUCTION_HEADER = [
  "Timestamp",
  "EAN",
  "Production brute",
  "Coefficient",
  "Production allouée au partage",
  "Production allouée autoconsommée par le partage",
  "Production non allouée au partage",
  "Allo Production",
];

/**
 * Three made-up quarter-hours, with the cell types a Belgian Excel leaves once it
 * has opened ORES's CSV: values below 1 are still text, and in the 12:30 block
 * five values of 1 or more lost their decimal point (1333333333333 is 1.333333333333).
 */
const BLOCKS: unknown[][] = [
  // 0.050 kWh to share: nobody is fully covered, nothing is left for iteration 2.
  ["2025-03-12 05:30:00Z", EAN_1, 1, "33.33", "0.031", "0.016666666666", "0.016666666666", "0.000000000000", "0.014333333334"],
  ["2025-03-12 05:30:00Z", EAN_2, 1, "33.33", "0.084", "0.016666666666", "0.016666666666", "0.000000000000", "0.067333333334"],
  ["2025-03-12 05:30:00Z", EAN_3, 1, "33.33", "0.215", "0.016666666666", "0.016666666666", "0.000000000000", "0.198333333334"],
  ["2025-03-12 05:30:00Z", EAN_1, 2, 0, "0.014333333334", 0, 0, 0, "0.014333333334"],
  ["2025-03-12 05:30:00Z", EAN_2, 2, 0, "0.067333333334", 0, 0, 0, "0.067333333334"],
  ["2025-03-12 05:30:00Z", EAN_3, 2, 0, "0.198333333334", 0, 0, 0, "0.198333333334"],
  ["2025-03-12 05:30:00Z", EAN_1, 3, 0, "0.014333333334", 0, 0, 0, "0.014333333334"],
  ["2025-03-12 05:30:00Z", EAN_2, 3, 0, "0.067333333334", 0, 0, 0, "0.067333333334"],
  ["2025-03-12 05:30:00Z", EAN_3, 3, 0, "0.198333333334", 0, 0, 0, "0.198333333334"],
  // 4.000 kWh to share: everybody is covered by the first iteration.
  ["2025-03-12 12:30:00Z", EAN_1, 1, "33.33", "0.052", 1333333333333, "0.052", 1281333333333, "0.000"],
  ["2025-03-12 12:30:00Z", EAN_2, 1, "33.33", "0.410", 1333333333333, "0.410", "0.923333333333", "0.000"],
  ["2025-03-12 12:30:00Z", EAN_3, 1, "33.33", "0.067", 1333333333333, "0.067", 1266333333333, "0.000"],
  ["2025-03-12 12:30:00Z", EAN_1, 2, 0, "0.000", 0, 0, 0, "0.000"],
  ["2025-03-12 12:30:00Z", EAN_2, 2, 0, "0.000", 0, 0, 0, "0.000"],
  ["2025-03-12 12:30:00Z", EAN_3, 2, 0, "0.000", 0, 0, 0, "0.000"],
  ["2025-03-12 12:30:00Z", EAN_1, 3, 0, "0.000", 0, 0, 0, "0.000"],
  ["2025-03-12 12:30:00Z", EAN_2, 3, 0, "0.000", 0, 0, 0, "0.000"],
  ["2025-03-12 12:30:00Z", EAN_3, 3, 0, "0.000", 0, 0, 0, "0.000"],
  // 0.600 kWh to share: iteration 2 gives EAN_2 what the two others left.
  ["2025-03-12 18:15:00Z", EAN_1, 1, "33.33", "0.050", "0.200", "0.050", "0.150", "0.000"],
  ["2025-03-12 18:15:00Z", EAN_2, 1, "33.33", "0.260", "0.200", "0.200", "0.000", "0.060"],
  ["2025-03-12 18:15:00Z", EAN_3, 1, "33.33", "0.090", "0.200", "0.090", "0.110", "0.000"],
  ["2025-03-12 18:15:00Z", EAN_1, 2, 0, "0.000", 0, 0, 0, "0.000"],
  ["2025-03-12 18:15:00Z", EAN_2, 2, 100, "0.060", "0.260", "0.060", "0.200", "0.000"],
  ["2025-03-12 18:15:00Z", EAN_3, 2, 0, "0.000", 0, 0, 0, "0.000"],
  ["2025-03-12 18:15:00Z", EAN_1, 3, 0, "0.000", 0, 0, 0, "0.000"],
  ["2025-03-12 18:15:00Z", EAN_2, 3, 0, "0.000", 0, 0, 0, "0.000"],
  ["2025-03-12 18:15:00Z", EAN_3, 3, 0, "0.000", 0, 0, 0, "0.000"],
];

/** The readings the blocks must give: timestamps moved from the END to the START of each quarter-hour. */
const BLOCK_READINGS: [string, string, number, number, number][] = [
  ["2025-03-12T05:15:00.000Z", EAN_1, 0.031, 0.016666666666, 0.014333333334],
  ["2025-03-12T05:15:00.000Z", EAN_2, 0.084, 0.016666666666, 0.067333333334],
  ["2025-03-12T05:15:00.000Z", EAN_3, 0.215, 0.016666666666, 0.198333333334],
  ["2025-03-12T12:15:00.000Z", EAN_1, 0.052, 0.052, 0],
  ["2025-03-12T12:15:00.000Z", EAN_2, 0.41, 0.41, 0],
  ["2025-03-12T12:15:00.000Z", EAN_3, 0.067, 0.067, 0],
  ["2025-03-12T18:00:00.000Z", EAN_1, 0.05, 0.05, 0],
  ["2025-03-12T18:00:00.000Z", EAN_2, 0.26, 0.26, 0],
  ["2025-03-12T18:00:00.000Z", EAN_3, 0.09, 0.09, 0],
];

function table(header: unknown[], body: unknown[][]): TableRow[] {
  return [header, ...body].map((cells, index) => ({ cells, line: index + 1 }));
}

function expectReadings(readings: DsoReading[], expected: [string, string, number, number, number][]): void {
  expect(readings.map((reading) => [reading.timestamp.toISOString(), reading.ean])).toEqual(expected.map(([ts, ean]) => [ts, ean]));
  readings.forEach((reading, index) => {
    const [, , gross, shared, net] = expected[index];
    expect(reading.gross).toBeCloseTo(gross, 10);
    expect(reading.shared).toBeCloseTo(shared, 10);
    expect(reading.net).toBeCloseTo(net, 10);
    expect(reading.inj_gross).toBeUndefined();
    expect(reading.inj_shared).toBeUndefined();
    expect(reading.inj_net).toBeUndefined();
  });
}

function failure(run: () => unknown): ConsumptionFileError {
  try {
    run();
  } catch (error) {
    if (error instanceof ConsumptionFileError) return error;
    throw error;
  }
  throw new Error("expected a ConsumptionFileError");
}

function expectFailure(run: () => unknown, reason: ConsumptionFileErrorReason, line?: number, column?: string): void {
  const error = failure(run);
  expect({ reason: error.reason, line: error.line, column: error.column }).toEqual({ reason, line, column });
}

/** One consumption row, the optional columns (coefficient, available, surplus) left blank. */
function consumptionRow(ts: string, ean: string, iteration: number, gross: unknown, covered: unknown, remaining: unknown): unknown[] {
  return [ts, ean, iteration, null, gross, null, covered, null, remaining];
}

describe("(Unit) Consumption files — ORES", () => {
  describe("classifyOresHeader", () => {
    it("recognises the consumption file, timestamps in the first column whatever its name", () => {
      const header = classifyOresHeader(CONSUMPTION_HEADER);
      expect(header?.kind).toBe("ores_consumption");
      expect(header?.timestampColumn).toBe(0);
      expect(header?.columns).toMatchObject({ ean: 1, iteration: 2, gross: 4, available: 5, covered: 6, surplus: 7, remaining: 8 });
    });

    it("recognises it whatever the case, the accents or accents already lost to an encoding mix-up", () => {
      const damaged = CONSUMPTION_HEADER.map((label) => label.replace(/[éèà]/g, "�"));
      expect(classifyOresHeader(damaged)?.kind).toBe("ores_consumption");
      expect(classifyOresHeader(CONSUMPTION_HEADER.map((label) => label.toUpperCase()))?.kind).toBe("ores_consumption");
      expect(classifyOresHeader(CONSUMPTION_HEADER.map((label) => label.normalize("NFD").replace(/[̀-ͯ]/g, "")))?.kind).toBe("ores_consumption");
    });

    it("finds columns by name, in any order", () => {
      const header = classifyOresHeader([
        "EAN",
        "Allo Consommation",
        "Timestamp",
        "Prélèvement couvert par le partage",
        "Itération",
        "Prélèvement brut",
      ]);
      expect(header?.timestampColumn).toBe(2);
      expect(header?.columns).toMatchObject({ ean: 0, remaining: 1, covered: 3, iteration: 4, gross: 5, available: -1 });
    });

    it("recognises the production file", () => {
      const header = classifyOresHeader(PRODUCTION_HEADER);
      expect(header?.kind).toBe("ores_production");
      expect(header?.columns).toMatchObject({ ean: 1, gross: 2, coefficient: 3, allocated: 4, selfConsumed: 5, unallocated: 6, remaining: 7 });
    });

    it.each([[["", "Prélèvement 1", "Injection 1"]], [["Timestamp", "EAN", "kWh"]], [[]]])("is not fooled by %j", (cells) => {
      expect(classifyOresHeader(cells)).toBeNull();
    });

    it("names the columns an ORES header misses", () => {
      expectFailure(() => classifyOresHeader(CONSUMPTION_HEADER.slice(0, 8)), "missing_columns", undefined, "Allo Consommation");
    });
  });

  describe("parseOresInstant", () => {
    it.each([
      ["2025-03-11 22:15:00Z", "2025-03-11T22:15:00.000Z"],
      ["2025-03-11T22:15:00Z", "2025-03-11T22:15:00.000Z"],
      ["2025-03-12T00:15:00+02:00", "2025-03-11T22:15:00.000Z"],
      ["2025-03-11 22:15", "2025-03-11T22:15:00.000Z"],
    ])("reads %j", (text, iso) => {
      expect(parseOresInstant(text)?.toISOString()).toBe(iso);
    });

    it("reads a spreadsheet date serial as UTC", () => {
      // 45727 is 2025-03-11; 22.25 / 24 of a day is 22:15.
      expect(parseOresInstant(45727 + 22.25 / 24)?.toISOString()).toBe("2025-03-11T22:15:00.000Z");
    });

    it.each([["2024-02-31 10:00:00Z"], ["11/03/2025 22:15"], ["tomorrow"], [""], [null]])("refuses %j", (cell) => {
      expect(parseOresInstant(cell)).toBeNull();
    });
  });

  describe("parseOresTable — consumption", () => {
    it("aggregates the iterations: gross of the first, Σ covered, remaining of the last, decimal point restored", () => {
      const result = parseOresTable(table(CONSUMPTION_HEADER, BLOCKS), { authorizedEans: ALL_EANS });
      expect(result.kind).toBe("ores_consumption");
      expectReadings(result.readings, BLOCK_READINGS);
      // At 12:30: offered and surplus of EAN_1 and EAN_3, offered of EAN_2.
      expect(result.restoredCells).toBe(5);
      expect(result.unknownEans.size).toBe(0);
    });

    it("reads the same data from a CSV whose decimals use a comma", () => {
      const csv = [CONSUMPTION_HEADER, ...BLOCKS]
        .map((cells) => cells.map((cell) => (typeof cell === "number" && Number.isInteger(cell) && cell > 1e9 ? String(cell / 1e12) : String(cell))))
        .map((cells) => cells.map((cell) => cell.replace(".", ",")).join(";"))
        .join("\r\n");
      const result = parseOresTable(csvRows(csv), { authorizedEans: ALL_EANS });
      expectReadings(result.readings, BLOCK_READINGS);
      expect(result.restoredCells).toBe(0);
    });

    it("skips blank lines and the totals line a spreadsheet adds under the data", () => {
      const body = [
        ...BLOCKS.slice(0, 9),
        [null, null, null, null, null, null, null, null, null],
        [null, null, null, null, null, null, 64.5, null, null],
      ];
      const result = parseOresTable(table(CONSUMPTION_HEADER, body), { authorizedEans: ALL_EANS });
      expect(result.readings).toHaveLength(3);
    });

    it("finds the header below a title line", () => {
      const rows: TableRow[] = [
        { cells: ["Partage d'énergie — consommation"], line: 1 },
        ...table(CONSUMPTION_HEADER, BLOCKS.slice(0, 9)).map((row) => ({ ...row, line: row.line + 1 })),
      ];
      expect(parseOresTable(rows, { authorizedEans: ALL_EANS }).readings).toHaveLength(3);
    });

    it("skips and reports the EANs that are not part of the operation, without reading their rows", () => {
      const body = [...BLOCKS.slice(0, 9), ["not a date", "541448200000000099", 1, "x", "x", "x", "x", "x", "x"]];
      const result = parseOresTable(table(CONSUMPTION_HEADER, body), { authorizedEans: new Set([EAN_1]) });
      expect(result.readings.map((reading) => reading.ean)).toEqual([EAN_1]);
      expect(result.unknownEans).toEqual(new Set([EAN_2, EAN_3, "541448200000000099"]));
    });

    it("leaves « Production mise à disposition » and « Surplus » unsettled when nothing was covered: they are not stored", () => {
      const body = [["2025-03-12 10:00:00Z", EAN_1, 1, "33.33", "0.000", 1333333333333, 0, 1333333333333, "0.000"]];
      const result = parseOresTable(table(CONSUMPTION_HEADER, body), { authorizedEans: ALL_EANS });
      expect(result.readings[0]).toMatchObject({ gross: 0, shared: 0, net: 0 });
    });

    it("refuses a gross consumption whose decimal point nothing can restore", () => {
      // Nothing covered and a single iteration: gross = remaining for every shift,
      // and no other measurement in the file to show how they are written.
      const body = [consumptionRow("2025-03-12 02:00:00Z", EAN_1, 1, 1234, 0, 1234)];
      expectFailure(
        () => parseOresTable(table(CONSUMPTION_HEADER, body), { authorizedEans: ALL_EANS }),
        "decimal_unrecoverable",
        2,
        "Prélèvement brut",
      );
    });

    // A car charging at night, a customer drawing 1.5 kWh and fully covered: with
    // measurements of 1 kWh or more, the equations alone hold for several readings.
    const night = (gross: unknown): unknown[][] => [1, 2].map((n) => consumptionRow("2025-03-12 02:00:00Z", EAN_1, n, gross, 0, gross));

    it.each([
      ["nothing covered", night(1850), { gross: 1.85, shared: 0, net: 1.85 }],
      ["fully covered", [["2025-03-12 13:00:00Z", EAN_1, 1, "30", 1500, 26296, 1500, 11296, "0.000"]], { gross: 1.5, shared: 1.5, net: 0 }],
    ])("restores a measurement of 1 kWh or more from the 3 decimals the file's others have: %s", (_label, rows, reading) => {
      const body = [...BLOCKS.slice(0, 9), ...rows];
      const result = parseOresTable(table(CONSUMPTION_HEADER, body), { authorizedEans: ALL_EANS });
      expect(result.readings.find((found) => found.timestamp.getTime() !== result.readings[1].timestamp.getTime())).toMatchObject(reading);
    });

    it.each([
      ["no other measurement shows how they are written", []],
      ["the others have more than 3 decimals", [consumptionRow("2025-03-12 03:00:00Z", EAN_1, 1, "0.0312", 0, "0.0312")]],
      ["one of 1 kWh or more kept its point: not Excel's doing", [consumptionRow("2025-03-12 03:00:00Z", EAN_1, 1, "1.234", 0, "1.234")]],
      ["it would be below 1, where the point is never lost", [consumptionRow("2025-03-12 03:00:00Z", EAN_1, 1, "0.031", 0, "0.031")], night(185)],
    ])("refuses it when %s", (_label, others, rows = night(1850)) => {
      const body = [...others, ...rows];
      expectFailure(
        () => parseOresTable(table(CONSUMPTION_HEADER, body), { authorizedEans: ALL_EANS }),
        "decimal_unrecoverable",
        others.length + 2,
        "Prélèvement brut",
      );
    });

    it("restores it when the next iteration anchors it", () => {
      const body = [
        consumptionRow("2025-03-12 02:00:00Z", EAN_1, 1, 1234, 0, 1234),
        consumptionRow("2025-03-12 02:00:00Z", EAN_1, 2, "1.234", "0", "1.234"),
      ];
      const result = parseOresTable(table(CONSUMPTION_HEADER, body), { authorizedEans: ALL_EANS });
      expect(result.readings[0]).toMatchObject({ gross: 1.234, shared: 0, net: 1.234 });
      expect(result.restoredCells).toBe(2);
    });

    it("refuses rows that contradict each other", () => {
      const body = [consumptionRow("2025-03-12 02:00:00Z", EAN_1, 1, "0.5", "0.1", "0.3")];
      expectFailure(
        () => parseOresTable(table(CONSUMPTION_HEADER, body), { authorizedEans: ALL_EANS }),
        "inconsistent_values",
        2,
        "Prélèvement brut",
      );
    });

    it("refuses an iteration that does not start from what the previous one left", () => {
      const body = [
        consumptionRow("2025-03-12 02:00:00Z", EAN_1, 1, "0.5", "0.1", "0.4"),
        consumptionRow("2025-03-12 02:00:00Z", EAN_1, 2, "0.3", "0", "0.3"),
      ];
      expectFailure(
        () => parseOresTable(table(CONSUMPTION_HEADER, body), { authorizedEans: ALL_EANS }),
        "inconsistent_values",
        2,
        "Allo Consommation",
      );
    });

    it.each([
      ["a missing iteration", [1, 3]],
      ["a first iteration other than 1", [2]],
    ])("refuses %s", (_label, iterations) => {
      const body = (iterations as number[]).map((n) => consumptionRow("2025-03-12 02:00:00Z", EAN_1, n, "0.5", "0", "0.5"));
      expect(failure(() => parseOresTable(table(CONSUMPTION_HEADER, body), { authorizedEans: ALL_EANS })).reason).toBe("inconsistent_values");
    });

    it("refuses a line repeated for the same EAN, quarter-hour and iteration", () => {
      const body = [BLOCKS[0], BLOCKS[0]];
      expectFailure(() => parseOresTable(table(CONSUMPTION_HEADER, body), { authorizedEans: ALL_EANS }), "duplicate_row", 3);
    });

    it("refuses an EAN stored as a number: its last digits are already gone", () => {
      const body = [[BLOCKS[0][0], Number(EAN_1), ...BLOCKS[0].slice(2)]];
      expectFailure(() => parseOresTable(table(CONSUMPTION_HEADER, body), { authorizedEans: ALL_EANS }), "ean_not_text", 2, "EAN");
    });

    it.each([["2025-03-12 05:31:00Z"], ["12/03/2025 05:30"]])("refuses the timestamp %j", (ts) => {
      const body = [[ts, ...BLOCKS[0].slice(1)]];
      expectFailure(() => parseOresTable(table(CONSUMPTION_HEADER, body), { authorizedEans: ALL_EANS }), "invalid_timestamp", 2, "Horodatage");
    });

    it.each([
      ["text that is no number", "0,5 kWh", "invalid_number"],
      ["a blank value it needs", "", "invalid_number"],
    ])("refuses %s", (_label, value, reason) => {
      const body = [consumptionRow("2025-03-12 02:00:00Z", EAN_1, 1, value, "0", "0.5")];
      expectFailure(
        () => parseOresTable(table(CONSUMPTION_HEADER, body), { authorizedEans: ALL_EANS }),
        reason as ConsumptionFileErrorReason,
        2,
        "Prélèvement brut",
      );
    });

    it("does not read the coefficient, which nothing uses", () => {
      const body = [["2025-03-12 02:00:00Z", EAN_1, 1, "50 %", "0.5", "0", "0", "0", "0.5"]];
      expect(parseOresTable(table(CONSUMPTION_HEADER, body), { authorizedEans: ALL_EANS }).readings).toHaveLength(1);
    });

    it("throws unknown_format when no ORES header is found in the first rows", () => {
      const rows = Array.from({ length: 12 }, (_, index) => ({ cells: ["Brut", "Prélèvement 1"], line: index + 1 }));
      expectFailure(() => parseOresTable(rows, { authorizedEans: ALL_EANS }), "unknown_format");
    });
  });

  describe("parseOresTable — production", () => {
    it("reads production, self-consumed share and residual of each producer (the guide's example)", () => {
      const csv =
        "Timestamp;EAN;Production brute;Coefficient;Production allouée au partage;Production allouée autoconsommée par le partage;Production non allouée au partage;Allo Production\n2023-01-19 15:15:00Z;541448200000000001;1;100;1;1;0;0\n2023-01-19 15:30:00Z;541448200000000001;1,5;80;1,2;0,9;0,3;0,6\n";
      const result = parseOresTable(csvRows(csv), { authorizedEans: ALL_EANS });
      expect(result.kind).toBe("ores_production");
      expect(result.readings).toEqual([
        { ean: EAN_1, timestamp: new Date("2023-01-19T15:00:00Z"), inj_gross: 1, inj_shared: 1, inj_net: 0 },
        { ean: EAN_1, timestamp: new Date("2023-01-19T15:15:00Z"), inj_gross: 1.5, inj_shared: 0.9, inj_net: 0.6 },
      ]);
    });

    it("restores a production whose decimal point Excel stripped, from allocated = production × coefficient", () => {
      const body = [["2023-01-19 15:30:00Z", EAN_1, 15, "80", "1.2", "0.9", "0.3", "0.6"]];
      const result = parseOresTable(table(PRODUCTION_HEADER, body), { authorizedEans: ALL_EANS });
      expect(result.readings[0].inj_gross).toBeCloseTo(1.5, 12);
      expect(result.restoredCells).toBe(1);
    });

    it("refuses a self-consumed share whose decimal point nothing can restore", () => {
      const body = [["2023-01-19 15:30:00Z", EAN_1, "1.5", "80", "1.2", 9, "0.3", "0.6"]];
      expectFailure(
        () => parseOresTable(table(PRODUCTION_HEADER, body), { authorizedEans: ALL_EANS }),
        "decimal_unrecoverable",
        2,
        "Production allouée autoconsommée par le partage",
      );
    });

    it("refuses a self-consumed share above what was allocated", () => {
      const body = [["2023-01-19 15:30:00Z", EAN_1, "1.5", "80", "1.2", "1.3", "0", "0.2"]];
      expect(failure(() => parseOresTable(table(PRODUCTION_HEADER, body), { authorizedEans: ALL_EANS })).reason).toBe("inconsistent_values");
    });

    it("refuses a producer listed twice for one quarter-hour", () => {
      const row = ["2023-01-19 15:30:00Z", EAN_1, "1.5", "80", "1.2", "0.9", "0.3", "0.6"];
      expectFailure(() => parseOresTable(table(PRODUCTION_HEADER, [row, row]), { authorizedEans: ALL_EANS }), "duplicate_row", 3);
    });
  });

  describe("openConsumptionFile", () => {
    const workbookOf = (sheets: Record<string, unknown[][]>): Buffer => {
      const workbook = xlsx.utils.book_new();
      for (const [name, rows] of Object.entries(sheets)) xlsx.utils.book_append_sheet(workbook, xlsx.utils.aoa_to_sheet(rows), name);
      return Buffer.from(xlsx.write(workbook, { type: "buffer", bookType: "xlsx" }));
    };

    it("opens a workbook with RESA's sheets as RESA", () => {
      const source = openConsumptionFile(workbookOf({ "Brut Rep": [["x"]], "Partagé Rep": [["x"]], "Net Rep": [["x"]] }));
      expect(source.type).toBe("resa");
    });

    it("opens any other workbook as the rows of its first sheet, numbers kept as numbers", () => {
      const source = openConsumptionFile(workbookOf({ Feuil1: [CONSUMPTION_HEADER, BLOCKS[9]], Other: [["ignored"]] }));
      expect(source.type).toBe("table");
      const rows = [...(source as { rows: Iterable<TableRow> }).rows];
      expect(rows[0]).toEqual({ cells: CONSUMPTION_HEADER, line: 1 });
      expect(rows[1].cells[5]).toBe(1333333333333);
      expect(rows[1].cells[4]).toBe("0.052");
      expect(rows[1].line).toBe(2);
    });

    it("reads the blocks end to end from a workbook", () => {
      const source = openConsumptionFile(workbookOf({ Sheet1: [CONSUMPTION_HEADER, ...BLOCKS] }));
      const result = parseOresTable((source as { rows: Iterable<TableRow> }).rows, { authorizedEans: ALL_EANS });
      expectReadings(result.readings, BLOCK_READINGS);
      expect(result.restoredCells).toBe(5);
    });

    it("opens anything that is not a workbook as CSV text", () => {
      const source = openConsumptionFile(Buffer.from("Timestamp;EAN\n", "utf8"));
      expect(source.type).toBe("table");
      expect([...(source as { rows: Iterable<TableRow> }).rows][0].cells).toEqual(["Timestamp", "EAN"]);
    });
  });
});
