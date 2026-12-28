import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { AppError } from "../../../shared/middlewares/error.middleware.js";
import type { LocalError } from "../../../shared/errors/errors.js";

/** A value as an edit compares it: text trimmed, a number as its text, absent and null as "". */
export const comparable = (value: unknown): string => (value === null || value === undefined ? "" : String(value).trim());

/**
 * Checks an edited object against the rules of a creation, on what the edit changes only: a rule
 * added later must not lock the records saved before it. The meters' twin of
 * `members/shared/validate-changes.ts`, which compares text fields only; this one compares numbers too
 * (a meter's number of phases).
 *
 * @param DtoClass - The rules. Every constraint uses `withError`.
 * @param next - The object after the edit.
 * @param stored - The object as it is stored, or null when the edit creates it: all is checked then.
 * @returns `next` converted by the DTO's transforms (trimmed text, normalised house number).
 * @throws AppError (422) with the error of the first field that breaks a rule and was changed.
 */
export async function validateChangedFields<T extends object>(DtoClass: { new (): T }, next: object, stored: object | null | undefined): Promise<T> {
  const instance = plainToInstance(DtoClass, next);
  const errors = await validate(instance);
  for (const { property, constraints } of errors) {
    const before = (stored as Record<string, unknown> | null | undefined)?.[property];
    const after = (next as Record<string, unknown>)[property];
    if (stored && comparable(before) === comparable(after)) continue;
    for (const message of Object.values(constraints ?? {})) {
      throw new AppError(JSON.parse(message) as LocalError, 422);
    }
  }
  return instance;
}
