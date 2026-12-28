import { describe, expect, it } from "@jest/globals";
import request from "supertest";
import { useFunctionalTestDb } from "../../utils/test.functional.wrapper.js";
import { expectWithLog } from "../../utils/helper.js";
import { ORGS_GESTIONNAIRE } from "../../utils/shared.consts.js";
import { addDaysISO, appTodayISO } from "../../../src/shared/utils/date.utils.js";
import { METER_ERRORS } from "../../../src/modules/meters/shared/meter.errors.js";
import { GLOBAL_ERRORS } from "../../../src/shared/errors/errors.js";
import {
  ClientType,
  InjectionStatus,
  MeterDataStatus,
  MeterRate,
  ProductionChain,
  ReadingFrequency,
  TarifGroup,
} from "../../../src/modules/meters/shared/meter.types.js";
import { AUDIT_ACTIONS } from "../../../src/modules/audit_log/domain/audit-log.actions.js";
import { AUTH_COMMUNITY_1, existingEAN } from "./meter.const.js";

const BARE_EAN = "541448000000000777";
const ADDRESS = { street: "Rue Haute", number: "12", postcode: "1000", city: "Bruxelles" };
const COMPLETE = METER_ERRORS.COMPLETE_METER_DATA;

async function query<T>(sql: string, parameters: unknown[] = []): Promise<T[]> {
  const { AppDataSource } = await import("../../../src/shared/database/database.connector.js");
  return AppDataSource.manager.query(sql, parameters) as Promise<T[]>;
}

async function send(method: "get" | "post" | "put" | "patch" | "delete", path: string, body?: object): Promise<request.Response> {
  const appModule = await import("../../../src/app.js");
  const agent = request(appModule.default);
  let call = agent[method](path).set("x-user-id", "auth0|gestionnaire").set("x-community-id", AUTH_COMMUNITY_1).set("x-user-orgs", ORGS_GESTIONNAIRE);
  if (body) call = call.send(body);
  return call;
}

async function succeeds(response: request.Response): Promise<void> {
  await expectWithLog(response, () => expect(response.status).toBe(200));
}
async function isRefused(response: request.Response, error: { errorCode: number }, status = 400): Promise<void> {
  await expectWithLog(response, () => {
    expect(response.status).toBe(status);
    expect(response.body.error_code).toBe(error.errorCode);
  });
}

/** A meter with its core only: no meter number, address, phases, operator nor holder. */
async function createBareMeter(start_date = "2024-06-01", extra: object = {}): Promise<void> {
  await succeeds(
    await send("post", "/meters/", {
      EAN: BARE_EAN,
      tarif_group: TarifGroup.LOW_TENSION,
      reading_frequency: ReadingFrequency.MONTHLY,
      initial_data: { start_date, status: MeterDataStatus.WAITING_GRD, rate: MeterRate.SIMPLE, client_type: ClientType.RESIDENTIAL },
      ...extra,
    }),
  );
}

const detail = async (ean = BARE_EAN): Promise<Record<string, unknown>> => (await send("get", `/meters/${ean}`)).body.data;
const complete = (body: object): Promise<request.Response> => send("patch", "/meters/data/complete", { EAN: BARE_EAN, ...body });

