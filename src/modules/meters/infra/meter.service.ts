import type { IMeterService } from "../domain/i-meter.service.js";
import { inject, injectable } from "inversify";
import { AppDataSource } from "../../../shared/database/database.connector.js";
import type { FutureMeterDataChanges, IMeterRepository, MeterChanges, MeterDataNeighbours } from "../domain/i-meter.repository.js";
import {
  CompleteMeterDataDTO,
  CreateMeterDTO,
  DeactivateMeterDTO,
  DeleteFutureMeterDataDTO,
  MeterConsumptionDTO,
  MeterConsumptionQuery,
  MeterMapDTO,
  MeterAddressInputDTO,
  MeterMapQuery,
  MeterOwnFieldsRulesDTO,
  MeterPartialQuery,
  MetersDTO,
  PartialMeterDTO,
  PatchMeterDataDTO,
  UpdateFutureMeterDataDTO,
  UpdateMeterAddressDTO,
  UpdateMeterDTO,
} from "../api/meter.dtos.js";
import { Pagination } from "../../../shared/dtos/ApiResponses.js";
import { Meter, MeterData } from "../domain/meter.models.js";
import { toMeterConsumptionDTO, toMeterDTO, toMeterMapPointDTO, toMeterPartialDTO } from "../shared/to_dto.js";
import logger from "../../../shared/monitor/logger.js";
import { AppError } from "../../../shared/middlewares/error.middleware.js";
import * as xlsx from "xlsx";
import type { QueryRunner } from "typeorm";
import { Transactional } from "../../../shared/transactional/transaction.uow.js";
import { METER_ERRORS, withDate, withField } from "../shared/meter.errors.js";
import { isAppErrorLike } from "../../../shared/errors/isAppError.js";
import { Member } from "../../members/domain/member.models.js";
import { SharingOperation } from "../../sharing_operations/domain/sharing_operation.models.js";
import type { IAuditLogService } from "../../audit_log/domain/i-audit-log.service.js";
import { AUDIT_ACTIONS } from "../../audit_log/domain/audit-log.actions.js";
import { METER_MAP_MAX_POINTS, MeterDataStatus } from "../shared/meter.types.js";
import type { IGeocodingService } from "../../geocoding/domain/i-geocoding.service.js";
import { toGeocodeRequest } from "../../geocoding/infra/geocoding.service.js";
import type { IRegulatoryRepository } from "../../regulatory/domain/i-regulatory.repository.js";
import { RegulatoryStatus, RegulatorySubjectType } from "../../regulatory/domain/regulatory-link-status.models.js";
import { appTodayISO } from "../../../shared/utils/date.utils.js";
import { CreateAddressDTO } from "../../../shared/address/address.dtos.js";
import type { Address } from "../../../shared/address/address.models.js";
import { isAddressBlank, openRecords } from "../../../shared/meter/completeness.js";
import { comparable, validateChangedFields } from "../shared/validate-changes.js";

/** The fields of an address as an edit sends them, for the rules of a creation. Blank optional parts are left out. */
function toCreateAddress(sent: MeterAddressInputDTO): CreateAddressDTO {
  const optional = (value: string | null | undefined): string | undefined => value?.trim() || undefined;
  return {
    street: sent.street ?? "",
    number: sent.number ?? "",
    postcode: sent.postcode ?? "",
    city: sent.city ?? "",
    supplement: optional(sent.supplement),
    country: optional(sent.country),
    best_address_id: optional(sent.best_address_id),
    latitude: sent.latitude ?? undefined,
    longitude: sent.longitude ?? undefined,
  };
}

/**
 * Whether an address sent by an edit is the one stored: same postal parts, and no country, register
 * id or pin that differs. Then the meter keeps its address row, and no geocoding runs.
 */
function sameAddress(sent: MeterAddressInputDTO | CreateAddressDTO, stored: Address): boolean {
  const same = (a: unknown, b: unknown): boolean => comparable(a) === comparable(b);
  const unsentOrSame = (a: unknown, b: unknown): boolean => a === undefined || a === null || same(a, b);
  return (
    same(sent.street, stored.street) &&
    same(sent.number, stored.number) &&
    same(sent.postcode, stored.postcode) &&
    same(sent.city, stored.city) &&
    same(sent.supplement, stored.supplement) &&
    unsentOrSame(sent.country, stored.country) &&
    unsentOrSame(sent.best_address_id, stored.best_address_id) &&
    unsentOrSame(sent.latitude, stored.latitude) &&
    unsentOrSame(sent.longitude, stored.longitude)
  );
}

/** The fields of a record `PATCH /meters/data/complete` fills. */
type CompletableRecordField =
  | "grd"
  | "injection_status"
  | "production_chain"
  | "total_generating_capacity"
  | "sampling_power"
  | "amperage"
  | "description";

/** A power, an amperage or a capacity nobody filled in: NULL, or the 0 the meter forms used to send for it. */
const isNumberEmpty = (value: number | null | undefined): boolean => value === null || value === undefined || value <= 0;
const isTextEmpty = (value: string | null | undefined): boolean => (value ?? "").trim() === "";

/**
 * Service implementation for managing meters.
 * Handles creation, update, deletion, retrieval, and consumption data management.
 */
@injectable()
export class MeterService implements IMeterService {
  constructor(
    @inject("MeterRepository") private meterRepository: IMeterRepository,
    @inject("AppDataSource") private readonly dataSource: typeof AppDataSource,
    @inject("AuditLogService") private readonly auditLogService: IAuditLogService,
    @inject("GeocodingService") private readonly geocodingService: IGeocodingService,
    @inject("RegulatoryRepository") private readonly regulatoryRepository: IRegulatoryRepository,
  ) {}

