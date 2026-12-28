import type { ISharingOperationService } from "../domain/i-sharing_operation.service.js";
import { inject, injectable } from "inversify";
import type { ISharingOperationRepository } from "../domain/i-sharing_operation.repository.js";
import { AppDataSource } from "../../../shared/database/database.connector.js";
import {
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
  MunicipalityDistrictsDTO,
  UpdateSharingOperationDTO,
  UpdateSharingOperationMunicipalitiesDTO,
} from "../api/sharing_operation.dtos.js";
import type { IMunicipalityRepository } from "../../municipalities/domain/i-municipality.repository.js";
import type { IAddressRepository } from "../../../shared/address/i-address.repository.js";
import type { CreateAddressDTO } from "../../../shared/address/address.dtos.js";
import { type ResolvedTerritory, resolveTerritory, type TerritoryViolation } from "../shared/territory.js";
import { Pagination } from "../../../shared/dtos/ApiResponses.js";
import { SharingOpConsumption, SharingOperation, SharingOperationKey } from "../domain/sharing_operation.models.js";
import logger from "../../../shared/monitor/logger.js";
import { AppError } from "../../../shared/middlewares/error.middleware.js";
import {
  toSharingOperation,
  toSharingOperationConsumptionCoverage,
  toSharingOperationConsumptions,
  toSharingOperationKeyDTO,
  toSharingOperationPartialDTO,
} from "../shared/to_dto.js";
import * as xlsx from "xlsx";
import type { QueryRunner } from "typeorm";
import { Transactional } from "../../../shared/transactional/transaction.uow.js";
import type { IMeterRepository } from "../../meters/domain/i-meter.repository.js";
import { Meter, MeterConsumption } from "../../meters/domain/meter.models.js";
import type { IKeyRepository } from "../../keys/domain/i-key.repository.js";
import { SHARING_OPERATION_ERRORS } from "../shared/sharing_operation.errors.js";
import { MEMBER_ERRORS } from "../../members/shared/member.errors.js";
import { ProximityBasis, SharingKeyStatus, SharingOperationType } from "../shared/sharing_operation.types.js";
import { MeterDataStatus } from "../../meters/shared/meter.types.js";
import { EAN_PATTERN } from "../../meters/shared/ean.js";
import { isAppErrorLike } from "../../../shared/errors/isAppError.js";
import { PartialMeterDTO } from "../../meters/api/meter.dtos.js";
import { toMeterPartialDTO } from "../../meters/shared/to_dto.js";
import { METER_ERRORS } from "../../meters/shared/meter.errors.js";
import { KeyPartialQuery } from "../../keys/api/key.dtos.js";
import { appTodayISO, toCalendarDateString } from "../../../shared/utils/date.utils.js";
import type { IAuditLogService } from "../../audit_log/domain/i-audit-log.service.js";
import { AUDIT_ACTIONS } from "../../audit_log/domain/audit-log.actions.js";
import type { IOutboxWriter } from "../../../shared/outbox/i-outbox.writer.js";
import { CORE_EVENTS } from "../../../shared/outbox/core-events.js";
import type { IRegulatoryRepository } from "../../regulatory/domain/i-regulatory.repository.js";
import { LocalError } from "../../../shared/errors/errors.js";
import { type ConsumptionSource, openConsumptionFile } from "../shared/consumption-files/detect.js";
import { normaliseConsumptionFiles, toCanonicalCsv } from "../shared/consumption-files/normalize.js";
import {
  ConsumptionFileError,
  type ConsumptionFileErrorReason,
  type OresFileKind,
  parseOresTable,
  type TableRow,
} from "../shared/consumption-files/ores.js";
import { parseResaTimestamp, readResaSheet, readResaValue, RESA_SHEETS, type ResaColumn } from "../shared/consumption-files/resa.js";

/** What a consumption file parses into, before anything is written. */
interface ParsedConsumptions {
  consumptionsToSave: Partial<SharingOpConsumption>[];
  meterConsumptionsToSave: (Partial<MeterConsumption> & { ean: string })[];
}

/** Why the import refuses a file. The rest of the reasons only exist when files are normalised. */
const IMPORT_REFUSALS: Partial<Record<ConsumptionFileErrorReason, LocalError>> = {
  unknown_format: SHARING_OPERATION_ERRORS.ADD_CONSUMPTION_DATA.UNKNOWN_FILE_FORMAT,
  missing_columns: SHARING_OPERATION_ERRORS.ADD_CONSUMPTION_DATA.MISSING_COLUMNS,
  ean_not_text: SHARING_OPERATION_ERRORS.ADD_CONSUMPTION_DATA.EAN_CELL_NOT_TEXT,
  invalid_timestamp: SHARING_OPERATION_ERRORS.ADD_CONSUMPTION_DATA.INVALID_TIMESTAMP,
  invalid_number: SHARING_OPERATION_ERRORS.ADD_CONSUMPTION_DATA.INVALID_NUMBER,
  duplicate_row: SHARING_OPERATION_ERRORS.ADD_CONSUMPTION_DATA.DUPLICATE_ROW,
  inconsistent_values: SHARING_OPERATION_ERRORS.ADD_CONSUMPTION_DATA.INCONSISTENT_VALUES,
  decimal_unrecoverable: SHARING_OPERATION_ERRORS.ADD_CONSUMPTION_DATA.DECIMAL_UNRECOVERABLE,
};

/**
 * A file the import refuses, as the 400 that tells the user where to look: the
 * line in `value` and the column in `field` (`missing_columns` lists the missing
 * headers in `value`). The messages interpolate both.
 */
function importRefusal(error: ConsumptionFileError): AppError {
  const base = IMPORT_REFUSALS[error.reason] ?? SHARING_OPERATION_ERRORS.ADD_CONSUMPTION_DATA.UNKNOWN_FILE_FORMAT;
  return new AppError(new LocalError(base.errorCode, base.message, error.column, error.line ?? error.column), 400);
}

const NORMALISATION_REFUSALS: Record<ConsumptionFileErrorReason, LocalError> = {
  unknown_format: SHARING_OPERATION_ERRORS.NORMALIZE_CONSUMPTIONS.UNKNOWN_FILE_FORMAT,
  missing_columns: SHARING_OPERATION_ERRORS.NORMALIZE_CONSUMPTIONS.MISSING_COLUMNS,
  ean_not_text: SHARING_OPERATION_ERRORS.NORMALIZE_CONSUMPTIONS.EAN_CELL_NOT_TEXT,
  invalid_timestamp: SHARING_OPERATION_ERRORS.NORMALIZE_CONSUMPTIONS.INVALID_TIMESTAMP,
  invalid_number: SHARING_OPERATION_ERRORS.NORMALIZE_CONSUMPTIONS.INVALID_NUMBER,
  ambiguous_number: SHARING_OPERATION_ERRORS.NORMALIZE_CONSUMPTIONS.AMBIGUOUS_NUMBER,
  duplicate_row: SHARING_OPERATION_ERRORS.NORMALIZE_CONSUMPTIONS.DUPLICATE_ROW,
  inconsistent_values: SHARING_OPERATION_ERRORS.NORMALIZE_CONSUMPTIONS.INCONSISTENT_VALUES,
  decimal_unrecoverable: SHARING_OPERATION_ERRORS.NORMALIZE_CONSUMPTIONS.DECIMAL_UNRECOVERABLE,
  different_periods: SHARING_OPERATION_ERRORS.NORMALIZE_CONSUMPTIONS.DIFFERENT_PERIODS,
  duplicate_series: SHARING_OPERATION_ERRORS.NORMALIZE_CONSUMPTIONS.DUPLICATE_SERIES,
  no_usable_series: SHARING_OPERATION_ERRORS.NORMALIZE_CONSUMPTIONS.NO_USABLE_SERIES,
  wrong_step: SHARING_OPERATION_ERRORS.NORMALIZE_CONSUMPTIONS.WRONG_STEP,
  too_many_missing: SHARING_OPERATION_ERRORS.NORMALIZE_CONSUMPTIONS.TOO_MANY_MISSING,
  too_many_cells: SHARING_OPERATION_ERRORS.NORMALIZE_CONSUMPTIONS.TOO_MANY_CELLS,
  workbook_too_large: SHARING_OPERATION_ERRORS.NORMALIZE_CONSUMPTIONS.WORKBOOK_TOO_LARGE,
};

/** Refusals whose message is about the file itself: it is named even when it is the only one. */
const ABOUT_THE_FILE: ReadonlySet<ConsumptionFileErrorReason> = new Set(["unknown_format", "ean_not_text", "no_usable_series", "workbook_too_large"]);

/**
 * Files that cannot be normalised, as a 400. `field` is the column and `value`
 * the rest of what the message says (a line, the missing headers, a number of
 * minutes), with the name of the file after it when there are several.
 */
