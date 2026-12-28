import { PaginationQuery } from "../../../shared/dtos/query.dtos.js";
import { Expose, Transform, Type } from "class-transformer";
import { AddressDTO, CreateAddressDTO } from "../../../shared/address/address.dtos.js";
import { MembersPartialDTO } from "../../members/api/member.dtos.js";
import {
  IsBoolean,
  IsDate,
  IsEnum,
  IsIn,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsPositive,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from "class-validator";
import { HOUSE_NUMBER_PATTERN } from "../../../shared/address/house-number.js";
import { EAN_PATTERN, normaliseEan } from "../shared/ean.js";
import { normaliseGrd } from "../shared/grd.js";
import { SharingOperationPartialDTO } from "../../sharing_operations/api/sharing_operation.dtos.js";
import { METER_ERRORS } from "../shared/meter.errors.js";
import { withError } from "../../../shared/errors/dtos.errors.validation.js";
import { ClientType, InjectionStatus, MeterDataStatus, MeterRate, ProductionChain, ReadingFrequency, TarifGroup } from "../shared/meter.types.js";
import { GLOBAL_ERRORS } from "../../../shared/errors/errors.js";
import { BlankToNull } from "../../../shared/member/blank.transform.js";
import type { MeterMissingField } from "../../../shared/meter/completeness.js";

/** Present in the body, `null` included: unlike `@IsOptional`, it refuses the null a column cannot hold. */
const isSent = (_: object, value: unknown): boolean => value !== undefined;

/**
 * A number field a form may leave empty: `""` or blanks become `null` (so `@IsOptional` skips it and
 * the column gets NULL), a numeric text becomes a number. `@Type(() => Number)` would turn `""` into
 * 0, which `@Min(1)` then refuses as if somebody had typed it.
 */
const BlankNumberToNull = (): PropertyDecorator =>
  Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
    const raw = obj[key];
    if (typeof raw !== "string") return raw;
    return raw.trim() === "" ? null : Number(raw);
  });

/**
 * An address a creation form left entirely empty is no address: `null`, like any other blank optional
 * field. Creation only: on an edit or a completion only an explicit `null` means "no address".
 * Applied after the nested conversion, so `value` is already the DTO instance (or the raw value it
 * could not convert, left for the validator).
 */
const BlankAddressToNull = (): PropertyDecorator =>
  Transform(({ value }: { value: unknown }) => {
    if (value === null || typeof value !== "object") return value;
    const parts = value as Record<string, unknown>;
    const blank = (part: unknown): boolean => part === null || part === undefined || (typeof part === "string" && part.trim() === "");
    return ["street", "number", "postcode", "city"].every((part) => blank(parts[part])) ? null : value;
  });

/**
 * Query parameters for filtering and paginating a list of meters.
 */
