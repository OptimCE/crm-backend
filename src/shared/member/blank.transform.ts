import { Transform } from "class-transformer";

/**
 * Trims a text field and turns a blank one into `null`, before validation.
 *
 * An optional field a form leaves empty travels as `""`. Stored as such it would be neither a
 * value nor an absence: a format validator would refuse it, and every reader would have to test
 * two kinds of "missing". With this, `@IsOptional()` skips it and the column gets NULL.
 *
 * A value that is not a string is left alone, so `@IsString()` still refuses it.
 */
export function BlankToNull(): PropertyDecorator {
  return Transform(({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() || null : value));
}

/**
 * Trims a REQUIRED text field, so that `"   "` fails `@IsNotEmpty()` instead of being stored as a
 * name nobody can read.
 */
export function Trimmed(): PropertyDecorator {
  return Transform(({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value));
}