function normalisationRefusal(error: ConsumptionFileError, fileCount: number): AppError {
  const base = NORMALISATION_REFUSALS[error.reason];
  const subject = error.line ?? error.detail ?? error.column;
  const value = ABOUT_THE_FILE.has(error.reason) ? error.file : error.file && fileCount > 1 ? `${subject} (${error.file})` : subject;
  return new AppError(new LocalError(base.errorCode, base.message, error.column, value), 400);
}

/** Opens an uploaded consumption file. A workbook SheetJS cannot read is no consumption file. */
function openUploadedFile(file: Express.Multer.File): ConsumptionSource {
  try {
    return openConsumptionFile(file.buffer);
  } catch (err) {
    logger.warn({ operation: "openUploadedFile", error: err }, "Consumption file cannot be read");
    throw new AppError(SHARING_OPERATION_ERRORS.ADD_CONSUMPTION_DATA.UNKNOWN_FILE_FORMAT, 400);
  }
}

/** A file's name, for an error message: multer reads the UTF-8 that browsers send as latin1. */
function uploadedFileName(file: Express.Multer.File): string {
  const name = Buffer.from(file.originalname, "latin1").toString("utf8");
  return name.includes("\ufffd") ? file.originalname : name;
}

@injectable()
export class SharingOperationService implements ISharingOperationService {
  constructor(
    @inject("SharingOperationRepository") private sharing_operationRepository: ISharingOperationRepository,
    @inject("MeterRepository") private meterRepository: IMeterRepository,
    @inject("KeyRepository") private keyRepository: IKeyRepository,
    @inject("MunicipalityRepository") private municipalityRepository: IMunicipalityRepository,
    @inject("AppDataSource") private readonly dataSource: typeof AppDataSource,
    @inject("AuditLogService") private auditLogService: IAuditLogService,
    @inject("OutboxWriter") private readonly outbox: IOutboxWriter,
    @inject("RegulatoryRepository") private readonly regulatoryRepository: IRegulatoryRepository,
    @inject("AddressRepository") private readonly addressRepository: IAddressRepository,
  ) {}

  /**
   * Applies the territory rule (`shared/territory.ts`) to the state an operation will have,
   * and turns a violation into the matching 400.
   */
  private resolveTerritoryOrThrow(
    operation: string,
    input: {
      type: SharingOperationType;
      nis_codes: readonly number[];
      proximity_basis: ProximityBasis | null;
      districts: ReadonlyMap<number, readonly string[]>;
      has_building_address: boolean;
    },
  ): ResolvedTerritory {
    const result = resolveTerritory(input);
    if (result.ok) return result.territory;
    const errors: Record<TerritoryViolation, AppError> = {
      building_single_municipality: new AppError(SHARING_OPERATION_ERRORS.TERRITORY.BUILDING_SINGLE_MUNICIPALITY, 400),
      proximity_basis_required: new AppError(SHARING_OPERATION_ERRORS.TERRITORY.PROXIMITY_BASIS_REQUIRED, 400),
      districts_unknown_municipality: new AppError(SHARING_OPERATION_ERRORS.TERRITORY.DISTRICTS_UNKNOWN_MUNICIPALITY, 400),
    };
    logger.warn(
      { operation, type: input.type, nis_codes: input.nis_codes, violation: result.violation },
      "Territory does not fit the operation type",
    );
    throw errors[result.violation];
  }

  /** The neighbourhoods a request sends, keyed by commune. */
  private static districtsFromDto(sent: MunicipalityDistrictsDTO[]): Map<number, string[]> {
    const map = new Map<number, string[]>();
    for (const entry of sent) {
      map.set(entry.nis_code, [...(map.get(entry.nis_code) ?? []), ...entry.districts]);
    }
    return map;
  }

  /** Whether an operation has a building address stored. */
  private static hasBuildingAddress(operation: SharingOperation): boolean {
    return typeof operation.id_building_address === "number";
  }

  /** The neighbourhoods an operation already has, keyed by commune. */
  private static districtsOf(operation: SharingOperation): Map<number, string[]> {
    return new Map((operation.municipalities ?? []).map((link) => [link.nis_code, link.districts ?? []]));
  }

  /**
   * The building address to store: a new or existing address row when one is sent and the
   * type keeps it, `null` when the type drops it, `undefined` to leave the stored one alone.
   */
  private async buildingAddressId(
    sent: CreateAddressDTO | null | undefined,
    territory: ResolvedTerritory,
    query_runner?: QueryRunner,
  ): Promise<number | null | undefined> {
    if (!territory.keep_building_address) return null;
    if (sent === undefined) return undefined;
    if (sent === null) return null;
    const address = await this.addressRepository.addAddress(sent, query_runner);
    return address.id;
  }

  /**
   * Validates the requested NIS codes against the municipality reference table.
   * Throws if any of them is not found.
   */
  private async assertMunicipalitiesExist(nis_codes: number[], unknownError: AppError, query_runner?: QueryRunner): Promise<void> {
    const unique = Array.from(new Set(nis_codes));
    const found = await this.municipalityRepository.findManyByNisCodes(unique, query_runner);
    if (found.length !== unique.length) {
      const foundCodes = new Set(found.map((m) => m.nis_code));
      const missing = unique.filter((c) => !foundCodes.has(c));
      logger.warn({ operation: "assertMunicipalitiesExist", missing }, "Unknown municipality NIS codes provided");
      throw unknownError;
    }
  }

  /**
   * Imports a DSO's consumption file into a sharing operation: RESA's workbook,
   * or either of the two files ORES sends every month (consumption, production),
   * as CSV or as a workbook. The format is recognised by the content
   * (`shared/consumption-files/detect.ts`), never by the file's name.
   *
   * Only the operation's meters are imported. Readings are upserted per meter and
   * as operation-wide totals; an ORES file writes only its own side of them (see
   * `parseOresFile`). Nothing is written when the file is refused.
   * @param dto - DTO containing the file and sharing operation ID.
   * @param query_runner - Optional query runner for transaction.
   * @throws AppError if the file is not recognised or is refused, or if a database error occurs.
   */
  @Transactional()
  async addConsumptionDataToSharing(dto: AddConsumptionDataDTO, query_runner?: QueryRunner): Promise<void> {
    const sharingOp = await this.sharing_operationRepository.getSharingOperationById(dto.id_sharing_operation, query_runner);
    if (!sharingOp) {
      logger.warn({ operation: "addConsumptionDataToSharing", id: dto.id_sharing_operation }, "Sharing operation not found or not accessible");
      throw new AppError(SHARING_OPERATION_ERRORS.GET_SHARING_OPERATION.SHARING_OPERATION_NOT_FOUND, 400);
    }

    // 1. Open the file.
    const source = openUploadedFile(dto.file);

    // 2. Get Authorized EANs for this Sharing Operation
    // We fetch the list of EANs that have a MeterData entry linked to this Sharing Operation (Active or Historic)
    // This ensures we only aggregate/save data for meters that are actually part of the operation.
    const authorizedEansSet = await this.sharing_operationRepository.getAuthorizedEans(dto.id_sharing_operation, query_runner);
    if (authorizedEansSet.size === 0) {
      logger.error({ operation: "addConsumptionDataToSharing" }, "No meter authorized to be added");
      throw new AppError(SHARING_OPERATION_ERRORS.ADD_CONSUMPTION_DATA.NO_METER_AUTHORIZED, 400);
    }

    // 3. Parse
    let parsed: ParsedConsumptions & { format: string };
    try {
      parsed =
        source.type === "resa"
          ? { format: "resa", ...this.parseResaWorkbook(source.workbook, authorizedEansSet, dto.id_sharing_operation) }
          : this.parseOresFile(source.rows, authorizedEansSet, dto.id_sharing_operation);
    } catch (err) {
      if (!(err instanceof ConsumptionFileError)) throw err;
      logger.warn(
        {
          operation: "addConsumptionDataToSharing",
          id_sharing_operation: dto.id_sharing_operation,
          reason: err.reason,
          line: err.line,
          column: err.column,
        },
        "Consumption file refused",
      );
      throw importRefusal(err);
    }
    const { format, consumptionsToSave, meterConsumptionsToSave } = parsed;

    if (consumptionsToSave.length === 0) {
      logger.warn({ operation: "addConsumptionData", format }, "No consumption data found in file");
      return;
    }

    // 4. Save to Repository
    // Both writes are upserts taken under the community's consumption-import
    // lock (`lockConsumptionImport`): an upload that overlaps a running one, e.g.
    // a retry after a gateway timeout, waits for it and then updates its rows.
    try {
      // Save global aggregation
      await this.sharing_operationRepository.addConsumptions(dto.id_sharing_operation, consumptionsToSave, query_runner);

      // Save meter-specific consumption if any
      if (meterConsumptionsToSave.length > 0) {
        await this.meterRepository.addMeterConsumptions(dto.id_sharing_operation, meterConsumptionsToSave, query_runner);
      }
      await this.auditLogService.log(
        {
          action: AUDIT_ACTIONS.SHARING_OP_CONSUMPTION_UPLOADED,
          entity_type: "sharing_op_consumption",
          entity_id: dto.id_sharing_operation.toString(),
          payload: { id_sharing_operation: dto.id_sharing_operation, format },
        },
        query_runner,
      );
    } catch (err) {
      logger.error({ operation: "addConsumptionData", error: err }, "Failed to save consumption data");
      throw new AppError(SHARING_OPERATION_ERRORS.ADD_CONSUMPTION_DATA.DATABASE_ADD, 400);
    }
  }

