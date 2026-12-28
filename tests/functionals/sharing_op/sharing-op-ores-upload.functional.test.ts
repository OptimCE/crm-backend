import { describe, expect, it } from "@jest/globals";
import request from "supertest";
import xlsx from "xlsx";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { useFunctionalTestDb } from "../../utils/test.functional.wrapper.js";
import { expectWithLog } from "../../utils/helper.js";
import { AUTH_COMMUNITY_1, existingEAN, existingSharingOpId1, existingSharingOpId2 } from "./sharing_op.const.js";
import { ORGS_ADMIN } from "../../utils/shared.consts.js";
import { SHARING_OPERATION_ERRORS } from "../../../src/modules/sharing_operations/shared/sharing_operation.errors.js";

/**
 * ORES's two monthly files through the upload endpoint: the consumption file
 * fills gross / shared / net, the production file inj_gross / inj_shared /
 * inj_net, each leaving the other side of the same rows alone.
 */

const CONSUMPTION_HEADER = [
  "Timestamp",
  "EAN",
  "Itération",
  "Coefficient",
  "Prélèvement brut",
  "Production mise à disposition par le partage",
  "Prélèvement couvert par le partage",
  "Surplus de production",
  "Allo Consommation",
];
const PRODUCTION_HEADER =
  "Timestamp;EAN;Production brute;Coefficient;Production allouée au partage;Production allouée autoconsommée par le partage;Production non allouée au partage;Allo Production";

/** ORES stamps the END of a quarter-hour; the CRM stores its START. */
const END_1 = "2025-03-01 00:15:00Z";
const END_2 = "2025-03-01 00:30:00Z";
const START_1 = "2025-03-01T00:00:00.000Z";
const START_2 = "2025-03-01T00:15:00.000Z";

/**
 * Two quarter-hours, two iterations each. In the second one a Belgian Excel took
 * the decimal point of « Production mise à disposition » (1.200 → 1200) and
 * « Surplus » (1.000 → 1000) for a thousands separator; the covered share settles both.
 */
function consumptionWorkbook(ean: string): Buffer {
  const rows = [
    CONSUMPTION_HEADER,
    [END_1, ean, 1, "50", "0.5", "0.25", 0.25, "0", "0.25"],
    [END_1, ean, 2, "100", "0.25", "0.125", 0.125, "0", "0.125"],
    [END_2, ean, 1, "50", "0.75", 1200, 0.2, 1000, "0.55"],
    [END_2, ean, 2, "0", "0.55", 0, 0, 0, "0.55"],
  ];
  const workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook, xlsx.utils.aoa_to_sheet(rows), "Consommation");
  return Buffer.from(xlsx.write(workbook, { type: "buffer", bookType: "xlsx" }));
}

function productionCsv(ean: string): Buffer {
  return Buffer.from([PRODUCTION_HEADER, `${END_1};${ean};1,5;100;1,5;0,375;0;1,125`, `${END_2};${ean};2;100;2;0,2;0;1,8`, ""].join("\r\n"), "utf8");
}

async function upload(file: Buffer, filename: string, contentType: string, operation = existingSharingOpId1): Promise<request.Response> {
  const appModule = await import("../../../src/app.js");
  return request(appModule.default)
    .post("/sharing_operations/consumptions")
    .field("id_sharing_operation", String(operation))
    .attach("file", file, { filename, contentType })
    .set("x-user-id", "auth0|admin")
    .set("x-community-id", AUTH_COMMUNITY_1)
    .set("x-user-orgs", ORGS_ADMIN);
}

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const uploadConsumption = (): Promise<request.Response> => upload(consumptionWorkbook(existingEAN), "consommation.xlsx", XLSX_TYPE);
const uploadProduction = (): Promise<request.Response> => upload(productionCsv(existingEAN), "production.csv", "text/csv");

interface StoredRow {
  id: number;
  timestamp: string;
  gross: number | null;
  net: number | null;
  shared: number | null;
  inj_gross: number | null;
  inj_net: number | null;
  inj_shared: number | null;
}

async function stored(table: "meter_consumption" | "sharing_op_consumption"): Promise<StoredRow[]> {
  const { AppDataSource } = await import("../../../src/shared/database/database.connector.js");
  const [where, value] = table === "meter_consumption" ? ["ean", existingEAN] : ["id_sharing_operation", existingSharingOpId1];
  const rows: (Omit<StoredRow, "timestamp"> & { timestamp: Date })[] = await AppDataSource.query(
    `SELECT id, "timestamp", gross, net, shared, inj_gross, inj_net, inj_shared
     FROM ${table} WHERE ${where} = $1 AND "timestamp" >= '2025-03-01T00:00:00Z' ORDER BY "timestamp", id`,
    [value],
  );
  return rows.map((row) => ({ ...row, timestamp: row.timestamp.toISOString() }));
}

