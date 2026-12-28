import { describe, expect, it } from "@jest/globals";
import request from "supertest";
import { useFunctionalTestDb } from "../../utils/test.functional.wrapper.js";
import { expectWithLog } from "../../utils/helper.js";
import { AUTH_COMMUNITY_1, ORGS_ADMIN } from "../../utils/shared.consts.js";
import { SHARING_OPERATION_ERRORS } from "../../../src/modules/sharing_operations/shared/sharing_operation.errors.js";
import { ProximityBasis, SharingOperationType } from "../../../src/modules/sharing_operations/shared/sharing_operation.types.js";

// Seed (tests/sql/init.sql): community 1 owns operation 1 (a public building in Anderlecht, 21001)
// and operation 2 (a public CER in Ixelles, 21009). 25119 is Lasne.
const ANDERLECHT = 21001;
const IXELLES = 21009;
const LASNE = 25119;
const BUILDING_OPERATION = 1;

type Method = "get" | "put" | "patch" | "post";

async function send(method: Method, url: string, body?: Record<string, unknown>): Promise<request.Response> {
  const appModule = await import("../../../src/app.js");
  const agent = request(appModule.default);
  const req = agent[method](url).set("x-user-id", "auth0|admin").set("x-community-id", AUTH_COMMUNITY_1).set("x-user-orgs", ORGS_ADMIN);
  return body ? req.send(body) : req;
}

async function query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const { AppDataSource } = await import("../../../src/shared/database/database.connector.js");
  return AppDataSource.manager.query(sql, params);
}

async function idByName(name: string): Promise<number> {
  const [row] = await query<{ id: number }>(`SELECT id FROM sharing_operation WHERE name = $1`, [name]);
  return row.id;
}

async function links(id: number): Promise<{ nis_code: number; districts: string[] }[]> {
  return query(`SELECT nis_code, districts FROM sharing_operation_municipality WHERE id_sharing_operation = $1 ORDER BY nis_code`, [id]);
}

