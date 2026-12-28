import type {
  AddConsumptionDataDTO,
  AddKeyToSharingOperationDTO,
  AddMeterToSharingOperationDTO,
  CreateSharingOperationDTO,
  PatchKeyToSharingOperationDTO,
  PatchMeterToSharingOperationDTO,
  PatchSharingOperationVisibilityDTO,
  RemoveMeterFromSharingOperationDTO,
  SharingOpConsumptionCoverageDTO,
  SharingOpConsumptionDTO,
  SharingOperationConsumptionQuery,
  SharingOperationDTO,
  SharingOperationKeyDTO,
  SharingOperationMetersQuery,
  SharingOperationPartialDTO,
  SharingOperationPartialQuery,
  UpdateSharingOperationDTO,
  UpdateSharingOperationMunicipalitiesDTO,
} from "../api/sharing_operation.dtos.js";
import type { Pagination } from "../../../shared/dtos/ApiResponses.js";
import type { PartialMeterDTO } from "../../meters/api/meter.dtos.js";
import type { KeyPartialQuery } from "../../keys/api/key.dtos.js";

/**
 * Interface for Sharing Operation Service.
 * Defines contract for managing sharing operations, allocations, and consumption.
 */
export interface ISharingOperationService {
  /**
   * Retrieves a paginated list of sharing operations.
   * @param query - Filtering and paging parameters.
   * @returns Tuple [List, Pagination].
   */
  getSharingOperationList(query: SharingOperationPartialQuery): Promise<[SharingOperationPartialDTO[], Pagination]>;

  /**
   * Retrieves full details of a sharing operation.
   * @param id_sharing - Sharing operation ID.
   * @returns Full SharingOperationDTO.
   */
  getSharingOperation(id_sharing: number): Promise<SharingOperationDTO>;

  /**
   * Retrieves consumption data for a sharing operation.
   * @param id_sharing - Sharing operation ID.
   * @param query - Date range.
   * @returns Consumption DTO.
   */
  getSharingOperationConsumption(id_sharing: number, query: SharingOperationConsumptionQuery): Promise<SharingOpConsumptionDTO>;

  /**
   * Monthly coverage of a sharing operation's consumption data: which Brussels
   * calendar months (`YYYY-MM`) already hold data and how many rows each has.
   * Ordered ascending by month. Returns `[]` (not an error) when there is no data.
   * @param id_sharing - Sharing operation ID.
   */
  getSharingOperationConsumptionCoverage(id_sharing: number): Promise<SharingOpConsumptionCoverageDTO[]>;

  /**
   * Generates an Excel file buffer with consumption data.
   * @param id_sharing - Sharing operation ID.
   * @param query - Date range.
   * @returns Excel file buffer.
   */
  downloadSharingOperationConsumptions(id_sharing: number, query: SharingOperationConsumptionQuery): Promise<Buffer>;

  /**
   * Creates a new sharing operation.
   * @param new_sharing_operations - DTO for creation.
   */
  createSharingOperation(new_sharing_operations: CreateSharingOperationDTO): Promise<void>;

  /**
   * Replaces the full set of municipalities linked to a sharing operation.
   * @param dto - DTO with the operation id and new NIS code list.
   */
  updateMunicipalities(dto: UpdateSharingOperationMunicipalitiesDTO): Promise<void>;

  /**
   * Updates a sharing operation's editable fields (name, type, municipalities).
   * Only the fields provided in the DTO are touched.
   * @param id_sharing - Sharing operation ID.
   * @param dto - DTO with the optional fields to update.
   */
  updateSharingOperation(id_sharing: number, dto: UpdateSharingOperationDTO): Promise<void>;

  /**
   * Public list of a community's sharing operations (filters `is_public = true`).
   * Bypasses tenant scope deliberately.
   */
  getPublicCommunitySharingOperations(community_id: number, query: SharingOperationPartialQuery): Promise<[SharingOperationPartialDTO[], Pagination]>;

  /**
   * Adds an allocation key to a sharing operation (request status).
   * @param new_key_to_operation - DTO with key ID and sharing ID.
   */
  addKeyToSharing(new_key_to_operation: AddKeyToSharingOperationDTO): Promise<void>;

  /**
   * Adds meters to a sharing operation.
   * @param new_meters_to_operation - DTO with meter EANs and sharing ID.
   */
  addMeterToSharing(new_meters_to_operation: AddMeterToSharingOperationDTO): Promise<void>;

  /**
   * Uploads consumption data file.
   * @param upload_consumption_data - DTO containing file and sharing ID.
   */
  addConsumptionDataToSharing(upload_consumption_data: AddConsumptionDataDTO): Promise<void>;

  /**
   * Turns consumption files into the canonical CSV of the key services. Writes nothing.
   * @param files - One to three uploaded files.
   * @returns The CSV.
   */
  normalizeConsumptionFiles(files: Express.Multer.File[]): string;

  /**
   * Updates key status (approve/reject).
   * @param patched_key_status - DTO with key status updates.
   */
  patchKeyStatus(patched_key_status: PatchKeyToSharingOperationDTO): Promise<void>;

  /**
   * Updates meter status in operation.
   * @param patched_meter_status - DTO with meter status updates.
   */
  patchMeterStatus(patched_meter_status: PatchMeterToSharingOperationDTO): Promise<void>;

  /**
   * Toggles the visibility (is_public) of a sharing operation.
   * @param dto - DTO with sharing operation ID and new visibility.
   */
  patchVisibility(dto: PatchSharingOperationVisibilityDTO): Promise<void>;

  /**
   * Deletes a sharing operation.
   * @param id_sharing - Sharing operation ID.
   */
  deleteSharingOperation(id_sharing: number): Promise<void>;

  /**
   * Removes a meter from a sharing operation.
   * @param removed_meter_status - DTO identifying meter and sharing operation.
   */
  deleteMeterFromSharingOperation(removed_meter_status: RemoveMeterFromSharingOperationDTO): Promise<void>;

  /**
   * Retrieve a list of meter from a sharing operation. The meters fetched could be either the actuel, the past or the future
   * @param sharing_operation_id
   * @param query
   */
  getSharingOperationMetersList(sharing_operation_id: number, query: SharingOperationMetersQuery): Promise<[PartialMeterDTO[], Pagination]>;

  /**
   * Retrieve a list of meter from a sharing operation. The meters fetched could be either the actuel, the past or the future
   * @param sharing_operation_id
   * @param query
   */
  getSharingOperationKeysList(sharing_operation_id: number, query: KeyPartialQuery): Promise<[SharingOperationKeyDTO[], Pagination]>;
}