  /**
   * RESA's workbook: one column per EAN on each of the sheets « Brut Rep »
   * (gross), « Partagé Rep » (shared) and « Net Rep » (net), a « Prélèvement »
   * column for what a meter draws and an « Injection » one for what it injects.
   * Every reading column of a meter is set.
   */
  private parseResaWorkbook(workbook: xlsx.WorkBook, authorizedEansSet: Set<string>, id_sharing_operation: number): ParsedConsumptions {
    const sheetNames = RESA_SHEETS;
    // Every data column we could NOT import, with the reason. Collected across
    // all three sheets and reported: an EAN column that is silently dropped is
    // a whole meter's month of consumption vanishing behind a 200.
    const droppedColumns: { sheet: string; header: string; ean: string | null; reason: string }[] = [];

    // Data Structures
    const parsedSheets: Record<
      string,
      {
        timestamp: string;
        dateObj: Date;
        ean: string;
        type: string;
        value: number;
      }[]
    > = {};

    // Map<EAN, Map<ISO_TIMESTAMP, Data>>
    const meterMap = new Map<
      string,
      Map<
        string,
        {
          timestamp: Date;
          gross: number;
          net: number;
          shared: number;
          inj_gross: number;
          inj_net: number;
          inj_shared: number;
        }
      >
    >();

    const sharingAgg = new Map<
      string, // ISO Timestamp
      {
        timestamp: Date;
        gross: number;
        net: number;
        shared: number;
        inj_gross: number;
        inj_net: number;
        inj_shared: number;
      }
    >();

    // 2. Iterate Sheets and Rows
    for (const sheetName of sheetNames) {
      const sheet = workbook.Sheets[sheetName];
      if (!sheet) continue; // Skip if sheet missing

      const table = readResaSheet(sheet);
      if (!table) continue;

      // Keep the operation's own meters
      const columnMap: (ResaColumn & { ean: string })[] = [];
      for (const column of table.columns) {
        const { header, ean, numericEan } = column;
        if (ean && authorizedEansSet.has(ean)) {
          columnMap.push({ ...column, ean });
          continue;
        }

        // Four distinct problems with four different fixes, so they are told
        // apart rather than all becoming "column missing".
        droppedColumns.push({
          sheet: sheetName,
          header,
          ean,
          reason: !ean ? "missing_ean" : numericEan ? "numeric_ean_cell" : EAN_PATTERN.test(ean) ? "unauthorized_ean" : "malformed_ean",
        });
      }

      const sheetData: {
        timestamp: string;
        dateObj: Date;
        ean: string;
        type: string;
        value: number;
      }[] = [];

      for (const row of table.rows) {
        const timestamp = parseResaTimestamp(row.cells[0]);
        if (!timestamp) {
          logger.error({ operation: "parseExcelData" }, "Invalid date format in Excel");
          throw new AppError(SHARING_OPERATION_ERRORS.PARSE_EXCEL_DATA.INVALID_DATE_FORMAT, 400);
        }
        const isoTimestamp = timestamp.toISOString();

        for (const col of columnMap) {
          const numValue = readResaValue(row, col);
          if (numValue === null) continue;

          sheetData.push({
            timestamp: isoTimestamp,
            dateObj: timestamp,
            ean: col.ean,
            type: col.type,
            value: numValue,
          });

          // --- Aggregation Logic (Global) ---

          // 1. Init Aggregation map if missing
          if (!sharingAgg.has(isoTimestamp)) {
            sharingAgg.set(isoTimestamp, {
              timestamp: timestamp,
              gross: 0,
              net: 0,
              shared: 0,
              inj_gross: 0,
              inj_net: 0,
              inj_shared: 0,
            });
          }
          const agg = sharingAgg.get(isoTimestamp)!;

          // 2. Aggregate values based on Sheet and Type
          if (col.type === "consumption") {
            if (sheetName === "Brut Rep") agg.gross += numValue;
            if (sheetName === "Net Rep") agg.net += numValue;
            if (sheetName === "Partagé Rep") agg.shared += numValue;
          } else if (col.type === "injection") {
            if (sheetName === "Brut Rep") agg.inj_gross += numValue;
            if (sheetName === "Net Rep") agg.inj_net += numValue;
            if (sheetName === "Partagé Rep") agg.inj_shared += numValue;
          }

          // --- Aggregation Logic (Meter) ---

          if (!meterMap.has(col.ean)) {
            meterMap.set(col.ean, new Map());
          }
          const meterTimeMap = meterMap.get(col.ean)!;

          if (!meterTimeMap.has(isoTimestamp)) {
            meterTimeMap.set(isoTimestamp, {
              timestamp: timestamp,
              gross: 0,
              net: 0,
              shared: 0,
              inj_gross: 0,
              inj_net: 0,
              inj_shared: 0,
            });
          }
          const meterAgg = meterTimeMap.get(isoTimestamp)!;

          if (col.type === "consumption") {
            if (sheetName === "Brut Rep") meterAgg.gross = numValue;
            if (sheetName === "Net Rep") meterAgg.net = numValue;
            if (sheetName === "Partagé Rep") meterAgg.shared = numValue;
          } else if (col.type === "injection") {
            if (sheetName === "Brut Rep") meterAgg.inj_gross = numValue;
            if (sheetName === "Net Rep") meterAgg.inj_net = numValue;
            if (sheetName === "Partagé Rep") meterAgg.inj_shared = numValue;
          }
        }
      }
      parsedSheets[sheetName] = sheetData;
    }

    // 3. Prepare Data for Repository

    // 3a. Global Consumption
    const consumptionsToSave: Partial<SharingOpConsumption>[] = Array.from(sharingAgg.values()).map((agg) => ({
      timestamp: agg.timestamp,
      gross: agg.gross,
      net: agg.net,
      shared: agg.shared,
      inj_gross: agg.inj_gross,
      inj_net: agg.inj_net,
      inj_shared: agg.inj_shared,
    }));

    // 3a-bis. Report what did not make it in, BEFORE anything is written.
    //
    // A numeric EAN cell is a broken workbook, not bad data: Excel stored the
    // EAN as a double, so its low digits are already gone and no column in that
    // file can be trusted. Importing the subset that happens to still match
    // would be a silent partial import of billing-grade data, so the whole
    // upload is refused. `addConsumptionDataToSharing` is @Transactional, so
    // nothing is persisted. The operator's fix is ten seconds in Excel.
    const numericEanColumns = droppedColumns.filter((column) => column.reason === "numeric_ean_cell");
    if (numericEanColumns.length > 0) {
      logger.error(
        { operation: "addConsumptionDataToSharing", id_sharing_operation: id_sharing_operation, numericEanColumns },
        "EAN row is stored as numbers; 18-digit EANs have already lost precision in the file",
      );
      throw new AppError(SHARING_OPERATION_ERRORS.ADD_CONSUMPTION_DATA.EAN_CELL_NOT_TEXT, 400);
    }

    // Everything else is reported, never fatal: a real RESA workbook covers
    // meters outside this operation, and refusing on that would block every
    // legitimate import.
    if (droppedColumns.length > 0) {
      logger.warn(
        { operation: "addConsumptionDataToSharing", id_sharing_operation: id_sharing_operation, droppedColumns },
        "Consumption columns dropped",
      );
    }

    // 3b. Meter Consumption
    const meterConsumptionsToSave: (Partial<MeterConsumption> & { ean: string })[] = [];
    for (const [ean, timeMap] of meterMap.entries()) {
      for (const agg of timeMap.values()) {
        meterConsumptionsToSave.push({
          ean: ean,
          timestamp: agg.timestamp,
          gross: agg.gross,
          net: agg.net,
          shared: agg.shared,
          inj_gross: agg.inj_gross,
          inj_net: agg.inj_net,
          inj_shared: agg.inj_shared,
        });
      }
    }

    return { consumptionsToSave, meterConsumptionsToSave };
  }

