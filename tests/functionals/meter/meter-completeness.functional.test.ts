import { describe, expect, it } from "@jest/globals";
import request from "supertest";
import { useFunctionalTestDb } from "../../utils/test.functional.wrapper.js";
import { ORGS_GESTIONNAIRE } from "../../utils/shared.consts.js";
import { addDaysISO, appTodayISO } from "../../../src/shared/utils/date.utils.js";
import { meterIncompleteSql } from "../../../src/shared/meter/completeness.js";
import { AUTH_COMMUNITY_1 } from "./meter.const.js";

/**
 * `meterMissingFields` (TypeScript, behind every `missing_fields`) and `meterIncompleteSql` (SQL,
 * behind the dashboard's `meters.incomplete` and `GET /meters?incomplete=`) are the same rule written
 * twice. This pins that they agree, meter by meter, on a real database: if they drifted, the tile
 * would count meters its list does not show, or a meter would be tagged incomplete with no banner.
 */

async function query<T>(sql: string, parameters: unknown[] = []): Promise<T[]> {
  const { AppDataSource } = await import("../../../src/shared/database/database.connector.js");
  return AppDataSource.manager.query(sql, parameters) as Promise<T[]>;
}

async function get(path: string): Promise<request.Response> {
  const appModule = await import("../../../src/app.js");
  return request(appModule.default)
    .get(path)
    .set("x-user-id", "auth0|gestionnaire")
    .set("x-community-id", AUTH_COMMUNITY_1)
    .set("x-user-orgs", ORGS_GESTIONNAIRE);
}

const inDays = (days: number): string => addDaysISO(appTodayISO(), days);

interface Case {
  ean: string;
  /** What the meter lacks, as `missing_fields` names it. */
  missing: string[];
}

/** Inserts a meter of community 1 and its records. `address` is an address id or null. */
async function meter(
  ean: string,
  own: { meter_number: string | null; address: number | null },
  records: { start: string; end?: string; grd: string | null; member: number | null; injection?: number; chain?: number; capacity?: number }[],
): Promise<void> {
  await query(
    `INSERT INTO meter (ean, meter_number, id_address, tarif_group, phases_number, reading_frequency, id_community)
     VALUES ($1, $2, $3, 1, NULL, 1, 1)`,
    [ean, own.meter_number, own.address],
  );
  for (const r of records) {
    await query(
      `INSERT INTO meter_data (ean, status, rate, client_type, start_date, end_date, id_community, id_member, grd,
                               injection_status, production_chain, total_generating_capacity)
       VALUES ($1, 1, 1, 1, $2, $3, 1, $4, $5, $6, $7, $8)`,
      [ean, r.start, r.end ?? null, r.member, r.grd, r.injection ?? null, r.chain ?? null, r.capacity ?? null],
    );
  }
}