export class MeterPartialQuery extends PaginationQuery {
  /**
   * Filter by street name.
   */
  @Type(() => String)
  @IsString(withError(GLOBAL_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  street?: string;

  /**
   * Filter by postcode.
   */
  @Type(() => Number)
  @Min(1, withError(GLOBAL_ERRORS.GENERIC_VALIDATION.MIN_1))
  @IsInt(withError(GLOBAL_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsOptional()
  postcode?: number;

  /**
   * Filter by address number.
   *
   * Text, because `address.number` is text: `?address_number=12A` is a legitimate
   * query.
   */
  @Type(() => String)
  @IsString(withError(GLOBAL_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @MaxLength(32, withError(GLOBAL_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @Matches(HOUSE_NUMBER_PATTERN, withError(GLOBAL_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  address_number?: string;

  /**
   * Restrict to meters that ARE (true) or are NOT (false) usably on the map.
   *
   * `false` is the repair queue, and it means more than "no coordinate": an
   * address pinned to its commune centroid has a latitude but is not usefully
   * located. Those are the majority on an existing database, because the
   * 2026-08-20 migration seeded a centroid for every unambiguous postcode.
   *
   * A filter on the ordinary meters list rather than a bespoke `/unlocated`
   * endpoint: it inherits the pagination, community scoping and sort that
   * already exist, and can become a list filter chip without a second path.
   */
  @Expose()
  @Transform(({ value }) => (value === undefined ? undefined : value === "true" || value === true))
  @IsBoolean(withError(GLOBAL_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.BOOLEAN))
  @IsOptional()
  located?: boolean;

  /**
   * Filter by city name.
   */
  @Type(() => String)
  @IsString(withError(GLOBAL_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  city?: string;

  /**
   * Filter by address supplement (box, etc.).
   */
  @Type(() => String)
  @IsString(withError(GLOBAL_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  supplement?: string;

  /**
   * Filter by EAN code.
   */
  @Type(() => String)
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  EAN?: string;

  /**
   * Filter by meter number.
   */
  @Type(() => String)
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  meter_number?: string;

  /**
   * Filter by current status (active, inactive, etc.).
   */
  @Type(() => Number)
  @IsEnum(MeterDataStatus, withError(METER_ERRORS.VALIDATION.WRONG_TYPE.METER_DATA_STATUS))
  @IsOptional()
  status?: MeterDataStatus;

  /**
   * Filter by active sharing operation ID.
   */
  @Type(() => Number)
  @IsInt(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsOptional()
  sharing_operation_id?: number;

  /**
   * Filter by explicitly NOT being in a specific sharing operation ID.
   */
  @Type(() => Number)
  @IsInt(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsOptional()
  not_sharing_operation_id?: number;

  /**
   * Filter by generic member ID holder.
   */
  @Type(() => Number)
  @IsInt(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsOptional()
  holder_id?: number;

  /**
   * Only the meters that lack a field (true), or only the complete ones (false). "Incomplete" is the
   * rule behind `missing_fields` and the dashboard's `meters.incomplete`
   * (src/shared/meter/completeness.ts). `true` or `false`; anything else is refused (422).
   */
  // Not `@Type(() => Boolean)`, which reads the query string "false" as true. Any other value goes
  // through as it is, for `@IsBoolean` to refuse.
  @Expose()
  @Transform(({ value }) => (value === "true" ? true : value === "false" ? false : value === "" ? undefined : value))
  @IsBoolean(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.BOOLEAN))
  @IsOptional()
  incomplete?: boolean;
}

/**
 * Query parameters for retrieving meter consumption data.
 */
export class MeterConsumptionQuery {
  /**
   * Start date for the data range.
   */
  @Type(() => Date)
  @IsDate(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE))
  @IsOptional()
  date_start?: Date;
  /**
   * End date for the data range.
   */
  @Type(() => Date)
  @IsDate(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE))
  @IsOptional()
  date_end?: Date;
}

/**
 * Simplified DTO for a meter (partial view), typically used in lists.
 */
export class PartialMeterDTO {
  /**
   * EAN code of the meter.
   */
  @Expose()
  EAN!: string;
  /**
   * Physical meter number; null until somebody fills it in.
   */
  @Expose()
  meter_number!: string | null;
  /**
   * Address of the meter; null until somebody fills it in.
   */
  @Expose()
  address!: AddressDTO | null;
  /**
   * Current holder (member) of the meter.
   */
  @Expose()
  holder?: MembersPartialDTO;
  /**
   * Current status of the meter data.
   */
  @Expose()
  status!: MeterDataStatus;
  /**
   * ID of the meter data record selected for this view, only while it has not started yet: what
   * `PATCH /meters/data/future` edits.
   */
  @Expose()
  id_meter_data?: number;
  /**
   * Start date (`YYYY-MM-DD`) of the meter data record selected for this view.
   * In the sharing-operation tabs, lets the UI tell whether the row is a future-only
   * scheduled record (eligible for hard delete) or already-active.
   */
  @Expose()
  start_date?: string;
  /**
   * End date (`YYYY-MM-DD`) of the meter data record selected for this view, if closed.
   */
  @Expose()
  end_date?: string;
  /**
   * Active sharing operation details, if any.
   */
  @Expose()
  sharing_operation?: SharingOperationPartialDTO;
  /**
   * Injection status of the meter data record selected for this view.
   * `null` means the meter is a pure offtake point (a consumer) — used by the UI to tell
   * consumers apart from injection points when importing meters as allocation-key participants.
   */
  @Expose()
  injection_status?: InjectionStatus | null;
  /**
   * The fields the meter still lacks (src/shared/meter/completeness.ts); empty when it is complete.
   * Only on the manager's meters list: `undefined` means "not evaluated", never "complete".
   */
  @Expose()
  missing_fields?: MeterMissingField[];
}

/**
 * DTO representing detailed meter configuration and status for a specific period (history/current/future).
 * A field nobody filled in is `null`, never `0` or `""`.
 */
export class MetersDataDTO {
  @Expose()
  id!: number;
  @Expose()
  description!: string | null;
  @Expose()
  sampling_power!: number | null;
  @Expose()
  status!: MeterDataStatus;
  @Expose()
  amperage!: number | null;
  @Expose()
  rate!: MeterRate;
  @Expose()
  client_type!: ClientType;
  @Expose()
  start_date!: string;
  @Expose()
  end_date!: string;
  @Expose()
  injection_status!: InjectionStatus | null;
  @Expose()
  production_chain!: ProductionChain | null;
  @Expose()
  totalGenerating_capacity!: number | null;
  @Expose()
  member?: MembersPartialDTO;
  @Expose()
  grd!: string | null;
  /** `auto` (prefilled from the address and kept), `manual`, or null when the origin is unknown. */
  @Expose()
  grd_source!: string | null;
  /** The belgian-dso-map release an `auto` grd came from. */
  @Expose()
  grd_data_version!: string | null;
  @Expose()
  sharing_operation?: SharingOperationPartialDTO;
}

/**
 * Full DTO including physical properties and timeline of data configurations.
 */
export class MetersDTO {
  @Expose()
  EAN!: string;
  /** Null until somebody fills it in, like `address` and `phases_number`. */
  @Expose()
  meter_number!: string | null;
  @Expose()
  address!: AddressDTO | null;
  @Expose()
  holder?: MembersPartialDTO;
  @Expose()
  tarif_group!: TarifGroup;
  @Expose()
  phases_number!: number | null;
  @Expose()
  reading_frequency!: ReadingFrequency;

  /**
   * The fields the meter still lacks (src/shared/meter/completeness.ts), judged on the meter and on
   * its record in force (or, before it starts, its first one); empty when it is complete. Only on
   * the manager's detail: `undefined` means "not evaluated", never "complete".
   */
  @Expose()
  missing_fields?: MeterMissingField[];

  /**
   * Currently active meter data configuration.
   */
  @Expose()
  meter_data?: MetersDataDTO;

  /**
   * Historical meter data configurations.
   */
  @Expose()
  meter_data_history?: MetersDataDTO[];

  /**
   * Future scheduled meter data configurations.
   */
  @Expose()
  futur_meter_data?: MetersDataDTO[];
}

/**
 * DTO containing time-series consumption/injection data.
 */
export class MeterConsumptionDTO {
  /**
   * EAN code.
   */
  @Expose()
  EAN!: string;
  /**
   * Array of timestamps.
   */
  @Expose()
  timestamps!: string[];
  /**
   * Gross consumption values.
   */
  @Expose()
  gross!: number[];
  /**
   * Net consumption values.
   */
  @Expose()
  net!: number[];
  /**
   * Shared consumption values.
   */
  @Expose()
  shared!: number[];
  /**
   * Gross injection values.
   */
  @Expose()
  inj_gross!: number[];
  /**
   * Net injection values.
   */
  @Expose()
  inj_net!: number[];
  /**
   * Shared injection values.
   */
  @Expose()
  inj_shared!: number[];
}

/**
 * The fields of a MeterData configuration period that may be left out. One rule on every path that
 * writes a record (a new period, a same-day correction, the edit of a record to come): an ABSENT
 * field is inherited from the previous record / unchanged, and an explicit `null` or a blank text or
 * number leaves it empty (`@IsOptional` lets `null` through). Blanks become null before validation.
 */
export class MeterDataOptionalFieldsDTO {
  /**
   * End date of validity (`YYYY-MM-DD`, optional).
   */
  @Expose()
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE))
  @Matches(/^\d{4}-\d{2}-\d{2}$/, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE))
  @IsOptional()
  end_date?: string;

  /**
   * Description or label. Blank = empty (null).
   */
  @Expose()
  @BlankToNull()
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  description?: string | null;

  /**
   * Sampling power. Blank = empty (null), never 0.
   */
  @Expose()
  @BlankNumberToNull()
  @Min(0, withError(METER_ERRORS.VALIDATION.POWER_NOT_NEGATIVE))
  @IsNumber({}, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.NUMBER))
  @IsOptional()
  sampling_power?: number | null;

  /**
   * Amperage. Blank = empty (null), never 0.
   */
  @Expose()
  @BlankNumberToNull()
  @Min(0, withError(METER_ERRORS.VALIDATION.POWER_NOT_NEGATIVE))
  @IsNumber({}, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.NUMBER))
  @IsOptional()
  amperage?: number | null;

  /**
   * GRD (DSO) identifier: an operator's stable id (`ores`, `fluvius-imewo`).
   *
   * A legacy display name ("ORES", "Fluvius Imewo") is rewritten to its id
   * before validation; anything else is kept as sent — free text, deliberately
   * no `@IsIn`, see ../shared/grd.ts. 64 characters is far above any id and
   * well inside the column, so an over-long value is a 422 rather than a
   * Postgres 22001 surfacing as a 500.
   */
  @Expose()
  // A blank grd is no grd: null, so the column never holds "" (an unknown operator, not a value).
  @Transform(({ value }) => (typeof value === "string" ? (value.trim() === "" ? null : normaliseGrd(value)) : value))
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @MaxLength(64, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  grd?: string | null;

  /**
   * Who chose `grd`: `auto` when the form kept the value dso-lookup prefilled,
   * `manual` otherwise. Only read alongside `grd` — sent without it, it is
   * ignored and the stored provenance is kept (MeterRepository.addMeterData).
   */
  @Expose()
  @IsIn(["auto", "manual"], withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  grd_source?: "auto" | "manual" | null;

  /**
   * The belgian-dso-map release an `auto` grd came from: `YYYY.MM.N`, with a
   * `-draft` suffix accepted because dev runs on draft data and a refusal here
   * would block meter creation there.
   */
  @Expose()
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @Matches(/^\d{4}\.\d{2}\.\d+(-draft)?$/, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @MaxLength(32, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  grd_data_version?: string | null;

  // --- Production / Injection Fields ---
  // There is no "none" member: a meter without production (a consumer) stores `null`.
  // On PATCH an absent field keeps the current value and an explicit `null` clears it,
  // which is how a producer is switched to "no production" (`@IsOptional` lets `null` through).

  /**
   * Injection status. `null` = no injection (a consumer); omitted on PATCH = unchanged.
   */
  @Expose()
  @BlankNumberToNull()
  @IsEnum(InjectionStatus, withError(METER_ERRORS.VALIDATION.WRONG_TYPE.INJECTION_STATUS))
  @IsOptional()
  injection_status?: InjectionStatus | null;

  /**
   * Production chain type. `null` = no production; omitted on PATCH = unchanged.
   */
  @Expose()
  @BlankNumberToNull()
  @IsEnum(ProductionChain, withError(METER_ERRORS.VALIDATION.WRONG_TYPE.PRODUCTION_CHAIN))
  @IsOptional()
  production_chain?: ProductionChain | null;

  /**
   * Total generating capacity. Blank = empty (null), never 0.
   */
  @Expose()
  @BlankNumberToNull()
  @Min(0, withError(METER_ERRORS.VALIDATION.POWER_NOT_NEGATIVE))
  @IsNumber({}, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.NUMBER))
  @IsOptional()
  total_generating_capacity?: number | null;

  // --- Relations ---

  /**
   * ID of the associated member (holder).
   */
  @Expose()
  @Type(() => Number)
  @IsNumber({}, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsOptional()
  member_id?: number;

  /**
   * ID of the associated sharing operation.
   */
  @Expose()
  @Type(() => Number)
  @IsNumber({}, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsOptional()
  sharing_operation_id?: number;
}

/**
 * DTO for creating or updating a MeterData configuration period.
 */
export class CreateMeterDataDTO extends MeterDataOptionalFieldsDTO {
  /**
   * Start date of validity for this configuration (`YYYY-MM-DD`, calendar date, no time/zone).
   */
  @Expose()
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE))
  @Matches(/^\d{4}-\d{2}-\d{2}$/, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE))
  @IsNotEmpty(withError(METER_ERRORS.GENERIC_VALIDATION.EMPTY))
  start_date!: string;

  /**
   * Status of the meter during this period.
   */
  @Expose()
  @Type(() => Number)
  @IsEnum(MeterDataStatus, withError(METER_ERRORS.VALIDATION.WRONG_TYPE.METER_DATA_STATUS))
  @IsNotEmpty(withError(METER_ERRORS.GENERIC_VALIDATION.EMPTY))
  status!: MeterDataStatus;

  /**
   * Rate type (single, double, etc.).
   */
  @Expose()
  @Type(() => Number)
  @IsEnum(MeterRate, withError(METER_ERRORS.VALIDATION.WRONG_TYPE.METER_RATE))
  @IsNotEmpty(withError(METER_ERRORS.GENERIC_VALIDATION.EMPTY))
  rate!: MeterRate;

  /**
   * Type of client (residential, professional, etc.).
   */
  @Expose()
  @Type(() => Number)
  @IsEnum(ClientType, withError(METER_ERRORS.VALIDATION.WRONG_TYPE.CLIENT_TYPE))
  @IsNotEmpty(withError(METER_ERRORS.GENERIC_VALIDATION.EMPTY))
  client_type!: ClientType;
}

/**
 * DTO for creating a new physical meter and its initial configuration.
 */
export class CreateMeterDTO {
  // ========================================================================
  // PHYSICAL METER FIELDS
  // ========================================================================

  /**
   * EAN Code (Unique Identifier). Exactly 18 digits.
   *
   * The ONLY position in the API that enforces the format, because it is the
   * only one that mints a new EAN. Every other `EAN` on this surface identifies
   * a meter that already exists, and a pattern there would make a legacy or odd
   * EAN uneditable, undeactivatable and undeletable — see ../shared/ean.ts.
   *
   * `@Transform` runs during `plainToInstance`, before class-validator, so a
   * pasted value with surrounding whitespace is normalised rather than rejected.
   */
  @Expose()
  @Transform(({ value }) => (typeof value === "string" ? normaliseEan(value) : value))
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsNotEmpty(withError(METER_ERRORS.GENERIC_VALIDATION.EMPTY))
  @Matches(EAN_PATTERN, withError(METER_ERRORS.VALIDATION.CREATE_METER.EAN_FORMAT))
  EAN!: string;

  /**
   * Physical Meter Number. Optional: blank or absent is stored as NULL, and the meter is reported
   * incomplete (`missing_fields`).
   */
  @Expose()
  @BlankToNull()
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @MaxLength(255, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  meter_number?: string | null;

  /**
   * Address of the meter. Optional, and whole or absent: an address sent needs its street, number,
   * postcode and city; one left entirely blank is no address (NULL).
   */
  @Expose()
  @Type(() => CreateAddressDTO)
  @BlankAddressToNull()
  @ValidateNested()
  @IsOptional()
  address?: CreateAddressDTO | null;

  /**
   * Tariff group classification.
   */
  @Expose()
  @Type(() => Number)
  @IsEnum(TarifGroup, withError(METER_ERRORS.VALIDATION.WRONG_TYPE.TARIF_GROUP))
  @IsNotEmpty(withError(METER_ERRORS.GENERIC_VALIDATION.EMPTY))
  tarif_group!: TarifGroup;

  /**
   * Number of phases (min 1). Optional: blank or absent is stored as NULL.
   */
  @Expose()
  @BlankNumberToNull()
  @Min(1, withError(METER_ERRORS.VALIDATION.CREATE_METER.PHASE_NUMBER_MIN_1))
  @IsInt(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsOptional()
  phases_number?: number | null;

  /**
   * Frequency of readings.
   */
  @Expose()
  @Type(() => Number)
  @IsEnum(ReadingFrequency, withError(METER_ERRORS.VALIDATION.WRONG_TYPE.READING_FREQUENCY))
  @IsNotEmpty(withError(METER_ERRORS.GENERIC_VALIDATION.EMPTY))
  reading_frequency!: ReadingFrequency;

  // ========================================================================
  // INITIAL CONFIGURATION (Reused DTO)
  // ========================================================================

  /**
   * Initial data configuration (status, holder, etc.).
   */
  @Expose()
  @Type(() => CreateMeterDataDTO)
  @ValidateNested()
  @IsNotEmpty(withError(METER_ERRORS.GENERIC_VALIDATION.EMPTY))
  initial_data!: CreateMeterDataDTO;
}

/**
 * Body of `PATCH /meters/address` — the repair flow's write.
 *
 * Deliberately NOT reusing UpdateMeterDTO: that one is a full replace and also
 * carries meter_number, tarif_group, phases_number and reading_frequency. A
 * repair dialog fed by the meters LIST does not have those, and echoing guessed
 * values back would silently overwrite real configuration.
 */
export class UpdateMeterAddressDTO {
  /**
   * EAN of the meter to repoint.
   *
   * Deliberately NOT format-checked: this EAN identifies a meter that already
   * exists. A pattern here would make a legacy or odd EAN unmanageable. See
   * ../shared/ean.ts.
   */
  @Expose()
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsNotEmpty(withError(METER_ERRORS.GENERIC_VALIDATION.EMPTY))
  EAN!: string;

  @Expose()
  @ValidateNested()
  @Type(() => CreateAddressDTO)
  address!: CreateAddressDTO;
}

/**
 * An address as an edit sends it, checked for its types only. What it must contain is checked by
 * the service against {@link CreateAddressDTO}, on the parts that differ from the stored address
 * (MeterService.updateMeter): a part a legacy address already lacks must not lock the meter.
 */
export class MeterAddressInputDTO {
  @Expose()
  @Type(() => String)
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  street?: string | null;

  @Expose()
  @Type(() => String)
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  number?: string | null;

  @Expose()
  @Type(() => String)
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  postcode?: string | null;

  @Expose()
  @Type(() => String)
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  city?: string | null;

  @Expose()
  @Type(() => String)
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  supplement?: string | null;

  @Expose()
  @Type(() => String)
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  country?: string | null;

  @Expose()
  @Type(() => String)
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  best_address_id?: string | null;

  @Expose()
  @Type(() => Number)
  @IsLatitude(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.NUMBER))
  @IsOptional()
  latitude?: number | null;

  @Expose()
  @Type(() => Number)
  @IsLongitude(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.NUMBER))
  @IsOptional()
  longitude?: number | null;
}

/**
 * Body of `PUT /meters/`: the meter's own fields. A field left out is unchanged; `null` (or a blank
 * text) clears an optional one (meter number, address, phases) and is refused on the core (tariff
 * group, reading frequency). Only what differs from the stored meter is checked against the rules of
 * a creation, so a meter saved before a rule existed stays editable.
 */
export class UpdateMeterDTO {
  /**
   * EAN Code (Unique Identifier).
   *
   * Deliberately NOT format-checked: this EAN identifies a meter that already
   * exists. A pattern here would make a legacy or odd EAN unmanageable. See
   * ../shared/ean.ts.
   */
  @Expose()
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsNotEmpty(withError(METER_ERRORS.GENERIC_VALIDATION.EMPTY))
  EAN!: string;

  /**
   * Physical Meter Number. Absent = unchanged, null or blank = cleared.
   */
  @Expose()
  @BlankToNull()
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @MaxLength(255, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  meter_number?: string | null;

  /**
   * Address of the meter, whole. Absent = unchanged, an explicit `null` = cleared: nothing else clears
   * it, so `{}`, an array, or an object holding only a box or a pin is refused (422) rather than read
   * as "no address". An address equal to the stored one keeps it (no new address row, no geocoding).
   */
  @Expose()
  @Type(() => MeterAddressInputDTO)
  @IsObject(withError(METER_ERRORS.GENERIC_VALIDATION.EMPTY))
  @ValidateNested()
  @IsOptional()
  address?: MeterAddressInputDTO | null;

  /**
   * Tariff group classification. Absent = unchanged; null is refused.
   */
  @Expose()
  @Type(() => Number)
  @ValidateIf(isSent)
  @IsEnum(TarifGroup, withError(METER_ERRORS.VALIDATION.WRONG_TYPE.TARIF_GROUP))
  tarif_group?: TarifGroup;

  /**
   * Number of phases. Absent = unchanged, null or blank = cleared; a new value is at least 1.
   */
  @Expose()
  @BlankNumberToNull()
  @IsInt(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsOptional()
  phases_number?: number | null;

  /**
   * Frequency of readings. Absent = unchanged; null is refused.
   */
  @Expose()
  @Type(() => Number)
  @ValidateIf(isSent)
  @IsEnum(ReadingFrequency, withError(METER_ERRORS.VALIDATION.WRONG_TYPE.READING_FREQUENCY))
  reading_frequency?: ReadingFrequency;
}

/**
 * The rules a meter's own optional fields follow when they are given a value, checked by
 * MeterService.updateMeter on what an edit changes only.
 */
export class MeterOwnFieldsRulesDTO {
  @Expose()
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @MaxLength(255, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  meter_number?: string | null;

  @Expose()
  @Min(1, withError(METER_ERRORS.VALIDATION.CREATE_METER.PHASE_NUMBER_MIN_1))
  @IsInt(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsOptional()
  phases_number?: number | null;
}

/**
 * Body of `PATCH /meters/data/complete`: fills fields that are EMPTY on the meter and on its
 * reference record (the record in force, or before the meter starts its first one; see
 * src/shared/meter/completeness.ts), without creating a period.
 *
 * A field that already holds another value is refused (60023): changing a value is a dated change,
 * through `PATCH /meters/data` or `PUT /meters/`. A value equal to the stored one is accepted and
 * changes nothing. The holder and the sharing operation are never completed here (60024): who holds
 * the meter, and in which operation it shares, are dated facts.
 */
export class CompleteMeterDataDTO {
  /**
   * EAN of the meter to complete. Not format-checked: it identifies a meter that already exists.
   */
  @Expose()
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsNotEmpty(withError(METER_ERRORS.GENERIC_VALIDATION.EMPTY))
  EAN!: string;

  // --- On the meter ---

  @Expose()
  @BlankToNull()
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @MaxLength(255, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  meter_number?: string | null;

  /**
   * A whole address (street, number, postcode, city), for a meter that has none, or whose stored
   * address lacks its street, postcode or city: it then replaces it whole. `{}` is refused.
   */
  @Expose()
  @Type(() => CreateAddressDTO)
  @IsObject(withError(METER_ERRORS.GENERIC_VALIDATION.EMPTY))
  @ValidateNested()
  @IsOptional()
  address?: CreateAddressDTO | null;

  @Expose()
  @BlankNumberToNull()
  @Min(1, withError(METER_ERRORS.VALIDATION.CREATE_METER.PHASE_NUMBER_MIN_1))
  @IsInt(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsOptional()
  phases_number?: number | null;

  // --- On the reference record ---

  /** Same rules as {@link MeterDataOptionalFieldsDTO.grd}; its provenance travels with it. */
  @Expose()
  @Transform(({ value }) => (typeof value === "string" ? (value.trim() === "" ? null : normaliseGrd(value)) : value))
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @MaxLength(64, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  grd?: string | null;

  @Expose()
  @IsIn(["auto", "manual"], withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  grd_source?: "auto" | "manual" | null;

  @Expose()
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @Matches(/^\d{4}\.\d{2}\.\d+(-draft)?$/, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @MaxLength(32, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  grd_data_version?: string | null;

  @Expose()
  @BlankNumberToNull()
  @IsEnum(InjectionStatus, withError(METER_ERRORS.VALIDATION.WRONG_TYPE.INJECTION_STATUS))
  @IsOptional()
  injection_status?: InjectionStatus | null;

  @Expose()
  @BlankNumberToNull()
  @IsEnum(ProductionChain, withError(METER_ERRORS.VALIDATION.WRONG_TYPE.PRODUCTION_CHAIN))
  @IsOptional()
  production_chain?: ProductionChain | null;

  @Expose()
  @BlankNumberToNull()
  // Above 0: a power of 0 is what an empty one used to be stored as, it fills nothing.
  @IsPositive(withError(METER_ERRORS.VALIDATION.POWER_POSITIVE))
  @IsNumber({}, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.NUMBER))
  @IsOptional()
  total_generating_capacity?: number | null;

  @Expose()
  @BlankNumberToNull()
  // Above 0: a power of 0 is what an empty one used to be stored as, it fills nothing.
  @IsPositive(withError(METER_ERRORS.VALIDATION.POWER_POSITIVE))
  @IsNumber({}, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.NUMBER))
  @IsOptional()
  sampling_power?: number | null;

  @Expose()
  @BlankNumberToNull()
  // Above 0: a power of 0 is what an empty one used to be stored as, it fills nothing.
  @IsPositive(withError(METER_ERRORS.VALIDATION.POWER_POSITIVE))
  @IsNumber({}, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.NUMBER))
  @IsOptional()
  amperage?: number | null;

  @Expose()
  @BlankToNull()
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  description?: string | null;

  // --- Refused: dated changes ---

  /** Refused whatever its value (60024): a holder is set by a dated change (`PATCH /meters/data`). */
  @Expose()
  @IsOptional()
  member_id?: unknown;

  /** Refused whatever its value (60024): membership is managed by the sharing-operation endpoints. */
  @Expose()
  @IsOptional()
  sharing_operation_id?: unknown;
}

/**
 * DTO for patching meter data configuration.
 * Requires EAN to identify the meter to update.
 */
export class PatchMeterDataDTO extends CreateMeterDataDTO {
  /**
   * EAN Code of the meter to update.
   *
   * Deliberately NOT format-checked: this EAN identifies a meter that already
   * exists. A pattern here would make a legacy or odd EAN unmanageable. See
   * ../shared/ean.ts.
   */
  @Expose()
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsNotEmpty(withError(METER_ERRORS.GENERIC_VALIDATION.EMPTY))
  EAN!: string;
}

/**
 * DTO for deactivating a meter.
 * Appends an INACTIVE MeterData record starting on `date`; the remaining configuration
 * (rate, client type, holder, …) is inherited from the current record by the repository.
 */
export class DeactivateMeterDTO {
  /**
   * EAN Code of the meter to deactivate.
   *
   * Deliberately NOT format-checked: this EAN identifies a meter that already
   * exists. A pattern here would make a legacy or odd EAN unmanageable. See
   * ../shared/ean.ts.
   */
  @Expose()
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsNotEmpty(withError(METER_ERRORS.GENERIC_VALIDATION.EMPTY))
  EAN!: string;

  /**
   * Effective date of deactivation (`YYYY-MM-DD`, calendar date, no time/zone).
   */
  @Expose()
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE))
  @Matches(/^\d{4}-\d{2}-\d{2}$/, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE))
  @IsNotEmpty(withError(METER_ERRORS.GENERIC_VALIDATION.EMPTY))
  date!: string;
}

/**
 * DTO for editing a MeterData record that has not started yet, its start date included, or for
 * correcting the start date of one that has: then `start_date` is the only field accepted.
 * Every field but the id is optional: an absent one is unchanged. `null` clears the fields that may
 * be empty (end date, holder, sharing operation, production…) and is refused on the others.
 */
export class UpdateFutureMeterDataDTO extends MeterDataOptionalFieldsDTO {
  /**
   * ID of the meter data record to edit.
   */
  @Expose()
  @Type(() => Number)
  @IsNumber({}, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.NUMBER))
  @IsNotEmpty(withError(METER_ERRORS.GENERIC_VALIDATION.EMPTY))
  id_meter_data!: number;

  /**
   * New start date (`YYYY-MM-DD`), past or to come: after the previous record's start and before the
   * next record's. The previous record then ends the day before it. A record that has already started
   * cannot be moved after today.
   */
  @Expose()
  @ValidateIf(isSent)
  @IsString(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE))
  @Matches(/^\d{4}-\d{2}-\d{2}$/, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.DATE))
  start_date?: string;

  /**
   * Status of the meter during this period.
   */
  @Expose()
  @Type(() => Number)
  @ValidateIf(isSent)
  @IsEnum(MeterDataStatus, withError(METER_ERRORS.VALIDATION.WRONG_TYPE.METER_DATA_STATUS))
  status?: MeterDataStatus;

  /**
   * Rate type (single, double, etc.).
   */
  @Expose()
  @Type(() => Number)
  @ValidateIf(isSent)
  @IsEnum(MeterRate, withError(METER_ERRORS.VALIDATION.WRONG_TYPE.METER_RATE))
  rate?: MeterRate;

  /**
   * Type of client (residential, professional, etc.).
   */
  @Expose()
  @Type(() => Number)
  @ValidateIf(isSent)
  @IsEnum(ClientType, withError(METER_ERRORS.VALIDATION.WRONG_TYPE.CLIENT_TYPE))
  client_type?: ClientType;
}

/**
 * DTO for deleting future meter data
 * Require ID Meter data to identify the entry to remove
 */
export class DeleteFutureMeterDataDTO {
  /**
   * ID meter data to delete
   */
  @Expose()
  @Type(() => Number)
  @IsNumber({}, withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.NUMBER))
  @IsNotEmpty(withError(METER_ERRORS.GENERIC_VALIDATION.EMPTY))
  id_meter_data!: number;

  /**
   * If true, take the previous meter data and reactive it
   */
  @Expose()
  @Type(() => Boolean)
  @IsBoolean(withError(METER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.BOOLEAN))
  @IsOptional()
  active_previous_meter_data?: boolean;
}

/**
 * Query for `GET /meters/map`.
 *
 * Extends {@link MeterPartialQuery} rather than re-declaring its fields, so the
 * map is guaranteed to honour exactly the filters the list honours — a
 * hand-copied field list drifts the first time someone adds a filter and only
 * touches one of the two. `page` and `limit` are inherited and ignored: the map
 * is not paginated, it is capped.
 */
export class MeterMapQuery extends MeterPartialQuery {}

/**
 * The filter keys the map actually reads, in a fixed order.
 *
 * Used to build the cache key. Fixing the order means `?city=X&EAN=Y` and
 * `?EAN=Y&city=X` share one entry, and dropping page/limit means paging the
 * list does not mint a new map entry for identical data.
 */
export function pickMeterFilters(query: Record<string, unknown>): Record<string, unknown> {
  const keys = [
    "EAN",
    "meter_number",
    "street",
    "city",
    "postcode",
    "address_number",
    "supplement",
    "status",
    "holder_id",
    "sharing_operation_id",
    "not_sharing_operation_id",
    // The map honours the list's filters (MeterMapQuery), these two included: a key without them
    // served a filtered map from the cache of an unfiltered one.
    "located",
    "incomplete",
    // /me/meters/map only. Omitting it would make two members' different
    // community filters share one cache entry inside the same user scope.
    "community_name",
  ];
  const picked: Record<string, unknown> = {};
  for (const key of keys) {
    if (query[key] !== undefined) {
      picked[key] = query[key];
    }
  }
  return picked;
}

/** One plottable meter. Deliberately flat and small — thousands of these ship at once. */
export class MeterMapPointDTO {
  @Expose()
  EAN!: string;
  @Expose()
  latitude!: number;
  @Expose()
  longitude!: number;
  /** See AddressGeoPrecision. MUNICIPALITY means the pin is a commune centroid. */
  @Expose()
  geo_precision!: number | null;
  @Expose()
  status!: MeterDataStatus;
  /** Null/absent means a pure offtake point, i.e. a consumer. */
  @Expose()
  injection_status?: InjectionStatus | null;
  /** Flattened to a display string — the popup needs a label, not a member record. */
  @Expose()
  holder_name?: string;
  @Expose()
  sharing_operation_id?: number;
  @Expose()
  sharing_operation_name?: string;
  /**
   * Only set by `GET /me/meters/map`: a member's own meters can span several
   * communities, and the popup has to say which one each pin belongs to. The
   * community-scoped endpoint leaves it undefined, because there it would be
   * the same value on every point.
   */
  @Expose()
  community_name?: string;
}

/**
 * The meters map payload.
 *
 * The three counters are the point of this envelope. At launch most addresses
 * are un-geocoded, so a bare array would let the map silently show a fraction
 * of the community as though it were all of it.
 */
export class MeterMapDTO {
  @Expose()
  points!: MeterMapPointDTO[];
  /** Meters passing the filters, geocoded or not. */
  @Expose()
  total_matching!: number;
  /** Of those, the ones that have coordinates. */
  @Expose()
  total_plottable!: number;
  /** total_matching - total_plottable. Surfaced so the UI can prompt a backfill. */
  @Expose()
  missing_coordinates!: number;
  /**
   * Of the plottable ones, how many sit on a commune centroid rather than a
   * building. They ARE drawn (styled as approximate), so they are not
   * "missing" — but they are what the repair flow exists to improve.
   */
  @Expose()
  approximate!: number;
  /** True when `cap` cut the result short. */
  @Expose()
  truncated!: boolean;
  @Expose()
  cap!: number;
}
