import { randomUUID } from "node:crypto";
import type { FutureMeterDataChanges, IMeterRepository, MeterChanges, MeterDataNeighbours } from "../domain/i-meter.repository.js";
import { Meter, MeterConsumption, MeterData } from "../domain/meter.models.js";
import { SharingOperation } from "../../sharing_operations/domain/sharing_operation.models.js";
import { Member } from "../../members/domain/member.models.js";
import { inject, injectable } from "inversify";
import { AppDataSource } from "../../../shared/database/database.connector.js";
import { DeepPartial, DeleteResult, EntityManager, LessThan, MoreThan, SelectQueryBuilder, type QueryRunner, UpdateResult } from "typeorm";
import { CreateMeterDTO, MeterConsumptionQuery, MeterMapQuery, MeterPartialQuery } from "../api/meter.dtos.js";
import { applyFilters, FilterDef } from "../../../shared/database/filters.js";
import { withCommunityScope } from "../../../shared/database/withCommunity.js";
import { CONSUMPTION_WRITE_CHUNK_SIZE, lockConsumptionImport, readingColumns, timeWindow } from "../../../shared/database/consumption-import.js";
import { Address } from "../../../shared/address/address.models.js";
import { AddressGeocodeStatus, AddressGeoPrecision } from "../../../shared/address/address.types.js";
import type { CreateAddressDTO } from "../../../shared/address/address.dtos.js";
import type { IAuthContextRepository } from "../../../shared/context/i-authcontext.repository.js";
import { AppError } from "../../../shared/middlewares/error.middleware.js";
import { METER_ERRORS, withDate } from "../shared/meter.errors.js";
import { SHARING_OPERATION_ERRORS } from "../../sharing_operations/shared/sharing_operation.errors.js";
import logger from "../../../shared/monitor/logger.js";
import { MeterDataStatus } from "../shared/meter.types.js";
import { addDaysISO, appTodayISO, CONSUMPTION_TIMEZONE, toCalendarDateString } from "../../../shared/utils/date.utils.js";
import type { IOutboxWriter, OutboxEventInput } from "../../../shared/outbox/i-outbox.writer.js";
import type { MeterMembershipReason } from "../../../shared/outbox/core-events.js";
import {
  knownEntryCorrection,
  type MembershipCrossing,
  membershipCorrection,
  membershipEvents,
  type MembershipSnapshot,
} from "../shared/membership-events.js";
import { meterIncompleteSql } from "../../../shared/meter/completeness.js";
import type { QueryDeepPartialEntity } from "typeorm/query-builder/QueryPartialEntity.js";

