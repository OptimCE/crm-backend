import { describe, expect, it } from "@jest/globals";
import request from "supertest";
import xlsx from "xlsx";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { useFunctionalTestDb } from "../../utils/test.functional.wrapper.js";
import { expectWithLog } from "../../utils/helper.js";
import { AUTH_COMMUNITY_1 } from "./sharing_op.const.js";
import { ORGS_GESTIONNAIRE, ORGS_MEMBER } from "../../utils/shared.consts.js";
import { SHARING_OPERATION_ERRORS } from "../../../src/modules/sharing_operations/shared/sharing_operation.errors.js";

/**
 * POST /sharing_operations/consumptions/normalize: one to three consumption
 * files in, the canonical CSV of the key services out, the database untouched.
 * The EANs of these files belong to no meter of the database: none is asked for.
 */

const EAN = "541448299999999991";
const OTHER_EAN = "541448299999999992";
const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const { NORMALIZE_CONSUMPTIONS, VALIDATION } = SHARING_OPERATION_ERRORS;

interface Upload {
  name: string;
  content: Buffer;
  type?: string;
}

const csv = (name: string, ...lines: string[]): Upload => ({ name, content: Buffer.from(lines.join("\r\n"), "utf8"), type: "text/csv" });
const fixture = (name: string, type = "text/csv"): Upload => ({
  name,
  content: readFileSync(resolve(process.cwd(), "tests", "fixtures", "ores", name)),
  type,
});

function resaWorkbook(ean: unknown = EAN): Upload {
  const workbook = xlsx.utils.book_new();
  for (const [sheet, factor] of [
    ["Brut Rep", 1],
    ["Partagé Rep", 10],
    ["Net Rep", 100],
  ] as const) {
    const rows = [
      ["BRUT", "Prélèvement 1", "Injection 1"],
      ["EAN", ean, ean],
      ["Date/heure", "A+ (kWh)", "A- (kWh)"],
      [null, 0.375, 1.5],
      ["2025-03-01T00:00:00+01:00", 0.125 * factor, 0],
      ["2025-03-01T00:15:00+01:00", 0.25 * factor, 1.5 * factor],
    ];
    xlsx.utils.book_append_sheet(workbook, xlsx.utils.aoa_to_sheet(rows), sheet);
  }
  return { name: "resa.xlsx", content: Buffer.from(xlsx.write(workbook, { type: "buffer", bookType: "xlsx" })), type: XLSX_TYPE };
}

async function normalise(files: Upload[], { orgs = ORGS_GESTIONNAIRE, field = "files", locale = "en" } = {}): Promise<request.Response> {
  const appModule = await import("../../../src/app.js");
  const call = request(appModule.default)
    .post("/sharing_operations/consumptions/normalize")
    .set("x-user-id", "auth0|admin")
    .set("x-community-id", AUTH_COMMUNITY_1)
    .set("x-user-orgs", orgs)
    .set("accept-language", locale);
  for (const { name, content, type } of files) call.attach(field, content, { filename: name, contentType: type });
  return call;
}

/** Rows of every table an import, or an audit, could write to. */
async function rowCounts(): Promise<Record<string, number>> {
  const { AppDataSource } = await import("../../../src/shared/database/database.connector.js");
  const [counts] = await AppDataSource.query(
    `SELECT (SELECT count(*)::int FROM meter_consumption) AS meter_consumption,
            (SELECT count(*)::int FROM sharing_op_consumption) AS sharing_op_consumption,
            (SELECT count(*)::int FROM audit_log) AS audit_log`,
  );
  return counts;
}

async function expectCsv(files: Upload[]): Promise<string[]> {
  const before = await rowCounts();
  const response = await normalise(files);
  await expectWithLog(response, () => {
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe("text/csv; charset=utf-8");
  });
  expect(await rowCounts()).toEqual(before);
  return response.text.split("\n");
}

async function expectRefused(files: Upload[], error: { errorCode: number }, status: number, message: string): Promise<void> {
  const before = await rowCounts();
  const response = await normalise(files);
  await expectWithLog(response, () => {
    expect(response.status).toBe(status);
    expect(response.body.error_code).toBe(error.errorCode);
    expect(response.body.data).toContain(message);
  });
  expect(await rowCounts()).toEqual(before);
}

