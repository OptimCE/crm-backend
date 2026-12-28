import { describe, expect, it } from "@jest/globals";
import request from "supertest";
import { useFunctionalTestDb } from "../../utils/test.functional.wrapper.js";
import { expectWithLog } from "../../utils/helper.js";
import { AUTH_COMMUNITY_1, ORGS_GESTIONNAIRE } from "../../utils/shared.consts.js";
import { addDaysISO, appTodayISO } from "../../../src/shared/utils/date.utils.js";
import { RegulatoryStatus, RegulatorySubjectType } from "../../../src/modules/regulatory/domain/regulatory-link-status.models.js";

// Seeded (tests/sql/init.sql), community 1: EAN is in operation 1 since 2024-01-01, held by member 1.
const EAN = "123456789012345678";

const inDays = (days: number): string => addDaysISO(appTodayISO(), days);

async function query<T>(sql: string, parameters: unknown[] = []): Promise<T[]> {
  const { AppDataSource } = await import("../../../src/shared/database/database.connector.js");
  return AppDataSource.query(sql, parameters) as Promise<T[]>;
}

async function call(method: "post" | "patch" | "delete", path: string, body: object, status = 200): Promise<void> {
  const appModule = await import("../../../src/app.js");
  const agent = request(appModule.default);
  const response = await agent[method](path)
    .set("x-user-id", "auth0|admin")
    .set("x-community-id", AUTH_COMMUNITY_1)
    .set("x-user-orgs", ORGS_GESTIONNAIRE)
    .send(body);
  await expectWithLog(response, () => expect(response.status).toBe(status));
}

const futureId = async (days: number): Promise<number> =>
  (await query<{ id: number }>("SELECT id FROM meter_data WHERE ean = $1 AND start_date = $2", [EAN, inDays(days)]))[0].id;
const enter = (operation: number, days: number): Promise<void> =>
  call("post", "/sharing_operations/meter", { id_sharing: operation, date: inDays(days), ean_list: [EAN] });
const leave = (operation: number, days: number): Promise<void> =>
  call("delete", `/sharing_operations/${operation}/meter`, { id_sharing: operation, id_meter: EAN, date: inDays(days) });
const edit = async (days: number, changes: object, status = 200): Promise<void> =>
  call("patch", "/meters/data/future", { id_meter_data: await futureId(days), ...changes }, status);
const remove = async (days: number, active_previous_meter_data = true): Promise<void> =>
  call("patch", "/meters/data/delete", { id_meter_data: await futureId(days), active_previous_meter_data });