@injectable()
export class MeterRepository implements IMeterRepository {
  constructor(
    @inject("AppDataSource") private readonly dataSource: typeof AppDataSource,
    @inject("AuthContext") private readonly authContext: IAuthContextRepository,
    @inject("OutboxWriter") private readonly outbox: IOutboxWriter,
  ) {}
  meterFilters: FilterDef<Meter>[] = [
    { key: "EAN", apply: (qb, val) => qb.andWhere("meter.EAN LIKE :ean", { ean: `%${val}%` }) },
    { key: "meter_number", apply: (qb, val) => qb.andWhere("meter.meter_number LIKE :mn", { mn: `%${val}%` }) },

    // Address Filters
    { key: "street", apply: (qb, val) => qb.andWhere("address.street LIKE :street", { street: `%${val}%` }) },
    { key: "city", apply: (qb, val) => qb.andWhere("address.city LIKE :city", { city: `%${val}%` }) },
    { key: "postcode", apply: (qb, val) => qb.andWhere("address.postcode = :post", { post: val }) },
    // The query parameter is `address_number`; the Address property is `number`.
    // TypeORM passes an unknown property path through verbatim, so the old
    // "address.address_number" reached Postgres as a column that does not exist
    // and turned every filtered request into a 500.
    { key: "address_number", apply: (qb, val) => qb.andWhere("address.number = :an", { an: val }) },
    { key: "supplement", apply: (qb, val) => qb.andWhere("address.supplement LIKE :supp", { supp: `%${val}%` }) },
    // Whether the meter is USABLY on the map. `false` is the repair queue.
    //
    // Deliberately wider than "has a coordinate". The 2026-08-20 migration
    // seeded a commune centroid for every address whose postcode maps to one
    // commune, so most rows DO have a latitude — they just all sit stacked on
    // the centre of their commune. Those are the pins that look authoritative
    // and are wrong, and a queue keyed on `latitude IS NULL` would never show
    // a single one of them.
    //
    // Each condition carries its own parentheses: TypeORM pastes an andWhere string as it is
    // unless the DataSource sets isolateWhereStatements, so an unparenthesised OR here
    // escaped the community scope and listed the meters of every community.
    {
      key: "located",
      apply: (qb, val) =>
        val
          ? qb.andWhere("(address.latitude IS NOT NULL AND address.geo_precision < :approx)", {
              approx: AddressGeoPrecision.MUNICIPALITY,
            })
          : qb.andWhere("(address.latitude IS NULL OR address.geo_precision IS NULL OR address.geo_precision >= :approx)", {
              approx: AddressGeoPrecision.MUNICIPALITY,
            }),
    },
    // The meters that lack a field (true) or the complete ones (false): the SQL twin of
    // `meterMissingFields`, shared with the dashboard's `meters.incomplete`, so the tile and the list
    // it opens agree. Judged on today's reference record. An andWhere, never a where: the community
    // scope must stay in the WHERE.
    {
      key: "incomplete",
      apply: (qb, val) =>
        qb.andWhere(val ? meterIncompleteSql("meter", ":incomplete_today") : `NOT ${meterIncompleteSql("meter", ":incomplete_today")}`, {
          incomplete_today: appTodayISO(),
        }),
    },

    // Active Meter Data Filters (Status, Holder, Sharing Op)
    // These rely on the 'active_data' join defined in getMetersList
    {
      key: "status",
      apply: (qb, val) => qb.andWhere("active_data.status = :status", { status: val }),
    },
    {
      key: "holder_id",
      apply: (qb, val) => qb.andWhere("active_data.member = :hid", { hid: val }),
    },
    {
      key: "sharing_operation_id",
      apply: (qb, val) => qb.andWhere("active_data.sharing_operation = :soid", { soid: val }),
    },
    {
      key: "not_sharing_operation_id",
      apply: (qb, val): SelectQueryBuilder<Meter> => {
        const now = appTodayISO();

        return qb
          .andWhere((sub) => {
            const subQuery = sub
              .subQuery()
              .select("md.meter") // or "md.meterEAN" depending on your mapping
              .from(MeterData, "md")
              .where("md.sharing_operation = :not_soid")
              .andWhere("md.start_date <= :now")
              .andWhere("(md.end_date IS NULL OR md.end_date >= :now)")
              .getQuery();

            return `meter.EAN NOT IN ${subQuery}`;
          })
          .setParameters({ not_soid: val, now });
      },
    },
  ];
  /**
   * Upsert one import's per-meter readings: one row per (EAN, timestamp), whose
   * values, operation and community are those of the latest import.
   *
   * Set-based. This used to be find-then-`manager.save()` in chunks of 1000,
   * which builds a TypeORM subject per row and sends one UPDATE per changed row:
   * a one-month, five-meter RESA file (~15,000 rows) took ~3 s to import and
   * ~10 s to re-import with corrected values, past the gateway's 3 s cap, so the
   * SPA reported a failure for an import that had been saved. Now: one lookup of
   * the rows already stored in the file's time window, then one UPDATE (by id)
   * and one INSERT per chunk.
   *
   * Re-imports stay idempotent, also when two imports overlap (see
   * `lockConsumptionImport`). A key that already holds two rows has both updated.
   *
   * A column the import does not carry (left undefined) keeps its stored
   * value, and is 0 on a new row: ORES's consumption file fills gross / net /
   * shared and its production file the inj_* columns, so a prosumer listed in
   * both keeps both sides whatever the order of the uploads.
   */
  async addMeterConsumptions(
    id_sharing: number,
    consumptions: (Partial<MeterConsumption> & { ean: string })[],
    query_runner?: QueryRunner,
  ): Promise<void> {
    const manager = query_runner ? query_runner.manager : this.dataSource.manager;
    const communityId = await this.getSharingOperationCommunityId(id_sharing, manager);
    if (consumptions.length === 0) return;
    await lockConsumptionImport(manager, communityId);

    // 1. Rows already stored for these meters in the file's time window.
    const times = consumptions.map((c) => new Date(c.timestamp!).getTime());
    const [from, to] = timeWindow(times);
    const existing: { id: number; ean: string; timestamp: Date }[] = await manager.query(
      `SELECT id, ean, "timestamp" FROM meter_consumption
       WHERE ean = ANY($1::varchar[]) AND "timestamp" BETWEEN $2::timestamptz AND $3::timestamptz`,
      [Array.from(new Set(consumptions.map((c) => c.ean))), from, to],
    );
    const idsByKey = new Map<string, number[]>();
    for (const row of existing) {
      const key = `${row.ean}_${new Date(row.timestamp).getTime()}`;
      const ids = idsByKey.get(key);
      if (ids) ids.push(row.id);
      else idsByKey.set(key, [row.id]);
    }

    // 2. Update the rows that exist, insert the others.
    const updates: { id: number; reading: (typeof consumptions)[number] }[] = [];
    const inserts: { time: number; reading: (typeof consumptions)[number] }[] = [];
    consumptions.forEach((reading, index) => {
      const ids = idsByKey.get(`${reading.ean}_${times[index]}`);
      if (ids) {
        ids.forEach((id) => updates.push({ id, reading }));
      } else {
        inserts.push({ time: times[index], reading });
      }
    });

    // A row that already holds the file's values is left alone, so re-sending
    // the same file (the usual retry) costs a lookup instead of a rewrite.
    for (let i = 0; i < updates.length; i += CONSUMPTION_WRITE_CHUNK_SIZE) {
      const chunk = updates.slice(i, i + CONSUMPTION_WRITE_CHUNK_SIZE);
      await manager.query(
        `UPDATE meter_consumption AS mc
         SET gross = COALESCE(v.gross, mc.gross), net = COALESCE(v.net, mc.net), shared = COALESCE(v.shared, mc.shared),
             inj_gross = COALESCE(v.inj_gross, mc.inj_gross), inj_net = COALESCE(v.inj_net, mc.inj_net),
             inj_shared = COALESCE(v.inj_shared, mc.inj_shared),
             id_sharing_operation = $8::int, id_community = $9::int
         FROM unnest($1::int[], $2::float8[], $3::float8[], $4::float8[], $5::float8[], $6::float8[], $7::float8[])
           AS v(id, gross, net, shared, inj_gross, inj_net, inj_shared)
         WHERE mc.id = v.id
           AND (mc.gross, mc.net, mc.shared, mc.inj_gross, mc.inj_net, mc.inj_shared, mc.id_sharing_operation, mc.id_community)
               IS DISTINCT FROM (COALESCE(v.gross, mc.gross), COALESCE(v.net, mc.net), COALESCE(v.shared, mc.shared),
                                 COALESCE(v.inj_gross, mc.inj_gross), COALESCE(v.inj_net, mc.inj_net), COALESCE(v.inj_shared, mc.inj_shared),
                                 $8::int, $9::int)`,
        [chunk.map((u) => u.id), ...readingColumns(chunk.map((u) => u.reading)), id_sharing, communityId],
      );
    }
    for (let i = 0; i < inserts.length; i += CONSUMPTION_WRITE_CHUNK_SIZE) {
      const chunk = inserts.slice(i, i + CONSUMPTION_WRITE_CHUNK_SIZE);
      await manager.query(
        `INSERT INTO meter_consumption
           (ean, "timestamp", gross, net, shared, inj_gross, inj_net, inj_shared, id_sharing_operation, id_community)
         SELECT v.ean, v.ts, COALESCE(v.gross, 0), COALESCE(v.net, 0), COALESCE(v.shared, 0),
                COALESCE(v.inj_gross, 0), COALESCE(v.inj_net, 0), COALESCE(v.inj_shared, 0), $9::int, $10::int
         FROM unnest($1::varchar[], $2::timestamptz[], $3::float8[], $4::float8[], $5::float8[], $6::float8[], $7::float8[], $8::float8[])
           AS v(ean, ts, gross, net, shared, inj_gross, inj_net, inj_shared)`,
        [
          chunk.map((c) => c.reading.ean),
          chunk.map((c) => new Date(c.time).toISOString()),
          ...readingColumns(chunk.map((c) => c.reading)),
          id_sharing,
          communityId,
        ],
      );
    }
  }
  async addMeterData(ean: string, new_data: DeepPartial<MeterData>, query_runner?: QueryRunner, already_authorised = false): Promise<MeterData> {
    const manager = query_runner ? query_runner.manager : this.dataSource.manager;
    const internal_community_id = await this.authContext.getInternalCommunityId(query_runner);

    // 0. The configuration is written for the caller's community, so everything it points at
    // must belong to that community too.
    await this.assertReferencesInCommunity(ean, new_data, internal_community_id, manager);

    // 1. Fetch the latest configuration for this meter to handle continuity
    const latestMeterData = await manager.findOne(MeterData, {
      where: { meter: { EAN: ean } },
      order: { start_date: "DESC" },
    });
    // What the meter belonged to before this write: the membership events are the difference.
    // Read on a SEPARATE instance: with the relation loaded on latestMeterData, the same-day merge
    // below no longer applies an explicit `sharing_operation: null` (deactivation kept the meter in).
    const operationBefore = await this.operationOf(latestMeterData, manager);

    const newStart = new_data.start_date as string;

    // BEFORE the same-day merge below: merge() copies every key that is not undefined.
    new_data = withGrdProvenance(new_data);

    if (latestMeterData) {
      const latestStart = latestMeterData.start_date;

      // Case 1: Future configuration exists -> Error
      // We cannot easily insert history before a future state without complex re-linking.
      // Lexicographic comparison is correct for zero-padded YYYY-MM-DD strings.
      if (latestStart > newStart) {
        logger.error({ operation: "addMeterData" }, `Conflict: Meter ${ean} already has a configuration starting on ${latestMeterData.start_date}`);
        throw new AppError(withDate(METER_ERRORS.ADD_METER_DATA.CONFLICT_CONFIG_ALREADY_EXISTING, latestStart), 400);
      }

      // Case 2: Configuration exists on the SAME day -> Update it
      // This allows correcting a mistake made for "today" or "future date".
      if (latestStart === newStart) {
        // Merge the new data into the existing one
        const updated = manager.merge(MeterData, latestMeterData, new_data);
        const saved = await manager.save(updated);
        // An omitted operation leaves the stored one untouched in a merge.
        const operationAfter = new_data.sharing_operation === undefined ? operationBefore : (saved.sharing_operation?.id ?? null);
        await this.recordMembership(
          internal_community_id,
          operationBefore,
          operationAfter,
          saved,
          ean,
          "configuration",
          query_runner,
          already_authorised,
        );
        return saved;
      }

      // Case 3: Configuration exists in the past -> Close it
      // Close if it's currently open (null) OR if it currently ends AFTER our new start (overlap)
      if (!latestMeterData.end_date || latestMeterData.end_date >= newStart) {
        latestMeterData.end_date = addDaysISO(newStart, -1);
        await manager.save(latestMeterData);
      }
    }

    // 2. Create new MeterData entry
    // We inherit technical specs from the previous entry to maintain continuity
    // unless they are explicitly overridden in 'new_data'.
    // The holder is inherited only when it is absent: an explicit `null` clears it.
    const member = new_data.member !== undefined ? new_data.member : await this.getHolder(latestMeterData, manager);
    // Same rule for the production fields: `null` is how a meter is switched to "no production"
    // (a consumer), so `??` would carry the old injection status / chain over to the new window.
    const injection_status = new_data.injection_status !== undefined ? new_data.injection_status : latestMeterData?.injection_status;
    const production_chain = new_data.production_chain !== undefined ? new_data.production_chain : latestMeterData?.production_chain;
    // The same rule for every optional field: absent = inherited, explicit null = empty. The same-day
    // merge above and the edit of a record to come (updateFutureMeterData) read null the same way.
    const inherit = <K extends "description" | "sampling_power" | "amperage" | "total_generating_capacity" | "grd">(key: K) =>
      new_data[key] !== undefined ? new_data[key] : latestMeterData?.[key];
    // The grd's provenance follows it: whenever the previous grd is carried over, so are its source
    // and version.
    const inherits_grd = new_data.grd === undefined;
    const meterData = manager.create(MeterData, {
      ...new_data, // properties from DTO (e.g. sharing_operation, start_date)
      meter: { EAN: ean },
      community: { id: internal_community_id },

      // Status logic: Use provided status, fallback to existing status (inheritance), or default to WAITING_GRD for new meters
      status: new_data.status ?? latestMeterData?.status ?? MeterDataStatus.WAITING_GRD,

      // Inherit technical fields from latest data if they are not provided in new_data
      description: inherit("description"),
      sampling_power: inherit("sampling_power"),
      amperage: inherit("amperage"),
      rate: new_data.rate ?? latestMeterData?.rate,
      client_type: new_data.client_type ?? latestMeterData?.client_type,
      member,
      injection_status,
      production_chain,
      total_generating_capacity: inherit("total_generating_capacity"),
      grd: inherit("grd"),
      grd_source: inherits_grd ? (latestMeterData?.grd_source ?? null) : new_data.grd_source,
      grd_data_version: inherits_grd ? (latestMeterData?.grd_data_version ?? null) : new_data.grd_data_version,
    });

    const saved = await manager.save(meterData);
    // The operation is NOT inherited (new_data is spread as-is): every caller states it.
    await this.recordMembership(
      internal_community_id,
      operationBefore,
      saved.sharing_operation?.id ?? null,
      saved,
      ean,
      "configuration",
      query_runner,
      already_authorised,
    );
    return saved;
  }