describe("(Functional) Normalise consumption files", () => {
  useFunctionalTestDb();

  it("turns a RESA workbook into the canonical CSV, for a manager, and writes nothing", async () => {
    expect(await expectCsv([resaWorkbook()])).toEqual([
      "#optimce-consumption-v1;format=resa;restored_cells=0",
      `timestamp,consumption:${EAN},injection:${EAN}`,
      "2025-02-28T23:00:00Z,0.125,0",
      "2025-02-28T23:15:00Z,0.25,1.5",
      "",
    ]);
  });

  it("joins ORES's consumption and production files, whether or not Excel damaged the first", async () => {
    const production = fixture("ores-production-20250330.csv");
    const original = await expectCsv([fixture("ores-consommation-20250330.csv"), production]);
    expect(original[0]).toBe("#optimce-consumption-v1;format=ores;restored_cells=0");
    expect(original[1]).toBe(
      "timestamp,consumption:541448200000000001,consumption:541448200000000002,consumption:541448200000000003,consumption:541448200000000004,consumption:987654321098765432,injection:541448200000000001,injection:541448200000000002",
    );
    // 30 March 2025 has 23 hours; ORES stamps the end of each quarter-hour.
    expect(original).toHaveLength(2 + 92 + 1);
    expect(original[2]).toBe("2025-03-29T23:00:00Z,0.03,0.029,0.027,0.259,0.042,0.43,0");

    const damaged = await expectCsv([fixture("ores-consommation-20250330-excel.xlsx", XLSX_TYPE), production]);
    expect(damaged[0]).toBe("#optimce-consumption-v1;format=ores;restored_cells=240");
    expect(damaged.slice(1)).toEqual(original.slice(1));
  });

  it("reads a generic table with semicolons and decimal commas", async () => {
    expect(await expectCsv([csv("table.csv", "Date;Boulangerie;Toiture école", "01/03/2025 00:00;0,125;1,5", "01/03/2025 00:15;0,250;0")])).toEqual([
      "#optimce-consumption-v1;format=table;restored_cells=0",
      "timestamp,series:Boulangerie,series:Toiture école",
      "2025-02-28T23:00:00Z,0.125,1.5",
      "2025-02-28T23:15:00Z,0.25,0",
      "",
    ]);
  });

  // A fifth item in every row: jest passes `done` in place of a missing one, and waits for it.
  it.each<[string, () => Upload[], { errorCode: number }, number, string]>([
    ["no file", (): Upload[] => [], NORMALIZE_CONSUMPTIONS.FILE_COUNT, 400, ""],
    ["four files", (): Upload[] => ["a", "b", "c", "d"].map((name) => csv(`${name}.csv`, name, "1")), NORMALIZE_CONSUMPTIONS.FILE_COUNT, 400, ""],
    [
      "files of different periods",
      (): Upload[] => [resaWorkbook(), csv("avril.csv", "timestamp;A", "2025-04-01T00:00:00Z;1")],
      NORMALIZE_CONSUMPTIONS.DIFFERENT_PERIODS,
      400,
      "resa.xlsx: 2025-03-01 00:00 → 2025-03-01 00:15; avril.csv: 2025-04-01 02:00 → 2025-04-01 02:00",
    ],
    ["the same file twice", (): Upload[] => [resaWorkbook(), resaWorkbook()], NORMALIZE_CONSUMPTIONS.DUPLICATE_SERIES, 400, `consumption:${EAN}`],
    [
      "a table with nothing under its header",
      (): Upload[] => [csv("vide.csv", "Date;A")],
      NORMALIZE_CONSUMPTIONS.NO_USABLE_SERIES,
      400,
      "found in vide.csv",
    ],
    [
      "an EAN stored as a number",
      (): Upload[] => [resaWorkbook(Number(OTHER_EAN))],
      NORMALIZE_CONSUMPTIONS.EAN_CELL_NOT_TEXT,
      400,
      "The EANs of resa.xlsx are stored as numbers",
    ],
    [
      "a cell that is no number",
      // The quote in the name must reach the user as it is.
      (): Upload[] => [csv("table.csv", "Date;Chez l'Épicier", "2025-03-01 00:00;1", "2025-03-01 00:15;n/a")],
      NORMALIZE_CONSUMPTIONS.INVALID_NUMBER,
      400,
      "Line 3, column “Chez l'Épicier”",
    ],
    ["a date that cannot be read", (): Upload[] => [csv("t.csv", "Date;A", "hier;1")], NORMALIZE_CONSUMPTIONS.INVALID_TIMESTAMP, 400, "Line 2"],
    [
      "an ORES file without one of its columns",
      (): Upload[] => [csv("o.csv", "Timestamp;EAN;Production brute;Allo Production", `2025-03-01 00:15:00Z;${EAN};1;1`)],
      NORMALIZE_CONSUMPTIONS.MISSING_COLUMNS,
      400,
      "Production allouée autoconsommée par le partage",
    ],
    [
      "an ORES file Excel damaged beyond repair",
      (): Upload[] => [fixture("ores-production-20250330-excel.xlsx", XLSX_TYPE)],
      NORMALIZE_CONSUMPTIONS.DECIMAL_UNRECOVERABLE,
      400,
      "",
    ],
    [
      "another DSO's one row per EAN",
      (): Upload[] => [csv("f.csv", "EAN;Date;kWh", `${EAN};2025-03-01 00:00;1`)],
      NORMALIZE_CONSUMPTIONS.UNKNOWN_FILE_FORMAT,
      400,
      "The format of f.csv is not recognised",
    ],
    [
      "a workbook that is none",
      (): Upload[] => [{ name: "x.xlsx", content: Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), type: XLSX_TYPE }],
      NORMALIZE_CONSUMPTIONS.UNKNOWN_FILE_FORMAT,
      400,
      "The format of x.xlsx is not recognised",
    ],
    [
      "a PDF",
      (): Upload[] => [{ name: "x.pdf", content: Buffer.from("%PDF"), type: "application/pdf" }],
      VALIDATION.ADD_CONSUMPTION_DATA.HAS_MIME_TYPE,
      422,
      "",
    ],
    [
      "a cell, naming its file when there are several",
      (): Upload[] => [resaWorkbook(), csv("toit.csv", "Date;Toit", "2025-03-01 00:00;x", "2025-03-01 00:15;1")],
      NORMALIZE_CONSUMPTIONS.INVALID_NUMBER,
      400,
      "Line 2 (toit.csv), column “Toit”",
    ],
    [
      "a format it does not know, naming its file",
      (): Upload[] => [resaWorkbook(), csv("f.csv", "EAN;Date;kWh", `${EAN};2025-03-01 00:00;1`)],
      NORMALIZE_CONSUMPTIONS.UNKNOWN_FILE_FORMAT,
      400,
      "The format of f.csv is not recognised",
    ],
    [
      "a quarter-hour given twice, naming its file",
      (): Upload[] => [resaWorkbook(), csv("toit.csv", "Date;Toit", "2025-03-01 00:00;1", "2025-03-01 00:00;1")],
      NORMALIZE_CONSUMPTIONS.DUPLICATE_ROW,
      400,
      "Line 3 (toit.csv)",
    ],
    [
      "half-hourly data",
      (): Upload[] => [csv("t.csv", "timestamp;A", "2025-03-01T00:00:00Z;1", "2025-03-01T00:30:00Z;1")],
      NORMALIZE_CONSUMPTIONS.WRONG_STEP,
      400,
      "Minutes found between two rows: 30",
    ],
    [
      "a file with too many missing rows",
      (): Upload[] => [csv("t.csv", "timestamp;A", ...["00:00", "00:15", "00:30", "01:00"].map((time) => `2025-03-01T${time}:00Z;1`))],
      NORMALIZE_CONSUMPTIONS.TOO_MANY_MISSING,
      400,
      "from 2025-03-01 01:45 on. Number missing: 1",
    ],
    [
      "three files of over 50 MB in total",
      (): Upload[] => ["a", "b", "c"].map((name) => ({ name: `${name}.csv`, content: Buffer.alloc(18 * 1024 * 1024, "1"), type: "text/csv" })),
      NORMALIZE_CONSUMPTIONS.FILES_TOO_BIG,
      422,
      "50 MB at most in total",
    ],
    [
      "a file over 50 MB",
      (): Upload[] => [{ name: "big.csv", content: Buffer.alloc(50 * 1024 * 1024 + 1, "1"), type: "text/csv" }],
      NORMALIZE_CONSUMPTIONS.FILES_TOO_BIG,
      422,
      "50 MB at most in total",
    ],
  ])("refuses %s, and writes nothing", async (_label, files, error, status, message) => {
    await expectRefused(files(), error, status, message);
  });

  it("never says that something was imported, in any language", async () => {
    const nothingImported = /import|geïmporteerd/i;
    for (const locale of ["en", "fr", "nl"]) {
      for (const files of [[csv("t.csv", "Date;A", "2025-03-01 00:00;x")], [csv("f.csv", "EAN;kWh", "1;1")], [resaWorkbook(Number(EAN))]]) {
        const response = await normalise(files, { locale });
        expect(response.status).toBe(400);
        expect(response.body.data).not.toMatch(nothingImported);
      }
    }
  });

  it("refuses files sent under another field", async () => {
    const response = await normalise([resaWorkbook()], { field: "file" });
    await expectWithLog(response, () => {
      expect(response.status).toBe(400);
      expect(response.body.error_code).toBe(NORMALIZE_CONSUMPTIONS.FILE_COUNT.errorCode);
    });
  });

  it("answers in the user's language", async () => {
    const response = await normalise([], { locale: "fr" });
    expect(response.body.data).toBe("Envoyez entre un et trois fichiers de consommation");
  });

  it("is closed to a member", async () => {
    const response = await normalise([resaWorkbook()], { orgs: ORGS_MEMBER });
    expect(response.status).toBe(403);
  });
});