  /**
   * One of ORES's two monthly files (`shared/consumption-files/ores.ts`). The
   * consumption file fills gross / net / shared, the production file inj_gross /
   * inj_net / inj_shared, and each leaves the other side undefined: the upsert
   * then keeps what the other file stored on the same rows, whatever the order
   * in which the two are uploaded.
   */
  private parseOresFile(
    rows: Iterable<TableRow>,
    authorizedEans: Set<string>,
    id_sharing_operation: number,
  ): ParsedConsumptions & { format: OresFileKind } {
    const result = parseOresTable(rows, { authorizedEans });

    if (result.unknownEans.size > 0) {
      logger.warn(
        { operation: "addConsumptionDataToSharing", id_sharing_operation, format: result.kind, unknownEans: [...result.unknownEans] },
        "Rows of EANs outside the operation skipped",
      );
    }
    // Not one EAN of the file in the operation: most likely another operation's
    // file. Say so, rather than answer 200 for an import of nothing.
    if (result.readings.length === 0 && result.unknownEans.size > 0) {
      throw new AppError(SHARING_OPERATION_ERRORS.ADD_CONSUMPTION_DATA.NO_METER_AUTHORIZED, 400);
    }
    logger.info(
      {
        operation: "addConsumptionDataToSharing",
        id_sharing_operation,
        format: result.kind,
        readings: result.readings.length,
        restoredCells: result.restoredCells,
      },
      "ORES file parsed",
    );

    const columns = result.kind === "ores_consumption" ? (["gross", "net", "shared"] as const) : (["inj_gross", "inj_net", "inj_shared"] as const);
    const totals = new Map<number, Partial<SharingOpConsumption>>();
    const meterConsumptionsToSave: (Partial<MeterConsumption> & { ean: string })[] = [];
    for (const reading of result.readings) {
      const time = reading.timestamp.getTime();
      let total = totals.get(time);
      if (!total) {
        total = { timestamp: reading.timestamp };
        for (const column of columns) total[column] = 0;
        totals.set(time, total);
      }
      const meterReading: Partial<MeterConsumption> & { ean: string } = { ean: reading.ean, timestamp: reading.timestamp };
      for (const column of columns) {
        const value = reading[column] ?? 0;
        total[column] = (total[column] ?? 0) + value;
        meterReading[column] = value;
      }
      meterConsumptionsToSave.push(meterReading);
    }

    return { format: result.kind, consumptionsToSave: [...totals.values()], meterConsumptionsToSave };
  }

  /**
   * Turns one to three consumption files into the canonical CSV that the key
   * simulation and generation services read (`shared/consumption-files/normalize.ts`).
   * Stateless: no sharing operation, every EAN of the files, and nothing is written.
   * @param files - One to three uploaded files.
   * @returns The CSV.
   * @throws AppError if a file is refused, or if the files do not go together.
   */
  normalizeConsumptionFiles(files: Express.Multer.File[]): string {
    try {
      const table = normaliseConsumptionFiles(files.map((file) => ({ name: uploadedFileName(file), content: file.buffer })));
      logger.info(
        {
          operation: "normalizeConsumptionFiles",
          files: files.length,
          format: table.format,
          series: table.series.length,
          rows: table.rowCount,
          restoredCells: table.restoredCells,
          filledCells: table.filledCells,
          columnsWithoutEan: table.columnsWithoutEan,
        },
        "Consumption files normalised",
      );
      return toCanonicalCsv(table);
    } catch (err) {
      if (!(err instanceof ConsumptionFileError)) throw err;
      logger.warn(
        { operation: "normalizeConsumptionFiles", reason: err.reason, file: err.file, line: err.line, column: err.column, detail: err.detail },
        "Consumption files cannot be normalised",
      );
      throw normalisationRefusal(err, files.length);
    }
  }

  /**
   * Adds an allocation key to a sharing operation, setting it to a pending/waiting status.
   * Validates both the sharing operation and the key exist.
   * @param new_key_to_operation - DTO with key ID and sharing ID.
   * @param query_runner - Optional query runner.
   */
  @Transactional()
  async addKeyToSharing(new_key_to_operation: AddKeyToSharingOperationDTO, query_runner?: QueryRunner): Promise<void> {
    const { id_sharing, id_key } = new_key_to_operation;

    // 1. Validate Sharing Operation
    const sharingOp = await this.sharing_operationRepository.getSharingOperationById(id_sharing, query_runner);
    if (!sharingOp) {
      logger.warn({ operation: "addKeyToSharing", id_sharing }, "Sharing operation not found or not accessible");
      throw new AppError(SHARING_OPERATION_ERRORS.ADD_KEY_TO_SHARING.SHARING_OPERATION_NOT_FOUND, 400);
    }

    // 2. Validate Key
    // Assuming KeyRepository has a method to get/validate key by ID.
    // If not, we should at least try to fetch it.
    const key = await this.keyRepository.getKeyById(id_key, query_runner);
    if (!key) {
      logger.warn({ operation: "addKeyToSharing", id_key }, "Allocation Key not found or not accessible");
      throw new AppError(SHARING_OPERATION_ERRORS.ADD_KEY_TO_SHARING.ALLOCATION_KEY_NOT_FOUND, 400);
    }

    // 3. Add Key to Sharing Operation
    try {
      // We use current date as start_date since DTO doesn't provide it
      const created = await this.sharing_operationRepository.addKeyToSharing(id_sharing, id_key, new Date(), query_runner);
      await this.auditLogService.log(
        {
          action: AUDIT_ACTIONS.SHARING_OPERATION_KEY_CREATED,
          entity_type: "sharing_operation_key",
          entity_id: created.id?.toString(),
          payload: { id_sharing, id_key, start_date: created.start_date, status: "PENDING" },
        },
        query_runner,
      );
    } catch (err) {
      logger.error({ operation: "addKeyToSharing", error: err }, "Failed to add key to sharing operation");
      throw new AppError(SHARING_OPERATION_ERRORS.ADD_KEY_TO_SHARING.DATABASE_ADD, 400);
    }
  }

  /**
   * Adds a list of meters to a sharing operation.
   * Validates that meters participate in the community and adds them with 'WAITING_GRD' status, or
   * 'ACTIVE' when the GRD already authorises them since that date (`already_authorised`).
   * @param new_meters_to_operation - DTO with meter EANs and sharing ID.
   * @param query_runner - Optional query runner.
   */
  @Transactional()
  async addMeterToSharing(new_meters_to_operation: AddMeterToSharingOperationDTO, query_runner?: QueryRunner): Promise<void> {
    const { id_sharing, date, ean_list, already_authorised = false } = new_meters_to_operation;
    if (already_authorised && date > appTodayISO()) {
      logger.warn({ operation: "addMeterToSharing", id_sharing, date }, "Meters declared already authorised on a date to come");
      throw new AppError(SHARING_OPERATION_ERRORS.ADD_METER_TO_SHARING.AUTHORISED_NOT_YET, 400);
    }
    const status = already_authorised ? MeterDataStatus.ACTIVE : MeterDataStatus.WAITING_GRD;

    // 1. Security Check: Sharing Operation
    // Verify the sharing operation exists and belongs to the user's community.
    // The repository method automatically applies the community scope.
    const sharingOp = await this.sharing_operationRepository.getSharingOperationById(id_sharing, query_runner);
    if (!sharingOp) {
      logger.warn({ operation: "addMeterToSharing", id_sharing }, "Sharing operation not found or not accessible");
      throw new AppError(SHARING_OPERATION_ERRORS.ADD_METER_TO_SHARING.SHARING_OPERATION_NOT_FOUND, 400);
    }

    // 2. Security Check: Meters
    // Verify that all meters in the list exist and belong to the user's community.
    const areMetersValid = await this.meterRepository.areMetersInCommunity(ean_list, query_runner);
    if (!areMetersValid) {
      logger.warn({ operation: "addMeterToSharing", ean_list }, "One or more meters not found in the community");
      throw new AppError(SHARING_OPERATION_ERRORS.ADD_METER_TO_SHARING.METERS_INVALID, 400);
    }

    try {
      for (const ean of ean_list) {
        if (already_authorised) {
          await this.assertNotAwaitingProcedure(ean, id_sharing, query_runner);
        }
        await this.meterRepository.addMeterData(
          ean,
          {
            sharing_operation: { id: id_sharing } as SharingOperation,
            start_date: date,
            status,
          },
          query_runner,
          already_authorised,
        );
      }
      await this.auditLogService.log(
        {
          action: AUDIT_ACTIONS.METER_DATA_CREATED,
          entity_type: "meter_data",
          payload: { id_sharing, ean_list, start_date: date, status: MeterDataStatus[status], already_authorised },
        },
        query_runner,
      );
    } catch (err) {
      if (isAppErrorLike(err)) {
        throw err;
      }
      logger.error({ operation: "addMeterToSharing", error: err }, "Failed to add meters to sharing operation");
      throw new AppError(SHARING_OPERATION_ERRORS.ADD_METER_TO_SHARING.DATABASE_ADD, 400);
    }
  }

  /**
   * A meter already in the operation whose procedure is under way takes its status from it, so it
   * cannot be declared authorised by adding it again (same rule as `patchMeterStatus`).
   */
  private async assertNotAwaitingProcedure(ean: string, id_sharing: number, query_runner?: QueryRunner): Promise<void> {
    const latest = await this.meterRepository.getLastMeterData(ean, query_runner);
    if (latest?.sharing_operation?.id === id_sharing && (await this.regulatoryRepository.drivesMeter(id_sharing, ean, query_runner))) {
      logger.warn({ operation: "addMeterToSharing", ean, id_sharing }, "The meter's status follows its administrative procedure");
      throw new AppError(SHARING_OPERATION_ERRORS.PATCH_METER_STATUS.STATUS_FOLLOWS_PROCEDURE, 409);
    }
  }

