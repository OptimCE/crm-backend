import { type ProximityBasis, SharingOperationType } from "./sharing_operation.types.js";

/**
 * The territory of a sharing operation, and the rule that ties it to the type.
 *
 * | Type                  | Communes   | Below the commune             |
 * |-----------------------|------------|-------------------------------|
 * | within a building     | 0 or 1     | the building's address        |
 * | CER                   | 0 or 1, or several with a {@link ProximityBasis} | named neighbourhoods |
 * | CEC                   | any number | named neighbourhoods          |
 *
 * This file is the only place the rule lives. It is pure on purpose: the service
 * feeds it the state an operation WILL have once a request is applied (the request
 * merged over what is stored), so a request that changes only the type is checked
 * against the communes already there, and the reverse.
 *
 * It also normalises: whatever does not apply to the resulting type is dropped
 * instead of refused (a building's address on a CER, neighbourhoods on a
 * building, a proximity basis on a CER that is back to one commune). Switching the
 * type of an operation is how a manager fixes it, and a refusal there would make
 * them clear each field by hand first.
 */

/** Longest neighbourhood name, in characters. Mirrored by the DTO validator. */
export const DISTRICT_NAME_MAX_LENGTH = 100;
/** Most neighbourhoods named in one commune. Mirrored by the DTO validator. */
export const DISTRICTS_PER_MUNICIPALITY_MAX = 20;

export interface TerritoryInput {
  type: SharingOperationType;
  /** NIS codes of the communes covered, in the order the caller gave them. Duplicates allowed. */
  nis_codes: readonly number[];
  proximity_basis: ProximityBasis | null;
  /** Neighbourhoods per commune. A commune absent from the map has none. */
  districts: ReadonlyMap<number, readonly string[]>;
  /** Whether the operation has (or is being given) a building address. */
  has_building_address: boolean;
}

export interface ResolvedTerritory {
  /** Deduplicated, first occurrence wins. */
  municipalities: { nis_code: number; districts: string[] }[];
  proximity_basis: ProximityBasis | null;
  /** False when the type is not a building: the stored address must be cleared. */
  keep_building_address: boolean;
}

export type TerritoryViolation =
  /** A sharing within a building covering more than one commune. */
  | "building_single_municipality"
  /** A CER covering several communes without the legal ground that allows it. */
  | "proximity_basis_required"
  /** Neighbourhoods given for a commune the operation does not cover. */
  | "districts_unknown_municipality";

export type TerritoryResult = { ok: true; territory: ResolvedTerritory } | { ok: false; violation: TerritoryViolation };

/**
 * Trims, collapses inner whitespace, drops empty names and case-insensitive
 * duplicates (the first spelling wins). Order is kept: it is the manager's.
 */
export function normaliseDistricts(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of names) {
    const name = raw.trim().replace(/\s+/g, " ");
    if (name === "") continue;
    const key = name.toLocaleLowerCase("fr-BE");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

export function resolveTerritory(input: TerritoryInput): TerritoryResult {
  const nis_codes = [...new Set(input.nis_codes)];
  const covered = new Set(nis_codes);

  for (const nis_code of input.districts.keys()) {
    if (!covered.has(nis_code) && normaliseDistricts(input.districts.get(nis_code) ?? []).length > 0) {
      return { ok: false, violation: "districts_unknown_municipality" };
    }
  }

  const several = nis_codes.length > 1;
  let proximity_basis: ProximityBasis | null = null;

  switch (input.type) {
    case SharingOperationType.LOCAL:
      if (several) return { ok: false, violation: "building_single_municipality" };
      break;
    case SharingOperationType.CER:
      if (several) {
        if (input.proximity_basis === null) return { ok: false, violation: "proximity_basis_required" };
        proximity_basis = input.proximity_basis;
      }
      break;
    case SharingOperationType.CEC:
      break;
  }

  // A building is described by its address, not by neighbourhoods.
  const withDistricts = input.type !== SharingOperationType.LOCAL;
  return {
    ok: true,
    territory: {
      municipalities: nis_codes.map((nis_code) => ({
        nis_code,
        districts: withDistricts ? normaliseDistricts(input.districts.get(nis_code) ?? []) : [],
      })),
      proximity_basis,
      keep_building_address: input.type === SharingOperationType.LOCAL && input.has_building_address,
    },
  };
}