describe("(Functional) A meter recorded with its core only", () => {
  useFunctionalTestDb();

  it("is created without meter number, address nor phases, all stored as NULL", async () => {
    await createBareMeter("2024-06-01", { meter_number: "  ", phases_number: "", address: { street: "", number: "", postcode: "", city: "" } });

    const [row] = await query<{ meter_number: string | null; id_address: number | null; phases_number: number | null; grd: string | null }>(
      `SELECT m.meter_number, m.id_address, m.phases_number, md.grd FROM meter m JOIN meter_data md ON md.ean = m.ean WHERE m.ean = $1`,
      [BARE_EAN],
    );
    expect(row).toEqual({ meter_number: null, id_address: null, phases_number: null, grd: null });
  });

  it("shows on its detail with nulls, never '' or 0, and names what it lacks", async () => {
    await createBareMeter();

    const meter = await detail();
    expect(meter.meter_number).toBeNull();
    expect(meter.address).toBeNull();
    expect(meter.phases_number).toBeNull();
    const record = meter.meter_data as Record<string, unknown>;
    expect(record.grd).toBeNull();
    expect(record.sampling_power).toBeNull();
    expect(record.amperage).toBeNull();
    expect(record.totalGenerating_capacity).toBeNull();
    expect(meter.missing_fields).toEqual(["address", "meter_number", "grd", "holder"]);
  });

  it("stays in the lists and counts, and is listed by ?incomplete=true", async () => {
    await createBareMeter();

    const all = await send("get", "/meters/?page=1&limit=50");
    await succeeds(all);
    const row = (all.body.data as { EAN: string; address: unknown; missing_fields: string[] }[]).find((m) => m.EAN === BARE_EAN);
    expect(row?.address).toBeNull();
    expect(row?.missing_fields).toEqual(["address", "meter_number", "grd", "holder"]);

    const incomplete = await send("get", "/meters/?page=1&limit=50&incomplete=true");
    expect((incomplete.body.data as { EAN: string }[]).map((m) => m.EAN)).toContain(BARE_EAN);
    const completeOnes = await send("get", "/meters/?page=1&limit=50&incomplete=false");
    expect((completeOnes.body.data as { EAN: string }[]).map((m) => m.EAN)).not.toContain(BARE_EAN);

    // Not located, so in the repair queue, and off the map.
    const unlocated = await send("get", "/meters/?page=1&limit=50&located=false");
    expect((unlocated.body.data as { EAN: string }[]).map((m) => m.EAN)).toContain(BARE_EAN);
    const map = await send("get", "/meters/map");
    await succeeds(map);
    expect((map.body.data.points as { EAN: string }[]).map((p) => p.EAN)).not.toContain(BARE_EAN);
  });

  it("refuses an ?incomplete= other than true or false", async () => {
    const response = await send("get", "/meters/?page=1&limit=10&incomplete=1");
    await isRefused(response, GLOBAL_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.BOOLEAN, 422);
  });

  it("refuses an address given in part", async () => {
    const response = await send("post", "/meters/", {
      EAN: BARE_EAN,
      tarif_group: TarifGroup.LOW_TENSION,
      reading_frequency: ReadingFrequency.MONTHLY,
      address: { ...ADDRESS, city: " " },
      initial_data: { start_date: "2024-06-01", status: MeterDataStatus.WAITING_GRD, rate: MeterRate.SIMPLE, client_type: ClientType.RESIDENTIAL },
    });
    await isRefused(response, GLOBAL_ERRORS.GENERIC_VALIDATION.EMPTY, 422);
  });
});

describe("(Functional) A meter without address of another community", () => {
  useFunctionalTestDb();

  const FOREIGN = "541448900000000009";
  const ORGS_C2 = "[orgId:2 orgPath:/org2 roles:[MANAGER]]";

  async function arrangeForeign(): Promise<void> {
    await query(
      `INSERT INTO meter (ean, meter_number, id_address, tarif_group, phases_number, reading_frequency, id_community)
       VALUES ($1, NULL, NULL, 1, NULL, 1, 2)`,
      [FOREIGN],
    );
    await query(`INSERT INTO meter_data (ean, status, rate, client_type, start_date, id_community) VALUES ($1, 1, 1, 1, '2024-01-01', 2)`, [FOREIGN]);
  }
  const eans = (response: request.Response): string[] => (response.body.data as { EAN: string }[]).map((m) => m.EAN);

  it("is not listed as unlocated, nor as incomplete, to another community", async () => {
    await arrangeForeign();

    for (const path of ["/meters/?page=1&limit=100&located=false", "/meters/?page=1&limit=100&located=false&incomplete=true"]) {
      const response = await send("get", path);
      await succeeds(response);
      expect({ path, eans: eans(response) }).toEqual({ path, eans: expect.not.arrayContaining([FOREIGN]) });
    }
  });

  it("is listed to its own community", async () => {
    await arrangeForeign();
    const appModule = await import("../../../src/app.js");

    const response = await request(appModule.default)
      .get("/meters/?page=1&limit=100&located=false&incomplete=true")
      .set("x-user-id", "auth0|gestionnaire")
      .set("x-community-id", "2")
      .set("x-user-orgs", ORGS_C2);

    await succeeds(response);
    expect(eans(response)).toEqual([FOREIGN]);
  });

  it("never reaches the map, which answers without error", async () => {
    await arrangeForeign();

    const response = await send("get", "/meters/map?located=false");

    await succeeds(response);
    expect((response.body.data.points as { EAN: string }[]).map((p) => p.EAN)).not.toContain(FOREIGN);
  });
});

