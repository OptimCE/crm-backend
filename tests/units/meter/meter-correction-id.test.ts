import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { MeterRepository } from "../../../src/modules/meters/infra/meter.repository.js";
import type { MeterData } from "../../../src/modules/meters/domain/meter.models.js";
import type { MeterDataNeighbours } from "../../../src/modules/meters/domain/i-meter.repository.js";
import { MeterDataStatus } from "../../../src/modules/meters/shared/meter.types.js";
import type { OutboxEventInput } from "../../../src/shared/outbox/i-outbox.writer.js";
import { createMockAuthContextRepository } from "../../repository_mocked/authcontext.repository.mock.js";

/**
 * `correction_id` on the meter events (operation.meter_added / meter_removed): ONE id for every
 * event of one correction of what was announced (an edit or a deletion of a dated record), none on
 * an ordinary event. administrative-document reads it to tell one step moved from two moves.
 * `correction_last` is true on the last of them for each operation, false on the others, and absent
 * from an ordinary event.
 *
 * The manager is a fake that answers what MeterRepository asks on these paths; the outbox records
 * what is appended. The same paths against Postgres:
 * tests/functionals/outbox/outbox-future-meter-data.functional.test.ts.
 */

const EAN = "541448200000000001";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const D_PAST = "2026-01-01";
const D30 = "2027-03-01";
const D45 = "2027-03-16";
const D50 = "2027-03-21";
const D60 = "2027-04-01";

function record(id: number, start_date: string, operation: number | null, end_date: string | null = null): MeterData {
  return {
    id,
    meter: { EAN },
    start_date,
    end_date,
    status: MeterDataStatus.ACTIVE,
    member: { id: 1 },
    grd: "ores",
    injection_status: null,
    sharing_operation: operation === null ? null : { id: operation },
  } as MeterData;
}