  /**
   * Creates a new meter including its physical properties and initial configuration.
   * @param new_meter - DTO with meter details.
   * @param query_runner - Database transaction runner.
   * @throws AppError if meter already exists or DB error.
   */
  @Transactional()
  async addMeter(new_meter: CreateMeterDTO, query_runner?: QueryRunner): Promise<void> {
    // 1. Check if meter exists (EAN Uniqueness) — in ANY community: the EAN is globally unique, and a
    // community-scoped lookup would let `createMeter` take over another community's meter.
    if (await this.meterRepository.isEanRegistered(new_meter.EAN, query_runner)) {
      logger.warn({ operation: "addMeter", ean: new_meter.EAN }, "Meter already exists");
      throw new AppError(METER_ERRORS.ADD_METER.ALREADY_EXIST, 409);
    }

    try {
      // 2. Create Physical Meter & Address
      const created = await this.meterRepository.createMeter(new_meter, query_runner);

      // 3. Add Initial Configuration (MeterData)
      // We map the flat DTO structure to the entity structure expected by addMeterData
      const initial = new_meter.initial_data;

      await this.meterRepository.addMeterData(
        new_meter.EAN,
        {
          start_date: initial.start_date,
          end_date: initial.end_date ?? null,
          status: initial.status,
          rate: initial.rate,
          client_type: initial.client_type,
          description: initial.description,
          sampling_power: initial.sampling_power,
          amperage: initial.amperage,
          grd: initial.grd,
          grd_source: initial.grd_source,
          grd_data_version: initial.grd_data_version,
          injection_status: initial.injection_status,
          production_chain: initial.production_chain,
          total_generating_capacity: initial.total_generating_capacity,
          member: initial.member_id ? ({ id: initial.member_id } as Member) : null,
          sharing_operation: initial.sharing_operation_id ? ({ id: initial.sharing_operation_id } as SharingOperation) : null,
        },
        query_runner,
      );
      await this.auditLogService.log(
        {
          action: AUDIT_ACTIONS.METER_CREATED,
          entity_type: "meter",
          entity_id: new_meter.EAN,
          payload: {
            EAN: new_meter.EAN,
            meter_number: new_meter.meter_number ?? null,
            tarif_group: new_meter.tarif_group,
            phases_number: new_meter.phases_number ?? null,
            reading_frequency: new_meter.reading_frequency,
            initial_status: new_meter.initial_data.status,
            member_id: new_meter.initial_data.member_id ?? null,
          },
        },
        query_runner,
      );

      // 4. Put the meter on the map. Best-effort by contract: the "inline"
      // chain never leaves the process, the service swallows its own failures,
      // and the coordinate write is wrapped in a SAVEPOINT — so nothing here
      // can cost the caller their meter. A meter recorded without an address has nothing to place.
      if (created.address) {
        await this.geocodingService.geocodeAddress(created.address.id, toGeocodeRequest(created.address), "inline", query_runner);
      }
    } catch (err) {
      if (isAppErrorLike(err)) {
        throw err;
      }
      logger.error({ operation: "addMeter", error: err }, "Failed to create meter");
      throw new AppError(METER_ERRORS.ADD_METER.DATABASE_ADD, 400);
    }
  }
  /**
   * Deletes a meter.
   * @param id - EAN or internal ID of the meter to delete.
   * @param query_runner - Database transaction runner.
   * @throws AppError if deletion fails.
   */
  @Transactional()
  async deleteMeter(id: string, query_runner?: QueryRunner): Promise<void> {
    const deleted = await this.meterRepository.deleteMeter(id, query_runner);
    if (deleted.affected !== 1) {
      logger.error({ operation: "deleteMeter" }, "Failed to delete meter");
      throw new AppError(METER_ERRORS.DELETE_METER.DATABASE_DELETE, 400);
    }
    await this.auditLogService.log(
      {
        action: AUDIT_ACTIONS.METER_DELETED,
        entity_type: "meter",
        entity_id: id,
        payload: { EAN: id },
      },
      query_runner,
    );
  }

  /**
   * Generates an Excel file buffer containing consumption data for a specific meter.
   * @param id - EAN or internal ID.
   * @param query - Date range for filtering.
   * @returns Buffer containing the Excel file.
   * @throws AppError if no consumptions found.
   */
  async downloadMeterConsumptions(id: string, query: MeterConsumptionQuery): Promise<Buffer> {
    const consumptions = await this.meterRepository.getMeterConsumptions(id, query);

    if (!consumptions || consumptions.length === 0) {
      let message = `No consumptions found for meter ${id}`;
      if (query.date_start && query.date_end) {
        message += ` between ${query.date_start} and ${query.date_end}`;
      }
      logger.warn({ operation: "downloadMeterConsumptions" }, message);
      throw new AppError(METER_ERRORS.DOWNLOAD_METER_CONSUMPTIONS.NO_CONSUMPTIONS, 400);
    }

    const data = consumptions.map((c) => ({
      Timestamp: c.timestamp,
      Gross: c.gross,
      Net: c.net,
      Shared: c.shared,
      "Injection Gross": c.inj_gross,
      "Injection Net": c.inj_net,
      "Injection Shared": c.inj_shared,
    }));

    const worksheet = xlsx.utils.json_to_sheet(data);
    const workbook = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(workbook, worksheet, "Consommations");

    return xlsx.write(workbook, { type: "buffer", bookType: "xlsx" });
  }

