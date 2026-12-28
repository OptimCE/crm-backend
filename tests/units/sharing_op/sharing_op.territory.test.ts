import { describe, expect, it } from "@jest/globals";
import { normaliseDistricts, resolveTerritory, type TerritoryInput } from "../../../src/modules/sharing_operations/shared/territory.js";
import { ProximityBasis, SharingOperationType } from "../../../src/modules/sharing_operations/shared/sharing_operation.types.js";

const LIEGE = 62063;
const HERSTAL = 62051;
const SERAING = 62096;

function input(overrides: Partial<TerritoryInput>): TerritoryInput {
  return {
    type: SharingOperationType.CEC,
    nis_codes: [],
    proximity_basis: null,
    districts: new Map(),
    has_building_address: false,
    ...overrides,
  };
}

describe("(Unit) Sharing operation territory rule", () => {
  describe("within a building", () => {
    it.each([[[]], [[LIEGE]]])("accepts %j commune(s)", (nis_codes) => {
      const result = resolveTerritory(input({ type: SharingOperationType.LOCAL, nis_codes }));
      expect(result.ok).toBe(true);
    });

    it("refuses a second commune", () => {
      const result = resolveTerritory(input({ type: SharingOperationType.LOCAL, nis_codes: [LIEGE, HERSTAL] }));
      expect(result).toEqual({ ok: false, violation: "building_single_municipality" });
    });

    it("refuses a second commune even with a proximity basis", () => {
      const result = resolveTerritory(
        input({ type: SharingOperationType.LOCAL, nis_codes: [LIEGE, HERSTAL], proximity_basis: ProximityBasis.HV_SUBSTATION }),
      );
      expect(result).toEqual({ ok: false, violation: "building_single_municipality" });
    });

    it("counts a repeated commune once", () => {
      const result = resolveTerritory(input({ type: SharingOperationType.LOCAL, nis_codes: [LIEGE, LIEGE] }));
      expect(result.ok && result.territory.municipalities).toEqual([{ nis_code: LIEGE, districts: [] }]);
    });

    it("keeps the building address and drops neighbourhoods and the proximity basis", () => {
      const result = resolveTerritory(
        input({
          type: SharingOperationType.LOCAL,
          nis_codes: [LIEGE],
          proximity_basis: ProximityBasis.WIND_TURBINE_NEARBY,
          districts: new Map([[LIEGE, ["Outremeuse"]]]),
          has_building_address: true,
        }),
      );
      expect(result).toEqual({
        ok: true,
        territory: { municipalities: [{ nis_code: LIEGE, districts: [] }], proximity_basis: null, keep_building_address: true },
      });
    });
  });

  describe("CER", () => {
    it.each([[[]], [[LIEGE]]])("accepts %j commune(s) without a basis", (nis_codes) => {
      expect(resolveTerritory(input({ type: SharingOperationType.CER, nis_codes })).ok).toBe(true);
    });

    it("refuses several communes without a basis", () => {
      const result = resolveTerritory(input({ type: SharingOperationType.CER, nis_codes: [LIEGE, HERSTAL] }));
      expect(result).toEqual({ ok: false, violation: "proximity_basis_required" });
    });

    it.each([ProximityBasis.HV_SUBSTATION, ProximityBasis.INSTALLATION_ACROSS_MUNICIPALITIES, ProximityBasis.WIND_TURBINE_NEARBY])(
      "accepts several communes with basis %i, and keeps it",
      (proximity_basis) => {
        const result = resolveTerritory(input({ type: SharingOperationType.CER, nis_codes: [LIEGE, HERSTAL, SERAING], proximity_basis }));
        expect(result.ok && result.territory.proximity_basis).toBe(proximity_basis);
        expect(result.ok && result.territory.municipalities.map((m) => m.nis_code)).toEqual([LIEGE, HERSTAL, SERAING]);
      },
    );

    it("drops the basis once back to a single commune", () => {
      const result = resolveTerritory(input({ type: SharingOperationType.CER, nis_codes: [LIEGE], proximity_basis: ProximityBasis.HV_SUBSTATION }));
      expect(result.ok && result.territory.proximity_basis).toBeNull();
    });

    it("drops a building address", () => {
      const result = resolveTerritory(input({ type: SharingOperationType.CER, nis_codes: [LIEGE], has_building_address: true }));
      expect(result.ok && result.territory.keep_building_address).toBe(false);
    });
  });

  describe("CEC", () => {
    it("accepts any number of communes without a basis, and stores none", () => {
      const result = resolveTerritory(
        input({ type: SharingOperationType.CEC, nis_codes: [LIEGE, HERSTAL, SERAING], proximity_basis: ProximityBasis.HV_SUBSTATION }),
      );
      expect(result.ok && result.territory.municipalities).toHaveLength(3);
      expect(result.ok && result.territory.proximity_basis).toBeNull();
    });

    it("keeps the neighbourhoods of each commune, normalised", () => {
      const result = resolveTerritory(
        input({
          nis_codes: [LIEGE, HERSTAL],
          districts: new Map([
            [LIEGE, ["  Outremeuse ", "Sainte-Marguerite", "outremeuse"]],
            [HERSTAL, ["Vottem"]],
          ]),
        }),
      );
      expect(result.ok && result.territory.municipalities).toEqual([
        { nis_code: LIEGE, districts: ["Outremeuse", "Sainte-Marguerite"] },
        { nis_code: HERSTAL, districts: ["Vottem"] },
      ]);
    });
  });

  describe("neighbourhoods", () => {
    it("refuses neighbourhoods for a commune the operation does not cover", () => {
      const result = resolveTerritory(input({ nis_codes: [LIEGE], districts: new Map([[HERSTAL, ["Vottem"]]]) }));
      expect(result).toEqual({ ok: false, violation: "districts_unknown_municipality" });
    });

    it("ignores an empty entry for a commune the operation does not cover", () => {
      const result = resolveTerritory(input({ nis_codes: [LIEGE], districts: new Map([[HERSTAL, ["  "]]]) }));
      expect(result.ok).toBe(true);
    });

    it("normalises names: trimmed, inner spaces collapsed, blanks and case-insensitive repeats dropped", () => {
      expect(normaliseDistricts(["  Saint  Léonard ", "", "   ", "saint léonard", "Amercœur"])).toEqual(["Saint Léonard", "Amercœur"]);
    });
  });
});