const round = (value: number | null): number | null => (value === null ? null : Math.round(value * 1e9) / 1e9);
const readings = (rows: StoredRow[]): Record<string, unknown>[] =>
  rows.map(({ timestamp, gross, net, shared, inj_gross, inj_net, inj_shared }) => ({
    timestamp,
    gross: round(gross),
    net: round(net),
    shared: round(shared),
    inj_gross: round(inj_gross),
    inj_net: round(inj_net),
    inj_shared: round(inj_shared),
  }));

const CONSUMPTION_ONLY = [
  { timestamp: START_1, gross: 0.5, shared: 0.375, net: 0.125, inj_gross: 0, inj_shared: 0, inj_net: 0 },
  { timestamp: START_2, gross: 0.75, shared: 0.2, net: 0.55, inj_gross: 0, inj_shared: 0, inj_net: 0 },
];
const PRODUCTION_ONLY = [
  { timestamp: START_1, gross: 0, shared: 0, net: 0, inj_gross: 1.5, inj_shared: 0.375, inj_net: 1.125 },
  { timestamp: START_2, gross: 0, shared: 0, net: 0, inj_gross: 2, inj_shared: 0.2, inj_net: 1.8 },
];
const BOTH = [
  { timestamp: START_1, gross: 0.5, shared: 0.375, net: 0.125, inj_gross: 1.5, inj_shared: 0.375, inj_net: 1.125 },
  { timestamp: START_2, gross: 0.75, shared: 0.2, net: 0.55, inj_gross: 2, inj_shared: 0.2, inj_net: 1.8 },
];