  /**
   * Retrieves full details of a meter.
   * @param id - EAN or internal ID.
   * @returns Full Meter DTO.
   * @throws AppError if meter not found.
   */
  async getMeter(id: string): Promise<MetersDTO> {
    const value: Meter | null = await this.meterRepository.getMeter(id);
    if (!value) {
      logger.error({ operation: "getMeter" }, `No meter found with id ${id} found`);
      throw new AppError(METER_ERRORS.GET_METER.METER_NOT_FOUND, 400);
    }
    return toMeterDTO(value);
  }

  /**
   * Retrieves consumption data for a specific meter.
   * @param id - EAN or internal ID.
   * @param query_consumptions - Date range.
   * @returns MeterConsumptionDTO.
   */
  async getMeterConsumptions(id: string, query_consumptions: MeterConsumptionQuery): Promise<MeterConsumptionDTO> {
    // Retrieve consumption data from repository
    const consumptions = await this.meterRepository.getMeterConsumptions(id, query_consumptions);
    // Transform to DTO
    return toMeterConsumptionDTO(id, consumptions);
  }

  /**
   * Retrieves a paginated list of meters.
   * @param query - Filtering/paging parameters.
   * @returns Tuple [List, Pagination].
   */
  async getMetersList(query: MeterPartialQuery): Promise<[PartialMeterDTO[], Pagination]> {
    const [values, total]: [Meter[], number] = await this.meterRepository.getMetersList(query);
    // Each row's missing_fields is judged on its open records, which the page's join (the record in
    // force today) does not hold: the records to come, and the first one of a meter not started yet.
    const open = await this.meterRepository.getOpenRecords(values.map((value) => value.EAN));
    const return_values = values.map((value) => toMeterPartialDTO(value, open.get(value.EAN) ?? []));
    const total_pages = Math.ceil(total / query.limit);
    return [return_values, { page: query.page, limit: query.limit, total: total, total_pages: total_pages }];
  }

  async getMetersMap(query: MeterMapQuery): Promise<MeterMapDTO> {
    const cap = METER_MAP_MAX_POINTS;
    const [values, total_plottable, total_matching, approximate] = await this.meterRepository.getMetersMap(query, cap);

    // The repository fetched cap+1 precisely so this comparison is possible
    // without a second COUNT.
    const truncated = values.length > cap;
    const points = (truncated ? values.slice(0, cap) : values).map((value) => toMeterMapPointDTO(value));

    return {
      points,
      total_matching,
      total_plottable,
      missing_coordinates: Math.max(0, total_matching - total_plottable),
      approximate,
      truncated,
      cap,
    };
  }

  /**
   * Updates/Patches meter data configuration for a specific period.
   * Creates a new MeterData entry linked to the meter.
   * @param patched_meter_data - DTO containing EAN and new configuration.
   * @param query_runner - Database transaction runner.
   * @throws AppError if meter not found or DB error.
   */
  @Transactional()
  async patchMeterData(patched_meter_data: PatchMeterDataDTO, query_runner?: QueryRunner): Promise<void> {
    // 1. Check if meter exists
    await this.meterRepository.lockTimelines([patched_meter_data.EAN], query_runner);
    const meter = await this.meterRepository.getMeter(patched_meter_data.EAN, query_runner);
    if (!meter) {
      logger.warn({ operation: "patchMeterData", ean: patched_meter_data.EAN }, "Meter not found");
      throw new AppError(METER_ERRORS.PATCH_METER_DATA.METER_NOT_FOUND, 400);
    }

    // The configuration being replaced: it supplies the sharing operation to keep, the holder the
    // audit entry records the change from, and the status a procedure may be driving.
    const previous = await this.meterRepository.getLastMeterData(patched_meter_data.EAN, query_runner);
    const sharing_operation = this.resolvePatchedSharingOperation(patched_meter_data, previous);
    await this.assertStatusNotDriven(patched_meter_data.EAN, patched_meter_data.status, previous, sharing_operation?.id, query_runner);

    try {
      const member_id = patched_meter_data.member_id || null;
      const result = await this.meterRepository.addMeterData(
        patched_meter_data.EAN,
        {
          start_date: patched_meter_data.start_date,
          end_date: patched_meter_data.end_date ?? null,
          status: patched_meter_data.status,
          rate: patched_meter_data.rate,
          client_type: patched_meter_data.client_type,
          description: patched_meter_data.description,
          sampling_power: patched_meter_data.sampling_power,
          amperage: patched_meter_data.amperage,
          grd: patched_meter_data.grd,
          grd_source: patched_meter_data.grd_source,
          grd_data_version: patched_meter_data.grd_data_version,
          injection_status: patched_meter_data.injection_status,
          production_chain: patched_meter_data.production_chain,
          total_generating_capacity: patched_meter_data.total_generating_capacity,
          member: member_id ? ({ id: member_id } as Member) : null,
          sharing_operation,
        },
        query_runner,
      );
      await this.auditLogService.log(
        {
          action: AUDIT_ACTIONS.METER_DATA_UPDATED,
          entity_type: "meter_data",
          entity_id: String(result.id),
          payload: {
            meter_ean: patched_meter_data.EAN,
            start_date: patched_meter_data.start_date,
            end_date: patched_meter_data.end_date ?? null,
            status: patched_meter_data.status ?? null,
            rate: patched_meter_data.rate ?? null,
            client_type: patched_meter_data.client_type ?? null,
            previous_member_id: previous?.member?.id ?? null,
            member_id,
            changed_fields: (Object.keys(patched_meter_data) as (keyof PatchMeterDataDTO)[]).filter(
              (k) => k !== "EAN" && patched_meter_data[k] !== undefined,
            ),
          },
        },
        query_runner,
      );
    } catch (err) {
      if (isAppErrorLike(err)) {
        throw err;
      }
      logger.error({ operation: "patchMeterData", error: err }, "Failed to patch meter data");
      throw new AppError(METER_ERRORS.PATCH_METER_DATA.DATABASE_UPDATE, 400);
    }
  }

