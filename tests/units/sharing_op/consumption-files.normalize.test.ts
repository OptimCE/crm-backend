import { describe, expect, it } from "@jest/globals";
import xlsx from "xlsx";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  type NormalisedTable,
  normaliseConsumptionFiles,
  toCanonicalCsv,
} from "../../../src/modules/sharing_operations/shared/consumption-files/normalize.js";
import { ConsumptionFileError } from "../../../src/modules/sharing_operations/shared/consumption-files/ores.js";

const EAN_1 = "541448200000000001";
const EAN_2 = "541448200000000002";

/** `[name, content]` of each file. */
const normalise = (...files: [string, Buffer][]): NormalisedTable => normaliseConsumptionFiles(files.map(([name, content]) => ({ name, content })));
const toCsv = (...files: [string, Buffer][]): string[] => toCanonicalCsv(normalise(...files)).split("\n");

function refused(...files: [string, Buffer][]): ConsumptionFileError {
  try {
    normalise(...files);
  } catch (err) {
    if (err instanceof ConsumptionFileError) return err;
    throw err;
  }
  throw new Error("accepted");
}

function refusal(...files: [string, Buffer][]): [string, number | undefined, string | undefined] {
  const { reason, line, column } = refused(...files);
  return [reason, line, column];
}

/** A table of one series, with the quarter-hours of March 2025 whose index `keep` accepts. */
const march = (count: number, keep: (index: number) => boolean, minutes = 15): Buffer =>
  text(
    "timestamp;A",
    ...Array.from({ length: count }, (_, index) => index)
      .filter(keep)
      .map((index) => `${new Date(Date.UTC(2025, 2, 1) + index * minutes * 60_000).toISOString()};1`),
  );

const text = (...lines: string[]): Buffer => Buffer.from(lines.join("\r\n"), "utf8");

/** A RESA workbook whose sheets other than « Brut Rep » hold something else, to prove they are not read. */
function resa(eans: unknown[], rows: unknown[][], headers = ["Prélèvement 1", "Injection 1", "Prélèvement 2"]): Buffer {
  const workbook = xlsx.utils.book_new();
  const sheet = (data: unknown[][]): xlsx.WorkSheet =>
    xlsx.utils.aoa_to_sheet([["BRUT", ...headers], ["EAN", ...eans], ["Date/heure"], [null, 1, 1, 1], ...data]);
  xlsx.utils.book_append_sheet(workbook, sheet(rows), "Brut Rep");
  xlsx.utils.book_append_sheet(workbook, sheet([["2025-03-01T00:00:00+01:00", 99, 99, 99]]), "Partagé Rep");
  xlsx.utils.book_append_sheet(workbook, sheet([]), "Net Rep");
  return Buffer.from(xlsx.write(workbook, { type: "buffer", bookType: "xlsx" }));
}
const RESA = resa(
  [EAN_1, EAN_1, EAN_2],
  [
    ["2025-03-01T00:00:00+01:00", 0.125, 0, 1],
    ["2025-03-01T00:15:00+01:00", "0,25", 1.5, null],
  ],
);

const PRODUCTION_HEADER = "Timestamp;EAN;Production brute;Production allouée autoconsommée par le partage;Allo Production";
/** ORES stamps the end of the quarter-hour: 23:15Z is RESA's 00:00+01:00. */
const oresProduction = (ean: string, stamps = ["2025-02-28 23:15:00Z", "2025-02-28 23:30:00Z"]): Buffer =>
  text(PRODUCTION_HEADER, ...stamps.map((stamp) => `${stamp};${ean};1,5;0,5;1`));

const fixture = (name: string): [string, Buffer] => [name, readFileSync(resolve(process.cwd(), "tests", "fixtures", "ores", name))];

