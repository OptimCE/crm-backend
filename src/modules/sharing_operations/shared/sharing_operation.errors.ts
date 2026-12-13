import { GLOBAL_ERRORS, LocalError } from "../../../shared/errors/errors.js";
// Errors range: 70000 - 79999
export const SHARING_OPERATION_ERRORS = {
  ...GLOBAL_ERRORS,
  ADD_CONSUMPTION_DATA: {
    DATABASE_ADD: new LocalError(70000, "sharing_operation:add_consumption_data.database_add"),
    NO_METER_AUTHORIZED: new LocalError(70001, "sharing_operation:add_consumption_data.no_meter_authorized"),
    // 70040: next free in this module's operational block (70000-70039 taken;
    // the 75xxx block is validation). NOTE, pre-existing and deliberately not
    // fixed here: 70001 above is ALSO used by
    // PARSE_EXCEL_DATA.INVALID_DATE_FORMAT.
    EAN_CELL_NOT_TEXT: new LocalError(70040, "sharing_operation:add_consumption_data.ean_cell_not_text"),
  },
  PARSE_EXCEL_DATA: {
    INVALID_DATE_FORMAT: new LocalError(70001, "sharing_operation:parse_excel_data.invalid_date_format"),
  },
  ADD_KEY_TO_SHARING: {
    SHARING_OPERATION_NOT_FOUND: new LocalError(70002, "sharing_operation:add_key_to_sharing.sharing_operation_not_found"),
    ALLOCATION_KEY_NOT_FOUND: new LocalError(70003, "sharing_operation:add_key_to_sharing.allocation_key_not_found"),
    DATABASE_ADD: new LocalError(70004, "sharing_operation:add_key_to_sharing.database_add"),
  },
  ADD_METER_TO_SHARING: {
    SHARING_OPERATION_NOT_FOUND: new LocalError(70005, "sharing_operation:add_meter_to_sharing.sharing_operation_not_found"),
    METERS_INVALID: new LocalError(70006, "sharing_operation:add_meter_to_sharing.meters_invalid"),
    DATABASE_ADD: new LocalError(70007, "sharing_operation:add_meter_to_sharing.database_add"),
  },
  CREATE_SHARING_OPERATION: {
    DATABASE_ADD: new LocalError(70008, "sharing_operation:create_sharing_operation.database_add"),
    UNKNOWN_MUNICIPALITY: new LocalError(70029, "sharing_operation:create_sharing_operation.unknown_municipality"),
  },
  UPDATE_MUNICIPALITIES: {
    SHARING_OPERATION_NOT_FOUND: new LocalError(70030, "sharing_operation:update_municipalities.sharing_operation_not_found"),
    UNKNOWN_MUNICIPALITY: new LocalError(70031, "sharing_operation:update_municipalities.unknown_municipality"),
    DATABASE_UPDATE: new LocalError(70032, "sharing_operation:update_municipalities.database_update"),
    MUNICIPALITIES_REQUIRED_FOR_PUBLIC: new LocalError(70033, "sharing_operation:update_municipalities.municipalities_required_for_public"),
  },
  UPDATE_SHARING_OPERATION: {
    SHARING_OPERATION_NOT_FOUND: new LocalError(70034, "sharing_operation:update_sharing_operation.sharing_operation_not_found"),
    UNKNOWN_MUNICIPALITY: new LocalError(70035, "sharing_operation:update_sharing_operation.unknown_municipality"),
    DATABASE_UPDATE: new LocalError(70036, "sharing_operation:update_sharing_operation.database_update"),
    NO_FIELDS_TO_UPDATE: new LocalError(70037, "sharing_operation:update_sharing_operation.no_fields_to_update"),
    MUNICIPALITIES_REQUIRED_FOR_PUBLIC: new LocalError(70038, "sharing_operation:update_sharing_operation.municipalities_required_for_public"),
  },
  GET_SHARING_OPERATION: {
    SHARING_OPERATION_NOT_FOUND: new LocalError(70009, "sharing_operation:get_sharing_operation.sharing_operation_not_found"),
  },
  PATCH_KEY_STATUS: {
    SHARING_OPERATION_NOT_FOUND: new LocalError(70010, "sharing_operation:patch_key_status.sharing_operation_not_found"),
    DATABASE_UPDATE: new LocalError(70011, "sharing_operation:patch_key_status.database_update"),
    // 70041-70049 left free for the consumption-upload codes being added next to 70040.
    ALLOCATION_KEY_NOT_FOUND: new LocalError(70050, "sharing_operation:patch_key_status.allocation_key_not_found"),
  },
  PATCH_METER_STATUS: {
    SHARING_OPERATION_NOT_FOUND: new LocalError(70012, "sharing_operation:patch_meter_status.sharing_operation_not_found"),
    METER_NOT_IN_COMMUNITY: new LocalError(70013, "sharing_operation:patch_meter_status.meter_not_in_community"),
    LATEST_METER_DATA_NOT_FOUND: new LocalError(70014, "sharing_operation:patch_meter_status.latest_meter_data_not_found"),
    METER_NOT_PART_OF_SHARING: new LocalError(70015, "sharing_operation:patch_meter_status.meter_not_part_of_sharing"),
    DATABASE_ADD: new LocalError(70016, "sharing_operation:patch_meter_status.database_add"),
    STATUS_FOLLOWS_PROCEDURE: new LocalError(70041, "sharing_operation:patch_meter_status.status_follows_procedure"),
  },
  DELETE_SHARING_OPERATION: {
    DATABASE_DELETE: new LocalError(70017, "sharing_operation:delete_sharing_operation.database_delete"),
    REGULATORY_LINKS_LIVE: new LocalError(70042, "sharing_operation:delete_sharing_operation.regulatory_links_live"),
  },
  DELETE_METER_FROM_SHARING: {
    SHARING_OPERATION_NOT_FOUND: new LocalError(70018, "sharing_operation:delete_meter_from_sharing.sharing_operation_not_found"),
    METER_NOT_IN_COMMUNITY: new LocalError(70019, "sharing_operation:delete_meter_from_sharing.meter_not_in_community"),
    LATEST_METER_DATA_NOT_FOUND: new LocalError(70020, "sharing_operation:delete_meter_from_sharing.latest_meter_data_not_found"),
    METER_NOT_PART_OF_SHARING: new LocalError(70021, "sharing_operation:delete_meter_from_sharing.meter_not_part_of_sharing"),
    DATABASE_ADD: new LocalError(70022, "sharing_operation:delete_meter_from_sharing.database_add"),
    DATE_REQUIRED: new LocalError(70026, "sharing_operation:delete_meter_from_sharing.date_required"),
    HARD_DELETE_NOT_FUTURE: new LocalError(70027, "sharing_operation:delete_meter_from_sharing.hard_delete_not_future"),
    DATABASE_DELETE: new LocalError(70028, "sharing_operation:delete_meter_from_sharing.database_delete"),
  },
  PATCH_VISIBILITY: {
    SHARING_OPERATION_NOT_FOUND: new LocalError(70024, "sharing_operation:patch_visibility.sharing_operation_not_found"),
    DATABASE_UPDATE: new LocalError(70025, "sharing_operation:patch_visibility.database_update"),
    MUNICIPALITIES_REQUIRED: new LocalError(70039, "sharing_operation:patch_visibility.municipalities_required"),
  },
  /**
   * The territory does not fit the operation's type (`shared/territory.ts`). Shared by
   * creation, update and the municipalities editor, which all go through the same rule.
   */
  TERRITORY: {
    BUILDING_SINGLE_MUNICIPALITY: new LocalError(70051, "sharing_operation:territory.building_single_municipality"),
    PROXIMITY_BASIS_REQUIRED: new LocalError(70052, "sharing_operation:territory.proximity_basis_required"),
    DISTRICTS_UNKNOWN_MUNICIPALITY: new LocalError(70053, "sharing_operation:territory.districts_unknown_municipality"),
  },
  GET_SHARING_OPERATION_CONSUMPTION: {
    NO_CONSUMPTION_FOUND: new LocalError(70023, "sharing_operation:get_sharing_operation_consumption.no_consumption_found"),
  },
  VALIDATION: {
    WRONG_TYPE: {
      SHARING_OPERATION_TYPE: new LocalError(75000, "sharing_operation:validation.wrong_type.sharing_operation_type"),
      SHARING_KEY_STATUS: new LocalError(75001, "sharing_operation:validation.wrong_type.sharing_key_status"),
      METER_DATA_STATUS: new LocalError(75002, "sharing_operation:validation.wrong_type.meter_data_status"),
      PROXIMITY_BASIS: new LocalError(75006, "sharing_operation:validation.wrong_type.proximity_basis"),
    },
    TERRITORY: {
      DISTRICT_TOO_LONG: new LocalError(75007, "sharing_operation:validation.territory.district_too_long"),
      TOO_MANY_DISTRICTS: new LocalError(75008, "sharing_operation:validation.territory.too_many_districts"),
    },
    ADD_CONSUMPTION_DATA: {
      FILE_TOO_BIG: new LocalError(75003, "sharing_operation:validation.add_consumption_data.file_too_big"),
      HAS_MIME_TYPE: new LocalError(75004, "sharing_operation:validation.add_consumption_data.has_mime_type"),
    },
    PATCH_METER_TO_SHARING_OPERATION: {
      STATUS_OUT_OF_RANGE: new LocalError(75005, "sharing_operation:validation.patch_meter_to_sharing_operation.status_out_of_range"),
    },
  },
};