  /**
   * With the administrative module active, a meter its procedure tracks takes its status in that
   * operation from the procedure, never by hand. Only a status CHANGE in the SAME operation is
   * refused: the update dialog sends the current status with every edit (holder, rate…), and a
   * move to another operation is a membership change the procedures are filed from.
   */
  private async assertStatusNotDriven(
    ean: string,
    status: MeterDataStatus | undefined,
    previous: MeterData | null,
    id_sharing: number | undefined,
    query_runner?: QueryRunner,
  ): Promise<void> {
    if (
      id_sharing === undefined ||
      previous === null ||
      previous.sharing_operation?.id !== id_sharing ||
      status === undefined ||
      status === previous.status
    ) {
      return;
    }
    if (await this.regulatoryRepository.drivesMeter(id_sharing, ean, query_runner)) {
      logger.warn({ operation: "assertStatusNotDriven", ean, id_sharing }, "The meter's status follows its administrative procedure");
      throw new AppError(METER_ERRORS.PATCH_METER_DATA.STATUS_FOLLOWS_PROCEDURE, 409);
    }
  }

  /**
   * The sharing operation the patched configuration belongs to. An omitted `sharing_operation_id`
   * keeps the meter in its current operation: the update dialog never sends one (membership is
   * managed by the sharing-operation endpoints), and mapping "omitted" to "none" silently dropped
   * the meter from its operation on every save. An explicit `null` still removes it.
   */
  private resolvePatchedSharingOperation(patched_meter_data: PatchMeterDataDTO, previous: MeterData | null): SharingOperation | null {
    if (patched_meter_data.sharing_operation_id === undefined) {
      return previous?.sharing_operation ?? null;
    }
    return patched_meter_data.sharing_operation_id ? ({ id: patched_meter_data.sharing_operation_id } as SharingOperation) : null;
  }

  /**
   * Deactivates a meter by appending an INACTIVE MeterData record starting on the given date.
   * The meter leaves its sharing operation — the same state the operation's own "remove meter"
   * flow writes. The remaining configuration (rate, client type, holder, …) is inherited from the
   * current record by the repository, which also closes the previously open record.
   * @param deactivate_meter - DTO including EAN and effective date.
   * @param query_runner - Database transaction runner.
   * @throws AppError if meter not found or DB error.
   */
  @Transactional()
  async deactivateMeter(deactivate_meter: DeactivateMeterDTO, query_runner?: QueryRunner): Promise<void> {
    const meter = await this.meterRepository.getMeter(deactivate_meter.EAN, query_runner);
    if (!meter) {
      logger.warn({ operation: "deactivateMeter", ean: deactivate_meter.EAN }, "Meter not found");
      throw new AppError(METER_ERRORS.PATCH_METER_DATA.METER_NOT_FOUND, 400);
    }

    try {
      const result = await this.meterRepository.addMeterData(
        deactivate_meter.EAN,
        {
          start_date: deactivate_meter.date,
          status: MeterDataStatus.INACTIVE,
          sharing_operation: null,
        },
        query_runner,
      );
      await this.auditLogService.log(
        {
          action: AUDIT_ACTIONS.METER_DATA_DEACTIVATED,
          entity_type: "meter_data",
          entity_id: String(result.id),
          payload: {
            meter_ean: deactivate_meter.EAN,
            start_date: deactivate_meter.date,
            status: MeterDataStatus.INACTIVE,
          },
        },
        query_runner,
      );
    } catch (err) {
      if (isAppErrorLike(err)) {
        throw err;
      }
      logger.error({ operation: "deactivateMeter", error: err }, "Failed to deactivate meter");
      throw new AppError(METER_ERRORS.PATCH_METER_DATA.DATABASE_UPDATE, 400);
    }
  }