/** `added 2 +30` = the meter enters operation 2 in 30 days. */
async function events(): Promise<string[]> {
  const rows = await query<{ event_type: string; aggregate_id: string; payload: { effective_date: string; ean: string } }>(
    "SELECT event_type, aggregate_id, payload FROM outbox_event ORDER BY id",
  );
  const day = (date: string): number => (Date.parse(date) - Date.parse(appTodayISO())) / 86_400_000;
  return rows.map((r) => `${r.event_type.replace("operation.meter_", "")} ${r.aggregate_id} +${day(r.payload.effective_date)}`);
}
/** The events the next calls add. */
async function eventsOf(change: () => Promise<void>): Promise<string[]> {
  const before = (await events()).length;
  await change();
  return (await events()).slice(before);
}
/** The `correction_id` of the last `count` events, oldest first (null: none). */
async function lastCorrectionIds(count: number): Promise<(string | null)[]> {
  const rows = await query<{ correction_id: string | null }>(
    "SELECT payload->>'correction_id' AS correction_id FROM outbox_event ORDER BY id DESC LIMIT $1",
    [count],
  );
  return rows.map((r) => r.correction_id).reverse();
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** `correction_last` on the last `count` events, oldest first (null: absent). */
async function markedLast(count: number): Promise<(boolean | null)[]> {
  const rows = await query<{ correction_last: boolean | null }>(
    "SELECT (payload->'correction_last')::boolean AS correction_last FROM outbox_event ORDER BY id DESC LIMIT $1",
    [count],
  );
  return rows.map((r) => r.correction_last).reverse();
}
/** The last `count` events are one correction: one id, and a last event per operation. Returns the id. */
async function oneCorrection(count: number): Promise<string> {
  const ids = await lastCorrectionIds(count);
  expect(ids[0]).toMatch(UUID);
  expect(ids).toEqual(Array(count).fill(ids[0]));
  const operations = (await events()).slice(-count).map((event) => event.split(" ")[1]);
  expect(await markedLast(count)).toEqual(operations.map((operation, i) => !operations.slice(i + 1).includes(operation)));
  return ids[0] as string;
}
/** The last `count` events are ordinary ones. */
async function noCorrection(count: number): Promise<void> {
  const payloads = await query<{ payload: object }>("SELECT payload FROM outbox_event ORDER BY id DESC LIMIT $1", [count]);
  expect(payloads).toHaveLength(count);
  for (const { payload } of payloads) {
    expect(payload).not.toHaveProperty("correction_id");
    expect(payload).not.toHaveProperty("correction_last");
  }
}

const outOfEveryOperation = (): Promise<unknown> => query("UPDATE meter_data SET id_sharing_operation = NULL WHERE ean = $1", [EAN]);

async function episode(operation: number, status: RegulatoryStatus, dossier = 10): Promise<void> {
  await query(
    `INSERT INTO community_subscription (id_community, feature, is_active) VALUES (1, 'administrative-document', TRUE)
     ON CONFLICT (id_community, feature) DO UPDATE SET is_active = TRUE`,
  );
  await query(
    `INSERT INTO regulatory_link_status (id_community, id_sharing_operation, subject_type, subject_ref, id_dossier_origin, regulatory_status)
     VALUES (1, $1, $2, $3, $5, $4)`,
    [operation, RegulatorySubjectType.METER, EAN, status, dossier],
  );
}

/**
 * The consumers of the outbox follow a meter by the last event they read for each operation
 * (administrative-document files an entry, and cancels it when the matching exit comes before the
 * filing is sent). So a scheduled change that moves is taken back, then announced again, and every
 * event of that correction carries the same `correction_id`: one step moved, not two moves. The
 * last one of each operation is `correction_last: true`, the others `false`: the consumer is midway.
 */
describe("(Functional) Outbox: a scheduled change that is edited", () => {
  useFunctionalTestDb();

  it("an entry moved to another date is withdrawn, then announced on the new one", async () => {
    await outOfEveryOperation();
    await enter(2, 30);
    expect(await events()).toEqual(["added 2 +30"]);

    expect(await eventsOf(() => edit(30, { start_date: inDays(45) }))).toEqual(["removed 2 +30", "added 2 +45"]);

    const payloads = (await query<{ payload: Record<string, unknown> }>("SELECT payload FROM outbox_event ORDER BY id")).map((r) => r.payload);
    expect(payloads[0]).not.toHaveProperty("correction_id"); // the entry itself: an ordinary event
    expect(payloads[1]).toMatchObject({ ean: EAN, id_sharing_operation: 2, id_member: 1, reason: "configuration_deleted" });
    expect(payloads[2]).toMatchObject({ ean: EAN, id_sharing_operation: 2, id_member: 1, reason: "configuration" });
    await oneCorrection(2);
  });

  it("an entry moved to the past is corrected like any other", async () => {
    await outOfEveryOperation();
    await enter(2, 30);
    expect(await eventsOf(() => edit(30, { start_date: inDays(-10) }))).toEqual(["removed 2 +30", "added 2 +-10"]);
    await oneCorrection(2);
  });

  it("a move between operations is unwound, then announced whole", async () => {
    await enter(2, 30);
    expect(await events()).toEqual(["removed 1 +30", "added 2 +30"]);

    expect(await eventsOf(() => edit(30, { start_date: inDays(10) }))).toEqual(["removed 2 +30", "added 1 +30", "removed 1 +10", "added 2 +10"]);
    await oneCorrection(4);
    expect(await markedLast(4)).toEqual([false, false, true, true]); // one per operation
  });

  it("an exit moved to another date is withdrawn, then announced on the new one", async () => {
    await leave(1, 30);
    expect(await eventsOf(() => edit(30, { start_date: inDays(45) }))).toEqual(["added 1 +30", "removed 1 +45"]);
    await oneCorrection(2);
  });

  it("two corrections in a row get two ids", async () => {
    await outOfEveryOperation();
    await enter(2, 30);
    await edit(30, { start_date: inDays(45) });
    const first = await oneCorrection(2);
    expect(await eventsOf(() => edit(45, { start_date: inDays(50) }))).toEqual(["removed 2 +45", "added 2 +50"]);
    expect(await oneCorrection(2)).not.toBe(first);
  });

  it("an ordinary dated change carries no correction_id", async () => {
    await outOfEveryOperation();
    await enter(2, 30);
    await leave(2, 60);
    await enter(1, 90);
    expect(await events()).toEqual(["added 2 +30", "removed 2 +60", "added 1 +90"]);
    await noCorrection(3);
  });

  it("another operation on the same date changes the destination only", async () => {
    await outOfEveryOperation();
    await enter(2, 30);
    expect(await eventsOf(() => edit(30, { sharing_operation_id: 1 }))).toEqual(["removed 2 +30", "added 1 +30"]);
    await oneCorrection(2);
  });

  it("clearing the operation withdraws the entry and leaves the exit announced", async () => {
    await enter(2, 30);
    expect(await eventsOf(() => edit(30, { sharing_operation_id: null }))).toEqual(["removed 2 +30"]);
    await oneCorrection(1);
  });

  it("staying in the operation after all withdraws the whole move", async () => {
    await enter(2, 30);
    expect(await eventsOf(() => edit(30, { sharing_operation_id: 1 }))).toEqual(["removed 2 +30", "added 1 +30"]);
    await oneCorrection(2);
  });

  it("every later step of the operation is taken back and announced again, so the last word stays", async () => {
    // In operation 2 in 30 days, out in 60, back in 90: the entry moves to 45.
    await outOfEveryOperation();
    await enter(2, 30);
    await leave(2, 60);
    await enter(2, 90);
    expect(await eventsOf(() => edit(30, { start_date: inDays(45) }))).toEqual([
      "removed 2 +90",
      "added 2 +60",
      "removed 2 +30",
      "added 2 +45",
      "removed 2 +60",
      "added 2 +90",
    ]);
    await oneCorrection(6);
  });

  it("a record on the same day as the last one replaces its operation as an ordinary move", async () => {
    // Not in the owner's list of ordinary cases: POST on the date of the last record merges into
    // it. The step it had announced is replaced by a removal and an addition, reason
    // `configuration`, with no correction_id.
    await outOfEveryOperation();
    await enter(2, 30);
    expect(await eventsOf(() => enter(1, 30))).toEqual(["removed 2 +30", "added 1 +30"]);
    await noCorrection(2);
    const reasons = await query<{ reason: string }>("SELECT payload->>'reason' AS reason FROM outbox_event ORDER BY id DESC LIMIT 2");
    expect(reasons.map((r) => r.reason)).toEqual(["configuration", "configuration"]);
  });

  it("a later scheduled change keeps the last word", async () => {
    await outOfEveryOperation();
    await enter(2, 30);
    await leave(2, 60);
    expect(await eventsOf(() => edit(30, { start_date: inDays(45) }))).toEqual(["added 2 +60", "removed 2 +30", "added 2 +45", "removed 2 +60"]);
    await oneCorrection(4);
  });

  it("a record that changes no operation says nothing, whatever is edited", async () => {
    await call("patch", "/meters/data", { EAN, start_date: inDays(30), status: 1, rate: 1, client_type: 1, member_id: 1 });
    expect(await eventsOf(() => edit(30, { start_date: inDays(45), member_id: 2, rate: 2 }))).toEqual([]);
  });

  it("a holder or rate correction on an entry says nothing", async () => {
    await enter(2, 30);
    expect(await eventsOf(() => edit(30, { member_id: 2, rate: 2 }))).toEqual([]);
  });

  it("a refused edit leaves nothing behind", async () => {
    await enter(2, 30);
    expect(await eventsOf(() => edit(30, { start_date: "2024-01-01" }, 400))).toEqual([]); // the previous record's start
    expect(await eventsOf(() => edit(30, { start_date: inDays(45), sharing_operation_id: 3 }, 400))).toEqual([]);
  });

  /**
   * Whatever became of the step downstream, its move is corrected the same way: in a draft, the
   * draft follows; already sent to the GRD or the regulator, administrative-document prepares a
   * corrective draft from the pair (the old step at the old date, the new one at the new date).
   */
  describe("with the administrative module active", () => {
    it("an entry still in a draft follows its date", async () => {
      await enter(2, 30);
      await episode(2, RegulatoryStatus.TO_NOTIFY);
      expect(await eventsOf(() => edit(30, { start_date: inDays(45) }))).toEqual(["removed 2 +30", "added 1 +30", "removed 1 +45", "added 2 +45"]);
      await oneCorrection(4);
    });

    it.each([RegulatoryStatus.PENDING_GRD, RegulatoryStatus.PENDING_REGULATOR, RegulatoryStatus.AUTHORIZED, RegulatoryStatus.ACTIVE])(
      "an entry already sent (episode %s) is taken back and announced again like any other",
      async (status) => {
        await enter(2, 30);
        await episode(2, status);
        expect(await eventsOf(() => edit(30, { start_date: inDays(45) }))).toEqual(["removed 2 +30", "added 1 +30", "removed 1 +45", "added 2 +45"]);
        await oneCorrection(4);
      },
    );

    it("an entry already sent, alone in its operation, gives the pair", async () => {
      await outOfEveryOperation();
      await enter(2, 30);
      await episode(2, RegulatoryStatus.PENDING_GRD);
      expect(await eventsOf(() => edit(30, { start_date: inDays(45) }))).toEqual(["removed 2 +30", "added 2 +45"]);
      await oneCorrection(2);
    });

    it("an exit already sent is taken back and announced again", async () => {
      await leave(1, 30);
      await episode(1, RegulatoryStatus.LEAVING);
      expect(await eventsOf(() => edit(30, { start_date: inDays(45) }))).toEqual(["added 1 +30", "removed 1 +45"]);
      await oneCorrection(2);
    });

    it("an entry already sent is withdrawn when the meter goes elsewhere", async () => {
      await outOfEveryOperation();
      await enter(2, 30);
      await episode(2, RegulatoryStatus.PENDING_GRD);
      expect(await eventsOf(() => edit(30, { sharing_operation_id: 1 }))).toEqual(["removed 2 +30", "added 1 +30"]);
      await oneCorrection(2);
    });

    it("an entry and the exit it comes with, both already sent: the entry moved gives four events, one id", async () => {
      await enter(2, 30);
      await episode(2, RegulatoryStatus.PENDING_GRD, 10);
      await episode(1, RegulatoryStatus.LEAVING, 11);
      expect(await eventsOf(() => edit(30, { start_date: inDays(45) }))).toEqual(["removed 2 +30", "added 1 +30", "removed 1 +45", "added 2 +45"]);
      await oneCorrection(4);
    });

    it("an entry already sent, edited without moving, says nothing", async () => {
      await enter(2, 30);
      await episode(2, RegulatoryStatus.PENDING_GRD);
      expect(await eventsOf(() => edit(30, { member_id: 2, rate: 2 }))).toEqual([]);
    });
  });
});

describe("(Functional) Outbox: a scheduled change that is deleted", () => {
  useFunctionalTestDb();

  it("a move is unwound when the previous record is reopened", async () => {
    await enter(2, 30);
    expect(await eventsOf(() => remove(30))).toEqual(["removed 2 +30", "added 1 +30"]);
    await oneCorrection(2);
  });

  it("the exit stands when it is not", async () => {
    await enter(2, 30);
    expect(await eventsOf(() => remove(30, false))).toEqual(["removed 2 +30"]);
    await oneCorrection(1);
  });

  it("the later steps of the operation follow, under the same id", async () => {
    // In operation 2 in 30 days, out in 60, back in 90; the entry in 30 days is deleted.
    await outOfEveryOperation();
    await enter(2, 30);
    await leave(2, 60);
    await enter(2, 90);
    expect(await eventsOf(() => remove(30))).toEqual(["removed 2 +90", "added 2 +60", "removed 2 +30", "added 2 +90"]);
    await oneCorrection(4);
  });

  it("an operation's scheduled entry hard-deleted from its list is one correction too", async () => {
    await enter(2, 30);
    expect(await eventsOf(() => call("delete", "/sharing_operations/2/meter", { id_sharing: 2, id_meter: EAN, hard_delete: true }))).toEqual([
      "removed 2 +30",
      "added 1 +30",
    ]);
    await oneCorrection(2);
  });

  it("a record between two others joins them", async () => {
    await enter(2, 30);
    await leave(2, 60);
    // Operation 1 is left in 60 days instead of 30; operation 2 is never entered.
    expect(await eventsOf(() => remove(30))).toEqual(["added 2 +60", "removed 2 +30", "added 1 +30", "removed 1 +60"]);
    await oneCorrection(4);
    expect(await markedLast(4)).toEqual([false, true, false, true]); // nothing announced again in 2
  });

  it("a deletion and an edit are two corrections", async () => {
    await outOfEveryOperation();
    await enter(2, 30);
    await leave(2, 60);
    await edit(30, { start_date: inDays(45) });
    const edited = await oneCorrection(4);
    expect(await eventsOf(() => remove(60))).toEqual(["added 2 +60"]);
    expect(await oneCorrection(1)).not.toBe(edited);
  });
});