  /**
   * Creates a new sharing operation entity. Municipalities are optional; the
   * operation is created private. Setting it public later requires at least
   * one municipality (enforced by `patchVisibility`). The territory must fit the
   * type (`shared/territory.ts`).
   * @param new_sharing_operations - DTO with details for the new operation.
   * @param query_runner - Optional query runner.
   */
  @Transactional()
  async createSharingOperation(new_sharing_operations: CreateSharingOperationDTO, query_runner?: QueryRunner): Promise<void> {
    const nis_codes = new_sharing_operations.municipality_nis_codes ?? [];
    if (nis_codes.length > 0) {
      await this.assertMunicipalitiesExist(
        nis_codes,
        new AppError(SHARING_OPERATION_ERRORS.CREATE_SHARING_OPERATION.UNKNOWN_MUNICIPALITY, 400),
        query_runner,
      );
    }
    const territory = this.resolveTerritoryOrThrow("createSharingOperation", {
      type: new_sharing_operations.type,
      nis_codes,
      proximity_basis: new_sharing_operations.proximity_basis ?? null,
      districts: SharingOperationService.districtsFromDto(new_sharing_operations.municipality_districts ?? []),
      has_building_address: !!new_sharing_operations.building_address,
    });
    try {
      const id_building_address = await this.buildingAddressId(new_sharing_operations.building_address, territory, query_runner);
      const created = await this.sharing_operationRepository.createSharingOperation(
        {
          name: new_sharing_operations.name,
          type: new_sharing_operations.type,
          proximity_basis: territory.proximity_basis,
          id_building_address: id_building_address ?? null,
          municipalities: territory.municipalities,
        },
        query_runner,
      );
      await this.auditLogService.log(
        {
          action: AUDIT_ACTIONS.SHARING_OPERATION_CREATED,
          entity_type: "sharing_operation",
          entity_id: created.id.toString(),
          payload: {
            name: new_sharing_operations.name,
            type: new_sharing_operations.type,
            municipality_nis_codes: territory.municipalities.map((m) => m.nis_code),
            proximity_basis: territory.proximity_basis,
            has_building_address: typeof id_building_address === "number",
          },
        },
        query_runner,
      );
      await this.outbox.append(
        {
          id_community: created.community.id,
          aggregate_type: "operation",
          aggregate_id: created.id,
          event_type: CORE_EVENTS.OPERATION_CREATED,
          payload: { id_sharing_operation: created.id, name: new_sharing_operations.name, type: new_sharing_operations.type },
        },
        query_runner,
      );
    } catch (err) {
      if (isAppErrorLike(err)) {
        throw err;
      }
      logger.error({ operation: "createSharingOperation", error: err }, `An error occurred while saving a new sharing operation`);
      throw new AppError(SHARING_OPERATION_ERRORS.CREATE_SHARING_OPERATION.DATABASE_ADD, 400);
    }
  }

  /**
   * Replaces the full set of municipalities linked to a sharing operation, with
   * their neighbourhoods and, for a CER, the ground for covering several.
   * The operation must belong to the caller's community. Clearing the list is
   * allowed only if the operation is currently private — a public operation
   * must always cover at least one municipality. The result must fit the
   * operation's type (`shared/territory.ts`).
   */
  @Transactional()
  async updateMunicipalities(dto: UpdateSharingOperationMunicipalitiesDTO, query_runner?: QueryRunner): Promise<void> {
    const sharingOp = await this.sharing_operationRepository.getSharingOperationById(dto.id_sharing, query_runner);
    if (!sharingOp) {
      logger.error({ operation: "updateMunicipalities", id_sharing: dto.id_sharing }, "Sharing operation not found");
      throw new AppError(SHARING_OPERATION_ERRORS.UPDATE_MUNICIPALITIES.SHARING_OPERATION_NOT_FOUND, 400);
    }
    if (dto.municipality_nis_codes.length === 0 && sharingOp.is_public) {
      logger.warn(
        { operation: "updateMunicipalities", id_sharing: dto.id_sharing },
        "Refusing to clear municipalities on a public sharing operation",
      );
      throw new AppError(SHARING_OPERATION_ERRORS.UPDATE_MUNICIPALITIES.MUNICIPALITIES_REQUIRED_FOR_PUBLIC, 400);
    }
    if (dto.municipality_nis_codes.length > 0) {
      await this.assertMunicipalitiesExist(
        dto.municipality_nis_codes,
        new AppError(SHARING_OPERATION_ERRORS.UPDATE_MUNICIPALITIES.UNKNOWN_MUNICIPALITY, 400),
        query_runner,
      );
    }
    const territory = this.resolveTerritoryOrThrow("updateMunicipalities", {
      type: sharingOp.type,
      nis_codes: dto.municipality_nis_codes,
      proximity_basis: dto.proximity_basis !== undefined ? dto.proximity_basis : (sharingOp.proximity_basis ?? null),
      districts:
        dto.municipality_districts !== undefined
          ? SharingOperationService.districtsFromDto(dto.municipality_districts)
          : SharingOperationService.districtsOf(sharingOp),
      has_building_address: SharingOperationService.hasBuildingAddress(sharingOp),
    });
    try {
      await this.sharing_operationRepository.replaceMunicipalities(dto.id_sharing, territory.municipalities, query_runner);
      await this.sharing_operationRepository.updateSharingOperationFields(
        dto.id_sharing,
        { proximity_basis: territory.proximity_basis },
        query_runner,
      );
      const changed_fields = ["municipality_nis_codes"];
      if (dto.municipality_districts !== undefined) changed_fields.push("municipality_districts");
      if (dto.proximity_basis !== undefined) changed_fields.push("proximity_basis");
      await this.auditLogService.log(
        {
          action: AUDIT_ACTIONS.SHARING_OPERATION_UPDATED,
          entity_type: "sharing_operation",
          entity_id: dto.id_sharing.toString(),
          payload: {
            changed_fields,
            municipality_nis_codes: territory.municipalities.map((m) => m.nis_code),
            proximity_basis: territory.proximity_basis,
          },
        },
        query_runner,
      );
    } catch (err) {
      logger.error({ operation: "updateMunicipalities", error: err }, "Failed to replace sharing operation municipalities");
      throw new AppError(SHARING_OPERATION_ERRORS.UPDATE_MUNICIPALITIES.DATABASE_UPDATE, 400);
    }
  }