  /**
   * The configurations just before and just after a date on the meter's timeline, within the
   * caller's community, with their holder and operation.
   */
  async getMeterDataNeighbours(ean: string, start_date: string, query_runner?: QueryRunner): Promise<MeterDataNeighbours> {
    const manager = query_runner ? query_runner.manager : this.dataSource.manager;
    const community = { id: await this.authContext.getInternalCommunityId(query_runner) };
    const relations = { sharing_operation: true, member: true };
    return {
      previous: await manager.findOne(MeterData, {
        where: { meter: { EAN: ean }, community, start_date: LessThan(start_date) },
        order: { start_date: "DESC" },
        relations,
      }),
      next: await manager.findOne(MeterData, {
        where: { meter: { EAN: ean }, community, start_date: MoreThan(start_date) },
        order: { start_date: "ASC" },
        relations,
      }),
    };
  }

  /**
   * Edits a configuration in place, its start date included, and moves the end of the previous one
   * along with it. The caller has checked the dates against `neighbours`
   * (MeterService.updateFutureMeterData); the references are checked here, like every other write.
   *
   * `row` is loaded with its relations, so the changes are ASSIGNED: `manager.merge` would ignore an
   * explicit `null` there, and write a new holder's id into the loaded member.
   *
   * What was announced for the record is corrected as one correction (one `correction_id`), whether
   * the step it moves is still in a draft or already with the GRD or the regulator. The correction
   * covers the timeline from the previous record to its end: a later step of an operation whose
   * earlier step moved is taken back and announced again too (see membershipCorrection).
   *
   * With `known_entry`, the start of a meter already active in its operation is put right instead:
   * one event, nothing taken back (see knownEntryCorrection).
   */
  async updateFutureMeterData(
    row: MeterData,
    changes: FutureMeterDataChanges,
    neighbours: MeterDataNeighbours,
    query_runner?: QueryRunner,
    known_entry = false,
  ): Promise<MeterData> {
    const manager = query_runner ? query_runner.manager : this.dataSource.manager;
    const internal_community_id = await this.authContext.getInternalCommunityId(query_runner);
    const ean = row.meter.EAN;
    await this.assertReferencesInCommunity(ean, changes, internal_community_id, manager);
    // Read under the lock the check above holds, before the save: the record may move past its
    // former start, and it must not count among its own successors.
    const later = await this.recordsAfter(ean, row.start_date, internal_community_id, manager);

    const before = { ...row } as MeterData;
    const changed = Object.entries(withGrdProvenance(changes)).filter(([, value]) => value !== undefined);
    const saved = await manager.save(MeterData, Object.assign(row, Object.fromEntries(changed)));

    const { previous } = neighbours;
    if (previous && saved.start_date !== before.start_date) {
      // The previous configuration ends the day before this one starts, so it follows. One that
      // ended earlier on its own keeps its end, unless this one now starts before it.
      const followed = previous.end_date === addDaysISO(before.start_date, -1);
      if (followed || previous.end_date === null || previous.end_date >= saved.start_date) {
        await manager.update(MeterData, { id: previous.id }, { end_date: addDaysISO(saved.start_date, -1) });
      }
    }

    if (known_entry && saved.sharing_operation) {
      if (saved.start_date !== before.start_date) {
        const snapshot = { ...snapshotOf(ean, saved), effective_date: saved.start_date };
        const event = knownEntryCorrection(internal_community_id, saved.sharing_operation.id, snapshot, before.start_date, randomUUID());
        await this.recordCorrection([event], query_runner);
      }
      return saved;
    }
    await this.recordCorrection(
      membershipCorrection(
        internal_community_id,
        crossings(ean, [previous, before, ...later]),
        crossings(ean, [previous, saved, ...later]),
        { taken_back: "configuration_deleted", announced: "configuration" },
        randomUUID(),
      ),
      query_runner,
    );
    return saved;
  }

