import { describe, expect, it } from "@jest/globals";
import { csvRows, detectTableDelimiter } from "../../../src/modules/sharing_operations/shared/consumption-files/csv.js";
import { ConsumptionFileError, type TableRow } from "../../../src/modules/sharing_operations/shared/consumption-files/ores.js";
import { parseWideTable, type WideTable } from "../../../src/modules/sharing_operations/shared/consumption-files/wide.js";

const csv = (...lines: string[]): WideTable => {
  const text = lines.join("\n");
  return parseWideTable(csvRows(text, detectTableDelimiter(text)));
};
const sheet = (...rows: unknown[][]): WideTable => parseWideTable(rows.map((cells, index): TableRow => ({ cells, line: index + 1 })));
const iso = (table: WideTable): string[] | null => table.times && table.times.map((time) => new Date(time).toISOString());

function refusal(read: () => unknown): [string, number | undefined, string | undefined] {
  try {
    read();
  } catch (err) {
    if (err instanceof ConsumptionFileError) return [err.reason, err.line, err.column];
    throw err;
  }
  throw new Error("accepted");
}

/** `count` local quarter-hours of a day, written without a zone, from `hour`. */
function clock(day: string, from: string, count: number): string[] {
  const start = Date.parse(`${day}T${from}:00Z`);
  return Array.from({ length: count }, (_, i) => new Date(start + i * 900_000).toISOString().slice(0, 16).replace("T", " "));
}

