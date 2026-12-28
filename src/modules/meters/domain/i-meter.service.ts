import type {
  CompleteMeterDataDTO,
  CreateMeterDTO,
  DeactivateMeterDTO,
  DeleteFutureMeterDataDTO,
  MeterConsumptionDTO,
  MeterConsumptionQuery,
  MeterMapDTO,
  MeterMapQuery,
  MeterPartialQuery,
  MetersDTO,
  PartialMeterDTO,
  PatchMeterDataDTO,
  UpdateFutureMeterDataDTO,
  UpdateMeterAddressDTO,
  UpdateMeterDTO,
} from "../api/meter.dtos.js";
import type { QueryRunner } from "typeorm";
import type { Pagination } from "../../../shared/dtos/ApiResponses.js";

/**
 * Interface for Meter Service.
 * Defines contract for managing meters, their data, and consumption.
 */
export interface IMeterService {
  /**
   * Retrieves a paginated list of meters.
   * @param queryObject - Filtering and paging parameters.
   * @returns Tuple [List, Pagination].
   */
  getMetersList(queryObject: MeterPartialQuery): Promise<[PartialMeterDTO[], Pagination]>;

  /**
   * Plottable meters for the map view. Unpaginated but capped; the returned DTO
   * carries the counters the UI needs to say how much of the community it is
   * actually showing.
   */
  getMetersMap(queryObject: MeterMapQuery): Promise<MeterMapDTO>;
  /**
   * Retrieves full details of a meter.
   * @param id - EAN or internal ID.
   * @returns Full Meter DTO.
   */
  getMeter(id: string): Promise<MetersDTO>;
  /**
   * Retrieves consumption data for a meter.
   * @param id - EAN or internal ID.
   * @param query_consumptions - Date range for consumption.
   * @returns Consumption DTO.
   */
  getMeterConsumptions(id: string, query_consumptions: MeterConsumptionQuery): Promise<MeterConsumptionDTO>;
  /**
   * Generates an Excel file buffer with consumption data.
   * @param id - EAN or internal ID.
   * @param query_consumptions - Date range for consumption.
   * @returns Excel file buffer.
   */
  downloadMeterConsumptions(id: string, query_consumptions: MeterConsumptionQuery): Promise<Buffer<ArrayBufferLike>>;
  /**
   * Creates a new meter.
   * @param new_meter - DTO for creation.
   */
  addMeter(new_meter: CreateMeterDTO): Promise<void>;

  /**
   * Update a meter.
   * @param updated_meter - DTO for creation.
   */
  updateMeter(updated_meter: UpdateMeterDTO): Promise<void>;

  /**
   * Repair a meter's address without touching its configuration.
   *
   * Re-runs the inline geocoder, so a corrected address reaches the map on the
   * same request rather than waiting for the next admin backfill.
   */
  updateMeterAddress(update: UpdateMeterAddressDTO, query_runner?: QueryRunner): Promise<void>;
  /**
   * Updates meter data configuration.
   * @param patched_meter_data - DTO including EAN and new data.
   */
  patchMeterData(patched_meter_data: PatchMeterDataDTO): Promise<void>;
  /**
   * Deactivates a meter by appending an INACTIVE configuration starting on the given date.
   * @param deactivate_meter - DTO including EAN and effective date.
   */
  deactivateMeter(deactivate_meter: DeactivateMeterDTO): Promise<void>;
  /**
   * Deletes a meter.
   * @param id - EAN or internal ID.
   */
  deleteMeter(id: string): Promise<void>;

  /**
   * Edits a meter data configuration that has not started yet, its start date included, or corrects
   * the start date of one that has.
   * @param updated_meter_data - DTO including the record's ID and the fields to change.
   */
  updateFutureMeterData(updated_meter_data: UpdateFutureMeterDataDTO): Promise<void>;

  /**
   * Deletes a meter data configuration that has not started yet.
   * @param delete_meter_data - DTO including ID meter data.
   */
  deleteLatestMeterData(delete_meter_data: DeleteFutureMeterDataDTO): Promise<void>;

  /**
   * Fills fields that are empty on a meter and on its reference record, without creating a period.
   * @param complete - DTO including the EAN and the fields to fill.
   */
  completeMeterData(complete: CompleteMeterDataDTO): Promise<void>;
}