  /**
   * Edits a configuration that has not started yet, its start date included, or corrects the start
   * date (and nothing else) of one that has. Omitted fields are unchanged. The previous configuration
   * then ends the day before the new start; this one's own end is kept unless it is sent. A move of
   * an entry or an exit is corrected in the outbox like any other, already sent to the GRD or the
   * regulator or not: taken back at the announced date and announced again at the new one, under one
   * `correction_id` (MeterRepository.updateFutureMeterData). The start of a meter already active in
   * its operation is only put right (`isKnownEntry`).
   * @param updated_meter_data - The record's id and the fields to change.
   * @param query_runner - Database transaction runner.
   * @throws AppError if the record has started and more than its start date is sent, its dates leave
   * its place on the timeline, a reference is outside the community, or the status is driven by a
   * procedure.
   */
  @Transactional()
  async updateFutureMeterData(updated_meter_data: UpdateFutureMeterDataDTO, query_runner?: QueryRunner): Promise<void> {
    const { id_meter_data, member_id, sharing_operation_id, ...fields } = updated_meter_data;
    const sent = (Object.keys(updated_meter_data) as (keyof UpdateFutureMeterDataDTO)[]).filter(
      (k) => k !== "id_meter_data" && updated_meter_data[k] !== undefined,
    );
    const start_date_only = sent.length === 1 && sent[0] === "start_date";
    const current = await this.getEditableMeterData(id_meter_data, start_date_only, query_runner);
    const ean = current.meter.EAN;
    const previous_dates = { start_date: current.start_date, end_date: current.end_date };
    const previous_member_id = current.member?.id ?? null;
    const previous_operation_id = current.sharing_operation?.id ?? null;

    const neighbours = await this.meterRepository.getMeterDataNeighbours(ean, current.start_date, query_runner);
    this.assertFitsTimeline(current, updated_meter_data, neighbours);

    const operation_id = sharing_operation_id === undefined ? previous_operation_id : sharing_operation_id || null;
    await this.assertStatusNotDriven(ean, updated_meter_data.status, current, operation_id ?? undefined, query_runner);

    try {
      const changes: FutureMeterDataChanges = {
        start_date: fields.start_date,
        end_date: fields.end_date,
        status: fields.status,
        rate: fields.rate,
        client_type: fields.client_type,
        description: fields.description,
        sampling_power: fields.sampling_power,
        amperage: fields.amperage,
        grd: fields.grd,
        grd_source: fields.grd_source,
        grd_data_version: fields.grd_data_version,
        injection_status: fields.injection_status,
        production_chain: fields.production_chain,
        total_generating_capacity: fields.total_generating_capacity,
        member: member_id === undefined ? undefined : member_id ? ({ id: member_id } as Member) : null,
        sharing_operation: sharing_operation_id === undefined ? undefined : operation_id ? ({ id: operation_id } as SharingOperation) : null,
      };
      const known_entry = await this.isKnownEntry(current, neighbours, query_runner);
      const result = await this.meterRepository.updateFutureMeterData(current, changes, neighbours, query_runner, known_entry);
      await this.auditLogService.log(
        {
          action: AUDIT_ACTIONS.METER_DATA_UPDATED,
          entity_type: "meter_data",
          entity_id: String(id_meter_data),
          payload: {
            meter_ean: ean,
            previous_start_date: previous_dates.start_date,
            start_date: result.start_date,
            previous_end_date: previous_dates.end_date ?? null,
            end_date: result.end_date ?? null,
            status: result.status,
            rate: result.rate,
            client_type: result.client_type,
            previous_member_id,
            member_id: member_id === undefined ? previous_member_id : member_id || null,
            previous_sharing_operation_id: previous_operation_id,
            sharing_operation_id: operation_id,
            changed_fields: sent,
          },
        },
        query_runner,
      );
    } catch (err) {
      if (isAppErrorLike(err)) {
        throw err;
      }
      logger.error({ operation: "updateFutureMeterData", error: err }, "Failed to update the future meter data");
      throw new AppError(METER_ERRORS.PATCH_METER_DATA.DATABASE_UPDATE, 400);
    }
  }

  /**
   * Whether `record` is where a meter already active in its operation entered it, coming from no
   * other one: the GRD knows the meter there, so correcting the day notifies nobody. Not while a
   * procedure still carries the meter (to notify, pending, leaving…): that one follows the date.
   * Read on the record's own start: a comeback filed for later says nothing of this entry.
   */
  private async isKnownEntry(record: MeterData, { previous }: MeterDataNeighbours, query_runner?: QueryRunner): Promise<boolean> {
    const operation = record.sharing_operation?.id;
    if (operation === undefined || previous?.sharing_operation || record.status !== MeterDataStatus.ACTIVE || record.start_date > appTodayISO()) {
      return false;
    }
    const [episode] = await this.regulatoryRepository.latestBySubject(
      { id_sharing_operation: operation, subject_type: RegulatorySubjectType.METER, subject_ref: [record.meter.EAN], date: record.start_date },
      query_runner,
    );
    return episode === undefined || episode.regulatory_status === RegulatoryStatus.ACTIVE;
  }

  /**
   * A configuration of the caller's community that may be edited or deleted: one that has not started
   * yet, or any other when only its start date is corrected.
   */
  private async getEditableMeterData(id_meter_data: number, start_date_only: boolean, query_runner?: QueryRunner): Promise<MeterData> {
    const found = await this.meterRepository.getMeterData(id_meter_data, query_runner);
    if (found) {
      await this.meterRepository.lockTimelines([found.meter.EAN], query_runner);
    }
    // Read again under the lock: a concurrent write may have moved, closed or deleted it.
    const meter_data = found && (await this.meterRepository.getMeterData(id_meter_data, query_runner));
    if (!meter_data) {
      logger.error({ operation: "getEditableMeterData", id_meter_data }, "Meter data not found");
      throw new AppError(METER_ERRORS.DELETE_METER_DATA.NOT_FOUND, 400);
    }
    if (meter_data.start_date <= appTodayISO() && !start_date_only) {
      logger.warn({ operation: "getEditableMeterData", id_meter_data, start_date: meter_data.start_date }, "The meter data has already started");
      throw new AppError(METER_ERRORS.FUTURE_METER_DATA.NOT_FUTURE, 400);
    }
    return meter_data;
  }