describe("(Functional) PUT /meters/ on optional fields", () => {
  useFunctionalTestDb();

  it("leaves an absent field alone and clears one sent as null", async () => {
    await succeeds(await send("put", "/meters/", { EAN: existingEAN, meter_number: null, phases_number: null }));

    const [row] = await query<{ meter_number: string | null; phases_number: number | null; id_address: number | null; tarif_group: number }>(
      "SELECT meter_number, phases_number, id_address, tarif_group FROM meter WHERE ean = $1",
      [existingEAN],
    );
    expect(row.meter_number).toBeNull();
    expect(row.phases_number).toBeNull();
    expect(row.id_address).toBe(1);
    expect(row.tarif_group).toBe(TarifGroup.LOW_TENSION);

    await succeeds(await send("put", "/meters/", { EAN: existingEAN, address: null }));
    const [cleared] = await query<{ id_address: number | null }>("SELECT id_address FROM meter WHERE ean = $1", [existingEAN]);
    expect(cleared.id_address).toBeNull();
  });

  it("keeps the stored address row when the same address is sent back", async () => {
    const [{ street, number, postcode, city }] = await query<typeof ADDRESS>("SELECT street, number, postcode, city FROM address WHERE id = 1");

    await succeeds(await send("put", "/meters/", { EAN: existingEAN, meter_number: "M1-bis", address: { street, number, postcode, city } }));

    const [row] = await query<{ id_address: number }>("SELECT id_address FROM meter WHERE ean = $1", [existingEAN]);
    expect(row.id_address).toBe(1);
  });

  it("keeps a legacy meter editable: what it already lacked is not checked again", async () => {
    // A blank street and 0 phases, as rules added later would refuse them.
    await query("UPDATE address SET street = '  ' WHERE id = 1");
    await query("UPDATE meter SET phases_number = 0 WHERE ean = $1", [existingEAN]);
    const [{ number, postcode, city }] = await query<typeof ADDRESS>("SELECT number, postcode, city FROM address WHERE id = 1");

    // The same values sent back with a new meter number: accepted.
    await succeeds(
      await send("put", "/meters/", {
        EAN: existingEAN,
        meter_number: "M1-new",
        phases_number: 0,
        address: { street: "  ", number, postcode, city },
      }),
    );
    // Another city, the street still blank: only the city is checked, and it is fine.
    await succeeds(await send("put", "/meters/", { EAN: existingEAN, address: { street: "  ", number, postcode, city: "Ixelles" } }));
    // A changed phase count is checked.
    await isRefused(
      await send("put", "/meters/", { EAN: existingEAN, phases_number: -1 }),
      METER_ERRORS.VALIDATION.CREATE_METER.PHASE_NUMBER_MIN_1,
      422,
    );
  });

  it("clears the address on an explicit null only: {}, [] or a box alone are refused", async () => {
    for (const address of [{}, [], { supplement: "B2" }, { latitude: 50.8, longitude: 4.3 }]) {
      const response = await send("put", "/meters/", { EAN: existingEAN, address });
      expect({ address, status: response.status }).toEqual({ address, status: 422 });
    }
    const [row] = await query<{ id_address: number | null }>("SELECT id_address FROM meter WHERE ean = $1", [existingEAN]);
    expect(row.id_address).toBe(1);
  });

  it("asks a meter that had no address for a whole one", async () => {
    await createBareMeterForPut();
    await isRefused(
      await send("put", "/meters/", { EAN: BARE_EAN, address: { ...ADDRESS, street: "" } }),
      GLOBAL_ERRORS.GENERIC_VALIDATION.EMPTY,
      422,
    );
    await succeeds(await send("put", "/meters/", { EAN: BARE_EAN, address: ADDRESS }));
    expect((await detail()).address).toEqual(expect.objectContaining(ADDRESS));
  });
});

async function createBareMeterForPut(): Promise<void> {
  await succeeds(
    await send("post", "/meters/", {
      EAN: BARE_EAN,
      tarif_group: TarifGroup.LOW_TENSION,
      reading_frequency: ReadingFrequency.MONTHLY,
      initial_data: { start_date: "2024-06-01", status: MeterDataStatus.WAITING_GRD, rate: MeterRate.SIMPLE, client_type: ClientType.RESIDENTIAL },
    }),
  );
}

