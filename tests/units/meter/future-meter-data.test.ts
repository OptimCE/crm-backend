import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { MeterService } from "../../../src/modules/meters/infra/meter.service.js";
import type { MeterData } from "../../../src/modules/meters/domain/meter.models.js";
import type { UpdateFutureMeterDataDTO } from "../../../src/modules/meters/api/meter.dtos.js";
import { METER_ERRORS } from "../../../src/modules/meters/shared/meter.errors.js";
import { MeterDataStatus } from "../../../src/modules/meters/shared/meter.types.js";
import { RegulatoryStatus } from "../../../src/modules/regulatory/domain/regulatory-link-status.models.js";
import { addDaysISO, appTodayISO } from "../../../src/shared/utils/date.utils.js";
import { createMockMeterRepository } from "../../repository_mocked/meter.repository.mock.js";

/**
 * The rules MeterService decides by itself for a record that has not started yet, and for the start
 * date of one that has: which dates it may take, and that a move is corrected whatever became of it
 * downstream. What reaches the database and the outbox is in
 * tests/functionals/meter/meter-data-future.functional.test.ts,
 * tests/functionals/meter/meter-past-dates.functional.test.ts,
 * tests/functionals/outbox/outbox-future-meter-data.functional.test.ts and
 * tests/units/meter/meter-correction-id.test.ts.
 */

const EAN = "541448200000000001";
const ERRORS = METER_ERRORS.FUTURE_METER_DATA;
const inDays = (days: number): string => addDaysISO(appTodayISO(), days);

function record(id: number, start: number, extra: Partial<MeterData> = {}): MeterData {
  return {
    id,
    meter: { EAN },
    start_date: inDays(start),
    end_date: null,
    status: MeterDataStatus.ACTIVE,
    member: { id: 1 },
    sharing_operation: null,
    ...extra,
  } as MeterData;
}