  /**
   * Re-derives the membership after a configuration of a meter was deleted (a scheduled change
   * undone, with or without reopening its predecessor) and records the difference, as one
   * correction (one `correction_id`), from the previous record to the end of the timeline.
   * `deleted` must carry its `sharing_operation` relation.
   */
  async recordMembershipAfterDeletion(deleted: MeterData, ean: string, query_runner?: QueryRunner): Promise<void> {
    const manager = query_runner ? query_runner.manager : this.dataSource.manager;
    const internal_community_id = await this.authContext.getInternalCommunityId(query_runner);
    // The timeline is read below: under the lock, for a caller that did not take it.
    await this.lockMeters([ean], internal_community_id, manager);
    const { previous } = await this.getMeterDataNeighbours(ean, deleted.start_date, query_runner);
    const later = await this.recordsAfter(ean, deleted.start_date, internal_community_id, manager);
    // A predecessor left closed before the deleted start no longer covers it: the meter is in no
    // operation from that date on.
    const covers = previous !== null && (previous.end_date === null || previous.end_date >= deleted.start_date);
    const uncovered = { ...(previous ?? deleted), sharing_operation: null, start_date: deleted.start_date } as MeterData;
    await this.recordCorrection(
      membershipCorrection(
        internal_community_id,
        crossings(ean, [previous, deleted, ...later]),
        crossings(ean, covers ? [previous, ...later] : [previous, uncovered, ...later]),
        { taken_back: "configuration_deleted", announced: "configuration_deleted" },
        randomUUID(),
      ),
      query_runner,
    );
  }

  /** The meter's records that start after `start_date`, oldest first, with their operation and holder. */
  private async recordsAfter(ean: string, start_date: string, community_id: number, manager: EntityManager): Promise<MeterData[]> {
    return manager.find(MeterData, {
      where: { meter: { EAN: ean }, community: { id: community_id }, start_date: MoreThan(start_date) },
      order: { start_date: "ASC" },
      relations: { sharing_operation: true, member: true },
    });
  }

  private async recordCorrection(events: OutboxEventInput[], query_runner?: QueryRunner): Promise<void> {
    for (const event of events) {
      await this.outbox.append(event, query_runner);
    }
  }

