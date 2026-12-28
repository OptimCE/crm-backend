import { describe, expect, it, jest } from "@jest/globals";
import request from "supertest";
import { useUnitTestDb } from "../../utils/test.unit.wrapper.js";
import {
  expectWithLog,
  mockAddressRepositoryModule,
  mockMunicipalityRepositoryModule,
  mockSharingOperationRepositoryModule,
} from "../../utils/helper.js";
import { AUTH_COMMUNITY_1 } from "../../functionals/key/key.const.js";
import { ORGS_ADMIN } from "../../utils/shared.consts.js";
import { SUCCESS } from "../../../src/shared/errors/errors.js";
import { mockCecOverTwoMunicipalities, mockSharingOperationEntity, testCasesCreateTerritory, testCasesUpdateTerritory } from "./sharing_op.const.js";
import { ProximityBasis, SharingOperationType } from "../../../src/modules/sharing_operations/shared/sharing_operation.types.js";
import type { SharingOperation } from "../../../src/modules/sharing_operations/domain/sharing_operation.models.js";
import type { Address } from "../../../src/shared/address/address.models.js";

/**
 * The territory rule (shared/territory.ts) as the API applies it: which requests it refuses,
 * and what the service hands the repository once it accepts one.
 */
describe("(Unit) Sharing operation territory over the API", () => {
  useUnitTestDb();

  async function send(method: "post" | "put", url: string, body: object): Promise<request.Response> {
    // Imported per call, after the repository mocks are bound, like the module's other unit tests.
    const appModule = await import("../../../src/app.js");
    const agent = request(appModule.default);
    return agent[method](url).send(body).set("x-user-id", "1").set("x-community-id", AUTH_COMMUNITY_1).set("x-user-orgs", ORGS_ADMIN);
  }

  it.each(testCasesCreateTerritory)("POST /sharing_operations/ : $description", async ({ body, status_code, expected_error, mocks }) => {
    await mockSharingOperationRepositoryModule({ createSharingOperation: jest.fn(() => Promise.resolve(mockSharingOperationEntity)) });
    if (mocks.municipalityRepo) await mockMunicipalityRepositoryModule(mocks.municipalityRepo);

    const response = await send("post", "/sharing_operations/", body);

    await expectWithLog(response, () => {
      expect(response.status).toBe(status_code);
      expect(response.body.error_code).toBe(expected_error ? expected_error.errorCode : SUCCESS);
    });
  });

  it.each(testCasesUpdateTerritory)("PUT /sharing_operations/:id : $description", async ({ id, body, status_code, expected_error, current }) => {
    await mockSharingOperationRepositoryModule({
      getSharingOperationById: jest.fn(() => Promise.resolve(current)),
      updateSharingOperationFields: jest.fn(() => Promise.resolve(1)),
      replaceMunicipalities: jest.fn(() => Promise.resolve()),
    });

    const response = await send("put", `/sharing_operations/${id}`, body);

    await expectWithLog(response, () => {
      expect(response.status).toBe(status_code);
      expect(response.body.error_code).toBe(expected_error ? expected_error.errorCode : SUCCESS);
    });
  });

  it("creates a CER with its basis and normalised neighbourhoods", async () => {
    const createSharingOperation = jest.fn(() => Promise.resolve(mockSharingOperationEntity));
    await mockSharingOperationRepositoryModule({ createSharingOperation });
    await mockMunicipalityRepositoryModule({ findManyByNisCodes: jest.fn(() => Promise.resolve([{ nis_code: 11001 }, { nis_code: 11002 }])) });

    const response = await send("post", "/sharing_operations/", {
      name: "Op",
      type: SharingOperationType.CER,
      municipality_nis_codes: [11001, 11002],
      proximity_basis: ProximityBasis.WIND_TURBINE_NEARBY,
      municipality_districts: [{ nis_code: 11002, districts: [" Centre ", "centre", "Gare"] }],
      building_address: { street: "Rue Neuve", number: "1", postcode: "1000", city: "Bruxelles" },
    });

    await expectWithLog(response, () => {
      expect(response.status).toBe(200);
      expect(createSharingOperation).toHaveBeenCalledWith(
        {
          name: "Op",
          type: SharingOperationType.CER,
          proximity_basis: ProximityBasis.WIND_TURBINE_NEARBY,
          // A CER has no building: the address sent is dropped, never stored.
          id_building_address: null,
          municipalities: [
            { nis_code: 11001, districts: [] },
            { nis_code: 11002, districts: ["Centre", "Gare"] },
          ],
        },
        expect.anything(),
      );
    });
  });

  it("creates a building with its address", async () => {
    const createSharingOperation = jest.fn(() => Promise.resolve(mockSharingOperationEntity));
    const addAddress = jest.fn(() => Promise.resolve({ id: 42 } as Address));
    await mockSharingOperationRepositoryModule({ createSharingOperation });
    await mockAddressRepositoryModule({ addAddress });

    const address = { street: "Rue Neuve", number: "1", postcode: "1000", city: "Bruxelles" };
    const response = await send("post", "/sharing_operations/", { name: "Op", type: SharingOperationType.LOCAL, building_address: address });

    await expectWithLog(response, () => {
      expect(response.status).toBe(200);
      expect(addAddress).toHaveBeenCalledWith(expect.objectContaining(address), expect.anything());
      expect(createSharingOperation).toHaveBeenCalledWith(expect.objectContaining({ id_building_address: 42 }), expect.anything());
    });
  });

  it("keeps the neighbourhoods of the communes an update keeps when none are sent", async () => {
    const current: SharingOperation = {
      ...mockCecOverTwoMunicipalities,
      municipalities: mockCecOverTwoMunicipalities.municipalities.map((link) =>
        link.nis_code === 11001 ? ({ ...link, districts: ["Centre"] } as typeof link) : link,
      ),
    };
    const replaceMunicipalities = jest.fn(() => Promise.resolve());
    await mockSharingOperationRepositoryModule({
      getSharingOperationById: jest.fn(() => Promise.resolve(current)),
      updateSharingOperationFields: jest.fn(() => Promise.resolve(1)),
      replaceMunicipalities,
    });
    await mockMunicipalityRepositoryModule({ findManyByNisCodes: jest.fn(() => Promise.resolve([{ nis_code: 11001 }, { nis_code: 11003 }])) });

    const response = await send("put", "/sharing_operations/1", { municipality_nis_codes: [11001, 11003] });

    await expectWithLog(response, () => {
      expect(response.status).toBe(200);
      expect(replaceMunicipalities).toHaveBeenCalledWith(
        1,
        [
          { nis_code: 11001, districts: ["Centre"] },
          { nis_code: 11003, districts: [] },
        ],
        expect.anything(),
      );
    });
  });

  it("clears the basis and the building when a CER becomes a CEC", async () => {
    const current: SharingOperation = {
      ...mockCecOverTwoMunicipalities,
      type: SharingOperationType.CER,
      proximity_basis: ProximityBasis.HV_SUBSTATION,
    };
    const updateSharingOperationFields = jest.fn(() => Promise.resolve(1));
    await mockSharingOperationRepositoryModule({
      getSharingOperationById: jest.fn(() => Promise.resolve(current)),
      updateSharingOperationFields,
      replaceMunicipalities: jest.fn(() => Promise.resolve()),
    });

    const response = await send("put", "/sharing_operations/1", { type: SharingOperationType.CEC });

    await expectWithLog(response, () => {
      expect(response.status).toBe(200);
      expect(updateSharingOperationFields).toHaveBeenCalledWith(
        1,
        { name: undefined, type: SharingOperationType.CEC, proximity_basis: null, id_building_address: null },
        expect.anything(),
      );
    });
  });

  it("stores the basis sent to the municipalities editor of a CER", async () => {
    const current: SharingOperation = { ...mockSharingOperationEntity, type: SharingOperationType.CER };
    const updateSharingOperationFields = jest.fn(() => Promise.resolve(1));
    await mockSharingOperationRepositoryModule({
      getSharingOperationById: jest.fn(() => Promise.resolve(current)),
      updateSharingOperationFields,
      replaceMunicipalities: jest.fn(() => Promise.resolve()),
    });
    await mockMunicipalityRepositoryModule({ findManyByNisCodes: jest.fn(() => Promise.resolve([{ nis_code: 11001 }, { nis_code: 11002 }])) });

    const response = await send("put", "/sharing_operations/1/municipalities", {
      municipality_nis_codes: [11001, 11002],
      proximity_basis: ProximityBasis.HV_SUBSTATION,
    });

    await expectWithLog(response, () => {
      expect(response.status).toBe(200);
      expect(updateSharingOperationFields).toHaveBeenCalledWith(1, { proximity_basis: ProximityBasis.HV_SUBSTATION }, expect.anything());
    });
  });
});
