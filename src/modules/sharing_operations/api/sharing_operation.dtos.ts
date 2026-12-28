import { Expose, Transform, Type } from "class-transformer";
import { PaginationQuery } from "../../../shared/dtos/query.dtos.js";
import type { Sort } from "../../../shared/dtos/query.dtos.js";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDate,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";
import { HOUSE_NUMBER_PATTERN } from "../../../shared/address/house-number.js";
import { KeyPartialDTO } from "../../keys/api/key.dtos.js";
import { HasMimeType, IsFile, MaxFileSize } from "../../../shared/dtos/file.validators.js";
import { SHARING_OPERATION_ERRORS } from "../shared/sharing_operation.errors.js";
import { withError } from "../../../shared/errors/dtos.errors.validation.js";
import { ProximityBasis, SharingKeyStatus, SharingOperationType } from "../shared/sharing_operation.types.js";
import { MeterDataStatus } from "../../meters/shared/meter.types.js";
import { MunicipalityPartialDTO } from "../../municipalities/api/municipality.dtos.js";
import { AddressDTO, CreateAddressDTO } from "../../../shared/address/address.dtos.js";
import { DISTRICT_NAME_MAX_LENGTH, DISTRICTS_PER_MUNICIPALITY_MAX } from "../shared/territory.js";
/**
 * Query parameters for filtering and paginating a list of sharing operations.
 */
export class SharingOperationPartialQuery extends PaginationQuery {
  /**
   * Filter by name.
   */
  @Type(() => String)
  @IsString(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  name?: string;

  /**
   * Filter by type of sharing operation.
   */
  @Type(() => Number)
  @IsEnum(SharingOperationType, withError(SHARING_OPERATION_ERRORS.VALIDATION.WRONG_TYPE.SHARING_OPERATION_TYPE))
  @IsOptional()
  type?: string;

  /**
   * Filter by NIS codes of municipalities (any-of match). Accepts repeated query
   * params (`?municipality_nis_codes=1&municipality_nis_codes=2`) or a single
   * scalar (auto-wrapped into a one-element array).
   */
  @Transform(({ value }) => {
    if (value === undefined || value === null || value === "") return undefined;
    const arr = Array.isArray(value) ? value : [value];
    return arr.map((v) => Number(v));
  })
  @IsArray(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.ARRAY))
  @IsInt(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER, { each: true }))
  @IsOptional()
  municipality_nis_codes?: number[];

  /**
   * Sort by name (ASC or DESC).
   */
  @IsIn(["ASC", "DESC"], withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.SORT))
  @IsOptional()
  sort_name?: Sort;

  /**
   * Sort by type (ASC or DESC).
   */
  @IsIn(["ASC", "DESC"], withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.SORT))
  @IsOptional()
  sort_type?: Sort;
}

export enum SharingOperationMetersQueryType {
  PAST = 1,
  NOW = 2,
  FUTURE = 3,
  /**
   * Point-in-time snapshot: the meters registered in the operation on an arbitrary date,
   * past or future. Driven by `at`.
   */
  AT_DATE = 4,
}

