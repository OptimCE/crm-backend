import { expect, it, jest } from "@jest/globals";
import request from "supertest";
import ExcelJS from "exceljs";
import { useUnitTestDb } from "../../utils/test.unit.wrapper.js";
import { expectWithLog, mockKeyRepositoryModule } from "../../utils/helper.js";
import { testCasesAddKey, testCasesDeleteKey, testCasesDownloadKey, testCasesGetKey, testCasesGetKeysList, testCasesUpdateKey } from "./key.const.js";
import type { Response } from "supertest";
import { AUTH_COMMUNITY_1 } from "../../functionals/key/key.const";
import { KEY_ERRORS } from "../../../src/modules/keys/shared/key.errors.js";
import { SUCCESS } from "../../../src/shared/errors/errors.js";
import { ORGS_ADMIN } from "../../utils/shared.consts.js";

type ParserCallback = (err: Error | null, body?: unknown) => void;
describe("(Unit) Key Module", () => {
  // --- GET KEYS LIST ---
  describe("(Unit) Get Keys List", () => {
    useUnitTestDb();

    it.each(testCasesGetKeysList)(
      "GET /keys/ : $description",
      async ({ query, status_code, expected_error_code, expected_data, expected_pagination, mocks, orgs }) => {
        if (mocks?.keyRepo) await mockKeyRepositoryModule(mocks.keyRepo);

        const appModule = await import("../../../src/app.js");
        const app = appModule.default;
        const i18next = appModule.i18next;
        const response = await request(app)
          .get("/keys/")
          .query(query)
          .set("x-user-id", AUTH_COMMUNITY_1)
          .set("x-community-id", AUTH_COMMUNITY_1)
          .set("x-user-orgs", orgs);

        await expectWithLog(response, () => {
          expect(response.status).toBe(status_code);
          expect(response.body.error_code).toBe(expected_error_code);
          let result = expected_data;
          if (response.status !== 200) {
            result = i18next.t(expected_data);
          }
          expect(response.body.data).toEqual(result);
          if (expected_pagination) {
            expect(response.body.pagination).toEqual(expected_pagination);
          }
        });
      },
    );
  });

  // --- GET KEY ---
  describe("(Unit) Get Key", () => {
    useUnitTestDb();

    it.each(testCasesGetKey)("GET /keys/:id : $description", async ({ id, status_code, expected_error_code, expected_data, mocks, orgs }) => {
      if (mocks?.keyRepo) await mockKeyRepositoryModule(mocks.keyRepo);

      const appModule = await import("../../../src/app.js");
      const app = appModule.default;
      const i18next = appModule.i18next;
      const response = await request(app).get(`/keys/${id}`).set("x-user-id", "1").set("x-community-id", AUTH_COMMUNITY_1).set("x-user-orgs", orgs);

      await expectWithLog(response, () => {
        expect(response.status).toBe(status_code);
        expect(response.body.error_code).toBe(expected_error_code);
        let result = expected_data;
        if (response.status !== 200) {
          result = i18next.t(expected_data);
        }
        expect(response.body.data).toEqual(result);
      });
    });
  });

  // --- DOWNLOAD KEY ---
  describe("(Unit) Download Key", () => {
    useUnitTestDb();

    it.each(testCasesDownloadKey)(
      "GET /keys/:id/download : $description",
      async ({ id, status_code, expected_error_code, expected_data, expected_rows, mocks, orgs }) => {
        if (mocks?.keyRepo) await mockKeyRepositoryModule(mocks.keyRepo);

        const appModule = await import("../../../src/app.js");
        const app = appModule.default;
        const i18next = appModule.i18next;
        const smartParser = (res: Response, callback: ParserCallback): void => {
          const contentType = (res.headers["content-type"] ?? "").toLowerCase();

          // Collect raw bytes first
          res.setEncoding("binary");
          let data = "";
          res.on("data", (chunk: string) => (data += chunk));
          res.on("end", () => {
            const buf = Buffer.from(data, "binary");
            if (contentType.includes("application/json") || contentType.includes("+json")) {
              try {
                callback(null, JSON.parse(buf.toString("utf8")));
              } catch (e) {
                callback(e instanceof Error ? e : new Error(String(e)));
              }
              return;
            }
            callback(null, buf);
          });
        };
        const response = await request(app)
          .get(`/keys/${id}/download`)
          .set("x-user-id", "1")
          .set("x-community-id", AUTH_COMMUNITY_1)
          .set("x-user-orgs", orgs)
          .buffer(true)
          .parse(smartParser);

        await expectWithLog(response, async () => {
          expect(response.status).toBe(status_code);
          if (response.status === 200) {
            expect(response.headers["content-type"]).toContain("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");

            expect(response.headers["content-disposition"]).toMatch(/^attachment;\s*filename=".+\.xlsx"$/i);
            expect(Buffer.isBuffer(response.body)).toBe(true);
            expect(response.body.length).toBeGreaterThan(0);
            if (expected_rows) {
              const workbook = await new ExcelJS.Workbook().xlsx.load(response.body);
              const worksheet = workbook.getWorksheet("Clef de répartition")!;
              // Rows 1-2 hold the grouped and per-column headers; the data starts on row 3.
              const rows = worksheet.getRows(3, worksheet.rowCount - 2)!.map((row) => [1, 2, 3, 4].map((col) => row.getCell(col).text));
              expect(rows).toEqual(expected_rows);
            }
          } else {
            expect(response.body.error_code).toBe(expected_error_code);
            const result = i18next.t(expected_data);
            expect(response.body.data).toEqual(result);
          }
        });
      },
    );
  });

  // --- ADD KEY ---
  describe("(Unit) Add Key", () => {
    useUnitTestDb();

    it.each(testCasesAddKey)(
      "POST /keys/ : $description",
      async ({ body, status_code, expected_error_code, expected_data, expected_reasons, expected_field, mocks, orgs }) => {
        if (mocks?.keyRepo) await mockKeyRepositoryModule(mocks.keyRepo);

        const appModule = await import("../../../src/app.js");
        const app = appModule.default;
        const i18next = appModule.i18next;
        const response = await request(app)
          .post("/keys/")
          .send(body)
          .set("x-user-id", "1")
          .set("x-community-id", AUTH_COMMUNITY_1)
          .set("x-user-orgs", orgs);

        await expectWithLog(response, () => {
          expect(response.status).toBe(status_code);
          expect(response.body.error_code).toBe(expected_error_code);
          let result = expected_data;
          if (response.status !== 200) {
            result = i18next.t(expected_data, { field: expected_field });
          }
          expect(response.body.data).toEqual(result);
          expect(response.body.details?.reasons.map((reason: { code: string }) => reason.code)).toEqual(expected_reasons);
        });
      },
    );
  });

  // --- UPDATE KEY ---
  describe("(Unit) Update Key", () => {
    useUnitTestDb();

    it.each(testCasesUpdateKey)(
      "PUT /keys/ : $description",
      async ({ body, status_code, expected_error_code, expected_data, expected_reasons, expected_field, mocks, orgs }) => {
        if (mocks?.keyRepo) await mockKeyRepositoryModule(mocks.keyRepo);

        const appModule = await import("../../../src/app.js");
        const app = appModule.default;
        const i18next = appModule.i18next;
        const response = await request(app)
          .put("/keys/")
          .send(body)
          .set("x-user-id", "1")
          .set("x-community-id", AUTH_COMMUNITY_1)
          .set("x-user-orgs", orgs);

        await expectWithLog(response, () => {
          expect(response.status).toBe(status_code);
          expect(response.body.error_code).toBe(expected_error_code);
          let result = expected_data;
          if (response.status !== 200) {
            result = i18next.t(expected_data, { field: expected_field });
          }
          expect(response.body.data).toEqual(result);
          expect(response.body.details?.reasons.map((reason: { code: string }) => reason.code)).toEqual(expected_reasons);
        });
      },
    );
  });

  // --- KEY CONFORMITY ---
  describe("(Unit) Key Conformity", () => {
    useUnitTestDb();

    const evaluate = async (body: object, regulator: string = "BE-WAL-CWAPE"): Promise<Response> => {
      await mockKeyRepositoryModule({ getCommunityRegulator: jest.fn(() => Promise.resolve(regulator)) });
      const { default: app } = await import("../../../src/app.js");
      return request(app)
        .post("/keys/conformity")
        .send(body)
        .set("x-user-id", "1")
        .set("x-community-id", AUTH_COMMUNITY_1)
        .set("x-user-orgs", ORGS_ADMIN);
    };
    const key = (injection: number, participants: number = 2): object => ({
      iterations: [
        {
          number: 1,
          energy_allocated_percentage: injection,
          consumers: Array.from({ length: participants }, (_, index) => ({
            name: `Participant ${index}`,
            energy_allocated_percentage: 1 / participants,
          })),
        },
      ],
    });

    it("POST /keys/conformity : answers in order, a faulty key included", async () => {
      const response = await evaluate({ keys: [key(1), key(0.5), key(-3)] });
      await expectWithLog(response, () => {
        expect(response.status).toBe(200);
        expect(response.body.error_code).toBe(SUCCESS);
        expect(response.body.data.map(({ status }: { status: string }) => status)).toEqual(["STANDARD", "NON_STANDARD", "INVALID"]);
        expect(response.body.data[1].reasons).toEqual([
          { code: "INJECTION_NOT_FULL", severity: "NON_STANDARD", iteration: 1, params: { share: 0.5 } },
        ]);
      });
    });

    it("POST /keys/conformity : a regulator without rules", async () => {
      const response = await evaluate({ keys: [key(0.5)] }, "BE-BRU-BRUGEL");
      await expectWithLog(response, () => {
        expect(response.body.data).toMatchObject([{ status: "NOT_EVALUATED", regulator: "BE-BRU-BRUGEL", reasons: [] }]);
      });
    });

    it("POST /keys/conformity : a page of large keys goes past the default body limit", async () => {
      const response = await evaluate({ keys: Array.from({ length: 20 }, () => key(1, 200)) });
      await expectWithLog(response, () => {
        expect(response.status).toBe(200);
        expect(response.body.data).toHaveLength(20);
      });
    });

    it.each([
      { description: "no key", body: { keys: [] }, error: KEY_ERRORS.GENERIC_VALIDATION.EMPTY },
      { description: "not a list", body: {}, error: KEY_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.ARRAY },
      { description: "51 keys", body: { keys: Array.from({ length: 51 }, () => key(1)) }, error: KEY_ERRORS.VALIDATION.EVALUATE_KEYS.TOO_MANY },
    ])("POST /keys/conformity : $description is refused", async ({ body, error }) => {
      const response = await evaluate(body);
      await expectWithLog(response, () => {
        expect(response.status).toBe(422);
        expect(response.body.error_code).toBe(error.errorCode);
      });
    });

    it.each([
      { regulator: "BE-WAL-CWAPE", expected: { evaluated: true, max_iterations: 3, reference: { document: "CD-23d27-CWaPE-0928" } } },
      { regulator: "BE-VLA-VREG", expected: { evaluated: false, max_iterations: null, reference: null } },
    ])("GET /keys/conformity/rules : $regulator", async ({ regulator, expected }) => {
      await mockKeyRepositoryModule({ getCommunityRegulator: jest.fn(() => Promise.resolve(regulator)) });
      const { default: app } = await import("../../../src/app.js");
      const response = await request(app)
        .get("/keys/conformity/rules")
        .set("x-user-id", "1")
        .set("x-community-id", AUTH_COMMUNITY_1)
        .set("x-user-orgs", ORGS_ADMIN);
      await expectWithLog(response, () => {
        expect(response.status).toBe(200);
        expect(response.body.data).toMatchObject({ regulator, key_types: ["EGALITARIAN", "SPECIFIC", "PRORATA"], ...expected });
      });
    });
  });

  // --- DELETE KEY ---
  describe("(Unit) Delete Key", () => {
    useUnitTestDb();

    it.each(testCasesDeleteKey)("DELETE /keys/:id : $description", async ({ id, status_code, expected_error_code, expected_data, mocks, orgs }) => {
      if (mocks?.keyRepo) await mockKeyRepositoryModule(mocks.keyRepo);

      const appModule = await import("../../../src/app.js");
      const app = appModule.default;
      const i18next = appModule.i18next;
      const response = await request(app)
        .delete(`/keys/${id}`)
        .set("x-user-id", "1")
        .set("x-community-id", AUTH_COMMUNITY_1)
        .set("x-user-orgs", orgs);

      await expectWithLog(response, () => {
        expect(response.status).toBe(status_code);
        expect(response.body.error_code).toBe(expected_error_code);
        let result = expected_data;
        if (response.status !== 200) {
          result = i18next.t(expected_data);
        }
        expect(response.body.data).toEqual(result);
      });
    });
  });
});
