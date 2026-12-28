import { describe, expect, it } from "@jest/globals";
import request from "supertest";
import { useFunctionalTestDb } from "../../utils/test.functional.wrapper.js";
import { AUTH_COMMUNITY_1, ORGS_GESTIONNAIRE } from "../../utils/shared.consts.js";

/**
 * `?located=` must stay inside the caller's community. Its "not located" condition is an OR, and
 * TypeORM pastes an andWhere string as it is: without its own parentheses it escaped the community
 * scope (`scope AND lat IS NULL OR precision IS NULL OR …`) and listed the meters of every
 * community, their holder and address included.
 */

const AUTH_COMMUNITY_2 = "2";
const ORGS_GESTIONNAIRE_C2 = `[orgId:${AUTH_COMMUNITY_2} orgPath:/org2 roles:[MANAGER]]`;
/** A meter of community 2: one at a commune centroid (on the map, not located), one never geocoded. */
const FOREIGN_CENTROID = "541448900000000001";
const FOREIGN_UNGEOCODED = "541448900000000002";

async function sql<T>(query: string, params: unknown[] = []): Promise<T[]> {
  const { AppDataSource } = await import("../../../src/shared/database/database.connector.js");
  return AppDataSource.manager.query(query, params) as Promise<T[]>;
}

async function get(path: string, orgs = ORGS_GESTIONNAIRE, community = AUTH_COMMUNITY_1): Promise<request.Response> {
  const appModule = await import("../../../src/app.js");
  return request(appModule.default).get(path).set("x-user-id", "auth0|gestionnaire").set("x-community-id", community).set("x-user-orgs", orgs);
}

async function arrange(): Promise<void> {
  const [{ id: centroid }] = await sql<{ id: number }>(
    `INSERT INTO address (street, number, postcode, city, latitude, longitude, geo_precision, geo_source, geocoded_at, geocode_status)
     VALUES ('Rue du Centre', '1', '5000', 'Namur', 50.4669, 4.8675, 4, 'test_fixture', current_timestamp, 1) RETURNING id`,
  );
  const [{ id: ungeocoded }] = await sql<{ id: number }>(
    "INSERT INTO address (street, number, postcode, city) VALUES ('Rue Perdue', '2', '5000', 'Namur') RETURNING id",
  );
  for (const [ean, address] of [
    [FOREIGN_CENTROID, centroid],
    [FOREIGN_UNGEOCODED, ungeocoded],
  ] as const) {
    await sql(
      `INSERT INTO meter (ean, meter_number, id_address, tarif_group, phases_number, reading_frequency, id_community)
       VALUES ($1, 'F', $2, 1, 1, 1, 2)`,
      [ean, address],
    );
    await sql(`INSERT INTO meter_data (ean, status, rate, client_type, start_date, id_community) VALUES ($1, 1, 1, 1, '2024-01-01', 2)`, [ean]);
  }
}

const eans = (response: request.Response): string[] => (response.body.data as { EAN: string }[]).map((meter) => meter.EAN);

describe("(Functional) GET /meters?located= stays in the caller's community", () => {
  useFunctionalTestDb();

  it("lists only the caller's meters that are not located", async () => {
    await arrange();

    const response = await get("/meters/?page=1&limit=100&located=false");

    expect(response.status).toBe(200);
    expect(eans(response)).not.toContain(FOREIGN_CENTROID);
    expect(eans(response)).not.toContain(FOREIGN_UNGEOCODED);
    // The seeded meters of community 1 without a coordinate are there.
    expect(eans(response)).toContain("987654321098765432");
    expect(response.body.pagination.total).toBe(eans(response).length);
  });

  it("lists the other community's unlocated meters to that community", async () => {
    await arrange();

    const response = await get("/meters/?page=1&limit=100&located=false", ORGS_GESTIONNAIRE_C2, AUTH_COMMUNITY_2);

    expect(response.status).toBe(200);
    expect(eans(response).sort()).toEqual([FOREIGN_CENTROID, FOREIGN_UNGEOCODED]);
  });

  it("keeps the other filters bound to the community too", async () => {
    await arrange();

    const response = await get("/meters/?page=1&limit=100&located=false&status=1");

    expect(eans(response)).not.toContain(FOREIGN_CENTROID);
    expect(eans(response)).not.toContain(FOREIGN_UNGEOCODED);
  });

  it("draws none of the other community's pins on the map", async () => {
    await arrange();

    const response = await get("/meters/map?located=false");

    expect(response.status).toBe(200);
    const points = (response.body.data.points as { EAN: string }[]).map((point) => point.EAN);
    expect(points).not.toContain(FOREIGN_CENTROID);
    expect(response.body.data.total_matching).toBe(eans(await get("/meters/?page=1&limit=100&located=false")).length);
  });
});