export class SharingOperationMetersQuery extends PaginationQuery {
  /**
   * Filter by street name.
   */
  @Type(() => String)
  @IsString(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  street?: string;

  /**
   * Filter by postcode.
   */
  @Type(() => Number)
  @Min(1, withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.MIN_1))
  @IsInt(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsOptional()
  postcode?: number;

  /**
   * Filter by address number.
   *
   * Text, because `address.number` is text: `?address_number=12A` is a legitimate
   * query.
   */
  @Type(() => String)
  @IsString(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @MaxLength(32, withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @Matches(HOUSE_NUMBER_PATTERN, withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  address_number?: string;

  /**
   * Filter by city name.
   */
  @Type(() => String)
  @IsString(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  city?: string;

  /**
   * Filter by address supplement (box, etc.).
   */
  @Type(() => String)
  @IsString(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  supplement?: string;

  /**
   * Filter by EAN code.
   */
  @Type(() => String)
  @IsString(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  EAN?: string;

  /**
   * Filter by meter number.
   */
  @Type(() => String)
  @IsString(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  meter_number?: string;

  /**
   * Filter by current status (active, inactive, etc.).
   */
  @Type(() => Number)
  @IsEnum(MeterDataStatus, withError(SHARING_OPERATION_ERRORS.VALIDATION.WRONG_TYPE.METER_DATA_STATUS))
  @IsOptional()
  status?: MeterDataStatus;

  /**
   * Filter by generic member ID holder.
   */
  @Type(() => Number)
  @IsInt(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsOptional()
  holder_id?: number;

  /**
   * PAST tab range-overlap filter: lower bound (YYYY-MM-DD).
   */
  @Type(() => String)
  @IsString(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @Matches(/^\d{4}-\d{2}-\d{2}$/, withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE))
  @IsOptional()
  start_date_from?: string;

  /**
   * PAST tab range-overlap filter: upper bound (YYYY-MM-DD).
   */
  @Type(() => String)
  @IsString(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @Matches(/^\d{4}-\d{2}-\d{2}$/, withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE))
  @IsOptional()
  end_date_to?: string;

  /**
   * FUTURE tab snapshot date (YYYY-MM-DD). Defaults to tomorrow when omitted.
   */
  @Type(() => String)
  @IsString(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @Matches(/^\d{4}-\d{2}-\d{2}$/, withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE))
  @IsOptional()
  future_at?: string;

  /**
   * AT_DATE snapshot date (YYYY-MM-DD). Defaults to today when omitted.
   *
   * Unlike `future_at`, both bounds are inclusive: `end_date` is the last day a meter is held,
   * so a meter leaving the operation on this very date is still part of it.
   */
  @Type(() => String)
  @IsString(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @Matches(/^\d{4}-\d{2}-\d{2}$/, withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE))
  @IsOptional()
  at?: string;

  /**
   * Filter by street name.
   */
  @Type(() => Number)
  @IsEnum(SharingOperationMetersQueryType, withError(SHARING_OPERATION_ERRORS.VALIDATION.WRONG_TYPE.METER_DATA_STATUS))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  type!: SharingOperationMetersQueryType;
}

/**
 * Query parameters for retrieving sharing operation consumption data.
 */
export class SharingOperationConsumptionQuery {
  /**
   * Start date for the data range.
   */
  @Type(() => Date)
  @IsDate(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE))
  @IsOptional()
  date_start?: Date;
  /**
   * End date for the data range.
   */
  @Type(() => Date)
  @IsDate(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE))
  @IsOptional()
  date_end?: Date;
}

/**
 * A commune covered by a sharing operation, with the neighbourhoods the operation
 * names in it (CER, CEC; always empty for a sharing within a building).
 */
export class SharingOperationMunicipalityDTO extends MunicipalityPartialDTO {
  @Expose()
  districts!: string[];
}

/**
 * Simplified DTO for a sharing operation (partial view), typically used in lists.
 */
export class SharingOperationPartialDTO {
  /**
   * Unique identifier.
   */
  @Expose()
  id!: number;
  /**
   * Name of the sharing operation.
   */
  @Expose()
  name!: string;
  /**
   * Type of sharing operation (e.g., Peer-to-Peer).
   */
  @Expose()
  type!: SharingOperationType;
  /**
   * Municipalities (Belgian communes) covered by this operation, with their
   * neighbourhoods.
   */
  @Expose()
  municipalities!: SharingOperationMunicipalityDTO[];
  /**
   * Why a CER covers several communes; null otherwise. See {@link ProximityBasis}.
   */
  @Expose()
  proximity_basis!: ProximityBasis | null;
}
/**
 * DTO representing a key associated with a sharing operation.
 */
export class SharingOperationKeyDTO {
  @Expose()
  id!: number;
  @Expose()
  key!: KeyPartialDTO;
  @Expose()
  start_date!: Date;
  @Expose()
  end_date?: Date;
  @Expose()
  status!: SharingKeyStatus;
}
/**
 * Full DTO including keys and history for a sharing operation.
 */
export class SharingOperationDTO extends SharingOperationPartialDTO {
  /**
   * Whether the sharing operation is publicly visible.
   */
  @Expose()
  is_public!: boolean;
  /**
   * Regulator inherited (read-only) from the parent community. Sourced from
   * `community.regulator`; not editable on the sharing operation.
   */
  @Expose()
  community_regulator?: string;
  /**
   * The building of a sharing within a building, when recorded. Detail only, for
   * the community's managers: the public lists use the partial DTO, which has no
   * address.
   */
  @Expose()
  building_address!: AddressDTO | null;
  /**
   * The APPROVED key in force today (Brussels calendar day), if any. A key approved for a later
   * date only appears here from that date on.
   */
  @Expose()
  key!: SharingOperationKeyDTO;
  /**
   * The open proposal (PENDING, not yet approved or rejected), if any.
   */
  @Expose()
  key_waiting_approval!: SharingOperationKeyDTO;
}

/**
 * DTO containing time-series consumption/injection data for a sharing operation.
 */
export class SharingOpConsumptionDTO {
  @Expose()
  id!: number;
  @Expose()
  timestamps!: string[];
  @Expose()
  gross!: number[];
  @Expose()
  net!: number[];
  @Expose()
  shared!: number[];
  @Expose()
  inj_gross!: number[];
  @Expose()
  inj_net!: number[];
  @Expose()
  inj_shared!: number[];
}

/**
 * DTO describing which Brussels calendar months already hold consumption data
 * for a sharing operation. Powers the UI "data coverage" indicator.
 * `month` is formatted `YYYY-MM` (Brussels calendar month); `count` is the
 * number of consumption rows aggregated into that month.
 */
export class SharingOpConsumptionCoverageDTO {
  @Expose()
  month!: string;
  @Expose()
  count!: number;
}

/**
 * The neighbourhoods named in one covered commune.
 */
export class MunicipalityDistrictsDTO {
  @Expose()
  @Type(() => Number)
  @IsInt(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  nis_code!: number;

  @Expose()
  @IsArray(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.ARRAY))
  @ArrayMaxSize(DISTRICTS_PER_MUNICIPALITY_MAX, withError(SHARING_OPERATION_ERRORS.VALIDATION.TERRITORY.TOO_MANY_DISTRICTS))
  @IsString(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING, { each: true }))
  @MaxLength(DISTRICT_NAME_MAX_LENGTH, withError(SHARING_OPERATION_ERRORS.VALIDATION.TERRITORY.DISTRICT_TOO_LONG, { each: true }))
  districts!: string[];
}

/**
 * DTO for creating a new sharing operation.
 *
 * The territory fields are checked together against the type by
 * `shared/territory.ts`; fields that do not apply to the type are dropped.
 */
export class CreateSharingOperationDTO {
  @Expose()
  @IsString(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  name!: string;
  @Expose()
  @Type(() => Number)
  @IsEnum(SharingOperationType, withError(SHARING_OPERATION_ERRORS.VALIDATION.WRONG_TYPE.SHARING_OPERATION_TYPE))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  type!: SharingOperationType;
  /**
   * NIS codes of the Belgian municipalities this operation covers.
   * Optional at creation; required to flip `is_public` to true.
   */
  @Expose()
  @Type(() => Number)
  @IsOptional()
  @IsArray(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.ARRAY))
  @IsInt(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER, { each: true }))
  municipality_nis_codes?: number[];

  /**
   * Why a CER covers several communes. Required for a CER with more than one
   * commune, ignored otherwise.
   */
  @Expose()
  @IsOptional()
  @IsEnum(ProximityBasis, withError(SHARING_OPERATION_ERRORS.VALIDATION.WRONG_TYPE.PROXIMITY_BASIS))
  proximity_basis?: ProximityBasis | null;
  /**
   * Neighbourhoods per covered commune (CER, CEC). When sent, it is the whole set:
   * a commune it does not name has none. When omitted, the communes the operation
   * keeps keep their neighbourhoods.
   */
  @Expose()
  @IsOptional()
  @IsArray(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.ARRAY))
  @ValidateNested({ each: true })
  @Type(() => MunicipalityDistrictsDTO)
  municipality_districts?: MunicipalityDistrictsDTO[];

  /**
   * The building of a sharing within a building. `null` clears it; omitted keeps
   * it. Ignored for any other type.
   */
  @Expose()
  @IsOptional()
  @ValidateNested()
  @Type(() => CreateAddressDTO)
  building_address?: CreateAddressDTO | null;
}

/**
 * DTO for replacing the full set of municipalities linked to a sharing operation.
 * The array may be empty (clearing all links) only if the operation is private — the
 * service rejects emptying municipalities on a public operation.
 */
export class UpdateSharingOperationMunicipalitiesDTO {
  @Expose()
  @Type(() => Number)
  @IsInt(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  id_sharing!: number;

  @Expose()
  @Type(() => Number)
  @IsArray(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.ARRAY))
  @IsInt(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER, { each: true }))
  municipality_nis_codes!: number[];

  /**
   * Why a CER covers several communes. Required for a CER with more than one
   * commune, ignored otherwise.
   */
  @Expose()
  @IsOptional()
  @IsEnum(ProximityBasis, withError(SHARING_OPERATION_ERRORS.VALIDATION.WRONG_TYPE.PROXIMITY_BASIS))
  proximity_basis?: ProximityBasis | null;
  /**
   * Neighbourhoods per covered commune (CER, CEC). When sent, it is the whole set:
   * a commune it does not name has none. When omitted, the communes the operation
   * keeps keep their neighbourhoods.
   */
  @Expose()
  @IsOptional()
  @IsArray(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.ARRAY))
  @ValidateNested({ each: true })
  @Type(() => MunicipalityDistrictsDTO)
  municipality_districts?: MunicipalityDistrictsDTO[];
}

/**
 * DTO for updating an existing sharing operation. All fields are optional; the
 * service rejects payloads where every field is undefined. When
 * `municipality_nis_codes` is included it replaces the existing set.
 */
export class UpdateSharingOperationDTO {
  @Expose()
  @IsOptional()
  @IsString(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  name?: string;

  @Expose()
  @IsOptional()
  @Type(() => Number)
  @IsEnum(SharingOperationType, withError(SHARING_OPERATION_ERRORS.VALIDATION.WRONG_TYPE.SHARING_OPERATION_TYPE))
  type?: SharingOperationType;

  @Expose()
  @IsOptional()
  @Type(() => Number)
  @IsArray(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.ARRAY))
  @IsInt(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER, { each: true }))
  municipality_nis_codes?: number[];

  /**
   * Why a CER covers several communes. Required for a CER with more than one
   * commune, ignored otherwise.
   */
  @Expose()
  @IsOptional()
  @IsEnum(ProximityBasis, withError(SHARING_OPERATION_ERRORS.VALIDATION.WRONG_TYPE.PROXIMITY_BASIS))
  proximity_basis?: ProximityBasis | null;
  /**
   * Neighbourhoods per covered commune (CER, CEC). When sent, it is the whole set:
   * a commune it does not name has none. When omitted, the communes the operation
   * keeps keep their neighbourhoods.
   */
  @Expose()
  @IsOptional()
  @IsArray(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.ARRAY))
  @ValidateNested({ each: true })
  @Type(() => MunicipalityDistrictsDTO)
  municipality_districts?: MunicipalityDistrictsDTO[];