  /**
   * Updates the editable fields of a sharing operation in one shot. Any field
   * left undefined on the DTO is preserved. Rejects when no field is provided,
   * when an operation is not found in the caller's community scope, when
   * the change would leave a public operation without any municipality, or
   * when the resulting territory does not fit the type (`shared/territory.ts`).
   *
   * The territory rule runs only when the request touches the territory (type,
   * communes, neighbourhoods, proximity basis or building): an operation created
   * before the rule existed can still be renamed as it is.
   */
  @Transactional()
  async updateSharingOperation(id_sharing: number, dto: UpdateSharingOperationDTO, query_runner?: QueryRunner): Promise<void> {
    const touches_territory =
      dto.type !== undefined ||
      dto.municipality_nis_codes !== undefined ||
      dto.municipality_districts !== undefined ||
      dto.proximity_basis !== undefined ||
      dto.building_address !== undefined;
    if (dto.name === undefined && !touches_territory) {
      throw new AppError(SHARING_OPERATION_ERRORS.UPDATE_SHARING_OPERATION.NO_FIELDS_TO_UPDATE, 400);
    }
    const sharingOp = await this.sharing_operationRepository.getSharingOperationById(id_sharing, query_runner);
    if (!sharingOp) {
      logger.error({ operation: "updateSharingOperation", id_sharing }, "Sharing operation not found");
      throw new AppError(SHARING_OPERATION_ERRORS.UPDATE_SHARING_OPERATION.SHARING_OPERATION_NOT_FOUND, 400);
    }
    if (dto.municipality_nis_codes !== undefined) {
      if (dto.municipality_nis_codes.length === 0 && sharingOp.is_public) {
        logger.warn({ operation: "updateSharingOperation", id_sharing }, "Refusing to clear municipalities on a public sharing operation");
        throw new AppError(SHARING_OPERATION_ERRORS.UPDATE_SHARING_OPERATION.MUNICIPALITIES_REQUIRED_FOR_PUBLIC, 400);
      }
      if (dto.municipality_nis_codes.length > 0) {
        await this.assertMunicipalitiesExist(
          dto.municipality_nis_codes,
          new AppError(SHARING_OPERATION_ERRORS.UPDATE_SHARING_OPERATION.UNKNOWN_MUNICIPALITY, 400),
          query_runner,
        );
      }
    }
    const territory = touches_territory
      ? this.resolveTerritoryOrThrow("updateSharingOperation", {
          type: dto.type ?? sharingOp.type,
          nis_codes: dto.municipality_nis_codes ?? (sharingOp.municipalities ?? []).map((link) => link.nis_code),
          proximity_basis: dto.proximity_basis !== undefined ? dto.proximity_basis : (sharingOp.proximity_basis ?? null),
          districts:
            dto.municipality_districts !== undefined
              ? SharingOperationService.districtsFromDto(dto.municipality_districts)
              : SharingOperationService.districtsOf(sharingOp),
          has_building_address:
            dto.building_address !== undefined ? dto.building_address !== null : SharingOperationService.hasBuildingAddress(sharingOp),
        })
      : null;
    try {
      const id_building_address = territory ? await this.buildingAddressId(dto.building_address, territory, query_runner) : undefined;
      if (dto.name !== undefined || territory) {
        await this.sharing_operationRepository.updateSharingOperationFields(
          id_sharing,
          {
            name: dto.name,
            type: dto.type,
            proximity_basis: territory ? territory.proximity_basis : undefined,
            id_building_address,
          },
          query_runner,
        );
      }
      if (territory) {
        await this.sharing_operationRepository.replaceMunicipalities(id_sharing, territory.municipalities, query_runner);
      }
      const changed_fields: string[] = [];
      if (dto.name !== undefined) changed_fields.push("name");
      if (dto.type !== undefined) changed_fields.push("type");
      if (dto.municipality_nis_codes !== undefined) changed_fields.push("municipality_nis_codes");
      if (dto.municipality_districts !== undefined) changed_fields.push("municipality_districts");
      if (dto.proximity_basis !== undefined) changed_fields.push("proximity_basis");
      if (dto.building_address !== undefined) changed_fields.push("building_address");
      await this.auditLogService.log(
        {
          action: AUDIT_ACTIONS.SHARING_OPERATION_UPDATED,
          entity_type: "sharing_operation",
          entity_id: id_sharing.toString(),
          payload: { changed_fields },
        },
        query_runner,
      );
    } catch (err) {
      if (isAppErrorLike(err)) {
        throw err;
      }
      logger.error({ operation: "updateSharingOperation", error: err }, "Failed to update sharing operation");
      throw new AppError(SHARING_OPERATION_ERRORS.UPDATE_SHARING_OPERATION.DATABASE_UPDATE, 400);
    }
  }

  /**
   * Public list of a community's sharing operations (only `is_public = true`).
   * Used by the new `/communities/:id/sharing_operations/public` endpoint.
   */
  async getPublicCommunitySharingOperations(
    community_id: number,
    query: SharingOperationPartialQuery,
  ): Promise<[SharingOperationPartialDTO[], Pagination]> {
    const [values, total] = await this.sharing_operationRepository.getPublicCommunitySharingOperations(community_id, query);
    const return_values = values.map((value) => toSharingOperationPartialDTO(value));
    const total_pages = total === 0 ? 0 : Math.ceil(total / query.limit);
    return [return_values, { page: query.page, limit: query.limit, total, total_pages }];
  }

  /**
   * Retrieves a sharing operation by ID.
   * @param id_sharing - ID of the sharing operation.
   * @returns SharingOperationDTO.
   * @throws AppError if not found.
   */
  async getSharingOperation(id_sharing: number): Promise<SharingOperationDTO> {
    const value: SharingOperation | null = await this.sharing_operationRepository.getSharingOperationById(id_sharing);
    if (!value) {
      logger.error({ operation: "getSharingOperation" }, `No sharing operation found with id ${id_sharing} found`);
      throw new AppError(SHARING_OPERATION_ERRORS.GET_SHARING_OPERATION.SHARING_OPERATION_NOT_FOUND, 400);
    }
    return toSharingOperation(value);
  }

  /**
   * Retrieves consumption data for a sharing operation based on query parameters.
   * @param id_sharing - ID of the sharing operation.
   * @param query - Date range filters.
   * @returns SharingOpConsumptionDTO with time series data.
   * @throws AppError if no data found.
   */
  async getSharingOperationConsumption(id_sharing: number, query: SharingOperationConsumptionQuery): Promise<SharingOpConsumptionDTO> {
    const values: SharingOpConsumption[] | null = await this.sharing_operationRepository.getSharingOperationConsumption(id_sharing, query);
    if (!values || values.length === 0) {
      let message = `No sharing operation consumptions found with id ${id_sharing} found`;
      if (query.date_start && query.date_end) {
        message += ` between ${query.date_start} and ${query.date_end}`;
      } else {
        if (query.date_end) {
          message += ` that start at ${query.date_start}`;
        }
        if (query.date_end) {
          message += ` that end at ${query.date_end}`;
        }
      }
      logger.error({ operation: "getSharingOperationConsumption" }, message);
      throw new AppError(SHARING_OPERATION_ERRORS.GET_SHARING_OPERATION_CONSUMPTION.NO_CONSUMPTION_FOUND, 400);
    }
    return toSharingOperationConsumptions(values);
  }

  /**
   * Monthly coverage of a sharing operation's consumption data. Unlike
   * {@link getSharingOperationConsumption}, this does NOT throw when the
   * operation has no data — it returns an empty array so the UI can render an
   * empty coverage state (HTTP 200 with `[]`).
   * @param id_sharing - ID of the sharing operation.
   * @returns Array of `{ month, count }` ordered ascending by month.
   */
  async getSharingOperationConsumptionCoverage(id_sharing: number): Promise<SharingOpConsumptionCoverageDTO[]> {
    const rows = await this.sharing_operationRepository.getSharingOperationConsumptionCoverage(id_sharing);
    return toSharingOperationConsumptionCoverage(rows);
  }

  /**
   * Generates an Excel file containing consumption data.
   * @param id_sharing - ID of the sharing operation.
   * @param query - Date range filters.
   * @param query_runner - Optional query runner.
   * @returns Buffer containing the Excel file.
   */
  async downloadSharingOperationConsumptions(
    id_sharing: number,
    query: SharingOperationConsumptionQuery,
    query_runner?: QueryRunner,
  ): Promise<Buffer> {
    // 1. Fetch data using the existing repository method
    const consumptions = await this.sharing_operationRepository.getSharingOperationConsumption(id_sharing, query, query_runner);

    if (!consumptions || consumptions.length === 0) {
      let message = `No sharing operation consumptions found for id ${id_sharing}`;
      if (query.date_start && query.date_end) {
        message += ` between ${query.date_start} and ${query.date_end}`;
      }
      logger.warn({ operation: "downloadSharingOperationConsumptions" }, message);
      throw new AppError(SHARING_OPERATION_ERRORS.GET_SHARING_OPERATION_CONSUMPTION.NO_CONSUMPTION_FOUND, 400);
    }

    // 2. Map data to Excel friendly format (Flat object)
    const data = consumptions.map((c) => ({
      Timestamp: c.timestamp,
      Gross: c.gross,
      Net: c.net,
      Shared: c.shared,
      "Injection Gross": c.inj_gross,
      "Injection Net": c.inj_net,
      "Injection Shared": c.inj_shared,
    }));

    // 3. Create Excel
    const worksheet = xlsx.utils.json_to_sheet(data);
    const workbook = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(workbook, worksheet, "Consommations");

    // 4. Return Buffer
    return xlsx.write(workbook, { type: "buffer", bookType: "xlsx" });
  }

  /**
   * Retrieves a paginated list of sharing operations.
   * @param query - Query parameters for filtering and pagination.
   * @returns Tuple of [List, Pagination].
   */
  async getSharingOperationList(query: SharingOperationPartialQuery): Promise<[SharingOperationPartialDTO[], Pagination]> {
    const [values, total]: [SharingOperation[], number] = await this.sharing_operationRepository.getSharingOperationList(query);
    const return_values = values.map((value) => toSharingOperationPartialDTO(value));
    const total_pages = Math.ceil(total / query.limit);
    return [return_values, { page: query.page, limit: query.limit, total: total, total_pages: total_pages }];
  }

