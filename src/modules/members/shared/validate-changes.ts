import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { AppError } from "../../../shared/middlewares/error.middleware.js";
import type { LocalError } from "../../../shared/errors/errors.js";

const asText = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/**
 * Checks an edited object against the DTO that would create it, on what the edit changes only.
 *
 * A rule added later must not lock the records saved before it: their old value would fail on every
 * edit, whatever field is being edited, until somebody finds the right one to type.
 *
 * @param DtoClass - The DTO of a creation. Every constraint of its text fields uses `withError`.
 * @param next - The object after the edit.
 * @param stored - The object as it is stored, or null when the edit creates it: all is checked then.
 * @throws AppError (422) with the error of the first field that breaks a rule and was changed.
 */
export async function validateChanges<T extends object>(DtoClass: { new (): T }, next: T, stored: T | null): Promise<void> {
  const errors = await validate(plainToInstance(DtoClass, next));
  for (const { property, constraints } of errors) {
    const field = property as keyof T;
    if (stored && asText(stored[field]) === asText(next[field])) continue;
    for (const message of Object.values(constraints ?? {})) {
      throw new AppError(JSON.parse(message) as LocalError, 422);
    }
  }
}
