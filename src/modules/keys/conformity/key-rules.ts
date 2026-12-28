import { readFileSync } from "node:fs";
import config from "config";
import { KEY_TYPES, type KeyRules, type KeyType } from "./types.js";

/**
 * The parameters of each regulator's rules, from `reference/key-rules.json` at the monorepo
 * root (distributed beside `regulators.json`). The key generator and the simulation read the
 * same file, so what "standard" means and how the energy is computed are said once.
 *
 * A regulator that has no entry has no rules: its communities' keys are not evaluated.
 */
let cache: Record<string, KeyRules> | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isShare(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value < 1;
}

function isKeyRules(value: unknown): value is KeyRules {
  if (!isRecord(value)) return false;
  const { reference, max_iterations, key_types, standard, tolerance, calculation } = value;
  return (
    isRecord(reference) &&
    [reference.document, reference.date, reference.url].every((text) => typeof text === "string") &&
    (max_iterations === null || (Number.isInteger(max_iterations) && (max_iterations as number) > 0)) &&
    Array.isArray(key_types) &&
    key_types.length > 0 &&
    key_types.every((type) => KEY_TYPES.includes(type as KeyType)) &&
    isRecord(standard) &&
    [standard.full_injection, standard.full_fixed_total, standard.same_specific_shares].every((flag) => typeof flag === "boolean") &&
    isRecord(tolerance) &&
    isShare(tolerance.total) &&
    isShare(tolerance.share) &&
    isRecord(calculation) &&
    [calculation.prorata_base, calculation.egalitarian_counts].every((choice) => typeof choice === "string")
  );
}

/**
 * Every regulator's parameters, by code. Read once.
 * @throws If the file is missing or malformed: serving on without the rules would let
 * through keys the regulator refuses.
 */
export function getKeyRules(): Record<string, KeyRules> {
  if (cache) return cache;
  const path = config.has("key_rules.config_path") ? config.get<string | undefined>("key_rules.config_path") : undefined;
  if (!path) {
    throw new Error("Key rules path is not configured. Set REGULATORS_CONFIG_PATH (key-rules.json is read beside it) or KEY_RULES_CONFIG_PATH.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf-8"));
  } catch (err) {
    throw new Error(`Failed to load the key rules from "${path}": ${(err as Error).message}`);
  }
  if (!isRecord(parsed) || !Object.values(parsed).every(isKeyRules)) {
    throw new Error(`Key rules at "${path}" are malformed: see KeyRules in keys/conformity/types.ts.`);
  }
  cache = parsed as Record<string, KeyRules>;
  return cache;
}