describe("(Functional) Sharing operation territory", () => {
  useFunctionalTestDb();

  it("creates a CEC over several communes with neighbourhoods, and reads them back", async () => {
    const created = await send("post", "/sharing_operations/", {
      name: "Territory CEC",
      type: SharingOperationType.CEC,
      municipality_nis_codes: [ANDERLECHT, IXELLES, LASNE],
      municipality_districts: [
        { nis_code: ANDERLECHT, districts: ["Cureghem", " cureghem ", "Scheut"] },
        { nis_code: LASNE, districts: ["Ohain"] },
      ],
    });
    await expectWithLog(created, () => expect(created.status).toBe(200));

    const id = await idByName("Territory CEC");
    expect(await links(id)).toEqual([
      { nis_code: ANDERLECHT, districts: ["Cureghem", "Scheut"] },
      { nis_code: IXELLES, districts: [] },
      { nis_code: LASNE, districts: ["Ohain"] },
    ]);

    const detail = await send("get", `/sharing_operations/${id}`);
    await expectWithLog(detail, () => {
      expect(detail.status).toBe(200);
      expect(detail.body.data.proximity_basis).toBeNull();
      expect(detail.body.data.building_address).toBeNull();
      const byCode = Object.fromEntries(
        (detail.body.data.municipalities as { nis_code: number; districts: string[] }[]).map((m) => [m.nis_code, m.districts]),
      );
      expect(byCode).toEqual({ [ANDERLECHT]: ["Cureghem", "Scheut"], [IXELLES]: [], [LASNE]: ["Ohain"] });
    });
  });

  it("refuses a CER over two communes without a basis, and writes nothing", async () => {
    const response = await send("post", "/sharing_operations/", {
      name: "Territory CER",
      type: SharingOperationType.CER,
      municipality_nis_codes: [ANDERLECHT, IXELLES],
    });
    await expectWithLog(response, () => {
      expect(response.status).toBe(400);
      expect(response.body.error_code).toBe(SHARING_OPERATION_ERRORS.TERRITORY.PROXIMITY_BASIS_REQUIRED.errorCode);
    });
    expect(await query(`SELECT id FROM sharing_operation WHERE name = 'Territory CER'`)).toEqual([]);
  });

  it("stores a CER's basis, and clears it when the CER becomes a CEC", async () => {
    const created = await send("post", "/sharing_operations/", {
      name: "Territory CER",
      type: SharingOperationType.CER,
      municipality_nis_codes: [ANDERLECHT, IXELLES],
      proximity_basis: ProximityBasis.HV_SUBSTATION,
    });
    await expectWithLog(created, () => expect(created.status).toBe(200));
    const id = await idByName("Territory CER");
    expect(await query(`SELECT proximity_basis FROM sharing_operation WHERE id = $1`, [id])).toEqual([{ proximity_basis: 1 }]);

    const updated = await send("put", `/sharing_operations/${id}`, { type: SharingOperationType.CEC });
    await expectWithLog(updated, () => expect(updated.status).toBe(200));
    expect(await query(`SELECT type, proximity_basis FROM sharing_operation WHERE id = $1`, [id])).toEqual([{ type: 3, proximity_basis: null }]);
  });

  it("records a building's address, shows it to managers, never in the public list", async () => {
    const address = { street: "Rue Wayez", number: "12A", postcode: "1070", city: "Anderlecht" };
    const updated = await send("put", `/sharing_operations/${BUILDING_OPERATION}`, { building_address: address });
    await expectWithLog(updated, () => expect(updated.status).toBe(200));

    const detail = await send("get", `/sharing_operations/${BUILDING_OPERATION}`);
    await expectWithLog(detail, () => {
      expect(detail.status).toBe(200);
      expect(detail.body.data.building_address).toEqual(expect.objectContaining(address));
    });

    const [{ id_community }] = await query<{ id_community: number }>(`SELECT id_community FROM sharing_operation WHERE id = $1`, [
      BUILDING_OPERATION,
    ]);
    const publicList = await send("get", `/communities/${id_community}/sharing_operations/public?page=1&limit=10`);
    await expectWithLog(publicList, () => {
      expect(publicList.status).toBe(200);
      const operation = (publicList.body.data as Record<string, unknown>[]).find((op) => op.id === BUILDING_OPERATION);
      expect(operation).toBeDefined();
      expect(operation).not.toHaveProperty("building_address");
    });

    // Switching the type drops the address: a CEC has no building.
    const switched = await send("put", `/sharing_operations/${BUILDING_OPERATION}`, { type: SharingOperationType.CEC });
    await expectWithLog(switched, () => expect(switched.status).toBe(200));
    expect(await query(`SELECT id_building_address FROM sharing_operation WHERE id = $1`, [BUILDING_OPERATION])).toEqual([
      { id_building_address: null },
    ]);
  });

  it("refuses a second commune on a building", async () => {
    const response = await send("put", `/sharing_operations/${BUILDING_OPERATION}/municipalities`, {
      municipality_nis_codes: [ANDERLECHT, IXELLES],
    });
    await expectWithLog(response, () => {
      expect(response.status).toBe(400);
      expect(response.body.error_code).toBe(SHARING_OPERATION_ERRORS.TERRITORY.BUILDING_SINGLE_MUNICIPALITY.errorCode);
    });
    expect(await links(BUILDING_OPERATION)).toEqual([{ nis_code: ANDERLECHT, districts: [] }]);
  });

  it("keeps the neighbourhoods of the communes the municipalities editor keeps", async () => {
    const toCec = await send("put", `/sharing_operations/${BUILDING_OPERATION}`, {
      type: SharingOperationType.CEC,
      municipality_nis_codes: [ANDERLECHT, IXELLES],
      municipality_districts: [{ nis_code: ANDERLECHT, districts: ["Cureghem"] }],
    });
    await expectWithLog(toCec, () => expect(toCec.status).toBe(200));

    // An older client: communes only, no neighbourhoods in the request.
    const replaced = await send("put", `/sharing_operations/${BUILDING_OPERATION}/municipalities`, {
      municipality_nis_codes: [ANDERLECHT, LASNE],
    });
    await expectWithLog(replaced, () => expect(replaced.status).toBe(200));
    expect(await links(BUILDING_OPERATION)).toEqual([
      { nis_code: ANDERLECHT, districts: ["Cureghem"] },
      { nis_code: LASNE, districts: [] },
    ]);
  });

  it("still renames a building created over two communes before the rule existed", async () => {
    await query(`INSERT INTO sharing_operation_municipality (id_sharing_operation, nis_code) VALUES ($1, $2)`, [BUILDING_OPERATION, IXELLES]);

    const renamed = await send("put", `/sharing_operations/${BUILDING_OPERATION}`, { name: "Renamed legacy building" });
    await expectWithLog(renamed, () => expect(renamed.status).toBe(200));
    expect(await query(`SELECT name FROM sharing_operation WHERE id = $1`, [BUILDING_OPERATION])).toEqual([{ name: "Renamed legacy building" }]);

    const retyped = await send("put", `/sharing_operations/${BUILDING_OPERATION}`, { type: SharingOperationType.LOCAL });
    await expectWithLog(retyped, () => {
      expect(retyped.status).toBe(400);
      expect(retyped.body.error_code).toBe(SHARING_OPERATION_ERRORS.TERRITORY.BUILDING_SINGLE_MUNICIPALITY.errorCode);
    });
  });
});