  /**
   * Updates the status of an allocation key within a sharing operation.
   * Handles lifecycle logic: closing previous keys, activating new ones, etc.
   * @param patched_key_status - DTO with key ID and new status.
   * @param query_runner - Optional query runner.
   */
  @Transactional()
  async patchKeyStatus(patched_key_status: PatchKeyToSharingOperationDTO, query_runner?: QueryRunner): Promise<void> {
    const { id_sharing, id_key, status, date } = patched_key_status;

    // 1. Validate existence (Optional if we assume IDs are correct, but good for safety)
    const sharingOp = await this.sharing_operationRepository.getSharingOperationById(id_sharing, query_runner);
    if (!sharingOp) {
      logger.error({ operation: "patchKeyStatus" }, `Sharing Operation with Id (${id_sharing}) was not found`);
      throw new AppError(SHARING_OPERATION_ERRORS.PATCH_KEY_STATUS.SHARING_OPERATION_NOT_FOUND, 400);
    }

    // 2. The key must be one of the caller's own (the lookup is community-scoped): approving another
    // community's key would link it to this operation and expose its name and description.
    const key = await this.keyRepository.getKeyById(id_key, query_runner);
    if (!key) {
      logger.warn({ operation: "patchKeyStatus", id_key }, "Allocation key not found or not accessible");
      throw new AppError(SHARING_OPERATION_ERRORS.PATCH_KEY_STATUS.ALLOCATION_KEY_NOT_FOUND, 400);
    }

    const newStartDate = new Date(date);
    const prevEndDate = new Date(newStartDate);
    // Set end date to "start date - 1 day"
    prevEndDate.setDate(prevEndDate.getDate() - 1);

    try {
      if (status === SharingKeyStatus.REJECTED) {
        await this.sharing_operationRepository.rejectSpecificKeyEntry(id_sharing, id_key, prevEndDate, query_runner);
        await this.auditLogService.log(
          {
            action: AUDIT_ACTIONS.SHARING_OPERATION_KEY_REJECTED,
            entity_type: "sharing_operation_key",
            entity_id: id_key.toString(),
            payload: { id_sharing, id_key, date, changed_fields: ["status", "end_date"] },
          },
          query_runner,
        );
        return;
      }

      if (status === SharingKeyStatus.APPROVED) {
        // Close any currently active approved key for this sharing op (so only one active)
        // (depends on your model; keep if needed)
        await this.sharing_operationRepository.closeActiveApprovedKey(id_sharing, prevEndDate, query_runner);

        // Close the current open entry for this key (pending)
        await this.sharing_operationRepository.closeSpecificKeyEntry(id_sharing, id_key, prevEndDate, query_runner);

        // Create the new approved entry starting at decisionDate (if your model uses a new row)
        await this.sharing_operationRepository.addSharingKeyEntry(id_sharing, id_key, newStartDate, status, query_runner);
        await this.auditLogService.log(
          {
            action: AUDIT_ACTIONS.SHARING_OPERATION_KEY_APPROVED,
            entity_type: "sharing_operation_key",
            entity_id: id_key.toString(),
            payload: { id_sharing, id_key, date, changed_fields: ["status", "end_date"] },
          },
          query_runner,
        );
        // Approval is when a key is applied to the operation. A proposal (PENDING) or a rejection
        // changes nothing the regulator knows about, and a simulation never comes through here.
        await this.outbox.append(
          {
            id_community: sharingOp.community.id,
            aggregate_type: "operation",
            aggregate_id: id_sharing,
            event_type: CORE_EVENTS.OPERATION_KEY_ASSIGNED,
            // `date` arrives as a Date built from a bare YYYY-MM-DD (UTC midnight).
            payload: { id_sharing_operation: id_sharing, id_key, key_name: key.name ?? null, start_date: toCalendarDateString(newStartDate) },
          },
          query_runner,
        );
        return;
      }
    } catch (err) {
      logger.error({ operation: "patchKeyStatus", error: err }, "Failed to patch key status");
      throw new AppError(SHARING_OPERATION_ERRORS.PATCH_KEY_STATUS.DATABASE_UPDATE, 400);
    }
  }
  /**
   * Updates the status of a meter within a sharing operation.
   * Validates meter existence, community membership, and current linkage to the operation.
   * @param patched_meter_status - DTO with meter EAN and new status.
   * @param query_runner - Optional query runner.
   */
  @Transactional()
  async patchMeterStatus(patched_meter_status: PatchMeterToSharingOperationDTO, query_runner?: QueryRunner): Promise<void> {
    if (!query_runner) {
      logger.error({ operation: "patchMeterStatus" }, "Query runner undefined");
      throw new AppError(MEMBER_ERRORS.DATABASE.QUERY_RUNNER_MANDATORY, 400);
    }
    const { id_sharing, id_meter, status, date } = patched_meter_status;

    // 1. Validate Sharing Operation
    const sharingOp = await this.sharing_operationRepository.getSharingOperationById(id_sharing, query_runner);
    if (!sharingOp) {
      logger.error({ operation: "patchMeterStatus" }, `The sharing operation id ${id_sharing} was not found`);
      throw new AppError(SHARING_OPERATION_ERRORS.PATCH_METER_STATUS.SHARING_OPERATION_NOT_FOUND, 400);
    }

    // 2. Validate Meter Community (Security)
    const isMeterInCommunity = await this.meterRepository.areMetersInCommunity([id_meter], query_runner);
    if (!isMeterInCommunity) {
      logger.error({ operation: "patchMeterStatus", id_meter }, "Meter not found in community");
      throw new AppError(SHARING_OPERATION_ERRORS.PATCH_METER_STATUS.METER_NOT_IN_COMMUNITY, 400);
    }

    // 3. Validate Consistency: Is the meter currently linked to this sharing operation?
    // We check the latest configuration to ensure we are patching the correct "active" state.
    const latestMeterData = await this.meterRepository.getLastMeterData(id_meter, query_runner);

    if (!latestMeterData) {
      logger.error({ operation: "patchMeterStatus" }, "No latest meter data found");
      throw new AppError(SHARING_OPERATION_ERRORS.PATCH_METER_STATUS.LATEST_METER_DATA_NOT_FOUND, 400);
    }

    // Check if the current sharing operation matches the one we are trying to patch
    if (latestMeterData.sharing_operation?.id !== id_sharing) {
      logger.warn(
        {
          operation: "patchMeterStatus",
          id_meter,
          current_sharing: latestMeterData.sharing_operation?.id,
          target_sharing: id_sharing,
        },
        "Attempt to patch meter status for a sharing operation it is not currently part of",
      );
      throw new AppError(SHARING_OPERATION_ERRORS.PATCH_METER_STATUS.METER_NOT_PART_OF_SHARING, 400);
    }

    // 4. With the administrative module active, a meter its procedure tracks takes its status from
    // that procedure (the core aligns meter_data when the episode goes active), never by hand.
    if (await this.regulatoryRepository.drivesMeter(id_sharing, id_meter, query_runner)) {
      logger.warn({ operation: "patchMeterStatus", id_meter, id_sharing }, "The meter's status follows its administrative procedure");
      throw new AppError(SHARING_OPERATION_ERRORS.PATCH_METER_STATUS.STATUS_FOLLOWS_PROCEDURE, 409);
    }

    // 5. Delegate to MeterRepository to handle history/update
    // id_meter corresponds to the EAN (string) of the meter directly
    try {
      await this.meterRepository.addMeterData(
        id_meter,
        {
          sharing_operation: { id: id_sharing } as SharingOperation,
          start_date: date,
          status: status,
        },
        query_runner,
      );
      await this.auditLogService.log(
        {
          action: AUDIT_ACTIONS.METER_DATA_UPDATED,
          entity_type: "meter_data",
          entity_id: id_meter,
          payload: { id_sharing, ean: id_meter, status, start_date: date, changed_fields: ["status"] },
        },
        query_runner,
      );
    } catch (err) {
      if (isAppErrorLike(err)) {
        throw err;
      }
      logger.error({ operation: "patchMeterStatus", error: err }, "Failed to patch meter status");
      throw new AppError(SHARING_OPERATION_ERRORS.PATCH_METER_STATUS.DATABASE_ADD, 400);
    }
  }

  /**
   * Toggles the visibility (is_public) of a sharing operation. Setting
   * `is_public = true` requires the operation to already cover at least one
   * municipality.
   * @param dto - DTO with sharing operation ID and new visibility.
   * @param query_runner - Optional query runner.
   */
  @Transactional()
  async patchVisibility(dto: PatchSharingOperationVisibilityDTO, query_runner?: QueryRunner): Promise<void> {
    const { id_sharing, is_public } = dto;

    const sharingOp = await this.sharing_operationRepository.getSharingOperationById(id_sharing, query_runner);
    if (!sharingOp) {
      logger.error({ operation: "patchVisibility" }, `Sharing Operation with Id (${id_sharing}) was not found`);
      throw new AppError(SHARING_OPERATION_ERRORS.PATCH_VISIBILITY.SHARING_OPERATION_NOT_FOUND, 400);
    }

    if (is_public && (sharingOp.municipalities?.length ?? 0) === 0) {
      logger.warn({ operation: "patchVisibility", id_sharing }, "Refusing to publish operation without municipalities");
      throw new AppError(SHARING_OPERATION_ERRORS.PATCH_VISIBILITY.MUNICIPALITIES_REQUIRED, 400);
    }

    try {
      await this.sharing_operationRepository.patchVisibility(id_sharing, is_public, query_runner);
      await this.auditLogService.log(
        {
          action: AUDIT_ACTIONS.SHARING_OPERATION_UPDATED,
          entity_type: "sharing_operation",
          entity_id: id_sharing.toString(),
          payload: { is_public, changed_fields: ["is_public"] },
        },
        query_runner,
      );
    } catch (err) {
      logger.error({ operation: "patchVisibility", error: err }, "Failed to update sharing operation visibility");
      throw new AppError(SHARING_OPERATION_ERRORS.PATCH_VISIBILITY.DATABASE_UPDATE, 400);
    }
  }