  private async recordMembership(
    id_community: number,
    before: number | null,
    after: number | null,
    row: MeterData,
    ean: string,
    reason: MeterMembershipReason,
    query_runner?: QueryRunner,
    already_authorised = false,
  ): Promise<void> {
    const snapshot = { ...snapshotOf(ean, row), effective_date: row.start_date };
    const events = membershipEvents(id_community, before, after, snapshot, reason, already_authorised);
    await this.recordCorrection(events, query_runner);
  }

  /**
   * Refuses a configuration that reaches outside the caller's community: a meter, holder or sharing
   * operation of another community. Both writers of meter data (addMeterData and
   * updateFutureMeterData) call it, so it covers every endpoint that writes one; each reports
   * "not found" so it doesn't reveal what exists elsewhere.
   */
  private async assertReferencesInCommunity(
    ean: string,
    new_data: DeepPartial<MeterData>,
    community_id: number,
    manager: EntityManager,
  ): Promise<void> {
    // The check locks the timeline too, for a caller that did not (lockTimelines).
    if ((await this.lockMeters([ean], community_id, manager)) === 0) {
      logger.warn({ operation: "addMeterData", ean }, "Meter not found in the caller's community");
      throw new AppError(METER_ERRORS.ADD_METER_DATA.METER_NOT_FOUND, 400);
    }
    const member_id = new_data.member?.id;
    if (member_id && !(await manager.exists(Member, { where: { id: member_id, community: { id: community_id } } }))) {
      logger.warn({ operation: "addMeterData", ean, member_id }, "Member not found in the caller's community");
      throw new AppError(METER_ERRORS.ADD_METER_DATA.MEMBER_NOT_FOUND, 400);
    }
    const sharing_operation_id = new_data.sharing_operation?.id;
    if (sharing_operation_id && !(await manager.exists(SharingOperation, { where: { id: sharing_operation_id, community: { id: community_id } } }))) {
      logger.warn({ operation: "addMeterData", ean, sharing_operation_id }, "Sharing operation not found in the caller's community");
      throw new AppError(METER_ERRORS.ADD_METER_DATA.SHARING_OPERATION_NOT_FOUND, 400);
    }
  }

  /**
   * The holder of a configuration, loaded on its own. `addMeterData` fetches the latest row without
   * relations on purpose: its same-day branch merges into that row, and TypeORM's merge ignores an
   * explicit `null` for a relation that is already loaded (so a holder could no longer be cleared).
   */
  private async operationOf(meterData: MeterData | null, manager: EntityManager): Promise<number | null> {
    if (!meterData) return null;
    const withOperation = await manager.findOne(MeterData, { where: { id: meterData.id }, relations: { sharing_operation: true } });
    return withOperation?.sharing_operation?.id ?? null;
  }

  private async getHolder(meterData: MeterData | null, manager: EntityManager): Promise<Member | null> {
    if (!meterData) return null;
    const withHolder = await manager.findOne(MeterData, { where: { id: meterData.id }, relations: { member: true } });
    return withHolder?.member ?? null;
  }

  /**
   * The open records (`openRecords` in src/shared/meter/completeness.ts: not ended today) of each
   * meter, with their holder, in the caller's community: what a list needs to judge its rows'
   * `missing_fields`. One query for a whole page. A meter that has none is absent from the map.
   */
  async getOpenRecords(eans: string[], query_runner?: QueryRunner): Promise<Map<string, MeterData[]>> {
    const result = new Map<string, MeterData[]>();
    if (eans.length === 0) return result;
    const manager = query_runner ? query_runner.manager : this.dataSource.manager;
    const internal_community_id = await this.authContext.getInternalCommunityId(query_runner);
    const rows = await manager
      .createQueryBuilder(MeterData, "md")
      .leftJoin("md.meter", "ref_meter")
      .addSelect("ref_meter.EAN")
      .leftJoinAndSelect("md.member", "ref_member")
      .where("md.meter IN (:...eans)", { eans })
      .andWhere("md.community = :community_id", { community_id: internal_community_id })
      .andWhere("(md.end_date IS NULL OR md.end_date >= CAST(:today AS date))", { today: appTodayISO() })
      .orderBy("md.start_date", "ASC")
      .addOrderBy("md.id", "ASC")
      .getMany();
    for (const row of rows) {
      const records = result.get(row.meter.EAN);
      if (records) records.push(row);
      else result.set(row.meter.EAN, [row]);
    }
    return result;
  }

  /**
   * Fills empty fields of a record in place, without creating a period: `PATCH /meters/data/complete`.
   * The caller locked the timeline and checked that each field was empty. No membership event: the
   * operation and the dates do not change.
   */
  async completeMeterDataRecord(ean: string, id_meter_data: number, changes: FutureMeterDataChanges, query_runner?: QueryRunner): Promise<void> {
    const manager = query_runner ? query_runner.manager : this.dataSource.manager;
    const internal_community_id = await this.authContext.getInternalCommunityId(query_runner);
    await this.assertReferencesInCommunity(ean, changes, internal_community_id, manager);
    const values = Object.fromEntries(Object.entries(withGrdProvenance(changes)).filter(([, value]) => value !== undefined));
    if (Object.keys(values).length === 0) return;
    await manager.update(MeterData, { id: id_meter_data, community: { id: internal_community_id } }, values as QueryDeepPartialEntity<MeterData>);
  }

  /**
   * Whether an EAN is already registered, in ANY community — deliberately unscoped: the EAN is the
   * meter table's primary key, so a meter can exist only once platform-wide. Creating a meter must
   * be refused when another community holds it; otherwise `save()` would load that row by its key
   * and silently move it (and its whole history) into the caller's community.
   */
  async isEanRegistered(ean: string, query_runner?: QueryRunner): Promise<boolean> {
    const manager = query_runner ? query_runner.manager : this.dataSource.manager;
    return manager.exists(Meter, { where: { EAN: ean } });
  }

  async areMetersInCommunity(eans: string[], query_runner?: QueryRunner): Promise<boolean> {
    return (await this.lockTimelines(eans, query_runner)) === eans.length;
  }