  /**
   * The building of a sharing within a building. `null` clears it; omitted keeps
   * it. Ignored for any other type.
   */
  @Expose()
  @IsOptional()
  @ValidateNested()
  @Type(() => CreateAddressDTO)
  building_address?: CreateAddressDTO | null;
}

/**
 * DTO for associating a key with a sharing operation.
 */
export class AddKeyToSharingOperationDTO {
  @Expose()
  @Type(() => Number)
  @IsInt(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  id_key!: number;
  @Expose()
  @Type(() => Number)
  @IsInt(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  id_sharing!: number;
}

/**
 * DTO for adding meters to a sharing operation.
 */
export class AddMeterToSharingOperationDTO {
  @Expose()
  @Type(() => Number)
  @IsInt(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  id_sharing!: number;
  /**
   * Calendar date `YYYY-MM-DD` — no time/zone, to keep PAST/NOW/FUTURE classification deterministic.
   */
  @Expose()
  @IsString(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE))
  @Matches(/^\d{4}-\d{2}-\d{2}$/, withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  date!: string;
  @Expose()
  @IsString(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING, { each: true }))
  @IsArray(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.ARRAY))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  ean_list!: string[];
  /**
   * The GRD already authorises these meters in the operation since `date` (a community that existed
   * before OptimCE): they are active from that day and no procedure is prepared. Refused for a date
   * to come.
   */
  @Expose()
  @IsOptional()
  @IsBoolean(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.BOOLEAN))
  already_authorised?: boolean;
}