describe("(Functional) PATCH /meters/data/complete", () => {
  useFunctionalTestDb();

  it("fills the empty fields of the meter and of its record in force, without a new period", async () => {
    await createBareMeter();
    const [{ count: before }] = await query<{ count: string }>("SELECT COUNT(*) FROM meter_data WHERE ean = $1", [BARE_EAN]);

    await succeeds(await complete({ meter_number: "M-77", address: ADDRESS, phases_number: 3, grd: "ORES", grd_source: "manual" }));

    const meter = await detail();
    expect(meter.meter_number).toBe("M-77");
    expect(meter.phases_number).toBe(3);
    expect(meter.address).toEqual(expect.objectContaining(ADDRESS));
    const record = meter.meter_data as Record<string, unknown>;
    expect(record.grd).toBe("ores");
    expect(record.grd_source).toBe("manual");
    expect(record.start_date).toBe("2024-06-01");
    expect(meter.missing_fields).toEqual(["holder"]);
    const [{ count: after }] = await query<{ count: string }>("SELECT COUNT(*) FROM meter_data WHERE ean = $1", [BARE_EAN]);
    expect(after).toBe(before);

    const audits = await query<{ action: string }>("SELECT action FROM audit_log WHERE entity_id IN ($1, $2) ORDER BY id", [
      BARE_EAN,
      String(record.id),
    ]);
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining([AUDIT_ACTIONS.METER_UPDATED, AUDIT_ACTIONS.METER_DATA_UPDATED]));
  });

  it("completes a producer's injection status, power and chain", async () => {
    await createBareMeter();
    await query("UPDATE meter_data SET production_chain = $2 WHERE ean = $1", [BARE_EAN, ProductionChain.PHOTOVOLTAIC]);
    expect((await detail()).missing_fields).toEqual(expect.arrayContaining(["injection_status", "total_generating_capacity"]));

    await succeeds(await complete({ injection_status: InjectionStatus.AUTOPROD_OWNER, total_generating_capacity: 6.5 }));

    const missing = (await detail()).missing_fields as string[];
    expect(missing).not.toContain("injection_status");
    expect(missing).not.toContain("total_generating_capacity");
  });

  it("fills the records to come that lack the value too, and leaves a planned other value alone", async () => {
    await createBareMeter();
    // Two changes planned: one enters operation 1 with no operator, the next one names its own.
    const later = addDaysISO(appTodayISO(), 20);
    const latest = addDaysISO(appTodayISO(), 40);
    await query(
      `INSERT INTO meter_data (ean, status, rate, client_type, start_date, id_community, id_sharing_operation, grd)
       VALUES ($1, 3, 1, 1, $2, 1, 1, NULL), ($1, 3, 1, 1, $3, 1, 1, 'resa')`,
      [BARE_EAN, later, latest],
    );
    await query("UPDATE meter_data SET end_date = $2 WHERE ean = $1 AND start_date = '2024-06-01'", [BARE_EAN, addDaysISO(later, -1)]);
    await query("UPDATE meter_data SET end_date = $2 WHERE ean = $1 AND start_date = $3", [BARE_EAN, addDaysISO(latest, -1), later]);

    await succeeds(await complete({ grd: "ores" }));

    const grds = await query<{ start_date: string; grd: string | null }>(
      "SELECT to_char(start_date, 'YYYY-MM-DD') AS start_date, grd FROM meter_data WHERE ean = $1 ORDER BY start_date",
      [BARE_EAN],
    );
    expect(grds.map((r) => r.grd)).toEqual(["ores", "ores", "resa"]);
    expect((await detail()).missing_fields).not.toContain("grd");
  });

  it("refuses a power of 0 or less, and fills a legacy 0 phases", async () => {
    await createBareMeter();
    await isRefused(await complete({ total_generating_capacity: 0 }), METER_ERRORS.VALIDATION.POWER_POSITIVE, 422);
    await isRefused(await complete({ amperage: -3 }), METER_ERRORS.VALIDATION.POWER_POSITIVE, 422);

    await query("UPDATE meter SET phases_number = 0 WHERE ean = $1", [BARE_EAN]);
    await succeeds(await complete({ phases_number: 3 }));
    expect((await detail()).phases_number).toBe(3);
  });

  it("replaces whole an address that lacks its street, postcode or city", async () => {
    await createBareMeter();
    const [{ id }] = await query<{ id: number }>(
      "INSERT INTO address (street, number, postcode, city) VALUES ('  ', '9', '1000', 'Bruxelles') RETURNING id",
    );
    await query("UPDATE meter SET id_address = $2 WHERE ean = $1", [BARE_EAN, id]);

    await succeeds(await complete({ address: ADDRESS }));

    expect((await detail()).address).toEqual(expect.objectContaining(ADDRESS));
    await isRefused(await complete({ address: { ...ADDRESS, number: "13" } }), COMPLETE.ALREADY_FILLED, 409);
    await isRefused(await complete({ address: {} }), GLOBAL_ERRORS.GENERIC_VALIDATION.EMPTY, 422);
  });

  it("refuses a field that already holds another value, and accepts the same value", async () => {
    await createBareMeter();
    await succeeds(await complete({ meter_number: "M-1" }));

    await isRefused(await complete({ meter_number: "M-2" }), COMPLETE.ALREADY_FILLED, 409);
    await succeeds(await complete({ meter_number: "M-1", grd: "resa" }));
    await isRefused(await complete({ grd: "ores" }), COMPLETE.ALREADY_FILLED, 409);
    expect((await detail()).meter_number).toBe("M-1");
  });

  it("refuses the holder and the operation: they are dated changes", async () => {
    await createBareMeter();
    await isRefused(await complete({ member_id: 1 }), COMPLETE.DATED_FIELD);
    await isRefused(await complete({ sharing_operation_id: 1, grd: "ores" }), COMPLETE.DATED_FIELD);
    expect(((await detail()).meter_data as Record<string, unknown>).grd).toBeNull();
  });

  it("refuses a request that fills nothing", async () => {
    await createBareMeter();
    await isRefused(await complete({}), COMPLETE.NOTHING_TO_COMPLETE);
  });

  it("completes the first record of a meter that has not started yet", async () => {
    await createBareMeter(addDaysISO(appTodayISO(), 30));

    await succeeds(await complete({ grd: "sibelga" }));

    const future = (await detail()).futur_meter_data as Record<string, unknown>[];
    expect(future[0].grd).toBe("sibelga");
  });

  it("refuses record fields on a meter whose records have all ended", async () => {
    await createBareMeter();
    await query("UPDATE meter_data SET end_date = '2024-12-31' WHERE ean = $1", [BARE_EAN]);
    await isRefused(await complete({ grd: "ores" }), COMPLETE.NO_REFERENCE_RECORD);
    // Its own fields can still be completed.
    await succeeds(await complete({ meter_number: "M-9" }));
  });

  it("does not reach a meter of another community", async () => {
    await createBareMeter();
    await query("UPDATE meter SET id_community = 2 WHERE ean = $1", [BARE_EAN]);
    await query("UPDATE meter_data SET id_community = 2 WHERE ean = $1", [BARE_EAN]);

    await isRefused(await complete({ meter_number: "M-X" }), METER_ERRORS.PATCH_METER_DATA.METER_NOT_FOUND);
    const [row] = await query<{ meter_number: string | null }>("SELECT meter_number FROM meter WHERE ean = $1", [BARE_EAN]);
    expect(row.meter_number).toBeNull();
  });
});

