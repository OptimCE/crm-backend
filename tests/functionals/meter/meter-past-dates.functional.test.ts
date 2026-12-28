import { describe, expect, it } from "@jest/globals";
import request from "supertest";
import { useFunctionalTestDb } from "../../utils/test.functional.wrapper.js";
import { expectWithLog } from "../../utils/helper.js";
import { ORGS_GESTIONNAIRE } from "../../utils/shared.consts.js";
import { addDaysISO, appTodayISO } from "../../../src/shared/utils/date.utils.js";
import { METER_ERRORS } from "../../../src/modules/meters/shared/meter.errors.js";
import { SHARING_OPERATION_ERRORS } from "../../../src/modules/sharing_operations/shared/sharing_operation.errors.js";
import { ClientType, MeterDataStatus, MeterRate, ReadingFrequency, TarifGroup } from "../../../src/modules/meters/shared/meter.types.js";
import { RegulatoryStatus, RegulatorySubjectType } from "../../../src/modules/regulatory/domain/regulatory-link-status.models.js";
import { AUDIT_ACTIONS } from "../../../src/modules/audit_log/domain/audit-log.actions.js";
import { AUTH_COMMUNITY_1 } from "./meter.const.js";

/**
 * A community that existed before OptimCE records its meters on their real dates: a meter, its entry
 * in an operation and its exit may all be in the past, the GRD may already authorise it, and a start
 * date recorded too late (or too early) is put right.
 */
const EAN = "541448000000000888";
const inDays = (days: number): string => addDaysISO(appTodayISO(), days);

interface Row {
  start_date: string;
  end_date: string | null;
  status: number;
  id_sharing_operation: number | null;
}
interface Event {
  event_type: string;
  aggregate_id: string;
  payload: Record<string, unknown>;
}

async function query<T>(sql: string, parameters: unknown[] = []): Promise<T[]> {
  const { AppDataSource } = await import("../../../src/shared/database/database.connector.js");
  return AppDataSource.manager.query(sql, parameters) as Promise<T[]>;
}