  async lockTimelines(eans: string[], query_runner?: QueryRunner): Promise<number> {
    const manager = query_runner ? query_runner.manager : this.dataSource.manager;
    const internal_community_id = await this.authContext.getInternalCommunityId(query_runner);
    return this.lockMeters(eans, internal_community_id, manager);
  }

  /**
   * ORDER BY makes two bulk writers take their locks in the same order, so neither waits for the
   * other. NO KEY UPDATE rather than UPDATE: it keeps out another writer of the timeline, not the
   * foreign-key check of every row that names the meter (a consumption import would then hold it,
   * or wait for it, for thousands of readings).
   */
  private async lockMeters(eans: string[], community_id: number, manager: EntityManager): Promise<number> {
    if (eans.length === 0) return 0;
    const locked: unknown[] = await manager.query(
      "SELECT ean FROM meter WHERE ean = ANY($1::varchar[]) AND id_community = $2 ORDER BY ean FOR NO KEY UPDATE",
      [eans, community_id],
    );
    return locked.length;
  }

  async getLastMeterData(ean: string, query_runner?: QueryRunner): Promise<MeterData | null> {
    const manager = query_runner ? query_runner.manager : this.dataSource.manager;
    const internal_community_id = await this.authContext.getInternalCommunityId(query_runner);
    return manager.findOne(MeterData, {
      where: { meter: { EAN: ean }, community: { id: internal_community_id } },
      order: { start_date: "DESC" },
      relations: ["sharing_operation", "member"],
    });
  }

  /**
   * Counts the meter configurations of a member that are currently "active": their record is
   * effective now (start_date <= now < end_date) and their status is anything other than INACTIVE.
   * Used to block member deactivation/deletion while live meters are still attached.
   * Counted within the caller's community only, so the answer reveals nothing about another
   * community's members.
   */
  async countActiveMeterDataForMember(memberId: number, query_runner?: QueryRunner): Promise<number> {
    const manager = query_runner ? query_runner.manager : this.dataSource.manager;
    const internal_community_id = await this.authContext.getInternalCommunityId(query_runner);
    const now = appTodayISO();
    return manager
      .createQueryBuilder(MeterData, "md")
      .where("md.member = :memberId", { memberId })
      .andWhere("md.community = :community_id", { community_id: internal_community_id })
      .andWhere("md.status != :inactive", { inactive: MeterDataStatus.INACTIVE })
      .andWhere("md.start_date <= :now", { now })
      .andWhere("(md.end_date IS NULL OR md.end_date >= :now)", { now })
      .getCount();
  }

  getMeter(id: string, query_runner?: QueryRunner): Promise<Meter | null> {
    const manager = query_runner ? query_runner.manager : this.dataSource.manager;
    let qb = manager.createQueryBuilder(Meter, "meter");

    withCommunityScope(qb, "meter");

    // andWhere, not where: `.where()` would replace the community condition the scope just added.
    qb = qb
      .andWhere("meter.EAN = :ean", { ean: id })
      .leftJoinAndSelect("meter.address", "address")
      // Fetch ALL meter data history for the detail view
      .leftJoinAndSelect("meter.meter_data", "meter_data")
      .leftJoinAndSelect("meter_data.member", "member")
      .leftJoinAndSelect("meter_data.sharing_operation", "sharing_operation")
      // Order by start_date DESC so active/future is usually first, history follows
      .addOrderBy("meter_data.start_date", "DESC");

    return qb.getOne();
  }

  getMetersList(query: MeterPartialQuery, query_runner?: QueryRunner): Promise<[Meter[], number]> {
    const manager = query_runner ? query_runner.manager : this.dataSource.manager;
    let qb = manager.createQueryBuilder(Meter, "meter");

    // 1. Scope
    withCommunityScope(qb, "meter");

    // 2. Joins
    // Join Address for filtering/display
    qb.leftJoinAndSelect("meter.address", "address");

    // Join ONLY the active MeterData to allow filtering by current status/holder/sharing
    // 'active_data' alias is used in the filters above
    const now = appTodayISO();

    qb.leftJoinAndSelect(
      "meter.meter_data",
      "active_data",
      `
        active_data.start_date <= :now
        AND (
          active_data.end_date IS NULL
          OR active_data.end_date >= :now
        )
        `,
      { now },
    );
    // The holder of the window in force, for the list's Holder column and the
    // live-data device picker. Many-to-one on a window already joined: at most
    // one row per window, so neither the page nor the count moves. Same alias as
    // getMetersMap. A join only, never a .where(): withCommunityScope's
    // condition must stay in the WHERE.
    qb.leftJoinAndSelect("active_data.member", "holder");
    // 3. Apply Filters
    qb = applyFilters(this.meterFilters, qb, query);
    // 4. Pagination
    const take = query.limit;
    const skip = (query.page - 1) * take;

    // Ordering (Default by EAN if not specified)
    qb.orderBy("meter.EAN", "ASC");

    return qb.skip(skip).take(take).getManyAndCount();
  }

