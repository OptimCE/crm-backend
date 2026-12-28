import { GLOBAL_ERRORS, LocalError } from "../../../shared/errors/errors.js";
// Errors range: 40000 - 49999
export const KEY_ERRORS = {
  ...GLOBAL_ERRORS,
  GET_KEY: {
    KEY_NOT_FOUND: new LocalError(40000, "key:get_key.key_not_found"),
  },
  DOWNLOAD_KEY: {
    DOWNLOAD_KEY: new LocalError(40001, "key:download_key.download_key"),
    ADD_CREDIT_EXCEL: new LocalError(40002, "key:download_key.add_credit"),
  },
  ADD_KEY: {
    ADD_KEY_DATABASE: new LocalError(40003, "key:add_key.add_key_database"),
    ADD_CHILDREN_DATABASE: new LocalError(40004, "key:add_key.add_children_database"),
  },
  UPDATE_KEY: {
    KEY_NOT_FOUND: new LocalError(40005, "key:update_key.key_not_found"),
    UPDATE_KEY_DATABASE: new LocalError(40006, "key:update_key.update_key_database"),
    DELETE_CHILDREN_DATABASE: new LocalError(40007, "key:update_key.delete_children_database"),
    ADD_CHILDREN_DATABASE: new LocalError(40008, "key:update_key.add_children_database"),
  },
  DELETE_KEY: {
    DATABASE_DELETE: new LocalError(40009, "key:delete_key.database_delete"),
  },
  // 45000, 45001 and 45003 to 45007 were the single errors the regulator's rules replaced.
  VALIDATION: {
    CREATE_ITERATION: {
      NUMBER_WRONG_MIN_1: new LocalError(45002, "key:validation.create_iteration.number_min_1"),
    },
    EVALUATE_KEYS: {
      TOO_MANY: new LocalError(45008, "key:validation.evaluate_keys.too_many"),
    },
    /** The answer's `details` hold the key's conformity, with every reason. */
    INVALID_KEY: new LocalError(45009, "key:validation.invalid_key"),
  },
};