describe("(Functional) Sharing operation ORES upload", () => {
  useFunctionalTestDb();

  it("imports the consumption file: iterations summed, decimal point restored, injection left untouched", async () => {
    const response = await uploadConsumption();
    await expectWithLog(response, () => expect(response.status).toBe(200));

    // One meter in the file, so the operation-wide totals are its readings.
    expect(readings(await stored("meter_consumption"))).toEqual(CONSUMPTION_ONLY.map((row) => expect.objectContaining(row)));
    expect(readings(await stored("sharing_op_consumption"))).toEqual(CONSUMPTION_ONLY.map((row) => expect.objectContaining(row)));
  });

  it("then the production file fills the injection side of the same rows and keeps the consumption", async () => {
    await uploadConsumption();
    const meterBefore = await stored("meter_consumption");
    const operationBefore = await stored("sharing_op_consumption");

    const response = await uploadProduction();
    await expectWithLog(response, () => expect(response.status).toBe(200));

    const meterRows = await stored("meter_consumption");
    const operationRows = await stored("sharing_op_consumption");
    expect(readings(meterRows)).toEqual(BOTH.map((row) => expect.objectContaining(row)));
    expect(readings(operationRows)).toEqual(BOTH.map((row) => expect.objectContaining(row)));
    // Updated in place.
    expect(meterRows.map((row) => row.id)).toEqual(meterBefore.map((row) => row.id));
    expect(operationRows.map((row) => row.id)).toEqual(operationBefore.map((row) => row.id));
  });

  it("accepts the two files in either order", async () => {
    const first = await uploadProduction();
    await expectWithLog(first, () => expect(first.status).toBe(200));
    expect(readings(await stored("meter_consumption"))).toEqual(PRODUCTION_ONLY.map((row) => expect.objectContaining(row)));

    const second = await uploadConsumption();
    await expectWithLog(second, () => expect(second.status).toBe(200));
    expect(readings(await stored("meter_consumption"))).toEqual(BOTH.map((row) => expect.objectContaining(row)));
  });

  it("re-uploading the consumption file is idempotent", async () => {
    await uploadConsumption();
    await uploadProduction();
    const response = await uploadConsumption();
    await expectWithLog(response, () => expect(response.status).toBe(200));
    expect(readings(await stored("meter_consumption"))).toEqual(BOTH.map((row) => expect.objectContaining(row)));
    expect(await stored("meter_consumption")).toHaveLength(2);
  });

  it("stores a realistic day, the same whether the consumption comes from ORES's CSV or through Excel", async () => {
    const fixture = (name: string): Buffer => readFileSync(resolve(process.cwd(), "tests", "fixtures", "ores", name));
    const expected = JSON.parse(fixture("ores-20250330.expected.json").toString("utf8")) as {
      quarter_hours: number;
      meters: Record<string, Record<string, string>>;
    };
    const totals = async (): Promise<Record<string, unknown>[]> => {
      const { AppDataSource } = await import("../../../src/shared/database/database.connector.js");
      return AppDataSource.query(
        `SELECT ean, count(*)::int AS rows, sum(gross) AS gross, sum(net) AS net, sum(shared) AS shared,
                sum(inj_gross) AS inj_gross, sum(inj_net) AS inj_net, sum(inj_shared) AS inj_shared
         FROM meter_consumption WHERE id_sharing_operation = $1 AND "timestamp" >= '2025-03-01T00:00:00Z' GROUP BY ean`,
        [existingSharingOpId2],
      );
    };
    const expectStored = async (): Promise<void> => {
      const rows = await totals();
      expect(rows).toHaveLength(Object.keys(expected.meters).length);
      for (const { ean, rows: count, ...sums } of rows) {
        expect(count).toBe(expected.quarter_hours);
        for (const [column, value] of Object.entries(sums)) expect(value).toBeCloseTo(Number(expected.meters[ean as string][column]), 9);
      }
    };

    for (const [name, type] of [
      ["ores-consommation-20250330-excel.xlsx", XLSX_TYPE],
      ["ores-production-20250330.csv", "text/csv"],
    ]) {
      const response = await upload(fixture(name), name, type, existingSharingOpId2);
      await expectWithLog(response, () => expect(response.status).toBe(200));
    }
    await expectStored();

    // The untouched original over the repaired one: nothing moves.
    const original = await upload(fixture("ores-consommation-20250330.csv"), "consommation.csv", "text/csv", existingSharingOpId2);
    await expectWithLog(original, () => expect(original.status).toBe(200));
    await expectStored();
  });

  it("refuses a file whose stripped decimal point cannot be restored, and writes nothing", async () => {
    const workbook = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(
      workbook,
      // Nothing covered and a single iteration: gross = remaining for every position of the point.
      xlsx.utils.aoa_to_sheet([CONSUMPTION_HEADER, [END_1, existingEAN, 1, "0", 1234, "0", 0, "0", 1234]]),
      "Consommation",
    );
    const response = await upload(Buffer.from(xlsx.write(workbook, { type: "buffer", bookType: "xlsx" })), "consommation.xlsx", XLSX_TYPE);

    await expectWithLog(response, () => {
      expect(response.status).toBe(400);
      expect(response.body.error_code).toBe(SHARING_OPERATION_ERRORS.ADD_CONSUMPTION_DATA.DECIMAL_UNRECOVERABLE.errorCode);
      // The line and the column, so the user can find the cell.
      expect(response.body.data).toContain("2");
      expect(response.body.data).toContain("Prélèvement brut");
    });
    expect(await stored("meter_consumption")).toHaveLength(0);
    expect(await stored("sharing_op_consumption")).toHaveLength(0);
  });

  it("names the columns an ORES file misses", async () => {
    const csv = Buffer.from(
      `Timestamp;EAN;Itération;Prélèvement brut;Prélèvement couvert par le partage\n${END_1};${existingEAN};1;0,5;0,1\n`,
      "utf8",
    );
    const response = await upload(csv, "consommation.csv", "text/csv");
    await expectWithLog(response, () => {
      expect(response.status).toBe(400);
      expect(response.body.error_code).toBe(SHARING_OPERATION_ERRORS.ADD_CONSUMPTION_DATA.MISSING_COLUMNS.errorCode);
      expect(response.body.data).toContain("Allo Consommation");
    });
  });

  it("refuses a file that is neither RESA's nor ORES's", async () => {
    const response = await upload(Buffer.from("date;kWh\n2025-03-01;1,5\n", "utf8"), "export.csv", "text/csv");
    await expectWithLog(response, () => {
      expect(response.status).toBe(400);
      expect(response.body.error_code).toBe(SHARING_OPERATION_ERRORS.ADD_CONSUMPTION_DATA.UNKNOWN_FILE_FORMAT.errorCode);
    });
  });

  it("refuses an ORES file none of whose EANs belong to the operation", async () => {
    const response = await upload(productionCsv("541448200000000099"), "production.csv", "text/csv");
    await expectWithLog(response, () => {
      expect(response.status).toBe(400);
      expect(response.body.error_code).toBe(SHARING_OPERATION_ERRORS.ADD_CONSUMPTION_DATA.NO_METER_AUTHORIZED.errorCode);
    });
    expect(await stored("meter_consumption")).toHaveLength(0);
  });
});