  /**
   * Plottable meters for the map, plus how many matched the filters overall.
   *
   * Two statements on purpose. The first counts everything the filters match,
   * geocoded or not, so the caller can report "812 of 1204 plotted"; the second
   * fetches only the rows that have coordinates. Doing it in one pass would
   * force a conditional aggregate and still not give the caller a truncation
   * signal.
   *
   * Coincident meters are NOT collapsed here: two flats in one building are two
   * EANs and the popup must list both. Grouping is the UI's job.
   *
   * @returns [rows (up to take), total_plottable, total_matching]
   */
  async getMetersMap(query: MeterMapQuery, take: number, query_runner?: QueryRunner): Promise<[Meter[], number, number, number]> {
    const manager = query_runner ? query_runner.manager : this.dataSource.manager;
    const now = appTodayISO();

    const build = (): SelectQueryBuilder<Meter> => {
      let qb = manager.createQueryBuilder(Meter, "meter");
      withCommunityScope(qb, "meter");
      qb.leftJoinAndSelect("meter.address", "address");
      qb.leftJoinAndSelect(
        "meter.meter_data",
        "active_data",
        `
        active_data.start_date <= :now
        AND (
          active_data.end_date IS NULL
          OR active_data.end_date >= :now
        )
        `,
        { now },
      );
      qb = applyFilters(this.meterFilters, qb, query);
      return qb;
    };

    const total_matching = await build().getCount();

    const qb = build();
    // The popup labels the holder and the operation. The holder is joined
    // exactly as in getMetersList; the operation is selected only here.
    qb.leftJoinAndSelect("active_data.member", "holder");
    qb.leftJoinAndSelect("active_data.sharing_operation", "operation");
    qb.andWhere("address.latitude IS NOT NULL");
    qb.orderBy("meter.EAN", "ASC");

    // take + 1: one row past the cap is how truncation is detected without a
    // second COUNT.
    const [rows, total_plottable] = await qb.take(take + 1).getManyAndCount();

    // Counted server-side rather than derived from `rows`: the result is capped,
    // so a client-side count would silently under-report on a large community.
    const approximate = await build().andWhere("address.geo_precision >= :approx", { approx: AddressGeoPrecision.MUNICIPALITY }).getCount();

    return [rows, total_plottable, total_matching, approximate];
  }

  async getMeterConsumptions(ean: string, query: MeterConsumptionQuery, query_runner?: QueryRunner): Promise<MeterConsumption[]> {
    const manager = query_runner ? query_runner.manager : this.dataSource.manager;
    const internal_community_id = await this.authContext.getInternalCommunityId(query_runner);

    let qb = manager.createQueryBuilder(MeterConsumption, "consumption");

    // Scope to community and specific meter EAN
    qb = qb.where("consumption.meter = :ean", { ean }).andWhere("consumption.community = :commId", { commId: internal_community_id });

    if (query.date_start) {
      qb = qb.andWhere(`(consumption.timestamp AT TIME ZONE '${CONSUMPTION_TIMEZONE}')::date >= CAST(:dateStart AS date)`, {
        dateStart: toCalendarDateString(query.date_start),
      });
    }
    if (query.date_end) {
      qb = qb.andWhere(`(consumption.timestamp AT TIME ZONE '${CONSUMPTION_TIMEZONE}')::date <= CAST(:dateEnd AS date)`, {
        dateEnd: toCalendarDateString(query.date_end),
      });
    }

    qb = qb.orderBy("consumption.timestamp", "ASC");

    return qb.getMany();
  }
  async createMeter(meterDto: CreateMeterDTO, query_runner?: QueryRunner): Promise<Meter> {
    const manager = query_runner ? query_runner.manager : this.dataSource.manager;
    const internal_community_id = await this.authContext.getInternalCommunityId(query_runner);

    // 1. Create the Address, when there is one: a meter may be recorded without it (NULL).
    // Using manager.create allows TypeORM to handle the DTO structure for Address
    const savedAddress = meterDto.address ? await manager.save(addressWithPin(manager, meterDto.address)) : null;

    // 2. Create Physical Meter
    const meter = manager.create(Meter, {
      EAN: meterDto.EAN,
      meter_number: meterDto.meter_number ?? null,
      tarif_group: meterDto.tarif_group,
      phases_number: meterDto.phases_number ?? null,
      reading_frequency: meterDto.reading_frequency,
      address: savedAddress,
      community: { id: internal_community_id },
    });
    return manager.save(meter);
  }

  async deleteMeter(id: string, query_runner?: QueryRunner): Promise<DeleteResult> {
    const manager = query_runner ? query_runner.manager : this.dataSource.manager;
    const internal_community_id = await this.authContext.getInternalCommunityId(query_runner);
    // The configuration history goes with the meter (ON DELETE CASCADE): if it was in an operation,
    // that operation loses it today.
    const latest = await manager.findOne(MeterData, {
      where: { meter: { EAN: id }, community: { id: internal_community_id } },
      order: { start_date: "DESC" },
      relations: { sharing_operation: true, member: true },
    });
    const result = await manager.delete(Meter, {
      EAN: id,
      community: { id: internal_community_id },
    });
    if (result.affected === 1 && latest?.sharing_operation) {
      await this.recordMembership(
        internal_community_id,
        latest.sharing_operation.id,
        null,
        { ...latest, start_date: appTodayISO() } as MeterData,
        id,
        "meter_deleted",
        query_runner,
      );
    }
    return result;
  }

  async updateMeter(
    EAN: string,
    changes: MeterChanges,
    query_runner?: QueryRunner,
  ): Promise<{ result: UpdateResult; address_id: number | null | undefined }> {
    const manager = query_runner ? query_runner.manager : this.dataSource.manager;
    const internal_community_id = await this.authContext.getInternalCommunityId(query_runner);
    const values: QueryDeepPartialEntity<Meter> = {};
    if (changes.meter_number !== undefined) values.meter_number = changes.meter_number;
    if (changes.phases_number !== undefined) values.phases_number = changes.phases_number;
    if (changes.tarif_group !== undefined) values.tarif_group = changes.tarif_group;
    if (changes.reading_frequency !== undefined) values.reading_frequency = changes.reading_frequency;
    // A new address is a NEW row: an address row may be shared, and editing it in place would move
    // every meter and member at it. Null clears the meter's address.
    let address_id: number | null | undefined = undefined;
    if (changes.address === null) {
      values.address = null;
      address_id = null;
    } else if (changes.address !== undefined) {
      const savedAddress = await manager.save(addressWithPin(manager, changes.address));
      values.address = savedAddress;
      address_id = savedAddress.id;
    }
    const result = await manager.update(Meter, { EAN, community: { id: internal_community_id } }, values);
    return { result, address_id };
  }
  /**
   * Repoint a meter at a new address, touching nothing else.
   *
   * The full `updateMeter` is a REPLACE: it also writes meter_number,
   * tarif_group, phases_number and reading_frequency, none of which the list
   * row carries. Repairing an address through it would mean fetching every
   * meter first just to echo its configuration back, and any field the caller
   * got wrong would silently overwrite the real one.
   */
  async updateMeterAddress(
    EAN: string,
    new_address: CreateAddressDTO,
    query_runner?: QueryRunner,
  ): Promise<{ result: UpdateResult; address_id: number }> {
    const manager = query_runner ? query_runner.manager : this.dataSource.manager;
    const internal_community_id = await this.authContext.getInternalCommunityId(query_runner);
    const address = addressWithPin(manager, new_address);
    const savedAddress = await manager.save(address);
    const result = await manager.update(Meter, { EAN, community: { id: internal_community_id } }, { address: savedAddress });
    return { result, address_id: savedAddress.id };
  }