describe("(Unit) Consumption files — normalisation", () => {
  it("turns a RESA workbook into the canonical CSV: gross values, every EAN, UTC starts", () => {
    expect(toCsv(["resa.xlsx", RESA])).toEqual([
      // EAN_2 has no value at 00:15: written 0, and counted.
      "#optimce-consumption-v1;format=resa;restored_cells=0;filled_cells=1",
      `timestamp,consumption:${EAN_1},injection:${EAN_1},consumption:${EAN_2}`,
      "2025-02-28T23:00:00Z,0.125,0,1",
      "2025-02-28T23:15:00Z,0.25,1.5,0",
      "",
    ]);
  });

  it("joins ORES's two files of a day, and agrees with the generator of the fixtures", () => {
    const expected = JSON.parse(fixture("ores-20250330.expected.json")[1].toString("utf8")) as {
      quarter_hours: number;
      first_start: string;
      damaged_cells: number;
      meters: Record<string, { gross: string; inj_gross: string }>;
    };
    const original = normalise(fixture("ores-consommation-20250330.csv"), fixture("ores-production-20250330.csv"));
    expect(original).toMatchObject({ format: "ores", restoredCells: 0, filledCells: 0, rowCount: expected.quarter_hours });
    expect(new Date(original.start!).toISOString()).toBe(expected.first_start);

    const totals = new Map(original.series.map(({ id, values }) => [id, values.reduce((sum, value) => sum + value, 0)]));
    for (const [ean, { gross, inj_gross }] of Object.entries(expected.meters)) {
      expect(totals.get(`consumption:${ean}`)).toBeCloseTo(Number(gross), 9);
      expect(totals.get(`injection:${ean}`) ?? 0).toBeCloseTo(Number(inj_gross), 9);
    }

    // The same day through a Belgian Excel: same table, decimal points restored.
    const damaged = normalise(fixture("ores-consommation-20250330-excel.xlsx"), fixture("ores-production-20250330.csv"));
    expect(damaged.restoredCells).toBe(expected.damaged_cells);
    expect(toCanonicalCsv({ ...damaged, restoredCells: 0 })).toBe(toCanonicalCsv(original));
  });

  it("reads a generic table, with or without dates", () => {
    expect(toCsv(["t.csv", text("Date;Dupont, Jean;Toit", "01/03/2025 00:00;0,125;0,0000001", "01/03/2025 00:15;1;2")])).toEqual([
      "#optimce-consumption-v1;format=table;restored_cells=0",
      'timestamp,"series:Dupont, Jean",series:Toit',
      "2025-02-28T23:00:00Z,0.125,0.0000001",
      "2025-02-28T23:15:00Z,1,2",
      "",
    ]);
    expect(toCsv(["t.csv", text("A,P", "1,2", "3,4")]).slice(1)).toEqual(["timestamp,series:A,series:P", ",1,2", ",3,4", ""]);
  });

  it("keeps the typed columns of the template the web app offers, which has no comment line", () => {
    // crm-frontend/public/templates: filled in by hand, in whatever spreadsheet.
    const header = ["timestamp", `consumption:${EAN_1}`, `consumption:${EAN_2}`, `injection:${EAN_1}`];
    const sheet = xlsx.utils.aoa_to_sheet([header, ["2025-03-01T00:00:00Z", 0.125, 0.31, 1.25], ["2025-03-01T00:15:00Z", 0.14, 0.295, 1.375]]);
    const workbook = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(workbook, sheet, "Consommations");
    const files: [string, Buffer][] = [
      ["template.csv", text(header.join(","), "2025-03-01T00:00:00Z,0.125,0.310,1.250", "2025-03-01T00:15:00Z,0.140,0.295,1.375")],
      ["belgian.csv", text(`\ufeff${header.join(";")}`, "2025-03-01T00:00:00Z;0,125;0,31;1,25", "2025-03-01T00:15:00Z;0,14;0,295;1,375")],
      ["template.xlsx", Buffer.from(xlsx.write(workbook, { type: "buffer", bookType: "xlsx" }))],
    ];
    for (const file of files) {
      expect(toCsv(file)).toEqual([
        "#optimce-consumption-v1;format=table;restored_cells=0",
        header.join(","),
        "2025-03-01T00:00:00Z,0.125,0.31,1.25",
        "2025-03-01T00:15:00Z,0.14,0.295,1.375",
        "",
      ]);
    }
  });

  it("gives back the canonical CSV it is given", () => {
    const once = toCanonicalCsv(normalise(["resa.xlsx", RESA]));
    const twice = toCanonicalCsv(normalise(["canonical.csv", Buffer.from(once)]));
    expect(twice.split("\n").slice(1)).toEqual(once.split("\n").slice(1));
  });

  it("joins files of two network operators when their period is the same", () => {
    const table = normalise(["resa.xlsx", RESA], ["ores.csv", oresProduction(EAN_2)]);
    expect(table.format).toBe("table");
    expect(table.series.map(({ id }) => id)).toEqual([`consumption:${EAN_1}`, `injection:${EAN_1}`, `consumption:${EAN_2}`, `injection:${EAN_2}`]);
    expect([...table.series[3].values]).toEqual([1.5, 1.5]);
  });

  it("fills a hole inside the period with 0 and counts it, up to 5 % of the quarter-hours", () => {
    const table = normalise(["t.csv", march(100, (index) => index < 40 || index >= 45)]);
    expect(table).toMatchObject({ rowCount: 100, filledCells: 5 });
    expect([...table.series[0].values]).toEqual(Array.from({ length: 100 }, (_, index) => (index < 40 || index >= 45 ? 1 : 0)));
    expect(toCanonicalCsv(table).split("\n")[0]).toBe("#optimce-consumption-v1;format=table;restored_cells=0;filled_cells=5");
  });

  it("says how many columns of a RESA workbook name no meter", () => {
    const [comment, header] = toCsv(["resa.xlsx", resa([EAN_1, null, null], [["2025-03-01T00:00:00+01:00", 1, 2, 3]])]);
    expect(comment).toBe("#optimce-consumption-v1;format=resa;restored_cells=0;columns_without_ean=2");
    expect(header).toBe(`timestamp,consumption:${EAN_1}`);
  });

  describe("refuses", () => {
    it("files whose periods differ, and says which", () => {
      expect(refusal(["resa.xlsx", RESA], ["ores.csv", oresProduction(EAN_2, ["2025-03-31 22:15:00Z"])])).toEqual([
        "different_periods",
        undefined,
        "resa.xlsx: 2025-03-01 00:00 → 2025-03-01 00:15; ores.csv: 2025-04-01 00:00 → 2025-04-01 00:00",
      ]);
      // Without dates nothing says the rows are the same quarter-hours.
      expect(refusal(["a.csv", text("A", "1")], ["b.csv", text("B", "1")])).toEqual(["different_periods", undefined, "a.csv: ?; b.csv: ?"]);
    });

    it("a series present twice, across files or within one", () => {
      expect(refusal(["a.csv", oresProduction(EAN_1)], ["b.csv", oresProduction(EAN_1)])).toEqual([
        "duplicate_series",
        undefined,
        `injection:${EAN_1}`,
      ]);
      expect(refusal(["resa.xlsx", resa([EAN_1, EAN_2, EAN_1], [["2025-03-01T00:00:00+01:00", 1, 1, 1]])])[0]).toBe("duplicate_series");
      expect(refusal(["t.csv", text("A;A", "1;2")])).toEqual(["duplicate_series", undefined, "series:A"]);
    });

    it("a RESA workbook it cannot read", () => {
      const row = ["2025-03-01T00:00:00+01:00", 1, 1, 1];
      expect(refusal(["r", resa([Number(EAN_1), EAN_2, EAN_1], [row])])[0]).toBe("ean_not_text");
      expect(refusal(["r", resa([EAN_1, EAN_1, EAN_2], [["2025-03-01T00:00:00+01:00", 1, "n/a", 1]])])).toEqual(["invalid_number", 5, "Injection 1"]);
      expect(refusal(["r", resa([EAN_1, EAN_1, EAN_2], [row, ["total", 1, 1, 1]])])).toEqual(["invalid_timestamp", 6, "A"]);
      expect(refusal(["r", resa([EAN_1, EAN_1, EAN_2], [row, row])])).toEqual(["duplicate_row", 6, "A"]);
      expect(refusal(["r", resa([null, null, null], [row])])[0]).toBe("no_usable_series");
      expect(refusal(["r", resa([EAN_1, EAN_1, EAN_2], [])])[0]).toBe("no_usable_series");
    });

    it.each([
      ["half-hourly", 30],
      ["hourly", 60],
      ["daily", 1440],
    ])("%s rows, saying how far apart they are", (_label, minutes) => {
      expect(refused(["t.csv", march(48, () => true, minutes)])).toMatchObject({ reason: "wrong_step", detail: minutes, file: "t.csv" });
    });

    it("half-hourly rows from a DSO too", () => {
      const stamps = ["23:15", "23:45"].map((time) => `2025-02-28 ${time}:00Z`);
      expect(refused(["o.csv", oresProduction(EAN_1, stamps)])).toMatchObject({ reason: "wrong_step", detail: 30 });
    });

    it("a file with more than 5 % of its quarter-hours missing, with how many and from when", () => {
      expect(refused(["t.csv", march(100, (index) => index < 40 || index >= 46)])).toMatchObject({
        reason: "too_many_missing",
        detail: 6,
        // Index 40, Belgian time: 10:00 UTC.
        column: "2025-03-01 11:00",
      });
      // Scattered holes count the same.
      expect(refused(["t.csv", march(100, (index) => index % 10 !== 5)])).toMatchObject({ reason: "too_many_missing", detail: 10 });
    });

    it("a typo in a year, which would stretch the table over a century", () => {
      const rows = ["2025-03-01T00:00:00Z;1", "2025-03-01T00:15:00Z;1", "2125-03-01T00:30:00Z;1"];
      expect(refused(["t.csv", text("timestamp;A", ...rows)])).toMatchObject({ reason: "too_many_missing", column: "2025-03-01 01:30" });
    });

    it("a table over 5 million values, whatever the number of files", () => {
      const wide = (name: string, columns: number): [string, Buffer] => {
        const header = ["timestamp", ...Array.from({ length: columns }, (_, index) => `${name}${index}`)].join(";");
        const values = ";0".repeat(columns);
        const rows = Array.from({ length: 1000 }, (_, index) => `${new Date(Date.UTC(2025, 2, 1) + index * 900_000).toISOString()}${values}`);
        return [`${name}.csv`, text(header, ...rows)];
      };
      expect(refused(wide("a", 5001)).reason).toBe("too_many_cells");
      expect(refused(wide("a", 2501), wide("b", 2500)).reason).toBe("too_many_cells");
      expect(normalise(wide("a", 2500), wide("b", 2500)).series).toHaveLength(5000);
    });

    it("a workbook that would take too long to read, before opening it", () => {
      // A ZIP whose directory declares one file of 81 MB: there is nothing else in it.
      const entry = Buffer.alloc(46);
      entry.writeUInt32LE(0x02014b50, 0);
      entry.writeUInt32LE(81_000_000, 24);
      const end = Buffer.alloc(22);
      end.writeUInt32LE(0x06054b50, 0);
      end.writeUInt16LE(1, 10);
      end.writeUInt32LE(4, 16);
      const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), entry, end]);
      expect(refused(["big.xlsx", zip])).toMatchObject({ reason: "workbook_too_large", file: "big.xlsx" });
      // The same archive declaring less is opened, and is no workbook.
      zip.writeUInt32LE(1_000, 4 + 24);
      expect(refused(["small.xlsx", zip]).reason).toBe("unknown_format");
    });

    it("a cell, naming its file", () => {
      const bad = text("timestamp;A", "2025-03-01T00:00:00Z;x");
      expect(refused(["bad.csv", bad])).toMatchObject({ reason: "invalid_number", line: 2, column: "A", file: "bad.csv" });
      expect(refused(["resa.xlsx", RESA], ["bad.csv", bad])).toMatchObject({ line: 2, column: "A", file: "bad.csv" });
    });

    it("an ORES file that misses a column", () => {
      expect(refusal(["o.csv", text("Timestamp;EAN;Production brute;Allo Production", "2025-03-01 00:15:00Z;1;1;1")])[0]).toBe("missing_columns");
    });
  });
});
