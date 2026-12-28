import { GLOBAL_ERRORS, LocalError } from "../../../shared/errors/errors.js";
// Errors range: 60000 - 69999
export const METER_ERRORS = {
  ...GLOBAL_ERRORS,

  ADD_METER: {
    ALREADY_EXIST: new LocalError(60000, "meter:add_meter.already_exist"),
    DATABASE_ADD: new LocalError(60001, "meter:add_meter.database_add"),
  },
  DELETE_METER: {
    DATABASE_DELETE: new LocalError(60002, "meter:delete_meter.database_delete"),
  },
  DOWNLOAD_METER_CONSUMPTIONS: {
    NO_CONSUMPTIONS: new LocalError(60003, "meter:download_meter_consumptions.no_consumptions"),
  },
  PATCH_METER_DATA: {
    METER_NOT_FOUND: new LocalError(60004, "meter:patch_meter_data.meter_not_found"),
    DATABASE_UPDATE: new LocalError(60005, "meter:patch_meter_data.database_update"),
    STATUS_FOLLOWS_PROCEDURE: new LocalError(60015, "meter:patch_meter_data.status_follows_procedure"),
  },
  ADD_METER_DATA: {
    // Carries the blocking record's start_date, which its message shows: throw it with `withDate`.
    CONFLICT_CONFIG_ALREADY_EXISTING: new LocalError(60006, "meter:add_meter_data.conflict_config_already_existing"),
    // 60010/60011 are skipped: DELETE_METER_DATA below was meant to use them (see the note further down).
    METER_NOT_FOUND: new LocalError(60012, "meter:add_meter_data.meter_not_found"),
    MEMBER_NOT_FOUND: new LocalError(60013, "meter:add_meter_data.member_not_found"),
    SHARING_OPERATION_NOT_FOUND: new LocalError(60014, "meter:add_meter_data.sharing_operation_not_found"),
  },
  GET_METER: {
    METER_NOT_FOUND: new LocalError(60007, "meter:get_meter.meter_not_found"),
  },
  UPDATE_METER: {
    DATABASE_UPDATE: new LocalError(60008, "meter:update_meter.database_update"),
  },
  DELETE_METER_DATA: {
    NOT_FOUND: new LocalError(60009, "meter:delete_meter_data.not_found"),
    DELETE_DATABASE: new LocalError(600010, "meter:delete_meter_data.delete_database"),
    UPDATE_DATABASE: new LocalError(600011, "meter:delete_meter_data.update_database"),
  },
  // Editing or deleting a record that has not started yet, and correcting the start date of one that
  // has. The ones marked (date) show a date in their message: throw them with `withDate`.
  FUTURE_METER_DATA: {
    NOT_FUTURE: new LocalError(60016, "meter:future_meter_data.not_future"),
    // 60017 is retired (a start date had to be after today): do not reuse it.
    START_NOT_AFTER_PREVIOUS: new LocalError(60018, "meter:future_meter_data.start_not_after_previous"), // (date)
    START_NOT_BEFORE_NEXT: new LocalError(60019, "meter:future_meter_data.start_not_before_next"), // (date)
    END_BEFORE_START: new LocalError(60020, "meter:future_meter_data.end_before_start"), // (date)
    END_OVERLAPS_NEXT: new LocalError(60021, "meter:future_meter_data.end_overlaps_next"), // (date)
    ONLY_RECORD: new LocalError(60022, "meter:future_meter_data.only_record"),
    STARTED_NOT_IN_FUTURE: new LocalError(60027, "meter:future_meter_data.started_not_in_future"),
  },
  // Filling the empty fields of a meter and of its reference record (PATCH /meters/data/complete).
  COMPLETE_METER_DATA: {
    // Its message names the field: throw it with `withField`.
    ALREADY_FILLED: new LocalError(60023, "meter:complete_meter_data.already_filled"),
    DATED_FIELD: new LocalError(60024, "meter:complete_meter_data.dated_field"),
    NOTHING_TO_COMPLETE: new LocalError(60025, "meter:complete_meter_data.nothing_to_complete"),
    NO_REFERENCE_RECORD: new LocalError(60026, "meter:complete_meter_data.no_reference_record"),
  },
  VALIDATION: {
    WRONG_TYPE: {
      METER_DATA_STATUS: new LocalError(65000, "meter:validation.wrong_type.meter_data_status"),
      METER_RATE: new LocalError(65001, "meter:validation.wrong_type.meter_rate"),
      CLIENT_TYPE: new LocalError(65002, "meter:validation.wrong_type.client_type"),
      INJECTION_STATUS: new LocalError(65003, "meter:validation.wrong_type.injection_status"),
      PRODUCTION_CHAIN: new LocalError(65004, "meter:validation.wrong_type.production_chain"),
      TARIF_GROUP: new LocalError(65005, "meter:validation.wrong_type.tarif_group"),
      READING_FREQUENCY: new LocalError(65006, "meter:validation.wrong_type.reading_frequency"),
      SHARING_OPERATION_METER_QUERY_TYPE: new LocalError(65007, "meter:validation.wrong_type.sharing_operation_meter_query_type"),
    },
    CREATE_METER: {
      PHASE_NUMBER_MIN_1: new LocalError(65007, "meter:validation.create_meter.phase_number_min_1"),
      // 65008 is the next free code in this module's 65xxx validation block.
      // NOTE, pre-existing and deliberately not fixed here (both are API
      // contract changes): 65007 above is ALSO used by
      // VALIDATION.WRONG_TYPE.SHARING_OPERATION_METER_QUERY_TYPE, and
      // DELETE_METER_DATA uses 600010/600011 where 60010/60011 were meant.
      EAN_FORMAT: new LocalError(65008, "meter:validation.create_meter.ean_format"),
    },
    // A power, an amperage or a capacity: never negative; above 0 when it completes an empty one.
    POWER_POSITIVE: new LocalError(65009, "meter:validation.power_positive"),
    POWER_NOT_NEGATIVE: new LocalError(65010, "meter:validation.power_not_negative"),
  },
};

/**
 * The same error carrying a calendar date (`YYYY-MM-DD`), which its message shows with
 * `{{value, datetime(…)}}`. Passed as a UTC midnight and formatted in UTC, so the day never shifts;
 * a `Date` because i18next's formatter reads today's date out of a missing value and rejects text.
 */
export function withDate(error: LocalError, date: string): LocalError {
  return new LocalError(error.errorCode, error.message, error.field, new Date(`${date}T00:00:00Z`));
}

/** The same error naming a field, which its message shows with `{{field}}`. */
export function withField(error: LocalError, field: string): LocalError {
  return new LocalError(error.errorCode, error.message, field, error.value);
}
