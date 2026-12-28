import { describe, expect, it } from "@jest/globals";
import request from "supertest";
import { useFunctionalTestDb } from "../../utils/test.functional.wrapper.js";
import { expectWithLog } from "../../utils/helper.js";
import { ORGS_ADMIN } from "../../utils/shared.consts.js";
import { addDaysISO, appTodayISO } from "../../../src/shared/utils/date.utils.js";
import { METER_ERRORS } from "../../../src/modules/meters/shared/meter.errors.js";
import { InjectionStatus, MeterDataStatus, MeterRate, ProductionChain } from "../../../src/modules/meters/shared/meter.types.js";
import { RegulatoryStatus, RegulatorySubjectType } from "../../../src/modules/regulatory/domain/regulatory-link-status.models.js";
import { AUDIT_ACTIONS } from "../../../src/modules/audit_log/domain/audit-log.actions.js";
import { AUTH_COMMUNITY_1, existingEAN, existingEAN2 } from "./meter.const.js";

// Seeded (tests/sql/init.sql), community 1: the meter is in operation 1, held by member 1, since
// 2024-01-01 and open-ended. Member 3 and operation 3 belong to community 2.
const SEEDED_START = "2024-01-01";
const FOREIGN_MEMBER = 3;
const FOREIGN_OPERATION = 3;
const ERRORS = METER_ERRORS.FUTURE_METER_DATA;

const inDays = (days: number): string => addDaysISO(appTodayISO(), days);

interface Row {
  start_date: string;
  end_date: string | null;
  id_member: number | null;
  id_sharing_operation: number | null;
}

async function query<T>(sql: string, parameters: unknown[] = []): Promise<T[]> {
  const { AppDataSource } = await import("../../../src/shared/database/database.connector.js");
  return AppDataSource.manager.query(sql, parameters) as Promise<T[]>;
}

async function patch(path: string, body: object, language = "fr"): Promise<request.Response> {
  const appModule = await import("../../../src/app.js");
  return request(appModule.default)
    .patch(`/meters/data${path}`)
    .send(body)
    .set("x-user-id", "auth0|admin")
    .set("x-community-id", AUTH_COMMUNITY_1)
    .set("x-user-orgs", ORGS_ADMIN)
    .set("accept-language", language);
}
const edit = (id_meter_data: number, changes: object): Promise<request.Response> => patch("/future", { id_meter_data, ...changes });

async function succeeds(response: request.Response): Promise<void> {
  await expectWithLog(response, () => expect(response.status).toBe(200));
}
async function isRefused(response: request.Response, error: { errorCode: number }, status = 400): Promise<void> {
  await expectWithLog(response, () => {
    expect(response.status).toBe(status);
    expect(response.body.error_code).toBe(error.errorCode);
  });
}

/** Schedules a configuration the way the update dialog does, and returns its id. */
async function schedule(days: number, extra: object = {}): Promise<number> {
  await succeeds(
    await patch("", {
      EAN: existingEAN,
      start_date: inDays(days),
      status: MeterDataStatus.ACTIVE,
      rate: MeterRate.SIMPLE,
      client_type: 1,
      member_id: 1,
      ...extra,
    }),
  );
  const [{ id }] = await query<{ id: number }>("SELECT id FROM meter_data WHERE ean = $1 AND start_date = $2", [existingEAN, inDays(days)]);
  return id;
}

async function rows(): Promise<Row[]> {
  return query<Row>(
    `SELECT to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(end_date, 'YYYY-MM-DD') AS end_date, id_member, id_sharing_operation
       FROM meter_data WHERE ean = $1 AND id_community = 1 ORDER BY start_date`,
    [existingEAN],
  );
}
const dates = async (): Promise<(string | null)[][]> => (await rows()).map((r) => [r.start_date, r.end_date]);
const currentId = async (): Promise<number> => (await query<{ id: number }>("SELECT id FROM meter_data WHERE ean = $1", [existingEAN]))[0].id;