describe("(Unit) Consumption files — generic table", () => {
  it("reads semicolons, decimal commas and Belgian dates", () => {
    const table = csv("Date;Boulangerie;  Famille\tDupont ", "01/07/2025 00:00;0,125;1", "01/07/2025 00:15;1.234,5;0", "", " ; ; ");
    expect(table.series).toEqual([
      { id: "series:Boulangerie", values: [0.125, 1234.5] },
      { id: "series:Famille Dupont", values: [1, 0] },
    ]);
    expect(iso(table)).toEqual(["2025-06-30T22:00:00.000Z", "2025-06-30T22:15:00.000Z"]);
    expect(table.lines).toEqual([2, 3]);
  });

  it("reads a table without dates: its rows keep their order, its period is unknown", () => {
    const table = csv("A,B,P", "1,2,3", "4,5,6");
    expect(table.times).toBeNull();
    expect(table.series).toEqual([
      { id: "series:A", values: [1, 4] },
      { id: "series:B", values: [2, 5] },
      { id: "series:P", values: [3, 6] },
    ]);
  });

  it("keeps the columns of a canonical file sent back, dated or not", () => {
    const head = ["#optimce-consumption-v1;format=resa;restored_cells=0", 'timestamp,consumption:541,injection:541,"series:Dupont, Jean"'];
    const dated = csv(...head, "2025-03-01T00:00:00Z,0.125,0,1", "2025-03-01T00:15:00Z,0.125,0,1");
    expect(dated.series.map(({ id }) => id)).toEqual(["consumption:541", "injection:541", "series:Dupont, Jean"]);
    expect(iso(dated)?.[0]).toBe("2025-03-01T00:00:00.000Z");
    expect(dated.lines).toEqual([3, 4]);

    expect(csv(...head, ",0.125,0,1").times).toBeNull();
  });

  it.each(["#", "#id", "# meter"])("takes %s for the header of a first column, not for a comment", (label) => {
    // Decimal commas outnumber the semicolons of every row.
    expect(csv("# exported by hand;;", `${label};A;B`, "1,5;0,5;0,7", "2,5;1,5;1,7").series.map(({ id }) => id)).toEqual([
      `series:${label}`,
      "series:A",
      "series:B",
    ]);
    expect(sheet(["# exported by hand", null, null], [label, "A", "B"], [1, 2, 3]).series).toHaveLength(3);
  });

  it("skips a comment that holds the other separators, and the canonical one cut into cells", () => {
    expect(csv("# made by hand; twice", "A,B", "0.5,1").series).toHaveLength(2);
    expect(csv("#optimce-consumption-v1;format=ores;restored_cells=0", "timestamp;A", ";0,5").series).toEqual([{ id: "series:A", values: [0.5] }]);
    expect(sheet(["#optimce-consumption-v1", "format=ores", "restored_cells=0"], ["A"], [1]).series).toEqual([{ id: "series:A", values: [1] }]);
  });

  it("stops as soon as the table is larger than allowed", () => {
    const rows = function* (): Generator<TableRow> {
      yield { cells: ["A", "B"], line: 1 };
      for (let line = 2; line < 6; line++) yield { cells: [1, 2], line };
      throw new Error("read further than needed");
    };
    expect(refusal(() => parseWideTable(rows(), 7))).toEqual(["too_many_cells", undefined, undefined]);
  });

  it("names a column without a header after its spreadsheet letter, and drops an empty one", () => {
    const table = sheet(["Date", "A", null, null], [45689, 1, null, 3], [45689 + 1 / 96, 2, null, 4]);
    expect(table.series).toEqual([
      { id: "series:A", values: [1, 2] },
      { id: "series:D", values: [3, 4] },
    ]);
  });

  describe("the column of dates", () => {
    it.each(["timestamp", "Date", "DateTime", "Horodatage", "Date/heure"])("is recognised by the header %s", (header) => {
      expect(csv(`${header};A`, "2025-01-01 00:00;1").times).toEqual([Date.UTC(2024, 11, 31, 23)]);
    });

    it("is recognised by what it holds, whatever its header", () => {
      expect(csv("Quand;A", "2025-01-01T00:00:00Z;1").times).toEqual([Date.UTC(2025, 0, 1)]);
      // Excel dates are numbers: 2025-02-01 00:00 and 00:15, Belgian time.
      expect(iso(sheet(["Quand", "A"], [45689, 1], [45689 + 1 / 96, 2]))).toEqual(["2025-01-31T23:00:00.000Z", "2025-01-31T23:15:00.000Z"]);
      // Two energies are not.
      expect(sheet(["Grand compteur", "A"], [45689, 1], [45690, 2]).series).toHaveLength(2);
    });

    it("is Belgian time across the March change, when the clock skips an hour", () => {
      const times = csv("Date;A", ...[...clock("2025-03-30", "01:30", 2), ...clock("2025-03-30", "03:00", 2)].map((time) => `${time};1`)).times!;
      expect(times[0]).toBe(Date.UTC(2025, 2, 30, 0, 30));
      expect(times.slice(1).map((time, i) => time - times[i])).toEqual([900_000, 900_000, 900_000]);
    });

    it("is Belgian time across the October change, when the clock repeats an hour", () => {
      const rows = [...clock("2025-10-26", "01:45", 5), ...clock("2025-10-26", "02:00", 5)];
      const times = csv("Date;A", ...rows.map((time) => `${time};1`)).times!;
      expect(times[0]).toBe(Date.UTC(2025, 9, 25, 23, 45));
      expect(new Set(times).size).toBe(10);
      expect(times[9] - times[0]).toBe(9 * 900_000);
    });

    it.each([
      ["2025-03-30", "which March skips"],
      ["2025-10-26", "which October repeats"],
    ])("is UTC when the clock goes straight through the hour of %s", (day) => {
      const times = csv("Date;A", ...clock(day, "00:00", 24).map((time) => `${time};1`)).times!;
      expect(times[0]).toBe(Date.parse(`${day}T00:00:00Z`));
      expect(times[23]).toBe(Date.parse(`${day}T05:45:00Z`));
    });
  });

  it("reads three decimals as decimals when nothing in the file contradicts it", () => {
    expect(csv("A;B", "1.234;0.5").series[0].values).toEqual([1.234]);
    expect(csv("A;B", "1,234;0,5").series[0].values).toEqual([1.234]);
    expect(csv("A;B", "1,234;2.345").series.map(({ values }) => values[0])).toEqual([1.234, 2.345]);
    expect(csv("A;B", "0,5;0.25").series.map(({ values }) => values[0])).toEqual([0.5, 0.25]);
    expect(csv("A;B", "1.234,5;0,5").series[0].values).toEqual([1234.5]);
  });

  it.each<[string, () => unknown, [string, number | undefined, string | undefined]]>([
    ["a point that may group thousands", (): unknown => csv("A;B", "1,5;2", "0,5;1.234"), ["ambiguous_number", 3, "B"]],
    ["a comma that may group thousands", (): unknown => csv("A;B", "1,234;2", "0.5;1"), ["ambiguous_number", 2, "A"]],
    ["the same in a workbook's text cells", (): unknown => sheet(["A", "B"], ["0,5", "1.234"]), ["ambiguous_number", 2, "B"]],
    ["text", (): unknown => csv("Date;A;B", "2025-01-01 00:00;1;2", "2025-01-01 00:15;1;n/a"), ["invalid_number", 3, "B"]],
    ["an empty cell", (): unknown => csv("Date;A;B", "2025-01-01 00:00;1;2", "2025-01-01 00:15;;2"), ["invalid_number", 3, "A"]],
    ["an empty first cell", (): unknown => csv("Date;A;B", "2025-01-01 00:00;;2", "2025-01-01 00:15;1;2"), ["invalid_number", 2, "A"]],
    ["a decimal comma that cuts a cell in two", (): unknown => csv("Date,A", "2025-01-01 00:00,0,5"), ["invalid_number", 2, "A"]],
    ["a boolean", (): unknown => sheet(["A"], [true]), ["invalid_number", 2, "A"]],
    ["an unreadable date", (): unknown => csv("Date;A", "2025-01-01 00:00;1", "Total;1"), ["invalid_timestamp", 3, "Date"]],
    ["a missing date", (): unknown => csv("Date;A", "2025-01-01 00:00;1", ";1"), ["invalid_timestamp", 3, "Date"]],
    ["a date off the quarter-hours", (): unknown => csv("Date;A", "2025-01-01 00:07;1"), ["invalid_timestamp", 2, "Date"]],
    ["an EAN typed as a number", (): unknown => sheet(["Date", Number("541448200000000001")], [45689, 1]), ["ean_not_text", 1, "B"]],
    ["one row per EAN", (): unknown => csv("EAN;Date;kWh", "541448200000000001;2025-01-01;1"), ["unknown_format", undefined, undefined]],
    ["no row", (): unknown => csv("Date;A"), ["no_usable_series", undefined, undefined]],
    ["no column but the dates", (): unknown => csv("Date", "2025-01-01 00:00"), ["no_usable_series", undefined, undefined]],
    ["nothing", (): unknown => csv(""), ["no_usable_series", undefined, undefined]],
  ])("refuses %s", (_label, read, expected) => {
    expect(refusal(read)).toEqual(expected);
  });
});