  /**
   * Deletes a sharing operation.
   * @param id_sharing - ID of the operation to delete.
   * @param query_runner - Optional query runner.
   */
  @Transactional()
  async deleteSharingOperation(id_sharing: number, query_runner?: QueryRunner): Promise<void> {
    // The regulatory episodes cascade with the operation: while a procedure still tracks its
    // meters or key, deleting it would erase what was filed with the GRD and the regulator.
    if ((await this.regulatoryRepository.countLiveInOperation(id_sharing, query_runner)) > 0) {
      logger.warn({ operation: "deleteSharingOperation", id_sharing }, "The operation's meters or key are tracked by a procedure");
      throw new AppError(SHARING_OPERATION_ERRORS.DELETE_SHARING_OPERATION.REGULATORY_LINKS_LIVE, 409);
    }
    // Read before the delete: the event needs the community, and the meters' link is nulled by it.
    const sharingOp = await this.sharing_operationRepository.getSharingOperationById(id_sharing, query_runner);
    const delete_result = await this.sharing_operationRepository.deleteSharingOperation(id_sharing, query_runner);
    if (delete_result.affected !== 1) {
      logger.error({ operation: "deleteSharingOperation" }, "The deletion failed");
      throw new AppError(SHARING_OPERATION_ERRORS.DELETE_SHARING_OPERATION.DATABASE_DELETE, 400);
    }
    if (sharingOp) {
      await this.outbox.append(
        {
          id_community: sharingOp.community.id,
          aggregate_type: "operation",
          aggregate_id: id_sharing,
          event_type: CORE_EVENTS.OPERATION_DELETED,
          payload: { id_sharing_operation: id_sharing, name: sharingOp.name },
        },
        query_runner,
      );
    }
    await this.auditLogService.log(
      {
        action: AUDIT_ACTIONS.SHARING_OPERATION_DELETED,
        entity_type: "sharing_operation",
        entity_id: id_sharing.toString(),
        payload: {},
      },
      query_runner,
    );
  }
  /**
   * Removes a meter from a sharing operation.
   *
   * Two modes:
   *  - `hard_delete = true`: physically delete the latest MeterData row when it has not yet
   *    started (start_date strictly in the future) and reopens the predecessor record. Used
   *    to undo a meter that was scheduled but never participated.
   *  - default: append a new INACTIVE record starting at `date` (required), closing the
   *    meter's participation while preserving history.
   *
   * @param removed_meter_status - DTO with meter EAN, operation ID, and either `date` or `hard_delete`.
   * @param query_runner - Optional query runner.
   */
  @Transactional()
  async deleteMeterFromSharingOperation(removed_meter_status: RemoveMeterFromSharingOperationDTO, query_runner?: QueryRunner): Promise<void> {
    const { id_sharing, id_meter, date, hard_delete } = removed_meter_status;

    // 1. Validate Sharing Operation
    const sharingOp = await this.sharing_operationRepository.getSharingOperationById(id_sharing, query_runner);
    if (!sharingOp) {
      logger.error({ operation: "deleteMeterFromSharingOperation" }, `The sharing operation id ${id_sharing} was not found`);
      throw new AppError(SHARING_OPERATION_ERRORS.DELETE_METER_FROM_SHARING.SHARING_OPERATION_NOT_FOUND, 400);
    }

    // 2. Validate Meter Community (Security)
    const isMeterInCommunity = await this.meterRepository.areMetersInCommunity([id_meter], query_runner);
    if (!isMeterInCommunity) {
      logger.error({ operation: "deleteMeterFromSharingOperation", id_meter }, "Meter not found in community");
      throw new AppError(SHARING_OPERATION_ERRORS.DELETE_METER_FROM_SHARING.METER_NOT_IN_COMMUNITY, 400);
    }

    // 3. Validate Consistency: Is the meter currently linked to this sharing operation?
    const latestMeterData = await this.meterRepository.getLastMeterData(id_meter, query_runner);

    if (!latestMeterData) {
      throw new AppError(SHARING_OPERATION_ERRORS.DELETE_METER_FROM_SHARING.LATEST_METER_DATA_NOT_FOUND, 400);
    }

    if (latestMeterData.sharing_operation?.id !== id_sharing) {
      logger.warn(
        {
          operation: "deleteMeterFromSharingOperation",
          id_meter,
          current_sharing: latestMeterData.sharing_operation?.id,
          target_sharing: id_sharing,
        },
        "Attempt to remove meter from a sharing operation it is not currently part of",
      );
      throw new AppError(SHARING_OPERATION_ERRORS.DELETE_METER_FROM_SHARING.METER_NOT_PART_OF_SHARING, 400);
    }

    // 4a. Hard delete branch: future, never-started row.
    if (hard_delete) {
      const today = appTodayISO();
      if (latestMeterData.start_date <= today) {
        logger.warn(
          { operation: "deleteMeterFromSharingOperation", id_meter, start_date: latestMeterData.start_date },
          "Hard delete refused: meter has already started",
        );
        throw new AppError(SHARING_OPERATION_ERRORS.DELETE_METER_FROM_SHARING.HARD_DELETE_NOT_FUTURE, 400);
      }
      // Refused like PATCH /meters/data/delete: the meter would be left without any record.
      const { previous } = await this.meterRepository.getMeterDataNeighbours(id_meter, latestMeterData.start_date, query_runner);
      if (!previous) {
        logger.warn({ operation: "deleteMeterFromSharingOperation", id_meter }, "Hard delete refused: the meter's only record");
        throw new AppError(METER_ERRORS.FUTURE_METER_DATA.ONLY_RECORD, 400);
      }
      const previousStartDate = latestMeterData.start_date;
      const previousEndDate = latestMeterData.end_date;
      try {
        await this.meterRepository.deleteMeterData(latestMeterData, query_runner);
      } catch (err) {
        logger.error({ operation: "deleteMeterFromSharingOperation", error: err }, "Failed to hard-delete meter data");
        throw new AppError(SHARING_OPERATION_ERRORS.DELETE_METER_FROM_SHARING.DATABASE_DELETE, 400);
      }
      // Reopen the predecessor (if it was closed by this future row's creation).
      await this.meterRepository.activePreviousInactiveMeterData(id_meter, previousStartDate, previousEndDate, query_runner);
      await this.meterRepository.recordMembershipAfterDeletion(latestMeterData, id_meter, query_runner);
      await this.auditLogService.log(
        {
          action: AUDIT_ACTIONS.METER_DATA_DELETED,
          entity_type: "meter_data",
          entity_id: id_meter,
          payload: { id_sharing },
        },
        query_runner,
      );
      return;
    }

    // 4b. Soft removal: append an INACTIVE record starting at `date`.
    if (!date) {
      throw new AppError(SHARING_OPERATION_ERRORS.DELETE_METER_FROM_SHARING.DATE_REQUIRED, 400);
    }
    try {
      await this.meterRepository.addMeterData(
        id_meter,
        {
          sharing_operation: null,
          start_date: date,
          status: MeterDataStatus.INACTIVE,
        },
        query_runner,
      );
      await this.auditLogService.log(
        {
          action: AUDIT_ACTIONS.METER_DATA_DEACTIVATED,
          entity_type: "meter_data",
          entity_id: id_meter,
          payload: { id_sharing, start_date: date },
        },
        query_runner,
      );
    } catch (err) {
      if (isAppErrorLike(err)) {
        throw err;
      }
      logger.error({ operation: "deleteMeterFromSharingOperation", error: err }, "Failed to remove meter from sharing operation");
      throw new AppError(SHARING_OPERATION_ERRORS.DELETE_METER_FROM_SHARING.DATABASE_ADD, 400);
    }
  }

  async getSharingOperationMetersList(sharing_operation_id: number, query: SharingOperationMetersQuery): Promise<[PartialMeterDTO[], Pagination]> {
    const [values, total]: [Meter[], number] = await this.sharing_operationRepository.getSharingOperationMetersList(sharing_operation_id, query);
    const return_values = values.map((value) => toMeterPartialDTO(value));
    const total_pages = Math.ceil(total / query.limit);
    return [return_values, { page: query.page, limit: query.limit, total: total, total_pages: total_pages }];
  }

  async getSharingOperationKeysList(sharing_operation_id: number, query: KeyPartialQuery): Promise<[SharingOperationKeyDTO[], Pagination]> {
    const [values, total]: [SharingOperationKey[], number] = await this.sharing_operationRepository.getSharingOperationKeysList(
      sharing_operation_id,
      query,
    );
    const return_values = values.map((value) => toSharingOperationKeyDTO(value));
    const total_pages = Math.ceil(total / query.limit);
    return [return_values, { page: query.page, limit: query.limit, total: total, total_pages: total_pages }];
  }
}