describe("(Functional) Absent inherits, null or blank empties: every write of a record", () => {
  useFunctionalTestDb();

  const powers = async (): Promise<
    { start_date: string; total_generating_capacity: number | null; grd: string | null; description: string | null }[]
  > =>
    query(
      `SELECT to_char(start_date, 'YYYY-MM-DD') AS start_date, total_generating_capacity, grd, description
         FROM meter_data WHERE ean = $1 ORDER BY start_date`,
      [existingEAN],
    );
  const dated = (start_date: string, extra: object): Promise<request.Response> =>
    send("patch", "/meters/data", { EAN: existingEAN, start_date, status: 1, rate: 1, client_type: 1, member_id: 1, ...extra });

  it("a new period inherits what is absent, and empties what is sent null or blank", async () => {
    await query("UPDATE meter_data SET grd = 'ores', description = 'PV' WHERE ean = $1", [existingEAN]);

    await succeeds(await dated("2025-01-01", {}));
    await succeeds(await dated("2025-06-01", { total_generating_capacity: null, grd: "", description: "  " }));

    const rows = await powers();
    expect(rows[1]).toEqual(expect.objectContaining({ total_generating_capacity: 5, grd: "ores", description: "PV" }));
    expect(rows[2]).toEqual(expect.objectContaining({ total_generating_capacity: null, grd: null, description: null }));
  });

  it("a same-day correction and a record to come read null and blank the same way", async () => {
    await succeeds(await dated("2024-01-01", { total_generating_capacity: "" }));
    expect((await powers())[0].total_generating_capacity).toBeNull();

    const later = addDaysISO(appTodayISO(), 30);
    await succeeds(await dated(later, { total_generating_capacity: 4 }));
    const [{ id }] = await query<{ id: number }>("SELECT id FROM meter_data WHERE ean = $1 AND start_date = $2", [existingEAN, later]);
    await succeeds(await send("patch", "/meters/data/future", { id_meter_data: id, total_generating_capacity: "", description: "" }));
    const rows = await powers();
    expect(rows[rows.length - 1]).toEqual(expect.objectContaining({ total_generating_capacity: null, description: null }));
  });

  it("never turns an empty number into 0, and refuses a negative power", async () => {
    await succeeds(await dated("2025-01-01", { sampling_power: "", amperage: " " }));
    const [row] = await query<{ sampling_power: number | null; amperage: number | null }>(
      "SELECT sampling_power, amperage FROM meter_data WHERE ean = $1 AND start_date = '2025-01-01'",
      [existingEAN],
    );
    expect(row).toEqual({ sampling_power: null, amperage: null });
    await isRefused(await dated("2025-06-01", { amperage: -1 }), METER_ERRORS.VALIDATION.POWER_NOT_NEGATIVE, 422);
  });
});