describe("(Functional) PATCH /meters/data/future", () => {
  useFunctionalTestDb();

  describe("the start date", () => {
    it.each([
      ["later", 45],
      ["earlier", 10],
      ["to tomorrow", 1],
      ["to today", 0],
      ["to the past", -10],
    ])("moves %s, and the previous record's end follows", async (_label, days) => {
      const id = await schedule(30);
      await succeeds(await edit(id, { start_date: inDays(days) }));
      expect(await dates()).toEqual([
        [SEEDED_START, inDays(days - 1)],
        [inDays(days), null],
      ]);
    });

    it("moves between two other records, and keeps the record's own end", async () => {
      await schedule(10);
      const id = await schedule(30);
      await schedule(60);

      await succeeds(await edit(id, { start_date: inDays(50) }));

      expect(await dates()).toEqual([
        [SEEDED_START, inDays(9)],
        [inDays(10), inDays(49)],
        [inDays(50), inDays(59)],
        [inDays(60), null],
      ]);
    });

    it("does not extend a previous record that ended on its own, but cuts it when overlapped", async () => {
      const id = await schedule(30);
      await query("UPDATE meter_data SET end_date = $1 WHERE ean = $2 AND start_date = $3", [inDays(5), existingEAN, SEEDED_START]);

      await succeeds(await edit(id, { start_date: inDays(40) }));
      expect((await dates())[0]).toEqual([SEEDED_START, inDays(5)]);

      await succeeds(await edit(id, { start_date: inDays(3) }));
      expect((await dates())[0]).toEqual([SEEDED_START, inDays(2)]);
    });

    it.each([
      ["on the previous record's start", 10, ERRORS.START_NOT_AFTER_PREVIOUS],
      ["before the previous record", 5, ERRORS.START_NOT_AFTER_PREVIOUS],
      ["on the next record's start", 60, ERRORS.START_NOT_BEFORE_NEXT],
      ["after the next record", 70, ERRORS.START_NOT_BEFORE_NEXT],
    ])("is refused %s", async (_label, days, error) => {
      await schedule(10);
      const id = await schedule(30);
      await schedule(60);
      const before = await dates();

      await isRefused(await edit(id, { start_date: inDays(days) }), error);

      expect(await dates()).toEqual(before);
    });

    it("is refused when it is not a date", async () => {
      const id = await schedule(30);
      await isRefused(await edit(id, { start_date: `${inDays(40)}T00:00:00` }), METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE, 422);
      await isRefused(await edit(id, { start_date: null }), METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE, 422);
    });
  });

  describe("the end date", () => {
    it("can be set and cleared, within the record's place", async () => {
      const id = await schedule(30);
      await succeeds(await edit(id, { end_date: inDays(40) }));
      expect((await dates())[1]).toEqual([inDays(30), inDays(40)]);
      await isRefused(await edit(id, { end_date: inDays(29) }), ERRORS.END_BEFORE_START);
      await succeeds(await edit(id, { end_date: null }));
      expect((await dates())[1]).toEqual([inDays(30), null]);
    });

    it("cannot reach the next record", async () => {
      const id = await schedule(30);
      await schedule(60);
      await isRefused(await edit(id, { end_date: inDays(60) }), ERRORS.END_OVERLAPS_NEXT);
      await isRefused(await edit(id, { end_date: null }), ERRORS.END_OVERLAPS_NEXT);
    });
  });

  describe("the other fields", () => {
    it("changes what is sent and nothing else", async () => {
      const id = await schedule(30, { description: "before", sampling_power: 12, amperage: 40, grd: "ores", grd_source: "auto" });

      await succeeds(
        await edit(id, { description: "after", sampling_power: null, rate: MeterRate.BI_HORAIRE, injection_status: null, production_chain: null }),
      );

      const [row] = await query(
        `SELECT description, sampling_power, amperage, rate, status, client_type, injection_status, production_chain, grd, grd_source,
                id_member, id_sharing_operation, to_char(start_date, 'YYYY-MM-DD') AS start_date FROM meter_data WHERE id = $1`,
        [id],
      );
      expect(row).toEqual({
        description: "after",
        sampling_power: null,
        amperage: 40,
        rate: MeterRate.BI_HORAIRE,
        status: MeterDataStatus.ACTIVE,
        client_type: 1,
        injection_status: null,
        production_chain: null,
        grd: "ores",
        grd_source: "auto",
        id_member: 1,
        id_sharing_operation: 1,
        start_date: inDays(30),
      });
      // The record in force is untouched.
      const [current] = await query("SELECT injection_status, production_chain, description FROM meter_data WHERE ean = $1 AND start_date = $2", [
        existingEAN,
        SEEDED_START,
      ]);
      expect(current).toEqual({
        injection_status: InjectionStatus.AUTOPROD_OWNER,
        production_chain: ProductionChain.PHOTOVOLTAIC,
        description: null,
      });
    });

    it("moves the grd with its provenance, and ignores a provenance sent alone", async () => {
      const id = await schedule(30, { grd: "ores", grd_source: "auto", grd_data_version: "2026.10.0" });
      const provenance = async (): Promise<unknown> =>
        (await query("SELECT grd, grd_source, grd_data_version FROM meter_data WHERE id = $1", [id]))[0];

      await succeeds(await edit(id, { grd_source: "manual" }));
      expect(await provenance()).toEqual({ grd: "ores", grd_source: "auto", grd_data_version: "2026.10.0" });
      await succeeds(await edit(id, { grd: "resa", grd_source: "manual" }));
      expect(await provenance()).toEqual({ grd: "resa", grd_source: "manual", grd_data_version: null });
    });

    it("refuses null on a field that cannot be empty", async () => {
      const id = await schedule(30);
      await isRefused(await edit(id, { status: null }), METER_ERRORS.VALIDATION.WRONG_TYPE.METER_DATA_STATUS, 422);
      await isRefused(await edit(id, { rate: null }), METER_ERRORS.VALIDATION.WRONG_TYPE.METER_RATE, 422);
    });

    it("changes the holder and the operation of the future record only", async () => {
      const id = await schedule(30);
      await succeeds(await edit(id, { member_id: 2, sharing_operation_id: 2 }));
      expect(await rows()).toEqual([
        { start_date: SEEDED_START, end_date: inDays(29), id_member: 1, id_sharing_operation: 1 },
        { start_date: inDays(30), end_date: null, id_member: 2, id_sharing_operation: 2 },
      ]);
      // The member itself is not written: its id would be, if the change were merged into it.
      expect(await query("SELECT count(*)::int AS count FROM member WHERE id IN (1, 2)")).toEqual([{ count: 2 }]);
    });

    it("clears the holder and the operation on an explicit null", async () => {
      const id = await schedule(30);
      await succeeds(await edit(id, { member_id: null, sharing_operation_id: null }));
      expect((await rows())[1]).toMatchObject({ id_member: null, id_sharing_operation: null });
    });
  });

  describe("what it refuses", () => {
    it("anything but the start date of a record in force, or past", async () => {
      const current = await currentId();
      await isRefused(await edit(current, { description: "x" }), ERRORS.NOT_FUTURE);
      await query("UPDATE meter_data SET end_date = $1 WHERE id = $2", [inDays(-1), current]);
      await isRefused(await edit(current, { start_date: inDays(-10), description: "x" }), ERRORS.NOT_FUTURE);
    });

    it("to put off a record that has started, even today", async () => {
      await isRefused(await edit(await currentId(), { start_date: inDays(10) }), ERRORS.STARTED_NOT_IN_FUTURE);
      const id = await schedule(0);
      await isRefused(await edit(id, { start_date: inDays(1) }), ERRORS.STARTED_NOT_IN_FUTURE);
    });

    it("a record that does not exist, or of another community", async () => {
      const id = await schedule(30);
      await isRefused(await edit(999999, { start_date: inDays(10) }), METER_ERRORS.DELETE_METER_DATA.NOT_FOUND);
      await query("UPDATE meter_data SET id_community = 2 WHERE id = $1", [id]);
      await isRefused(await edit(id, { start_date: inDays(10) }), METER_ERRORS.DELETE_METER_DATA.NOT_FOUND);
      await isRefused(await patch("/delete", { id_meter_data: id }), METER_ERRORS.DELETE_METER_DATA.NOT_FOUND);
    });

    it("a holder or an operation of another community", async () => {
      const id = await schedule(30);
      const before = await rows();
      await isRefused(await edit(id, { member_id: FOREIGN_MEMBER, start_date: inDays(40) }), METER_ERRORS.ADD_METER_DATA.MEMBER_NOT_FOUND);
      await isRefused(await edit(id, { sharing_operation_id: FOREIGN_OPERATION }), METER_ERRORS.ADD_METER_DATA.SHARING_OPERATION_NOT_FOUND);
      expect(await rows()).toEqual(before);
    });

    it("a status its administrative procedure drives", async () => {
      const id = await schedule(30);
      await query("INSERT INTO community_subscription (id_community, feature, is_active) VALUES (1, 'administrative-document', TRUE)");
      await query(
        `INSERT INTO regulatory_link_status (id_community, id_sharing_operation, subject_type, subject_ref, id_dossier_origin, regulatory_status)
         VALUES (1, 1, $1, $2, 10, $3)`,
        [RegulatorySubjectType.METER, existingEAN, RegulatoryStatus.PENDING_GRD],
      );
      await isRefused(await edit(id, { status: MeterDataStatus.WAITING_GRD }), METER_ERRORS.PATCH_METER_DATA.STATUS_FOLLOWS_PROCEDURE, 409);
      await succeeds(await edit(id, { status: MeterDataStatus.ACTIVE, description: "same status" }));
    });
  });

  it("audits the dates before and after", async () => {
    const id = await schedule(30);
    await succeeds(await edit(id, { start_date: inDays(45), member_id: 2 }));
    const [entry] = await query<{ payload: Record<string, unknown> }>(
      "SELECT payload FROM audit_log WHERE action = $2 AND entity_id = $1 ORDER BY id DESC LIMIT 1",
      [String(id), AUDIT_ACTIONS.METER_DATA_UPDATED],
    );
    expect(entry.payload).toMatchObject({
      meter_ean: existingEAN,
      previous_start_date: inDays(30),
      start_date: inDays(45),
      previous_member_id: 1,
      member_id: 2,
      changed_fields: expect.arrayContaining(["start_date", "member_id"]) as string[],
    });
  });

  it("no longer blocks the current configuration once the future record is gone", async () => {
    const id = await schedule(30);
    const update = { EAN: existingEAN, start_date: inDays(5), status: MeterDataStatus.ACTIVE, rate: MeterRate.SIMPLE, client_type: 1, member_id: 1 };
    const blocked = await patch("", update);
    await isRefused(blocked, METER_ERRORS.ADD_METER_DATA.CONFLICT_CONFIG_ALREADY_EXISTING);

    await succeeds(await patch("/delete", { id_meter_data: id, active_previous_meter_data: true }));
    await succeeds(await patch("", update));
  });
});