  /**
   * An edited configuration stays between its neighbours: editing it never reorders the timeline nor
   * overlaps another one. It may start in the past; one that has started is not put off to a day to
   * come. Dates are `YYYY-MM-DD`, so text order is calendar order.
   */
  private assertFitsTimeline(
    current: MeterData,
    { start_date, end_date }: Pick<UpdateFutureMeterDataDTO, "start_date" | "end_date">,
    { previous, next }: MeterDataNeighbours,
  ): void {
    const errors = METER_ERRORS.FUTURE_METER_DATA;
    const new_start = start_date ?? current.start_date;
    const new_end = end_date === undefined ? current.end_date : end_date;
    const today = appTodayISO();
    if (current.start_date <= today && new_start > today) {
      throw new AppError(errors.STARTED_NOT_IN_FUTURE, 400);
    }
    if (previous && new_start <= previous.start_date) {
      throw new AppError(withDate(errors.START_NOT_AFTER_PREVIOUS, previous.start_date), 400);
    }
    if (next && new_start >= next.start_date) {
      throw new AppError(withDate(errors.START_NOT_BEFORE_NEXT, next.start_date), 400);
    }
    if (new_end && new_end < new_start) {
      throw new AppError(withDate(errors.END_BEFORE_START, new_start), 400);
    }
    if (next && end_date !== undefined && (!new_end || new_end >= next.start_date)) {
      throw new AppError(withDate(errors.END_OVERLAPS_NEXT, next.start_date), 400);
    }
  }

  /**
   * Deletes a configuration that has not started yet, and reopens the previous one when asked: it
   * takes over the deleted one's end date.
   * @param delete_meter_data - The record's id and whether to reopen the previous one.
   * @param query_runner - Database transaction runner.
   * @throws AppError if the record is not found, has already started, is the meter's only one
   * (the meter would be left without any configuration), or DB error.
   */
  @Transactional()
  async deleteLatestMeterData(delete_meter_data: DeleteFutureMeterDataDTO, query_runner?: QueryRunner): Promise<void> {
    const latest_meter_data = await this.getEditableMeterData(delete_meter_data.id_meter_data, false, query_runner);
    const { previous, next } = await this.meterRepository.getMeterDataNeighbours(
      latest_meter_data.meter.EAN,
      latest_meter_data.start_date,
      query_runner,
    );
    if (!previous && !next) {
      logger.warn({ operation: "deleteLatestMeterData", id_meter_data: delete_meter_data.id_meter_data }, "The meter's only configuration");
      throw new AppError(METER_ERRORS.FUTURE_METER_DATA.ONLY_RECORD, 400);
    }
    const deleted = await this.meterRepository.deleteMeterData(latest_meter_data, query_runner);
    if (!deleted) {
      logger.error({ operation: "deleteLatestMeterData" }, "An error happend during the deletion of a meter data");
      throw new AppError(METER_ERRORS.DELETE_METER_DATA.DELETE_DATABASE, 400);
    }
    if (delete_meter_data.active_previous_meter_data) {
      const updated = await this.meterRepository.activePreviousInactiveMeterData(
        latest_meter_data.meter.EAN,
        latest_meter_data.start_date,
        latest_meter_data.end_date,
        query_runner,
      );
      if (updated.affected !== 1 && updated.affected !== -1) {
        logger.error({ operation: "deleteLatestMeterData" }, "An error happend during the update of the last meter data");
        throw new AppError(METER_ERRORS.DELETE_METER_DATA.UPDATE_DATABASE, 400);
      }
    }
    await this.meterRepository.recordMembershipAfterDeletion(latest_meter_data, latest_meter_data.meter.EAN, query_runner);
    await this.auditLogService.log(
      {
        action: AUDIT_ACTIONS.METER_DATA_DELETED,
        entity_type: "meter_data",
        entity_id: String(delete_meter_data.id_meter_data),
        payload: {
          meter_ean: latest_meter_data.meter.EAN,
          start_date: latest_meter_data.start_date,
          end_date: latest_meter_data.end_date ?? null,
          status: latest_meter_data.status,
          activated_previous: delete_meter_data.active_previous_meter_data ?? false,
        },
      },
      query_runner,
    );
  }

  /**
   * Repair a meter's address, leaving its configuration alone.
   *
   * Mirrors {@link updateMeter}'s address half. Like it, this writes a NEW
   * address row rather than editing the existing one — an address is shared by
   * every meter and member at it, so editing in place would silently move all
   * of them.
   */
  @Transactional()
  async updateMeterAddress(update: UpdateMeterAddressDTO, query_runner?: QueryRunner): Promise<void> {
    try {
      const { result, address_id } = await this.meterRepository.updateMeterAddress(update.EAN, update.address, query_runner);
      if (result.affected !== 1) {
        logger.error({ operation: "updateMeterAddress", EAN: update.EAN }, "Failed to update the meter address");
        throw new AppError(METER_ERRORS.PATCH_METER_DATA.DATABASE_UPDATE, 400);
      }

      await this.auditLogService.log(
        {
          action: AUDIT_ACTIONS.METER_UPDATED,
          entity_type: "meter",
          entity_id: update.EAN,
          payload: { EAN: update.EAN, changed_fields: ["address"] },
        },
        query_runner,
      );

      // The point of the repair: the corrected address reaches the map on this
      // request rather than waiting for the next admin backfill. Best-effort by
      // contract — the inline chain never leaves the process and its write is
      // wrapped in a SAVEPOINT, so it cannot cost the caller their fix.
      await this.geocodingService.geocodeAddress(address_id, toGeocodeRequest(update.address), "inline", query_runner);
    } catch (err) {
      if (isAppErrorLike(err)) {
        throw err;
      }
      logger.error({ operation: "updateMeterAddress", error: err }, "Failed to update the meter address");
      throw new AppError(METER_ERRORS.PATCH_METER_DATA.DATABASE_UPDATE, 400);
    }
  }