  async getMeterData(id: number, query_runner?: QueryRunner): Promise<MeterData | null> {
    const manager = query_runner ? query_runner.manager : this.dataSource.manager;
    const internal_community_id = await this.authContext.getInternalCommunityId(query_runner);

    return manager.findOne(MeterData, {
      where: { id, community: { id: internal_community_id } },
      // meter: the service reads its EAN; sharing_operation and member: deleting or editing the row
      // can take the meter out of its operation, which is recorded as a membership event.
      relations: ["meter", "sharing_operation", "member"],
    });
  }
  async activePreviousInactiveMeterData(
    ean: string,
    previous_start_date: string,
    previous_end_date?: string | null,
    query_runner?: QueryRunner,
  ): Promise<UpdateResult> {
    const manager = query_runner ? query_runner.manager : this.dataSource.manager;
    const internal_community_id = await this.authContext.getInternalCommunityId(query_runner);

    /**
     * Logic: Find the record for this meter where its end_date
     * matches the start_date of the record we just removed.
     */
    const prevEndDate = addDaysISO(previous_start_date, -1);
    const previousRecord = await manager.findOne(MeterData, {
      where: {
        meter: { EAN: ean },
        community: { id: internal_community_id },
        end_date: prevEndDate,
      },
    });

    if (!previousRecord) {
      // If no direct predecessor exists, we return an empty update result
      return { affected: -1, raw: [], generatedMaps: [] };
    }

    // Update the predecessor to "inherit" the deleted record's end_date
    return manager.update(
      MeterData,
      { id: previousRecord.id },
      {
        end_date: previous_end_date,
      },
    );
  }

  deleteMeterData(meter_data: MeterData, query_runner?: QueryRunner): Promise<MeterData> {
    const manager = query_runner ? query_runner.manager : this.dataSource.manager;
    return manager.remove(meter_data);
  }

  private async getSharingOperationCommunityId(id_sharing: number, manager: typeof AppDataSource.manager): Promise<number> {
    const sharingOp = await manager.findOne(SharingOperation, {
      where: { id: id_sharing },
      relations: ["community"],
    });
    if (!sharingOp?.community?.id) {
      throw new AppError(SHARING_OPERATION_ERRORS.GET_SHARING_OPERATION.SHARING_OPERATION_NOT_FOUND, 400);
    }
    return sharingOp.community.id;
  }
}

/**
 * grd_source and grd_data_version describe the grd next to them, so the three move as one: a grd
 * that is sent brings its own provenance (none sent = null, "origin unknown"), and a grd that is not
 * sent leaves the stored provenance alone. A provenance sent without a grd would otherwise relabel a
 * value it does not describe.
 */
function withGrdProvenance<T extends DeepPartial<MeterData>>(data: T): T {
  const grd_sent = data.grd !== undefined;
  // An emptied grd has no provenance: there is nothing left for it to describe.
  const described = grd_sent && data.grd !== null;
  return {
    ...data,
    grd_source: grd_sent ? (described ? (data.grd_source ?? null) : null) : undefined,
    grd_data_version: grd_sent ? (described ? (data.grd_data_version ?? null) : null) : undefined,
  };
}

/** What a membership event says of the configuration it comes from. */
function snapshotOf(ean: string, row: MeterData): Omit<MembershipSnapshot, "effective_date"> {
  return {
    ean,
    id_member: row.member?.id ?? null,
    grd: row.grd ?? null,
    injection_status: row.injection_status ?? null,
    status: row.status ?? null,
  };
}

/**
 * The operation changes along consecutive configurations of a meter, in chronological order, each
 * loaded with its `sharing_operation` and `member`. The first one is where the stretch starts from
 * (null = nothing before); a null further on is skipped.
 */
function crossings(ean: string, rows: (MeterData | null)[]): MembershipCrossing[] {
  let from = rows[0];
  const result: MembershipCrossing[] = [];
  for (const row of rows.slice(1)) {
    if (row === null) continue;
    result.push({
      date: row.start_date,
      before: from?.sharing_operation?.id ?? null,
      after: row.sharing_operation?.id ?? null,
      entering: snapshotOf(ean, row),
      leaving: snapshotOf(ean, from ?? row),
    });
    from = row;
  }
  return result;
}

/**
 * Build an Address entity from a submitted DTO, stamping a supplied coordinate.
 *
 * `manager.create(Address, dto)` copies `latitude`/`longitude` but leaves
 * `geo_precision` NULL, and a coordinate with no precision is not a usable pin:
 * the map cannot tell a rooftop from a commune centre, and the repair queue —
 * which treats NULL precision as "not located" — would hand the meter straight
 * back to the operator who just fixed it.
 *
 * MANUAL, matching `AddressRepository.addAddress`: the user chose this point,
 * whether by picking it from the register or by hand, and no later batch should
 * overwrite it.
 */
function addressWithPin(manager: EntityManager, dto: CreateAddressDTO): Address {
  const has_pin = dto.latitude !== undefined && dto.longitude !== undefined;
  return manager.create(Address, {
    ...dto,
    // A blank box is no box: NULL, as AddressRepository.addAddress stores it, never "".
    supplement: dto.supplement?.trim() || undefined,
    geo_precision: has_pin ? AddressGeoPrecision.MANUAL : null,
    geo_source: has_pin ? "manual" : null,
    geocoded_at: has_pin ? new Date() : null,
    geocode_status: has_pin ? AddressGeocodeStatus.OK : AddressGeocodeStatus.NEVER,
  });
}