describe("(Functional) The blocking date in the messages", () => {
  useFunctionalTestDb();

  it.each([
    ["fr", "1 mars 2099"],
    ["nl", "1 maart 2099"],
    ["en", "March 1, 2099"],
  ])("an update blocked by a future record says when it starts (%s)", async (language, date) => {
    const body = { EAN: existingEAN, status: MeterDataStatus.ACTIVE, rate: MeterRate.SIMPLE, client_type: 1, member_id: 1 };
    await succeeds(await patch("", { ...body, start_date: "2099-03-01" }));

    const response = await patch("", { ...body, start_date: "2099-02-01" }, language);

    await isRefused(response, METER_ERRORS.ADD_METER_DATA.CONFLICT_CONFIG_ALREADY_EXISTING);
    expect(response.body.data).toContain(date);
  });
});

describe("(Functional) PATCH /meters/data/delete", () => {
  useFunctionalTestDb();

  it("reopens the previous record", async () => {
    const id = await schedule(30);
    await succeeds(await patch("/delete", { id_meter_data: id, active_previous_meter_data: true }));
    expect(await dates()).toEqual([[SEEDED_START, null]]);
  });

  it("gives the previous record the deleted one's end when another follows", async () => {
    const id = await schedule(30);
    await schedule(60);
    await succeeds(await patch("/delete", { id_meter_data: id, active_previous_meter_data: true }));
    expect(await dates()).toEqual([
      [SEEDED_START, inDays(59)],
      [inDays(60), null],
    ]);
  });

  it("leaves the previous record closed unless asked", async () => {
    const id = await schedule(30);
    await succeeds(await patch("/delete", { id_meter_data: id }));
    expect(await dates()).toEqual([[SEEDED_START, inDays(29)]]);
  });

  it("refuses a record in force, or starting today", async () => {
    await isRefused(await patch("/delete", { id_meter_data: await currentId(), active_previous_meter_data: true }), ERRORS.NOT_FUTURE);
    const id = await schedule(0);
    await isRefused(await patch("/delete", { id_meter_data: id }), ERRORS.NOT_FUTURE);
    expect(await dates()).toHaveLength(2);
  });

  it("refuses the meter's only record, which would leave it without any configuration", async () => {
    const id = await schedule(30);
    await query("DELETE FROM meter_data WHERE ean = $1 AND id <> $2", [existingEAN, id]);
    await isRefused(await patch("/delete", { id_meter_data: id, active_previous_meter_data: true }), ERRORS.ONLY_RECORD);
    expect(await dates()).toEqual([[inDays(30), null]]);
    await succeeds(await edit(id, { start_date: inDays(10) })); // it can still be edited
  });

  it("deletes the first record when another follows", async () => {
    const id = await schedule(30);
    await schedule(60);
    await query("DELETE FROM meter_data WHERE ean = $1 AND start_date = $2", [existingEAN, SEEDED_START]);
    await succeeds(await patch("/delete", { id_meter_data: id, active_previous_meter_data: true }));
    expect(await dates()).toEqual([[inDays(60), null]]);
  });

  it("never reopens a record of another community", async () => {
    const id = await schedule(30);
    // Our previous record ended on its own; the only one ending the day before is not ours.
    await query("UPDATE meter_data SET end_date = $1 WHERE ean = $2 AND start_date = $3", [inDays(5), existingEAN, SEEDED_START]);
    await query(
      `INSERT INTO meter_data (ean, status, rate, client_type, start_date, end_date, id_community) VALUES ($1, 1, 1, 1, '2023-01-01', $2, 2)`,
      [existingEAN, inDays(29)],
    );

    await succeeds(await patch("/delete", { id_meter_data: id, active_previous_meter_data: true }));

    expect(
      await query("SELECT to_char(end_date, 'YYYY-MM-DD') AS end_date FROM meter_data WHERE ean = $1 AND id_community = 2", [existingEAN]),
    ).toEqual([{ end_date: inDays(29) }]);
    expect(await dates()).toEqual([[SEEDED_START, inDays(5)]]);
  });
});

