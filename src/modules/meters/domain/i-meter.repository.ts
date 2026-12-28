import type { Meter, MeterConsumption, MeterData } from "./meter.models.js";
import type { DeleteResult, QueryRunner, UpdateResult } from "typeorm";
import type { CreateAddressDTO } from "../../../shared/address/address.dtos.js";
import type { CreateMeterDTO, MeterConsumptionQuery, MeterMapQuery, MeterPartialQuery } from "../api/meter.dtos.js";
import type { ReadingFrequency, TarifGroup } from "../shared/meter.types.js";

/** The configurations just before and just after one on a meter's timeline. */
export interface MeterDataNeighbours {
  previous: MeterData | null;
  next: MeterData | null;
}

/**
 * What an edit writes on a meter itself: undefined = unchanged, null = cleared (the optional fields).
 * An address is written as a new row (null = the meter has none).
 */
export interface MeterChanges {
  meter_number?: string | null;
  phases_number?: number | null;
  tarif_group?: TarifGroup;
  reading_frequency?: ReadingFrequency;
  address?: CreateAddressDTO | null;
}

/** What may change on an edited configuration: undefined = unchanged, null = cleared. */
export type FutureMeterDataChanges = Partial<Omit<MeterData, "id" | "meter" | "community" | "created_at" | "updated_at">>;

export interface IMeterRepository {
  addMeterConsumptions(id_sharing: number, consumptions: (Partial<MeterConsumption> & { ean: string })[], query_runner?: QueryRunner): Promise<void>;
  /**
   * Adds a configuration at the end of the meter's timeline. `already_authorised`: the GRD already
   * knows the meter in the operation it enters, which the membership event then says.
   */
  addMeterData(ean: string, new_data: Partial<MeterData>, query_runner?: QueryRunner, already_authorised?: boolean): Promise<MeterData>;
  /** Whether the EAN exists in ANY community (EANs are globally unique); for duplicate checks only. */
  isEanRegistered(ean: string, query_runner?: QueryRunner): Promise<boolean>;
  /**
   * Whether every EAN is a meter of the caller's community. Inside a transaction it also locks their
   * timelines ({@link lockTimelines}): the sharing-operation writers call it before they read what
   * they change.
   */
  areMetersInCommunity(eans: string[], query_runner?: QueryRunner): Promise<boolean>;
  /**
   * Makes the caller's transaction the only writer of these meters' configurations until it ends.
   * Call it BEFORE reading the timeline to change: what was read earlier may be gone. Meters outside
   * the caller's community are ignored.
   *
   * @returns how many of them the community holds.
   */
  lockTimelines(eans: string[], query_runner?: QueryRunner): Promise<number>;
  getLastMeterData(ean: string, query_runner?: QueryRunner): Promise<MeterData | null>;
  countActiveMeterDataForMember(memberId: number, query_runner?: QueryRunner): Promise<number>;
  getMetersList(query: MeterPartialQuery, query_runner?: QueryRunner): Promise<[Meter[], number]>;

  /**
   * Plottable meters for the map plus the counters the UI needs to be honest
   * about coverage.
   *
   * @param take - Hard cap; the implementation fetches take+1 so the caller can
   *   detect truncation without a second COUNT.
   * @returns [rows, total_plottable, total_matching]
   */
  getMetersMap(query: MeterMapQuery, take: number, query_runner?: QueryRunner): Promise<[Meter[], number, number, number]>;
  getMeter(id: string, query_runner?: QueryRunner): Promise<Meter | null>;
  getMeterConsumptions(ean: string, query: MeterConsumptionQuery, query_runner?: QueryRunner): Promise<MeterConsumption[]>;
  createMeter(new_meter: CreateMeterDTO, query_runner?: QueryRunner): Promise<Meter>;
  deleteMeter(id: string, query_runner?: QueryRunner): Promise<DeleteResult>;
  /**
   * Writes the given fields of a meter of the caller's community; an omitted one is unchanged.
   * An address is written as a freshly saved row, never by editing the old one.
   *
   * Returns the new address id alongside the UpdateResult so the caller can
   * geocode it (null when the address was cleared, undefined when it was not
   * touched). Without that, the service would have to re-read the meter just
   * to learn the id of a row this method already had in hand.
   */
  updateMeter(
    EAN: string,
    changes: MeterChanges,
    query_runner?: QueryRunner,
  ): Promise<{ result: UpdateResult; address_id: number | null | undefined }>;
  /**
   * The open records (not ended today, src/shared/meter/completeness.ts) of each of these meters,
   * with their holder, in the caller's community, by EAN, oldest first. A meter that has none is absent.
   */
  getOpenRecords(eans: string[], query_runner?: QueryRunner): Promise<Map<string, MeterData[]>>;
  /**
   * Fills fields of a record in place, without creating a period (`PATCH /meters/data/complete`).
   * The caller locked the timeline and checked that each field was empty.
   */
  completeMeterDataRecord(ean: string, id_meter_data: number, changes: FutureMeterDataChanges, query_runner?: QueryRunner): Promise<void>;
  /**
   * Repoint a meter at a new address, touching no other meter field.
   *
   * Separate from {@link updateMeter}, which is a REPLACE and also writes
   * meter_number, tarif_group, phases_number and reading_frequency — none of
   * which the meters LIST carries. Repairing an address through it would mean
   * refetching every meter just to echo its configuration back.
   */
  updateMeterAddress(EAN: string, new_address: CreateAddressDTO, query_runner?: QueryRunner): Promise<{ result: UpdateResult; address_id: number }>;
  getMeterData(id: number, query_runner?: QueryRunner): Promise<MeterData | null>;
  deleteMeterData(meter_data: MeterData, query_runner?: QueryRunner): Promise<MeterData>;
  activePreviousInactiveMeterData(
    ean: string,
    previous_start_date: string,
    previous_end_date?: string | null,
    query_runner?: QueryRunner,
  ): Promise<UpdateResult>;
  /** The configurations around `start_date` on the meter's timeline, within the caller's community. */
  getMeterDataNeighbours(ean: string, start_date: string, query_runner?: QueryRunner): Promise<MeterDataNeighbours>;
  /**
   * Edits a configuration in place, start date included: the previous one's end follows, and the
   * operation changes already announced are corrected in the outbox, on the caller's transaction, as
   * one correction: every event of it carries the same `correction_id`.
   * `row` comes from {@link getMeterData}; the caller has checked the dates against `neighbours`.
   * `known_entry`: the row is where a meter already active in its operation entered it, from no
   * other one, so moving its start notifies nobody (`knownEntryCorrection`).
   */
  updateFutureMeterData(
    row: MeterData,
    changes: FutureMeterDataChanges,
    neighbours: MeterDataNeighbours,
    query_runner?: QueryRunner,
    known_entry?: boolean,
  ): Promise<MeterData>;
  /**
   * Records the operation membership change caused by deleting one of a meter's configurations
   * (in the outbox, on the caller's transaction), as one correction: every event of it carries the
   * same `correction_id`. Call it AFTER the predecessor was reopened, if it was. `deleted` must
   * carry its `sharing_operation` relation.
   */
  recordMembershipAfterDeletion(deleted: MeterData, ean: string, query_runner?: QueryRunner): Promise<void>;
}
