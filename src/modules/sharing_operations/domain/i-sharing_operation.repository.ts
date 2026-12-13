import type { SharingOperationConsumptionQuery, SharingOperationMetersQuery, SharingOperationPartialQuery } from "../api/sharing_operation.dtos.js";
import type { SharingOpConsumption, SharingOperation, SharingOperationKey } from "./sharing_operation.models.js";
import type { DeleteResult, QueryRunner } from "typeorm";
import type { ProximityBasis, SharingKeyStatus, SharingOperationType } from "../shared/sharing_operation.types.js";
import type { Meter } from "../../meters/domain/meter.models.js";
import type { KeyPartialQuery } from "../../keys/api/key.dtos.js";

/** A covered commune as written: its NIS code and the neighbourhoods named in it. */
export interface SharingOperationMunicipalityWrite {
  nis_code: number;
  districts: string[];
}

/** A new operation, its territory already resolved by `shared/territory.ts`. */
export interface NewSharingOperation {
  name: string;
  type: SharingOperationType;
  proximity_basis: ProximityBasis | null;
  id_building_address: number | null;
  municipalities: SharingOperationMunicipalityWrite[];
}

/** The operation's own columns an update may write. `undefined` leaves a column as it is. */
export interface SharingOperationFieldsUpdate {
  name?: string;
  type?: SharingOperationType;
  proximity_basis?: ProximityBasis | null;
  id_building_address?: number | null;
}

export interface ISharingOperationRepository {
  getSharingOperationList(query: SharingOperationPartialQuery, query_runner?: QueryRunner): Promise<[SharingOperation[], number]>;
  getSharingOperationById(id_sharing: number, query_runner?: QueryRunner): Promise<SharingOperation | null>;
  /**
   * Public listing of a community's sharing operations (no tenant scope).
   * Filters `is_public = true`.
   */
  getPublicCommunitySharingOperations(
    community_id: number,
    query: SharingOperationPartialQuery,
    query_runner?: QueryRunner,
  ): Promise<[SharingOperation[], number]>;
  /**
   * Replaces the full set of municipality links for a sharing operation, each with
   * its neighbourhoods. Pass an empty array to clear them all.
   */
  replaceMunicipalities(id_sharing: number, municipalities: SharingOperationMunicipalityWrite[], query_runner?: QueryRunner): Promise<void>;
  /**
   * Updates a sharing operation's own columns in place. Only defined fields in
   * `partial` are written (`null` is written). Returns the number of affected
   * rows; 0 means the operation was not found in the caller's community scope.
   */
  updateSharingOperationFields(id_sharing: number, partial: SharingOperationFieldsUpdate, query_runner?: QueryRunner): Promise<number>;
  getSharingOperationConsumption(
    id_sharing: number,
    query: SharingOperationConsumptionQuery,
    query_runner?: QueryRunner,
  ): Promise<SharingOpConsumption[] | null>;
  /**
   * Monthly coverage aggregate: for each Brussels calendar month that holds
   * consumption data for the operation, returns the month (`YYYY-MM`) and the
   * row count. Ordered ascending by month. Returns `[]` when there is no data.
   * `count` is the raw Postgres bigint rendered as a string.
   */
  getSharingOperationConsumptionCoverage(id_sharing: number, query_runner?: QueryRunner): Promise<{ month: string; count: string }[]>;
  createSharingOperation(new_sharing_op: NewSharingOperation, query_runner?: QueryRunner): Promise<SharingOperation>;
  addConsumptions(id_sharing_operation: number, consumptionsToSave: Partial<SharingOpConsumption>[], query_runner?: QueryRunner): Promise<void>;
  getAuthorizedEans(id_sharing_operation: number, query_runner?: QueryRunner): Promise<Set<string>>;
  addKeyToSharing(id_sharing: number, id_key: number, start_date: Date, query_runner?: QueryRunner): Promise<SharingOperationKey>;
  closeSpecificKeyEntry(id_sharing: number, id_key: number, prevEndDate: Date, query_runner?: QueryRunner): Promise<void>;
  closeActiveApprovedKey(id_sharing: number, prevEndDate: Date, query_runner?: QueryRunner): Promise<void>;
  rejectSpecificKeyEntry(id_sharing: number, id_key: number, end_date: Date, query_runner?: QueryRunner): Promise<void>;
  addSharingKeyEntry(
    id_sharing: number,
    id_key: number,
    newStartDate: Date,
    status: SharingKeyStatus,
    query_runner?: QueryRunner,
  ): Promise<SharingOperationKey>;
  patchVisibility(id_sharing: number, is_public: boolean, query_runner?: QueryRunner): Promise<void>;
  deleteSharingOperation(id_sharing: number, query_runner?: QueryRunner): Promise<DeleteResult>;
  getSharingOperationMetersList(id_sharing: number, query: SharingOperationMetersQuery, query_runner?: QueryRunner): Promise<[Meter[], number]>;
  getSharingOperationKeysList(id_sharing: number, query: KeyPartialQuery, query_runner?: QueryRunner): Promise<[SharingOperationKey[], number]>;
}