/**
 * Two managers on the same meter. Every writer of a timeline locks the meter before it reads it, so
 * the second one decides on what the first one wrote, instead of on what it read before.
 */
describe("(Functional) Concurrent writes to a meter's timeline", () => {
  useFunctionalTestDb();

  /** Holds the meter like another writer does, while `change` runs, then commits it. */
  async function whileLocked(eans: string[], start: () => Promise<request.Response>, change: string[]): Promise<request.Response> {
    const { AppDataSource } = await import("../../../src/shared/database/database.connector.js");
    const other = AppDataSource.createQueryRunner();
    await other.startTransaction();
    try {
      await other.query("SELECT ean FROM meter WHERE ean = ANY($1::varchar[]) FOR NO KEY UPDATE", [eans]);
      let answered = false;
      const response = start().then((r) => {
        answered = true;
        return r;
      });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(answered).toBe(false); // it waits for the other writer
      for (const sql of change) await other.query(sql);
      await other.commitTransaction();
      return await response;
    } finally {
      if (other.isTransactionActive) await other.rollbackTransaction();
      await other.release();
    }
  }
  const insertAt = (days: number): string =>
    `INSERT INTO meter_data (ean, status, rate, client_type, start_date, id_community) VALUES ('${existingEAN}', 1, 1, 1, '${inDays(days)}', 1)`;

  it("an edit waits, then sees the record added meanwhile", async () => {
    const id = await schedule(30);
    const response = await whileLocked([existingEAN], () => edit(id, { start_date: inDays(60) }), [
      `UPDATE meter_data SET end_date = '${inDays(44)}' WHERE id = ${id}`,
      insertAt(45),
    ]);
    await isRefused(response, ERRORS.START_NOT_BEFORE_NEXT);
    expect((await dates()).slice(1)).toEqual([
      [inDays(30), inDays(44)],
      [inDays(45), null],
    ]);
  });

  it("an addition waits, then sees the record moved meanwhile", async () => {
    const id = await schedule(30);
    const add = { EAN: existingEAN, start_date: inDays(45), status: MeterDataStatus.ACTIVE, rate: MeterRate.SIMPLE, client_type: 1, member_id: 1 };
    const response = await whileLocked([existingEAN], () => patch("", add), [
      `UPDATE meter_data SET start_date = '${inDays(60)}' WHERE id = ${id}`,
      `UPDATE meter_data SET end_date = '${inDays(59)}' WHERE ean = '${existingEAN}' AND start_date = '${SEEDED_START}'`,
    ]);
    await isRefused(response, METER_ERRORS.ADD_METER_DATA.CONFLICT_CONFIG_ALREADY_EXISTING);
  });

  it("a deletion waits, then finds the record already deleted", async () => {
    const id = await schedule(30);
    const response = await whileLocked([existingEAN], () => patch("/delete", { id_meter_data: id, active_previous_meter_data: true }), [
      `DELETE FROM meter_data WHERE id = ${id}`,
    ]);
    await isRefused(response, METER_ERRORS.DELETE_METER_DATA.NOT_FOUND);
  });

  it("does not wait for the consumption import of the same meter", async () => {
    const id = await schedule(30);
    const { AppDataSource } = await import("../../../src/shared/database/database.connector.js");
    const importer = AppDataSource.createQueryRunner();
    await importer.startTransaction();
    try {
      // The foreign key of each reading holds the meter FOR KEY SHARE until the import ends.
      await importer.query(
        `INSERT INTO meter_consumption (ean, "timestamp", gross, net, shared, inj_gross, inj_net, inj_shared, id_community)
                            VALUES ($1, now(), 1, 1, 0, 0, 0, 0, 1)`,
        [existingEAN],
      );
      await succeeds(await edit(id, { start_date: inDays(40) }));
    } finally {
      await importer.rollbackTransaction();
      await importer.release();
    }
  });

  it("two additions of the same meters in opposite orders both go through", async () => {
    const add = async (ean_list: string[]): Promise<request.Response> => {
      const appModule = await import("../../../src/app.js");
      return request(appModule.default)
        .post("/sharing_operations/meter")
        .send({ id_sharing: 2, date: inDays(30), ean_list })
        .set("x-user-id", "auth0|admin")
        .set("x-community-id", AUTH_COMMUNITY_1)
        .set("x-user-orgs", ORGS_ADMIN);
    };
    for (let i = 0; i < 5; i++) {
      for (const response of await Promise.all([add([existingEAN, existingEAN2]), add([existingEAN2, existingEAN])])) {
        await succeeds(response);
      }
    }
    expect(await dates()).toEqual([
      [SEEDED_START, inDays(29)],
      [inDays(30), null],
    ]);
  });
});
