import { describe, expect, it } from "@jest/globals";
import type { Express } from "express";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import request from "supertest";
import { KEY_ERRORS } from "../../../src/modules/keys/shared/key.errors.js";
import { SUCCESS } from "../../../src/shared/errors/errors.js";
import { useFunctionalTestDb } from "../../utils/test.functional.wrapper.js";
import { ORGS_ADMIN } from "../../utils/shared.consts.js";
import { AUTH_COMMUNITY_1 } from "./key.const.js";

interface ConformityCase {
  name: string;
  regulator: string | null;
  iterations: object[];
  status: string;
}
interface Listed {
  id: number;
  name: string;
  conformity: { status: string; reasons: { code: string; iteration?: number }[] };
}

const cases = JSON.parse(readFileSync(resolve(process.cwd(), "tests/units/key/conformity/cases.json"), "utf-8")) as ConformityCase[];
const cwape = cases.filter(({ regulator }) => regulator === "BE-WAL-CWAPE");

/** The status of a key wherever it is read: evaluated on its own, saved, listed, opened. */
describe("(Functional) Key conformity", () => {
  useFunctionalTestDb();

  const getApp = async (): Promise<Express> => (await import("../../../src/app.js")).default;
  const call = async (method: "get" | "post" | "put", url: string, body?: object): Promise<request.Response> => {
    const agent = request(await getApp());
    return agent[method](url).send(body).set("x-user-id", "auth0|admin").set("x-community-id", AUTH_COMMUNITY_1).set("x-user-orgs", ORGS_ADMIN);
  };
  const query = async (sql: string, parameters: unknown[] = []): Promise<{ count: string }[]> => {
    const { AppDataSource } = await import("../../../src/shared/database/database.connector.js");
    return AppDataSource.query(sql, parameters);
  };
  const setRegulator = (code: string): Promise<unknown> =>
    query("UPDATE community SET regulator = $1 WHERE auth_community_id = $2", [code, AUTH_COMMUNITY_1]);
  const listed = async (name: string): Promise<Listed> => {
    const { body } = await call("get", `/keys/?limit=100&name=${encodeURIComponent(name)}`);
    return (body.data as Listed[]).find((key) => key.name === name) as Listed;
  };

  it("gives a key the same status before it is saved, in the list and when opened", async () => {
    for (const { name, iterations, status } of cwape) {
      const evaluated = (await call("post", "/keys/conformity", { keys: [{ iterations }] })).body.data[0];
      expect({ name, status: evaluated.status }).toEqual({ name, status });

      const saved = await call("post", "/keys/", { name, description: "conformity", iterations });
      if (status === "INVALID") {
        expect(saved.status).toBe(422);
        expect(saved.body.error_code).toBe(KEY_ERRORS.VALIDATION.INVALID_KEY.errorCode);
        expect(saved.body.details).toEqual(evaluated);
        expect(await listed(name)).toBeUndefined();
        continue;
      }
      expect(saved.body.error_code).toBe(SUCCESS);
      const inList = await listed(name);
      expect(inList.conformity).toEqual(evaluated);
      expect((await call("get", `/keys/${inList.id}`)).body.data.conformity).toEqual(evaluated);
    }
  });

  it("evaluates a key being typed, whose participants have no name yet, and refuses to save it so", async () => {
    const iterations = [{ number: 1, energy_allocated_percentage: 1, consumers: [{ name: "", energy_allocated_percentage: 1 }] }];
    const evaluated = await call("post", "/keys/conformity", { keys: [{ iterations }] });
    expect(evaluated.status).toBe(200);
    expect(evaluated.body.data[0].status).toBe("STANDARD");
    expect((await call("post", "/keys/", { name: "Unnamed", description: "conformity", iterations })).status).toBe(422);
  });

  it("says a key is not evaluated when the regulator has no rules, and follows a change of regulator", async () => {
    await setRegulator("BE-BRU-BRUGEL");
    expect((await call("get", "/keys/2")).body.data.conformity).toMatchObject({ status: "NOT_EVALUATED", regulator: "BE-BRU-BRUGEL", reasons: [] });
    expect((await call("get", "/keys/conformity/rules")).body.data).toMatchObject({ evaluated: false, max_iterations: null });

    await setRegulator("BE-WAL-CWAPE");
    expect((await call("get", "/keys/2")).body.data.conformity.status).toBe("NON_STANDARD");
  });

  it("keeps an existing invalid key readable, unchanged, and refuses to save it again", async () => {
    // As the API let through before: a fixed share beside a prorata one.
    await query(
      "UPDATE consumer SET energy_allocated_percentage = -1 WHERE id = (SELECT min(c.id) FROM consumer c JOIN iteration i ON i.id = c.id_iteration WHERE i.id_key = 1)",
    );
    const { data } = (await call("get", "/keys/1")).body;
    expect(data.conformity).toMatchObject({ status: "INVALID", reasons: [{ code: "MIXED_ITERATION", iteration: 1 }] });
    expect((await listed("Key 1")).conformity.status).toBe("INVALID");

    const renamed = await call("put", "/keys/", { ...data, name: "Renamed" });
    expect(renamed.status).toBe(422);
    expect((await call("get", "/keys/1")).body.data).toEqual(data);
  });

  it("pages keys, not the rows of their participants", async () => {
    const { body } = await call("get", "/keys/?limit=1&page=1&sort_name=ASC");
    const [{ count }] = await query(
      "SELECT count(*) FROM allocation_key k JOIN community c ON c.id = k.id_community WHERE c.auth_community_id = $1",
      [AUTH_COMMUNITY_1],
    );
    expect(body.data).toHaveLength(1);
    expect(body.data[0].conformity.iterations.length).toBeGreaterThan(0);
    expect(body.pagination.total).toBe(Number(count));
  });
});