async function send(method: "post" | "patch", path: string, body: object): Promise<request.Response> {
  const appModule = await import("../../../src/app.js");
  const agent = request(appModule.default);
  return agent[method](path)
    .set("x-user-id", "auth0|gestionnaire")
    .set("x-community-id", AUTH_COMMUNITY_1)
    .set("x-user-orgs", ORGS_GESTIONNAIRE)
    .send(body);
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

async function createMeter(start_date: string): Promise<void> {
  await succeeds(
    await send("post", "/meters/", {
      EAN,
      tarif_group: TarifGroup.LOW_TENSION,
      reading_frequency: ReadingFrequency.MONTHLY,
      initial_data: { start_date, status: MeterDataStatus.INACTIVE, rate: MeterRate.SIMPLE, client_type: ClientType.RESIDENTIAL },
    }),
  );
}
const enter = (date: string, extra: object = {}, id_sharing = 1): Promise<request.Response> =>
  send("post", "/sharing_operations/meter", { id_sharing, date, ean_list: [EAN], ...extra });

async function rows(): Promise<Row[]> {
  return query<Row>(
    `SELECT to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(end_date, 'YYYY-MM-DD') AS end_date, status, id_sharing_operation
       FROM meter_data WHERE ean = $1 ORDER BY start_date`,
    [EAN],
  );
}
const events = (): Promise<Event[]> =>
  query<Event>("SELECT event_type, aggregate_id, payload FROM outbox_event WHERE payload->>'ean' = $1 ORDER BY id", [EAN]);
const summary = (list: Event[]): string[] =>
  list.map((e) => `${e.event_type.replace("operation.meter_", "")} ${e.aggregate_id} ${e.payload.effective_date as string}`);

/** Corrects the start of the record that starts on `from`; answers the events it added. */
async function correct(from: string, to: string): Promise<Event[]> {
  const before = (await events()).length;
  const [{ id }] = await query<{ id: number }>("SELECT id FROM meter_data WHERE ean = $1 AND start_date = $2", [EAN, from]);
  await succeeds(await send("patch", "/meters/data/future", { id_meter_data: id, start_date: to }));
  return (await events()).slice(before);
}

async function episode(status: RegulatoryStatus, valid_from: string | null = null, dossier = 10, no = 1): Promise<void> {
  await query(
    `INSERT INTO community_subscription (id_community, feature, is_active) VALUES (1, 'administrative-document', TRUE)
     ON CONFLICT (id_community, feature) DO UPDATE SET is_active = TRUE`,
  );
  await query(
    `INSERT INTO regulatory_link_status
       (id_community, id_sharing_operation, subject_type, subject_ref, id_dossier_origin, regulatory_status, valid_from, episode_no)
     VALUES (1, 1, $1, $2, $5, $3, $4, $6)`,
    [RegulatorySubjectType.METER, EAN, status, valid_from, dossier, no],
  );
}

describe("(Functional) Meters recorded on past dates", () => {
  useFunctionalTestDb();

  it("creates a meter, adds it to an operation and deactivates it, all in the past", async () => {
    await createMeter("2025-03-01");
    await succeeds(await enter("2025-04-01"));
    await succeeds(await send("patch", "/meters/data/deactivate", { EAN, date: "2025-09-01" }));

    expect(await rows()).toEqual([
      { start_date: "2025-03-01", end_date: "2025-03-31", status: MeterDataStatus.INACTIVE, id_sharing_operation: null },
      { start_date: "2025-04-01", end_date: "2025-08-31", status: MeterDataStatus.WAITING_GRD, id_sharing_operation: 1 },
      { start_date: "2025-09-01", end_date: null, status: MeterDataStatus.INACTIVE, id_sharing_operation: null },
    ]);
    expect(summary(await events())).toEqual(["added 1 2025-04-01", "removed 1 2025-09-01"]);
    expect((await events())[0].payload).not.toHaveProperty("already_authorised");
  });

  it("still refuses a record before the last one, until that one's start is corrected", async () => {
    await createMeter(inDays(-5));
    await isRefused(await enter("2025-04-01"), METER_ERRORS.ADD_METER_DATA.CONFLICT_CONFIG_ALREADY_EXISTING);

    expect(await correct(inDays(-5), "2025-03-01")).toEqual([]); // in no operation: nothing to announce
    await succeeds(await enter("2025-04-01"));
    expect((await rows()).map((r) => r.start_date)).toEqual(["2025-03-01", "2025-04-01"]);
  });

  describe("already authorised by the GRD", () => {
    it.each([
      ["in the past", "2025-04-01"],
      ["today", appTodayISO()],
    ])("is active from that day, and the event says so (%s)", async (_label, date) => {
      await createMeter("2025-03-01");
      await succeeds(await enter(date, { already_authorised: true }));

      expect((await rows())[1]).toEqual({ start_date: date, end_date: null, status: MeterDataStatus.ACTIVE, id_sharing_operation: 1 });
      const [added] = await events();
      expect(added.payload).toMatchObject({ effective_date: date, status: MeterDataStatus.ACTIVE, already_authorised: true });
      expect(added.payload).not.toHaveProperty("correction_id");
      const [entry] = await query<{ payload: object }>(
        "SELECT payload FROM audit_log WHERE action = $1 AND payload->'ean_list' ? $2 ORDER BY id DESC LIMIT 1",
        [AUDIT_ACTIONS.METER_DATA_CREATED, EAN],
      );
      expect(entry.payload).toMatchObject({ status: "ACTIVE", already_authorised: true });
    });

    it("on the day the meter was created, corrects that record", async () => {
      await createMeter("2025-03-01");
      await succeeds(await enter("2025-03-01", { already_authorised: true }));
      expect(await rows()).toEqual([{ start_date: "2025-03-01", end_date: null, status: MeterDataStatus.ACTIVE, id_sharing_operation: 1 }]);
      expect((await events())[0].payload).toMatchObject({ already_authorised: true });
    });

    it("leaves the exit from the previous operation to be notified", async () => {
      await createMeter("2025-03-01");
      await succeeds(await enter("2025-04-01"));
      await succeeds(await enter("2025-06-01", { already_authorised: true }, 2));
      const [, removed, added] = await events();
      expect(removed.event_type).toBe("operation.meter_removed");
      expect(removed.payload).not.toHaveProperty("already_authorised");
      expect(added.payload).toMatchObject({ id_sharing_operation: 2, already_authorised: true });
    });

    it("is refused on a day to come, and writes nothing", async () => {
      await createMeter("2025-03-01");
      await isRefused(await enter(inDays(1), { already_authorised: true }), SHARING_OPERATION_ERRORS.ADD_METER_TO_SHARING.AUTHORISED_NOT_YET);
      expect(await rows()).toHaveLength(1);
      expect(await events()).toEqual([]);
    });

    it("is refused for a meter whose procedure is under way in the operation", async () => {
      await createMeter("2025-03-01");
      await succeeds(await enter("2025-04-01"));
      await episode(RegulatoryStatus.PENDING_GRD);
      await isRefused(
        await enter("2025-05-01", { already_authorised: true }),
        SHARING_OPERATION_ERRORS.PATCH_METER_STATUS.STATUS_FOLLOWS_PROCEDURE,
        409,
      );
      expect(await rows()).toHaveLength(2);
    });

    it("refuses anything but a boolean", async () => {
      await createMeter("2025-03-01");
      const response = await enter("2025-04-01", { already_authorised: "false" });
      expect(response.status).toBe(422);
      expect(await rows()).toHaveLength(1);
    });
  });

  describe("correcting the start of a record that has started", () => {
    const active = async (): Promise<void> => {
      await createMeter("2025-03-01");
      await succeeds(await enter(inDays(-5), { already_authorised: true }));
    };

    it("of an active meter: the previous record follows, and one event puts the day right", async () => {
      await active();
      await episode(RegulatoryStatus.ACTIVE, inDays(-5));

      const sent = await correct(inDays(-5), "2025-04-01");

      expect((await rows()).map((r) => [r.start_date, r.end_date])).toEqual([
        ["2025-03-01", "2025-03-31"],
        ["2025-04-01", null],
      ]);
      expect(summary(sent)).toEqual(["added 1 2025-04-01"]);
      expect(sent[0].payload).toMatchObject({
        already_authorised: true,
        correction_id: expect.any(String),
        correction_last: true, // the only event of its correction
        previous_effective_date: inDays(-5),
      });
    });

    // A comeback with dates cannot stand beside it: the core refuses the overlap, so its exit is
    // filed first, the first stay reads leaving, and the entry follows its procedure.
    it.each([
      ["the same procedure", 10, 2],
      ["another procedure", 11, 1],
    ])("of an active meter with a comeback to notify in %s: still one event, that one says nothing of it", async (_label, dossier, no) => {
      await active();
      await episode(RegulatoryStatus.ACTIVE, inDays(-5));
      await episode(RegulatoryStatus.TO_NOTIFY, null, dossier, no);
      expect(summary(await correct(inDays(-5), "2025-04-01"))).toEqual(["added 1 2025-04-01"]);
    });

    it("later too, when it was recorded too early", async () => {
      await active();
      expect(summary(await correct(inDays(-5), inDays(-2)))).toEqual([`added 1 ${inDays(-2)}`]);
      expect((await rows())[0].end_date).toBe(inDays(-3));
    });

    it("leaves a later exit alone", async () => {
      await active();
      await succeeds(await send("patch", "/meters/data/deactivate", { EAN, date: inDays(30) }));
      expect(summary(await correct(inDays(-5), "2025-04-01"))).toEqual(["added 1 2025-04-01"]);
      expect((await rows()).map((r) => r.start_date)).toEqual(["2025-03-01", "2025-04-01", inDays(30)]);
    });

    it("of a meter whose procedure is under way: the procedure follows the date", async () => {
      await createMeter("2025-03-01");
      await succeeds(await enter(inDays(-5)));
      await episode(RegulatoryStatus.PENDING_GRD);

      const sent = await correct(inDays(-5), "2025-04-01");

      expect(summary(sent)).toEqual([`removed 1 ${inDays(-5)}`, "added 1 2025-04-01"]);
      expect(sent.every((e) => !("already_authorised" in e.payload))).toBe(true);
    });

    it("that takes days from another operation: both are corrected", async () => {
      await createMeter("2025-03-01");
      await succeeds(await enter("2025-04-01", { already_authorised: true }));
      await succeeds(await enter(inDays(-5), { already_authorised: true }, 2));

      const sent = await correct(inDays(-5), inDays(-20));

      expect(summary(sent)).toEqual([`removed 2 ${inDays(-5)}`, `added 1 ${inDays(-5)}`, `removed 1 ${inDays(-20)}`, `added 2 ${inDays(-20)}`]);
      expect(sent.every((e) => !("already_authorised" in e.payload))).toBe(true);
    });
  });
});