// The MIME type is whatever the browser guessed from the extension (a .csv is
// "application/vnd.ms-excel" where Excel is installed, sometimes "text/plain");
// the service judges the file by its content anyway.
export const CONSUMPTION_FILE_MIME_TYPES = [
  "text/csv",
  "application/csv",
  "text/plain",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
];

// 50 MB, nginx's client_max_body_size on /api/: a month of an ORES consumption
// file is about 1 MB per meter (3 iterations of 2,976 quarter-hours).
export const CONSUMPTION_FILE_MAX_BYTES = 50 * 1024 * 1024;

/**
 * DTO for uploading consumption data (file upload).
 */
export class AddConsumptionDataDTO {
  @Expose()
  @Type(() => Number)
  @IsInt(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  id_sharing_operation!: number;

  @Expose()
  @HasMimeType(CONSUMPTION_FILE_MIME_TYPES, withError(SHARING_OPERATION_ERRORS.VALIDATION.ADD_CONSUMPTION_DATA.HAS_MIME_TYPE))
  @MaxFileSize(CONSUMPTION_FILE_MAX_BYTES, withError(SHARING_OPERATION_ERRORS.VALIDATION.ADD_CONSUMPTION_DATA.FILE_TOO_BIG))
  @IsFile(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.FILE))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  file!: Express.Multer.File;
}