  /**
   * Edits a meter's own fields. A field left out is unchanged, a null clears an optional one. Only
   * what differs from the stored meter is checked against the rules of a creation, so a meter saved
   * before a rule existed (a blank street, a phase count of 0) stays editable on its other fields.
   * An address equal to the stored one keeps it; a new one is a new row, geocoded inline.
   * @throws AppError if the meter is not in the caller's community, a changed field breaks a rule,
   *   or on a DB error.
   */
  @Transactional()
  async updateMeter(updated_meter: UpdateMeterDTO, query_runner?: QueryRunner): Promise<void> {
    const stored = await this.meterRepository.getMeter(updated_meter.EAN, query_runner);
    if (!stored) {
      logger.warn({ operation: "updateMeter", ean: updated_meter.EAN }, "Meter not found");
      throw new AppError(METER_ERRORS.PATCH_METER_DATA.METER_NOT_FOUND, 400);
    }

    const changes: MeterChanges = {};
    const own = ["meter_number", "phases_number", "tarif_group", "reading_frequency"] as const;
    for (const field of own) {
      const value = updated_meter[field];
      if (value !== undefined && comparable(value) !== comparable(stored[field])) {
        Object.assign(changes, { [field]: value });
      }
    }
    await validateChangedFields(
      MeterOwnFieldsRulesDTO,
      { meter_number: updated_meter.meter_number ?? stored.meter_number, phases_number: updated_meter.phases_number ?? stored.phases_number },
      { meter_number: stored.meter_number, phases_number: stored.phases_number },
    );

    if (updated_meter.address === null) {
      if (stored.address) changes.address = null;
    } else if (updated_meter.address !== undefined && !(stored.address && sameAddress(updated_meter.address, stored.address))) {
      changes.address = await validateChangedFields(CreateAddressDTO, toCreateAddress(updated_meter.address), stored.address);
    }

    const changed_fields = Object.keys(changes);
    if (changed_fields.length === 0) {
      return;
    }
    try {
      const { result: updated_result, address_id } = await this.meterRepository.updateMeter(updated_meter.EAN, changes, query_runner);
      if (updated_result.affected !== 1) {
        logger.error({ operation: "updateMeter" }, "Failed to update meter");
        throw new AppError(METER_ERRORS.PATCH_METER_DATA.DATABASE_UPDATE, 400);
      }
      await this.auditLogService.log(
        {
          action: AUDIT_ACTIONS.METER_UPDATED,
          entity_type: "meter",
          entity_id: updated_meter.EAN,
          payload: { EAN: updated_meter.EAN, changed_fields },
        },
        query_runner,
      );

      // A new address is a new row, so its coordinate has to be resolved again — the old row keeps
      // its own and is left orphaned, which is pre-existing behaviour (see the TODO in
      // address.repository.ts).
      if (typeof address_id === "number" && changes.address) {
        await this.geocodingService.geocodeAddress(address_id, toGeocodeRequest(changes.address), "inline", query_runner);
      }
    } catch (err) {
      if (isAppErrorLike(err)) {
        throw err;
      }
      logger.error({ operation: "updateMeter", error: err }, "Failed to update meter");
      throw new AppError(METER_ERRORS.PATCH_METER_DATA.DATABASE_UPDATE, 400);
    }
  }

