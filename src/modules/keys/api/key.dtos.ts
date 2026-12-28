import { PaginationQuery, type Sort } from "../../../shared/dtos/query.dtos.js";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, Min, ValidateNested } from "class-validator";
import { Expose, Type } from "class-transformer";
import { KEY_ERRORS } from "../shared/key.errors.js";
import { withError } from "../../../shared/errors/dtos.errors.validation.js";
import type { ConformityStatus, KeyType, ReasonSeverity } from "../conformity/types.js";

/** Keys one call to POST /keys/conformity evaluates at most: a page of a list. */
export const MAX_EVALUATED_KEYS = 50;

const NUMBER = { allowNaN: false, allowInfinity: false };

/**
 * DTO for querying keys with pagination and filtering.
 */
export class KeyPartialQuery extends PaginationQuery {
  /**
   * Filter by description.
   */
  @Type(() => String)
  @IsString(withError(KEY_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  description?: string;

  /**
   * Filter by name.
   */
  @Type(() => String)
  @IsString(withError(KEY_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsOptional()
  name?: string;

  /**
   * Sort by name.
   */
  @IsIn(["ASC", "DESC"], withError(KEY_ERRORS.GENERIC_VALIDATION.SORT))
  @IsOptional()
  sort_name?: Sort;
}

/**
 * One reason behind a key's status. The client holds the sentence of each code.
 */
export class KeyConformityReasonDTO {
  /**
   * What is wrong, e.g. INJECTION_NOT_FULL.
   */
  @Expose()
  code!: string;
  /**
   * INVALID: the key cannot be saved. NON_STANDARD: it is not on the regulator's list.
   */
  @Expose()
  severity!: ReasonSeverity;
  /**
   * Number of the iteration concerned, when it is not the whole key.
   */
  @Expose()
  iteration?: number;
  /**
   * Name of the participant concerned.
   */
  @Expose()
  participant?: string;
  /**
   * What the sentence quotes. Shares are fractions of 1.
   */
  @Expose()
  params?: Record<string, number | string | string[]>;
}

/**
 * An iteration as a person reads it.
 */
export class KeyConformityIterationDTO {
  @Expose()
  number!: number;
  /**
   * How the iteration shares its volume.
   */
  @Expose()
  type!: KeyType;
  /**
   * Share of the injection still in reserve that the iteration hands out (1 = all of it).
   */
  @Expose()
  injection_share!: number;
}

/**
 * Whether a key respects the rules of its community's regulator, and why. Computed, never stored.
 */
export class KeyConformityDTO {
  /**
   * NOT_EVALUATED: the community's regulator has no rules for keys.
   */
  @Expose()
  status!: ConformityStatus;
  @Expose()
  regulator!: string | null;
  /**
   * Every reason, never only the first one.
   */
  @Expose()
  reasons!: KeyConformityReasonDTO[];
  @Expose()
  iterations!: KeyConformityIterationDTO[];
}

/**
 * What the community's regulator allows in a key.
 */
export class KeyRulesDTO {
  @Expose()
  regulator!: string | null;
  /**
   * False when the regulator has no rules: keys are then not evaluated.
   */
  @Expose()
  evaluated!: boolean;
  /**
   * null: no limit.
   */
  @Expose()
  max_iterations!: number | null;
  @Expose()
  key_types!: KeyType[];
  /**
   * The document the rules come from.
   */
  @Expose()
  reference!: { document: string; date: string; url: string } | null;
}

/**
 * Partial DTO representing a key (summary view).
 */
export class KeyPartialDTO {
  /**
   * Unique ID of the key.
   */
  @Expose()
  id!: number;
  /**
   * Name of the key.
   */
  @Expose()
  name!: string;
  /**
   * Description of the key.
   */
  @Expose()
  description!: string;
  /**
   * Whether the key respects the regulator's rules. Absent where a key is only named.
   */
  @Expose()
  conformity?: KeyConformityDTO;
}
/**
 * DTO representing a consumer within an iteration.
 */
export class ConsumerDTO {
  /**
   * Unique ID of the consumer.
   */
  @Expose()
  id!: number;
  /**
   * Name of the consumer.
   */
  @Expose()
  name!: string;
  /**
   * Energy allocated to this consumer (percentage or value).
   */
  @Expose()
  energy_allocated_percentage!: number;
}
/**
 * DTO representing an iteration of the key distribution.
 */
export class IterationDTO {
  /**
   * Unique ID of the iteration.
   */
  @Expose()
  id!: number;
  /**
   * Iteration number (sequence).
   */
  @Expose()
  number!: number;
  /**
   * Total energy allocated in this iteration.
   */
  @Expose()
  energy_allocated_percentage!: number;
  /**
   * List of consumers in this iteration.
   */
  @Expose()
  consumers!: ConsumerDTO[];
}
/**
 * Full DTO representing a key, including its iterations.
 */
export class KeyDTO extends KeyPartialDTO {
  /**
   * List of iterations defined for this key.
   */
  @Expose()
  iterations!: IterationDTO[];
}

/**
 * DTO for creating a new consumer.
 *
 * Only what makes a share a number is checked here. Whether a key is valid is said by the
 * regulator's rules (keys/conformity), which give every reason at once.
 */
export class CreateConsumerDTO {
  /**
   * Name of the consumer.
   */
  @Expose()
  @Type(() => String)
  @IsString(withError(KEY_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsNotEmpty(withError(KEY_ERRORS.GENERIC_VALIDATION.EMPTY))
  name!: string;

  /**
   * Energy allocated: a fraction of the iteration's volume, or -1 (PRORATA).
   */
  @Expose()
  @Type(() => Number)
  @IsNumber(NUMBER, withError(KEY_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.NUMBER))
  @IsNotEmpty(withError(KEY_ERRORS.GENERIC_VALIDATION.EMPTY))
  energy_allocated_percentage!: number;
}

/**
 * DTO for creating a new iteration.
 */
export class CreateIterationDTO {
  /**
   * Iteration number, from 1, as the frontend and allocation-key-generation number them.
   */
  @Expose()
  @Type(() => Number)
  @Min(1, withError(KEY_ERRORS.VALIDATION.CREATE_ITERATION.NUMBER_WRONG_MIN_1))
  @IsInt(withError(KEY_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsNotEmpty(withError(KEY_ERRORS.GENERIC_VALIDATION.EMPTY))
  number!: number;

  /**
   * Fraction of the WHOLE injection this iteration hands out. What the previous iteration
   * left comes on top, so a key that always hands out everything is 1, then 0, then 0.
   */
  @Expose()
  @Type(() => Number)
  @IsNumber(NUMBER, withError(KEY_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.NUMBER))
  @IsNotEmpty(withError(KEY_ERRORS.GENERIC_VALIDATION.EMPTY))
  energy_allocated_percentage!: number;

  /**
   * List of consumers.
   */
  @Expose()
  @Type(() => CreateConsumerDTO)
  @ValidateNested({ each: true })
  @IsArray(withError(KEY_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.ARRAY))
  consumers!: CreateConsumerDTO[];
}

/**
 * DTO for creating a new key.
 */
export class CreateKeyDTO {
  /**
   * Name of the key.
   */
  @Expose()
  @Type(() => String)
  @IsString(withError(KEY_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsNotEmpty(withError(KEY_ERRORS.GENERIC_VALIDATION.EMPTY))
  name!: string;

  /**
   * Description of the key.
   */
  @Expose()
  @Type(() => String)
  @IsString(withError(KEY_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsNotEmpty(withError(KEY_ERRORS.GENERIC_VALIDATION.EMPTY))
  description!: string;

  /**
   * Iterations for the key.
   */
  @Expose()
  @Type(() => CreateIterationDTO)
  @ValidateNested({ each: true })
  @IsArray(withError(KEY_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.ARRAY))
  iterations!: CreateIterationDTO[];
}

/**
 * A participant of a key to evaluate. Its name may still be blank: a key is evaluated while it
 * is being typed, and a name says nothing about the shares.
 */
export class EvaluatedConsumerDTO {
  @Expose()
  @Type(() => String)
  @IsString(withError(KEY_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  name!: string;

  /**
   * Energy allocated: a fraction of the iteration's volume, or -1 (PRORATA).
   */
  @Expose()
  @Type(() => Number)
  @IsNumber(NUMBER, withError(KEY_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.NUMBER))
  @IsNotEmpty(withError(KEY_ERRORS.GENERIC_VALIDATION.EMPTY))
  energy_allocated_percentage!: number;
}

/**
 * An iteration of a key to evaluate.
 */
export class EvaluatedIterationDTO {
  @Expose()
  @Type(() => Number)
  @Min(1, withError(KEY_ERRORS.VALIDATION.CREATE_ITERATION.NUMBER_WRONG_MIN_1))
  @IsInt(withError(KEY_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsNotEmpty(withError(KEY_ERRORS.GENERIC_VALIDATION.EMPTY))
  number!: number;

  /**
   * Fraction of the WHOLE injection this iteration hands out, as in CreateIterationDTO.
   */
  @Expose()
  @Type(() => Number)
  @IsNumber(NUMBER, withError(KEY_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.NUMBER))
  @IsNotEmpty(withError(KEY_ERRORS.GENERIC_VALIDATION.EMPTY))
  energy_allocated_percentage!: number;

  @Expose()
  @Type(() => EvaluatedConsumerDTO)
  @ValidateNested({ each: true })
  @IsArray(withError(KEY_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.ARRAY))
  consumers!: EvaluatedConsumerDTO[];
}

/**
 * A key to evaluate, saved or not: a draft, a generated key, the key a simulation ran.
 */
export class EvaluatedKeyDTO {
  @Expose()
  @Type(() => EvaluatedIterationDTO)
  @ValidateNested({ each: true })
  @IsArray(withError(KEY_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.ARRAY))
  iterations!: EvaluatedIterationDTO[];
}

/**
 * DTO for evaluating keys without saving anything. The answer keeps their order.
 */
export class EvaluateKeysDTO {
  @Expose()
  @Type(() => EvaluatedKeyDTO)
  @ValidateNested({ each: true })
  @ArrayMaxSize(MAX_EVALUATED_KEYS, withError(KEY_ERRORS.VALIDATION.EVALUATE_KEYS.TOO_MANY))
  @ArrayMinSize(1, withError(KEY_ERRORS.GENERIC_VALIDATION.EMPTY))
  @IsArray(withError(KEY_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.ARRAY))
  keys!: EvaluatedKeyDTO[];
}

/**
 * DTO for updating an existing key.
 */
export class UpdateKeyDTO {
  /**
   * ID of the key to update.
   */
  @Expose()
  @Type(() => Number)
  @IsInt(withError(KEY_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.INTEGER))
  @IsNotEmpty(withError(KEY_ERRORS.GENERIC_VALIDATION.EMPTY))
  id!: number;
  /**
   * New name.
   */
  @Expose()
  @Type(() => String)
  @IsString(withError(KEY_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsNotEmpty(withError(KEY_ERRORS.GENERIC_VALIDATION.EMPTY))
  name!: string;
  /**
   * New description.
   */
  @Expose()
  @Type(() => String)
  @IsString(withError(KEY_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.STRING))
  @IsNotEmpty(withError(KEY_ERRORS.GENERIC_VALIDATION.EMPTY))
  description!: string;
  /**
   * New iterations configuration.
   */
  @Expose()
  @Type(() => CreateIterationDTO)
  @ValidateNested({ each: true })
  @IsArray(withError(KEY_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.ARRAY))
  iterations!: CreateIterationDTO[];
}