describe("(Unit) Editing a future meter data record", () => {
  const repository = createMockMeterRepository();
  const regulatory = { latestBySubject: jest.fn<() => Promise<unknown[]>>(), drivesMeter: jest.fn<() => Promise<boolean>>() };
  const audit = { log: jest.fn<(entry: { payload: Record<string, unknown> }) => Promise<void>>() };
  const query_runner = { startTransaction: jest.fn(), commitTransaction: jest.fn(), rollbackTransaction: jest.fn(), release: jest.fn() };
  const service = new MeterService(repository, { createQueryRunner: () => query_runner } as never, audit as never, {} as never, regulatory as never);

  /** The record under test starts in 30 days, between one in force and, if given, a later one. */
  function timeline(current: Partial<MeterData> = {}, next: MeterData | null = null): void {
    repository.getMeterData.mockResolvedValue(record(2, 30, current));
    repository.getMeterDataNeighbours.mockResolvedValue({ previous: record(1, -100, { end_date: inDays(29) }), next });
  }
  const edit = (changes: Partial<UpdateFutureMeterDataDTO>): Promise<void> => service.updateFutureMeterData({ id_meter_data: 2, ...changes });

  beforeEach(() => {
    jest.clearAllMocks();
    repository.updateFutureMeterData.mockImplementation((row, changes) => Promise.resolve({ ...row, ...changes } as MeterData));
    regulatory.latestBySubject.mockResolvedValue([]);
    regulatory.drivesMeter.mockResolvedValue(false);
    timeline();
  });

  it.each([
    ["the day the previous record starts", -100, ERRORS.START_NOT_AFTER_PREVIOUS],
    ["before the previous record starts", -101, ERRORS.START_NOT_AFTER_PREVIOUS],
    ["the day the next record starts", 60, ERRORS.START_NOT_BEFORE_NEXT],
    ["after the next record starts", 61, ERRORS.START_NOT_BEFORE_NEXT],
  ])("refuses to start %s", async (_label, days, error) => {
    timeline({}, record(3, 60));
    await expect(edit({ start_date: inDays(days) })).rejects.toMatchObject({ errorCode: error.errorCode, statusCode: 400 });
    expect(repository.updateFutureMeterData).not.toHaveBeenCalled();
  });

  it.each([
    ["the day", 10],
    ["before", 9],
  ])("refuses to start %s a previous future record starts, and says when that is", async (_label, days) => {
    repository.getMeterDataNeighbours.mockResolvedValue({ previous: record(1, 10, { end_date: inDays(29) }), next: null });
    await expect(edit({ start_date: inDays(days) })).rejects.toMatchObject({
      errorCode: ERRORS.START_NOT_AFTER_PREVIOUS.errorCode,
      value: new Date(`${inDays(10)}T00:00:00Z`),
    });
  });

  it.each([-99, -1, 0, 1, 29, 31, 59])("accepts any day in between, past or to come (in %s days)", async (days) => {
    timeline({}, record(3, 60));
    await edit({ start_date: inDays(days) });
    expect(repository.updateFutureMeterData.mock.calls[0][1]).toMatchObject({ start_date: inDays(days) });
  });

  it("refuses to move a record past its own end", async () => {
    timeline({ end_date: inDays(40) });
    await expect(edit({ start_date: inDays(41) })).rejects.toMatchObject({ errorCode: ERRORS.END_BEFORE_START.errorCode });
    await edit({ start_date: inDays(40) }); // a one-day record is one
  });

  it.each([
    ["on the next record's start", 60],
    ["left open before the next record", null],
  ])("refuses an end %s", async (_label, days) => {
    timeline({ end_date: inDays(59) }, record(3, 60));
    const end_date = (days === null ? null : inDays(days)) as string;
    await expect(edit({ end_date })).rejects.toMatchObject({ errorCode: ERRORS.END_OVERLAPS_NEXT.errorCode });
  });

  it.each([0, -1])("refuses a record that started (%s days from now), for an edit and a deletion", async (days) => {
    repository.getMeterData.mockResolvedValue(record(2, days));
    const refused = { errorCode: ERRORS.NOT_FUTURE.errorCode, statusCode: 400 };
    await expect(edit({ description: "x" })).rejects.toMatchObject(refused);
    await expect(service.deleteLatestMeterData({ id_meter_data: 2 })).rejects.toMatchObject(refused);
    expect(repository.deleteMeterData).not.toHaveBeenCalled();
  });

  it("refuses to delete the meter's only record", async () => {
    repository.getMeterDataNeighbours.mockResolvedValue({ previous: null, next: null });
    await expect(service.deleteLatestMeterData({ id_meter_data: 2, active_previous_meter_data: true })).rejects.toMatchObject({
      errorCode: ERRORS.ONLY_RECORD.errorCode,
      statusCode: 400,
    });
    expect(repository.deleteMeterData).not.toHaveBeenCalled();
  });

  it("decides on the record as it is once the timeline is locked", async () => {
    // Between the first read and the lock, another manager deleted it.
    repository.getMeterData.mockResolvedValueOnce(record(2, 30)).mockResolvedValueOnce(null);
    await expect(edit({ description: "x" })).rejects.toMatchObject({ errorCode: METER_ERRORS.DELETE_METER_DATA.NOT_FOUND.errorCode });
    expect(repository.lockTimelines).toHaveBeenCalledWith([EAN], query_runner);
    expect(repository.lockTimelines.mock.invocationCallOrder[0]).toBeLessThan(repository.getMeterData.mock.invocationCallOrder[1]);
  });

  it("passes only what was sent, and an explicit null as a cleared reference", async () => {
    await edit({ member_id: null as never, sampling_power: 3 });
    const changes = repository.updateFutureMeterData.mock.calls[0][1];
    expect(changes).toMatchObject({ member: null, sampling_power: 3 });
    expect(changes.sharing_operation).toBeUndefined();
    expect(changes.start_date).toBeUndefined();
    expect(changes.status).toBeUndefined();
  });

  it("audits the dates and the holder before and after", async () => {
    await edit({ start_date: inDays(45), member_id: 5 });
    expect(audit.log.mock.calls[0][0].payload).toMatchObject({
      meter_ean: EAN,
      previous_start_date: inDays(30),
      start_date: inDays(45),
      previous_member_id: 1,
      member_id: 5,
      changed_fields: ["start_date", "member_id"],
    });
  });

  it("hands a move to the repository's correction without reading the procedure's status", async () => {
    // All this proves is the delegation: what the correction sends for an entry or an exit already
    // with the GRD or the regulator is asserted against Postgres, in
    // tests/functionals/outbox/outbox-future-meter-data.functional.test.ts.
    timeline({ sharing_operation: { id: 7 } as never });
    await edit({ start_date: inDays(45) });
    expect(repository.updateFutureMeterData).toHaveBeenCalledWith(
      expect.objectContaining({ id: 2 }),
      expect.objectContaining({ start_date: inDays(45) }),
      expect.anything(),
      query_runner,
      false,
    );
    expect(regulatory.latestBySubject).not.toHaveBeenCalled();
  });

  it("refuses a status change while a procedure drives it, not another edit", async () => {
    timeline({ sharing_operation: { id: 7 } as never, status: MeterDataStatus.WAITING_GRD });
    regulatory.drivesMeter.mockResolvedValue(true);
    await expect(edit({ status: MeterDataStatus.ACTIVE })).rejects.toMatchObject({
      errorCode: METER_ERRORS.PATCH_METER_DATA.STATUS_FOLLOWS_PROCEDURE.errorCode,
      statusCode: 409,
    });
    await edit({ status: MeterDataStatus.WAITING_GRD, description: "x" });
    expect(repository.updateFutureMeterData).toHaveBeenCalledTimes(1);
  });

  describe("the start date of a record that has started", () => {
    /** The meter's first record, in operation 7, active since 50 days. */
    function started(current: Partial<MeterData> = {}, previous: MeterData | null = null): void {
      repository.getMeterData.mockResolvedValue(record(2, -50, { sharing_operation: { id: 7 } as never, ...current }));
      repository.getMeterDataNeighbours.mockResolvedValue({ previous, next: null });
    }
    const knownEntry = (): unknown => repository.updateFutureMeterData.mock.calls[0][4];

    beforeEach(() => started());

    it.each([-4000, -51, -49, 0])("moves to a past day or today (%s days from now)", async (days) => {
      await edit({ start_date: inDays(days) });
      expect(repository.updateFutureMeterData.mock.calls[0][1]).toMatchObject({ start_date: inDays(days) });
    });

    it("is not put off to a day to come", async () => {
      await expect(edit({ start_date: inDays(1) })).rejects.toMatchObject({ errorCode: ERRORS.STARTED_NOT_IN_FUTURE.errorCode, statusCode: 400 });
      expect(repository.updateFutureMeterData).not.toHaveBeenCalled();
    });

    it("stays between its neighbours, and within its own end", async () => {
      started({ end_date: inDays(-10) }, record(1, -90, { end_date: inDays(-51) }));
      await expect(edit({ start_date: inDays(-90) })).rejects.toMatchObject({ errorCode: ERRORS.START_NOT_AFTER_PREVIOUS.errorCode });
      await expect(edit({ start_date: inDays(-9) })).rejects.toMatchObject({ errorCode: ERRORS.END_BEFORE_START.errorCode });
      await edit({ start_date: inDays(-89) });
    });

    it("is the only thing that may change: with another field, the edit is refused", async () => {
      await expect(edit({ start_date: inDays(-60), description: "x" })).rejects.toMatchObject({ errorCode: ERRORS.NOT_FUTURE.errorCode });
      expect(repository.updateFutureMeterData).not.toHaveBeenCalled();
    });

    it.each([
      ["the module does not track it", []],
      ["its procedure is in force", [{ regulatory_status: RegulatoryStatus.ACTIVE }]],
    ])("only puts the entry right when the meter is active and %s", async (_label, episodes) => {
      regulatory.latestBySubject.mockResolvedValue(episodes);
      await edit({ start_date: inDays(-60) });
      expect(knownEntry()).toBe(true);
      // On the record's own start, before the edit: today may be another stay's.
      expect(regulatory.latestBySubject).toHaveBeenCalledWith(expect.objectContaining({ date: inDays(-50) }), query_runner);
    });

    it.each([
      RegulatoryStatus.TO_NOTIFY,
      RegulatoryStatus.PENDING_GRD,
      RegulatoryStatus.PENDING_REGULATOR,
      RegulatoryStatus.AUTHORIZED,
      RegulatoryStatus.LEAVING,
      RegulatoryStatus.REFUSED,
    ])("lets the procedure follow the date while it carries the meter (status %s)", async (regulatory_status) => {
      regulatory.latestBySubject.mockResolvedValue([{ regulatory_status }]);
      await edit({ start_date: inDays(-60) });
      expect(knownEntry()).toBe(false);
    });

    it.each<[string, Partial<MeterData>, MeterData | null]>([
      ["it waits for the GRD", { status: MeterDataStatus.WAITING_GRD }, null],
      ["it is in no operation", { sharing_operation: null }, null],
      ["it comes from another operation", {}, record(1, -90, { sharing_operation: { id: 8 } as never })],
      ["it was in the operation already", {}, record(1, -90, { sharing_operation: { id: 7 } as never })],
    ])("is an ordinary correction when %s", async (_label, current, previous) => {
      started(current, previous);
      await edit({ start_date: inDays(-60) });
      expect(knownEntry()).toBe(false);
    });
  });
});