describe("(Unit) MeterRepository: correction_id on the meter events", () => {
  const appended: OutboxEventInput[] = [];
  const outbox = { append: jest.fn(async (event: OutboxEventInput) => void appended.push(event)) };
  let latest: MeterData | null = null;
  /** The records after the one edited or deleted, as the database would list them. */
  let later: MeterData[] = [];
  const manager = {
    query: jest.fn(async () => [{ ean: EAN }]), // the meter is found, and locked
    exists: jest.fn(async () => true),
    findOne: jest.fn(async () => (latest ? { ...latest } : null)),
    find: jest.fn(async () => later.map((row) => ({ ...row }))),
    create: jest.fn((_entity: unknown, plain: Record<string, unknown>) => ({ ...plain })),
    // TypeORM's merge for plain columns: every key that is not undefined.
    merge: jest.fn((_entity: unknown, target: Record<string, unknown>, source: Record<string, unknown>) =>
      Object.assign(target, Object.fromEntries(Object.entries(source).filter(([, value]) => value !== undefined))),
    ),
    save: jest.fn(async (...args: unknown[]) => args[args.length - 1]),
    update: jest.fn(async () => ({ affected: 1 })),
    delete: jest.fn(async () => ({ affected: 1 })),
  };
  const query_runner = { manager } as never;
  const authContext = createMockAuthContextRepository();
  const repository = new MeterRepository({ manager } as never, authContext, outbox);

  /** What `run` appends: `removed 2 2027-03-01` for each event, their ids, and those marked last. */
  async function eventsOf(run: () => Promise<unknown>): Promise<{ read: string[]; ids: (string | undefined)[]; last: string[] }> {
    const from = appended.length;
    await run();
    const events = appended.slice(from);
    expect(events.map((e) => typeof e.payload.correction_last)).toEqual(events.map((e) => ("correction_id" in e.payload ? "boolean" : "undefined")));
    const read = (e: OutboxEventInput): string =>
      `${e.event_type.replace("operation.meter_", "")} ${e.aggregate_id} ${String(e.payload.effective_date)}`;
    return {
      read: events.map(read),
      ids: events.map((e) => e.payload.correction_id as string | undefined),
      last: events.filter((e) => e.payload.correction_last === true).map(read),
    };
  }
  /** Moves the record that starts on `from` to `to`, `previous` in force before it. */
  const move = (row: MeterData, to: string, neighbours: MeterDataNeighbours): Promise<MeterData> =>
    repository.updateFutureMeterData({ ...row } as MeterData, { start_date: to }, neighbours, query_runner);

  beforeEach(() => {
    jest.clearAllMocks();
    appended.length = 0;
    latest = null;
    later = [];
    authContext.getInternalCommunityId.mockResolvedValue(1);
  });

  it("an entry moved: taken back on its date, announced on the new one, under one id", async () => {
    const { read, ids, last } = await eventsOf(() => move(record(2, D30, 2), D45, { previous: record(1, D_PAST, null, "2027-02-28"), next: null }));
    expect(read).toEqual([`removed 2 ${D30}`, `added 2 ${D45}`]);
    expect(last).toEqual([`added 2 ${D45}`]);
    expect(ids[0]).toMatch(UUID);
    expect(ids).toEqual([ids[0], ids[0]]);
  });

  it("an exit moved: the same pair the other way round, under one id", async () => {
    const { read, ids, last } = await eventsOf(() => move(record(2, D30, null), D45, { previous: record(1, D_PAST, 1, "2027-02-28"), next: null }));
    expect(read).toEqual([`added 1 ${D30}`, `removed 1 ${D45}`]);
    expect(last).toEqual([`removed 1 ${D45}`]);
    expect(ids[0]).toMatch(UUID);
    expect(ids).toEqual([ids[0], ids[0]]);
  });

  it("a move between two operations: the four events of the correction share one id", async () => {
    const { read, ids, last } = await eventsOf(() => move(record(2, D30, 2), D45, { previous: record(1, D_PAST, 1, "2027-02-28"), next: null }));
    expect(read).toEqual([`removed 2 ${D30}`, `added 1 ${D30}`, `removed 1 ${D45}`, `added 2 ${D45}`]);
    expect(last).toEqual([`removed 1 ${D45}`, `added 2 ${D45}`]);
    expect(new Set(ids)).toEqual(new Set([ids[0]]));
    expect(ids[0]).toMatch(UUID);
  });

  it("a deletion takes back a step and announces the later one again, all under one id", async () => {
    // Operation 1, then operation 2 from D30, then out of it from D60. The D30 record is deleted and
    // operation 1 reopened: the meter leaves operation 1 at D60 and never enters operation 2.
    jest.spyOn(repository, "getMeterDataNeighbours").mockResolvedValue({ previous: record(1, D_PAST, 1), next: record(3, D60, null) });
    later = [record(3, D60, null)];
    const { read, ids, last } = await eventsOf(() => repository.recordMembershipAfterDeletion(record(2, D30, 2, "2027-03-31"), EAN, query_runner));
    expect(read).toEqual([`added 2 ${D60}`, `removed 2 ${D30}`, `added 1 ${D30}`, `removed 1 ${D60}`]);
    expect(last).toEqual([`removed 2 ${D30}`, `removed 1 ${D60}`]); // operation 2 is announced nothing again
    expect(ids[0]).toMatch(UUID);
    expect(ids).toEqual(Array(4).fill(ids[0]));
  });

  describe("the whole timeline after the record, not its neighbour alone", () => {
    const D1 = D30;
    const D1_MOVED = D45;
    const D2 = D60;
    const D3 = "2027-05-01";

    it("an edit takes back every later step of the operation and announces them again, the last one last", async () => {
      // In operation 2 from D1, out of it from D2, in it again from D3; the entry on D1 moves.
      const [entry, exit, back] = [record(2, D1, 2, "2027-03-31"), record(3, D2, null, "2027-04-30"), record(4, D3, 2)];
      later = [exit, back];
      const { read, ids, last } = await eventsOf(() => move(entry, D1_MOVED, { previous: record(1, D_PAST, null, "2027-02-28"), next: exit }));
      expect(read).toEqual([`removed 2 ${D3}`, `added 2 ${D2}`, `removed 2 ${D1}`, `added 2 ${D1_MOVED}`, `removed 2 ${D2}`, `added 2 ${D3}`]);
      expect(last).toEqual([`added 2 ${D3}`]);
      expect(ids[0]).toMatch(UUID);
      expect(ids).toEqual(Array(6).fill(ids[0]));
      expect(manager.find).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ order: { start_date: "ASC" }, relations: { sharing_operation: true, member: true } }),
      );
    });

    it("leaves silent an operation whose own steps did not change", async () => {
      // Operation 1 left for operation 2 on D1, out of 2 on D2, into operation 3 on D3: only the
      // dates of operations 1 and 2 move.
      const [entry, exit, elsewhere] = [record(2, D1, 2, "2027-03-31"), record(3, D2, null, "2027-04-30"), record(4, D3, 3)];
      later = [exit, elsewhere];
      const { read, last } = await eventsOf(() => move(entry, D1_MOVED, { previous: record(1, D_PAST, 1, "2027-02-28"), next: exit }));
      expect(read.filter((e) => e.split(" ")[1] === "3")).toEqual([]);
      expect(read).toEqual([`added 2 ${D2}`, `removed 2 ${D1}`, `added 1 ${D1}`, `removed 1 ${D1_MOVED}`, `added 2 ${D1_MOVED}`, `removed 2 ${D2}`]);
      expect(last).toEqual([`removed 1 ${D1_MOVED}`, `removed 2 ${D2}`]);
    });

    it("a deletion joins its neighbours and carries the later steps along", async () => {
      // Operation 1, then 2 from D1, out from D2, into 2 again from D3. D1 is deleted, operation 1
      // reopened up to D2.
      jest.spyOn(repository, "getMeterDataNeighbours").mockResolvedValue({ previous: record(1, D_PAST, 1, "2027-03-31"), next: record(3, D2, null) });
      later = [record(3, D2, null, "2027-04-30"), record(4, D3, 2)];
      const { read, ids, last } = await eventsOf(() => repository.recordMembershipAfterDeletion(record(2, D1, 2, "2027-03-31"), EAN, query_runner));
      expect(read).toEqual([`removed 2 ${D3}`, `added 2 ${D2}`, `removed 2 ${D1}`, `added 1 ${D1}`, `removed 1 ${D2}`, `added 2 ${D3}`]);
      expect(last).toEqual([`removed 1 ${D2}`, `added 2 ${D3}`]);
      expect(ids).toEqual(Array(6).fill(ids[0]));
    });
  });

  it("two corrections in a row get two ids", async () => {
    const previous = record(1, D_PAST, null, "2027-02-28");
    const first = await eventsOf(() => move(record(2, D30, 2), D45, { previous, next: null }));
    const second = await eventsOf(() => move(record(2, D45, 2), D50, { previous: { ...previous, end_date: "2027-03-15" } as MeterData, next: null }));
    expect(second.read).toEqual([`removed 2 ${D45}`, `added 2 ${D50}`]);
    expect(second.ids).toEqual([second.ids[0], second.ids[0]]);
    expect(second.ids[0]).toMatch(UUID);
    expect(second.ids[0]).not.toBe(first.ids[0]);
  });

  it("an ordinary new record carries no correction_id", async () => {
    latest = record(1, D_PAST, 1);
    const { read, ids, last } = await eventsOf(() => repository.addMeterData(EAN, { start_date: D30, sharing_operation: { id: 2 } }, query_runner));
    expect(read).toEqual([`removed 1 ${D30}`, `added 2 ${D30}`]);
    expect(ids).toEqual([undefined, undefined]);
    expect(last).toEqual([]);
    expect(appended.every((e) => !("correction_id" in e.payload))).toBe(true);
  });

  it("a record on the same day as the last one replaces its operation as an ordinary move: no correction_id", async () => {
    // Not in the owner's list of ordinary cases: addMeterData merges into a record that starts the
    // same day, and the step it had announced is replaced by a removal and an addition, both
    // `configuration`. They are in two operations, so no deferral could be carried across them.
    latest = record(2, D30, 2);
    const { read, ids, last } = await eventsOf(() => repository.addMeterData(EAN, { start_date: D30, sharing_operation: { id: 3 } }, query_runner));
    expect(read).toEqual([`removed 2 ${D30}`, `added 3 ${D30}`]);
    expect(ids).toEqual([undefined, undefined]);
    expect(last).toEqual([]);
    expect(appended.map((e) => e.payload.reason)).toEqual(["configuration", "configuration"]);
  });

  it("a deleted meter carries no correction_id", async () => {
    latest = record(1, D_PAST, 1);
    const { read, ids, last } = await eventsOf(() => repository.deleteMeter(EAN, query_runner));
    expect(read).toHaveLength(1);
    expect(read[0]).toMatch(/^removed 1 /);
    expect(ids).toEqual([undefined]);
    expect(last).toEqual([]);
  });
});