/**
 * DTO for updating the status of a key in a sharing operation.
 */
export class PatchKeyToSharingOperationDTO {
  @Expose()
  @Type(() => Number)
  @IsInt(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  id_key!: number;
  @Expose()
  @Type(() => Number)
  @IsInt(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  id_sharing!: number;
  @Expose()
  @Type(() => Number)
  @IsEnum(SharingKeyStatus, withError(SHARING_OPERATION_ERRORS.VALIDATION.WRONG_TYPE.SHARING_KEY_STATUS))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  status!: SharingKeyStatus;
  @Expose()
  @Type(() => Date)
  @IsDate(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  date!: Date;
}

/**
 * DTO for updating the status of a meter within a sharing operation.
 */
export class PatchMeterToSharingOperationDTO {
  @Expose()
  @Type(() => String)
  @IsString(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  id_meter!: string;

  @Expose()
  @Type(() => Number)
  @IsInt(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  id_sharing!: number;

  @Expose()
  @Type(() => Number)
  @IsIn(
    [MeterDataStatus.ACTIVE, MeterDataStatus.WAITING_GRD, MeterDataStatus.WAITING_MANAGER],
    withError(SHARING_OPERATION_ERRORS.VALIDATION.PATCH_METER_TO_SHARING_OPERATION.STATUS_OUT_OF_RANGE),
  )
  @IsEnum(MeterDataStatus, withError(SHARING_OPERATION_ERRORS.VALIDATION.WRONG_TYPE.METER_DATA_STATUS))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  status!: MeterDataStatus;

  /**
   * Calendar date `YYYY-MM-DD` — no time/zone.
   */
  @Expose()
  @IsString(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE))
  @Matches(/^\d{4}-\d{2}-\d{2}$/, withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  date!: string;
}

/**
 * DTO for toggling the visibility (is_public) of a sharing operation.
 */
export class PatchSharingOperationVisibilityDTO {
  @Expose()
  @Type(() => Number)
  @IsInt(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  id_sharing!: number;

  @Expose()
  @Type(() => Boolean)
  @IsBoolean(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.BOOLEAN))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  is_public!: boolean;
}

/**
 * DTO for removing a meter from a sharing operation.
 *
 * Two modes:
 *  - default (`hard_delete` falsy): close the meter's participation by appending an
 *    INACTIVE record starting at `date` (required).
 *  - `hard_delete = true`: physically delete the latest MeterData row when it has not
 *    yet started (start_date strictly in the future). `date` is ignored.
 */
export class RemoveMeterFromSharingOperationDTO {
  @Expose()
  @Type(() => String)
  @IsString(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  id_meter!: string;

  @Expose()
  @Type(() => Number)
  @IsInt(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsNotEmpty(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.EMPTY))
  id_sharing!: number;

  /**
   * Calendar date `YYYY-MM-DD` — required when `hard_delete` is falsy.
   */
  @Expose()
  @IsString(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE))
  @Matches(/^\d{4}-\d{2}-\d{2}$/, withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE))
  @IsOptional()
  date?: string;

  @Expose()
  @Type(() => Boolean)
  @IsBoolean(withError(SHARING_OPERATION_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.BOOLEAN))
  @IsOptional()
  hard_delete?: boolean;
}