async function arrange(): Promise<Case[]> {
  // Seeded meters: no operator anywhere. Give each a state.
  await query("UPDATE meter_data SET grd = 'ores'");
  await query("UPDATE meter_data SET grd = NULL WHERE ean = '541448200000000001'");
  await query("UPDATE meter SET meter_number = E' \\t' WHERE ean = '541448200000000002'");
  await query("UPDATE meter_data SET grd = E'\\t' WHERE ean = '541448200000000003'");
  await query("UPDATE meter_data SET production_chain = NULL WHERE ean = '541448200000000004'");
  const [{ id: blankStreet }] = await query<{ id: number }>(
    "INSERT INTO address (street, number, postcode, city) VALUES ('  ', '3', '1000', 'Bruxelles') RETURNING id",
  );

  const past = "2024-01-01";
  await meter("541448000000000101", { meter_number: "A", address: null }, [{ start: past, grd: "ores", member: 1 }]);
  await meter("541448000000000102", { meter_number: "B", address: blankStreet }, [{ start: past, grd: "ores", member: 1 }]);
  await meter("541448000000000103", { meter_number: "C", address: 1 }, [{ start: past, grd: "ores", member: null }]);
  await meter("541448000000000104", { meter_number: "D", address: 1 }, [
    { start: past, grd: "ores", member: 1, chain: 1, injection: 1, capacity: 0 },
  ]);
  // A power of 0 and nothing else: the consumer the old forms saved with a 0.
  await meter("541448000000000105", { meter_number: "E", address: 1 }, [{ start: past, grd: "ores", member: 1, capacity: 0 }]);
  // Not started yet: judged on its first record.
  await meter("541448000000000106", { meter_number: "F", address: 1 }, [{ start: inDays(10), grd: null, member: 1 }]);
  await meter("541448000000000107", { meter_number: "G", address: 1 }, [{ start: inDays(10), grd: "ores", member: 1 }]);
  // Every record ended: only its own fields are judged.
  await meter("541448000000000108", { meter_number: "H", address: 1 }, [{ start: past, end: inDays(-1), grd: null, member: null }]);
  // Complete today; a change to come lacks its operator: it counts, since the filings of the
  // operation it enters will read that record (and a completion fills it too).
  await meter("541448000000000109", { meter_number: "I", address: 1 }, [
    { start: past, end: inDays(4), grd: "ores", member: 1 },
    { start: inDays(5), grd: null, member: 1 },
  ]);
  // Its last day is today: still in force.
  await meter("541448000000000110", { meter_number: "J", address: 1 }, [
    { start: past, end: appTodayISO(), grd: null, member: 1 },
    { start: inDays(1), grd: "ores", member: 1 },
  ]);

  return [
    { ean: "123456789012345678", missing: [] },
    { ean: "987654321098765432", missing: [] },
    { ean: "541448200000000001", missing: ["grd"] },
    { ean: "541448200000000002", missing: ["meter_number"] },
    { ean: "541448200000000003", missing: ["grd"] },
    { ean: "541448200000000004", missing: ["production_chain"] },
    { ean: "541448000000000101", missing: ["address"] },
    { ean: "541448000000000102", missing: ["address"] },
    { ean: "541448000000000103", missing: ["holder"] },
    { ean: "541448000000000104", missing: ["total_generating_capacity"] },
    { ean: "541448000000000105", missing: [] },
    { ean: "541448000000000106", missing: ["grd"] },
    { ean: "541448000000000107", missing: [] },
    { ean: "541448000000000108", missing: [] },
    { ean: "541448000000000109", missing: ["grd"] },
    { ean: "541448000000000110", missing: ["grd"] },
  ];
}

describe("(Functional) Meter completeness: the TypeScript rule and its SQL twin agree", () => {
  useFunctionalTestDb();

  it("names, on each meter's detail, what the SQL predicate counts", async () => {
    const cases = await arrange();
    const sql = await query<{ ean: string; incomplete: boolean }>(
      `SELECT mt.ean, ${meterIncompleteSql("mt", "$1")} AS incomplete FROM meter mt WHERE mt.id_community = 1`,
      [appTodayISO()],
    );
    const bySql = new Map(sql.map((row) => [row.ean, row.incomplete]));

    for (const { ean, missing } of cases) {
      const response = await get(`/meters/${ean}`);
      expect({ ean, status: response.status }).toEqual({ ean, status: 200 });
      const missing_fields = response.body.data.missing_fields as string[];
      expect({ ean, missing_fields }).toEqual({ ean, missing_fields: missing });
      expect({ ean, sql: bySql.get(ean) }).toEqual({ ean, sql: missing.length > 0 });
    }
  });

  it("lists with ?incomplete=true exactly what the dashboard counts, and the rest with false", async () => {
    const cases = await arrange();
    const expected = cases.filter((c) => c.missing.length > 0).map((c) => c.ean);

    const incomplete = await get("/meters/?page=1&limit=100&incomplete=true");
    const complete = await get("/meters/?page=1&limit=100&incomplete=false");
    const dashboard = await get("/communities/dashboard");

    const eans = (response: request.Response): string[] => (response.body.data as { EAN: string }[]).map((m) => m.EAN).sort();
    expect(eans(incomplete)).toEqual([...expected].sort());
    expect(eans(complete)).toEqual(
      cases
        .filter((c) => c.missing.length === 0)
        .map((c) => c.ean)
        .sort(),
    );
    expect(dashboard.body.data.meters.incomplete).toBe(expected.length);
    // The list's rows carry the same verdict as the details.
    for (const row of incomplete.body.data as { EAN: string; missing_fields: string[] }[]) {
      expect({ ean: row.EAN, missing_fields: row.missing_fields }).toEqual({
        ean: row.EAN,
        missing_fields: cases.find((c) => c.ean === row.EAN)?.missing,
      });
    }
  });
});