  /**
   * Fills fields that are EMPTY on a meter and on its reference record (the record in force, or before
   * the meter starts its first one), in place: no period is created, no membership event follows (the
   * operation and the dates do not change). The record's other fields, its dates and its status stay.
   *
   * A field that already holds another value is refused: changing a value is an edit of the meter or
   * a dated change. One sent with the value it holds changes nothing. The holder and the sharing
   * operation are never completed here: they are dated facts.
   * @throws AppError if the meter is not in the caller's community, nothing was sent, a holder or an
   *   operation was sent, a field already holds another value, a record field was sent for a meter
   *   that has no reference record, or on a DB error.
   */
  @Transactional()
  async completeMeterData(complete: CompleteMeterDataDTO, query_runner?: QueryRunner): Promise<void> {
    const errors = METER_ERRORS.COMPLETE_METER_DATA;
    if (complete.member_id !== undefined || complete.sharing_operation_id !== undefined) {
      logger.warn({ operation: "completeMeterData", ean: complete.EAN }, "The holder and the operation are dated changes");
      throw new AppError(errors.DATED_FIELD, 400);
    }
    // Lock first, then read: what was read before the lock may already have changed.
    if ((await this.meterRepository.lockTimelines([complete.EAN], query_runner)) === 0) {
      logger.warn({ operation: "completeMeterData", ean: complete.EAN }, "Meter not found");
      throw new AppError(METER_ERRORS.PATCH_METER_DATA.METER_NOT_FOUND, 400);
    }
    const meter = await this.meterRepository.getMeter(complete.EAN, query_runner);
    if (!meter) {
      throw new AppError(METER_ERRORS.PATCH_METER_DATA.METER_NOT_FOUND, 400);
    }
    // The record in force (or the first to come) and the ones after it: a value completed on the first
    // is also written on the later ones that lack it, so the record an operation's filing reads, once
    // it starts, has it too.
    const records = openRecords(meter.meter_data, appTodayISO());
    const record = records[0] ?? null;

    let sent = 0;
    /** Whether `value` fills the field: sent, and the field is empty. Refused when the field holds another value. */
    const fills = <V>(field: string, value: V | null | undefined, empty: boolean, same: boolean): value is V => {
      if (value === undefined || value === null) return false;
      sent++;
      if (empty) return true;
      if (same) return false;
      logger.warn({ operation: "completeMeterData", ean: complete.EAN, field }, "The field already holds a value");
      throw new AppError(withField(errors.ALREADY_FILLED, field), 409);
    };

    const meterChanges: MeterChanges = {};
    if (
      fills(
        "meter_number",
        complete.meter_number,
        isTextEmpty(meter.meter_number),
        comparable(complete.meter_number) === comparable(meter.meter_number),
      )
    ) {
      meterChanges.meter_number = complete.meter_number;
    }
    // 0 phases is a legacy "unknown", like a power of 0.
    const phasesEmpty = meter.phases_number === null || meter.phases_number <= 0;
    if (fills("phases_number", complete.phases_number, phasesEmpty, complete.phases_number === meter.phases_number)) {
      meterChanges.phases_number = complete.phases_number;
    }
    const address = complete.address;
    if (fills("address", address, isAddressBlank(meter.address), !!address && !!meter.address && sameAddress(address, meter.address))) {
      meterChanges.address = address;
    }

    // Per record field: what is sent, when a record lacks it, and when it holds the same value.
    const recordFields: {
      field: CompletableRecordField;
      value: unknown;
      empty: (row: MeterData) => boolean;
      same: (row: MeterData) => boolean;
    }[] = [
      { field: "grd", value: complete.grd, empty: (row) => isTextEmpty(row.grd), same: (row) => comparable(complete.grd) === comparable(row.grd) },
      {
        field: "injection_status",
        value: complete.injection_status,
        empty: (row) => row.injection_status === null,
        same: (row) => complete.injection_status === row.injection_status,
      },
      {
        field: "production_chain",
        value: complete.production_chain,
        empty: (row) => row.production_chain === null,
        same: (row) => complete.production_chain === row.production_chain,
      },
      ...(["total_generating_capacity", "sampling_power", "amperage"] as const).map((field) => ({
        field,
        value: complete[field],
        empty: (row: MeterData) => isNumberEmpty(row[field]),
        same: (row: MeterData) => complete[field] === row[field],
      })),
      {
        field: "description",
        value: complete.description,
        empty: (row) => isTextEmpty(row.description),
        same: (row) => comparable(complete.description) === comparable(row.description),
      },
    ];
    const recordChanges = new Map<number, FutureMeterDataChanges>();
    for (const { field, value, empty, same } of recordFields) {
      if (value === undefined || value === null) continue;
      if (!record) {
        logger.warn({ operation: "completeMeterData", ean: complete.EAN }, "The meter has no record in force or to come");
        throw new AppError(errors.NO_REFERENCE_RECORD, 400);
      }
      // Refused against the record in force (its value is the meter's current one); a later record
      // that holds another value is a change already planned, and keeps it.
      fills(field, value, empty(record), same(record));
      for (const row of records.filter(empty)) {
        const changes = recordChanges.get(row.id) ?? {};
        Object.assign(changes, { [field]: value });
        if (field === "grd") {
          changes.grd_source = complete.grd_source ?? null;
          changes.grd_data_version = complete.grd_data_version ?? null;
        }
        recordChanges.set(row.id, changes);
      }
    }

    if (sent === 0) {
      throw new AppError(errors.NOTHING_TO_COMPLETE, 400);
    }

    try {
      const meter_fields = Object.keys(meterChanges);
      if (meter_fields.length > 0) {
        const { result, address_id } = await this.meterRepository.updateMeter(complete.EAN, meterChanges, query_runner);
        if (result.affected !== 1) {
          throw new AppError(METER_ERRORS.PATCH_METER_DATA.DATABASE_UPDATE, 400);
        }
        await this.auditLogService.log(
          {
            action: AUDIT_ACTIONS.METER_UPDATED,
            entity_type: "meter",
            entity_id: complete.EAN,
            payload: { EAN: complete.EAN, changed_fields: meter_fields, completed: true },
          },
          query_runner,
        );
        if (typeof address_id === "number" && meterChanges.address) {
          await this.geocodingService.geocodeAddress(address_id, toGeocodeRequest(meterChanges.address), "inline", query_runner);
        }
      }
      for (const row of records) {
        const changes = recordChanges.get(row.id);
        if (!changes) continue;
        await this.meterRepository.completeMeterDataRecord(complete.EAN, row.id, changes, query_runner);
        await this.auditLogService.log(
          {
            action: AUDIT_ACTIONS.METER_DATA_UPDATED,
            entity_type: "meter_data",
            entity_id: String(row.id),
            payload: {
              meter_ean: complete.EAN,
              start_date: row.start_date,
              changed_fields: Object.keys(changes).filter((field) => field !== "grd_source" && field !== "grd_data_version"),
              completed: true,
            },
          },
          query_runner,
        );
      }
    } catch (err) {
      if (isAppErrorLike(err)) {
        throw err;
      }
      logger.error({ operation: "completeMeterData", error: err }, "Failed to complete the meter");
      throw new AppError(METER_ERRORS.PATCH_METER_DATA.DATABASE_UPDATE, 400);
    }
  }
}