describe("(Functional) Leftovers of the meters' future records", () => {
  useFunctionalTestDb();

  it("refuses to delete for good, from an operation's list, the only record of a meter", async () => {
    const start = addDaysISO(appTodayISO(), 20);
    await createBareMeter(start);
    // Entering the operation on the meter's first day rewrites its only record (same-day merge).
    await succeeds(await send("post", "/sharing_operations/meter", { id_sharing: 1, date: start, ean_list: [BARE_EAN] }));
    const [{ count }] = await query<{ count: string }>("SELECT COUNT(*) FROM meter_data WHERE ean = $1 AND id_sharing_operation = 1", [BARE_EAN]);
    expect(count).toBe("1");

    const response = await send("delete", "/sharing_operations/1/meter", { id_sharing: 1, id_meter: BARE_EAN, hard_delete: true });

    // The meter would be left without any record, as PATCH /meters/data/delete refuses it.
    await isRefused(response, METER_ERRORS.FUTURE_METER_DATA.ONLY_RECORD);
    const [{ count: after }] = await query<{ count: string }>("SELECT COUNT(*) FROM meter_data WHERE ean = $1", [BARE_EAN]);
    expect(after).toBe("1");
  });

  it("still deletes for good a scheduled entry that follows another record", async () => {
    const start = addDaysISO(appTodayISO(), 20);
    await succeeds(await send("delete", "/sharing_operations/1/meter", { id_sharing: 1, id_meter: existingEAN, date: appTodayISO() }));
    await succeeds(await send("post", "/sharing_operations/meter", { id_sharing: 1, date: start, ean_list: [existingEAN] }));

    await succeeds(await send("delete", "/sharing_operations/1/meter", { id_sharing: 1, id_meter: existingEAN, hard_delete: true }));
  });

  it("finds an address with an empty box again instead of storing it twice", async () => {
    const { AppDataSource } = await import("../../../src/shared/database/database.connector.js");
    const { AddressRepository } = await import("../../../src/shared/address/address.repository.js");
    const repository = new AddressRepository(AppDataSource);

    const first = await repository.addAddress({ ...ADDRESS, supplement: "" });
    const second = await repository.addAddress({ ...ADDRESS, supplement: "  " });
    const third = await repository.addAddress({ ...ADDRESS });

    expect(second.id).toBe(first.id);
    expect(third.id).toBe(first.id);
    const [row] = await query<{ supplement: string | null }>("SELECT supplement FROM address WHERE id = $1", [first.id]);
    expect(row.supplement).toBeNull();
  });
});
