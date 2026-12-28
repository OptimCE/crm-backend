import { describe, expect, it } from "@jest/globals";
import request from "supertest";
import { useFunctionalTestDb } from "../../utils/test.functional.wrapper.js";
import { expectWithLog } from "../../utils/helper.js";
import { SUCCESS } from "../../../src/shared/errors/errors.js";
import { MEMBER_ERRORS } from "../../../src/modules/members/shared/member.errors.js";
import { MemberStatus, MemberType } from "../../../src/modules/members/shared/member.types.js";
import type { CompanyDTO, IndividualDTO, MembersPartialDTO } from "../../../src/modules/members/api/member.dtos.js";
import type { CommunityDashboardDTO } from "../../../src/modules/communities/api/community.dtos.js";
import { ORGS_ADMIN, ORGS_MEMBER } from "../../utils/shared.consts.js";
import { AUTH_COMMUNITY_1, existingCompanyId, existingIndividualId } from "./member.const.js";

// Only the core of a member is required: type, name, status and, for an individual, the first name.
// Whatever else is missing is NULL in the database and named in `missing_fields`. A member holding
// nothing but the core has to go through every read and write a complete one goes through.

const CORE_INDIVIDUAL = { name: "Core", first_name: "Ida", member_type: MemberType.INDIVIDUAL, status: MemberStatus.ACTIVE };
const CORE_COMPANY = { name: "Core SRL", member_type: MemberType.COMPANY, status: MemberStatus.ACTIVE };
const ADDRESS = { street: "Rue Haute", number: "12A", postcode: "1000", city: "Bruxelles" };
const MANAGER = { NRN: "81.03.27-158.75", name: "Marie", surname: "Dubois", email: "marie.dubois@test.com" };

const MISSING_INDIVIDUAL = ["iban", "nrn", "email", "home_address", "billing_address"];
const MISSING_COMPANY = ["iban", "vat_number", "manager", "home_address", "billing_address"];

async function call(method: "get" | "post" | "put" | "patch" | "delete", path: string, body?: object): Promise<request.Response> {
  const { default: app } = await import("../../../src/app.js");
  const req = request(app)[method](path).set("x-user-id", "auth0|admin").set("x-community-id", AUTH_COMMUNITY_1).set("x-user-orgs", ORGS_ADMIN);
  return method === "get" ? req.query(body ?? {}) : req.send(body);
}

/** As the member's own user account (`member@test.com`), which the tests link to what they create. */
async function asMember(path: string): Promise<request.Response> {
  const { default: app } = await import("../../../src/app.js");
  return request(app)
    .get(path)
    .query({ page: 1, limit: 100 })
    .set("x-user-id", "auth0|member")
    .set("x-community-id", AUTH_COMMUNITY_1)
    .set("x-user-orgs", ORGS_MEMBER);
}

async function sql<T = unknown>(query: string, params: unknown[] = []): Promise<T[]> {
  const { AppDataSource } = await import("../../../src/shared/database/database.connector.js");
  return (await AppDataSource.manager.query(query, params)) as T[];
}

async function expectSuccess(response: request.Response): Promise<void> {
  await expectWithLog(response, () => {
    expect(response.status).toBe(200);
    expect(response.body.error_code).toBe(SUCCESS);
  });
}

async function create(body: object): Promise<number> {
  await expectSuccess(await call("post", "/members/", body));
  const [{ id }] = await sql<{ id: number }>("SELECT max(id)::int AS id FROM member");
  return id;
}

async function detail(id: number): Promise<IndividualDTO & CompanyDTO> {
  const response = await call("get", `/members/${id}`);
  await expectSuccess(response);
  return response.body.data as IndividualDTO & CompanyDTO;
}

async function list(query: object = {}): Promise<{ members: MembersPartialDTO[]; total: number }> {
  const response = await call("get", "/members/", { page: 1, limit: 100, ...query });
  await expectSuccess(response);
  return { members: response.body.data as MembersPartialDTO[], total: response.body.pagination.total as number };
}

async function linkToMemberUser(id: number): Promise<void> {
  await sql("INSERT INTO user_member_link (id_user, id_member) SELECT id, $1 FROM app_user WHERE auth_user_id = 'auth0|member'", [id]);
}

describe("(Functional) A member needs only its core", () => {
  useFunctionalTestDb();

  describe("creation", () => {
    it("creates an individual from a name and a first name", async () => {
      const id = await create(CORE_INDIVIDUAL);

      expect(await detail(id)).toEqual({
        id,
        ...CORE_INDIVIDUAL,
        iban: null,
        NRN: null,
        email: null,
        phone_number: null,
        social_rate: false,
        home_address: null,
        billing_address: null,
        missing_fields: MISSING_INDIVIDUAL,
      });
    });

    it("creates a company from a name alone, without a legal representative", async () => {
      const id = await create(CORE_COMPANY);

      expect(await detail(id)).toEqual({
        id,
        ...CORE_COMPANY,
        iban: null,
        vat_number: null,
        home_address: null,
        billing_address: null,
        missing_fields: MISSING_COMPANY,
      });
    });

    // What a form sends for the inputs left empty.
    it("stores a blank field as NULL, never as an empty string", async () => {
      const id = await create({ ...CORE_INDIVIDUAL, iban: "", NRN: "  ", email: "", phone_number: "", home_address: null, billing_address: null });

      const rows = await sql("SELECT m.iban, i.nrn, i.email, i.phone_number FROM member m JOIN individual i ON i.id = m.id WHERE m.id = $1", [id]);
      expect(rows).toEqual([{ iban: null, nrn: null, email: null, phone_number: null }]);
    });

    it("lets several members without a value coexist", async () => {
      const ids = [await create(CORE_INDIVIDUAL), await create(CORE_INDIVIDUAL), await create(CORE_COMPANY), await create(CORE_COMPANY)];

      expect(new Set(ids).size).toBe(4);
    });

    it("keeps the one address it is given", async () => {
      const id = await create({ ...CORE_INDIVIDUAL, home_address: ADDRESS });

      const member = await detail(id);
      expect(member.home_address).toMatchObject(ADDRESS);
      expect(member.billing_address).toBeNull();
      expect(member.missing_fields).toEqual(["iban", "nrn", "email", "billing_address"]);
    });

    it("creates a manager without a phone number", async () => {
      const id = await create({ ...CORE_COMPANY, manager: MANAGER });

      expect((await detail(id)).manager).toMatchObject({ ...MANAGER, phone_number: null });
    });

    it.each([
      ["no name", { ...CORE_INDIVIDUAL, name: undefined }],
      ["a blank name", { ...CORE_COMPANY, name: "   " }],
      ["an individual without a first name", { ...CORE_INDIVIDUAL, first_name: undefined }],
      ["an individual with a blank first name", { ...CORE_INDIVIDUAL, first_name: " " }],
      ["no status", { ...CORE_INDIVIDUAL, status: undefined }],
      ["a malformed email", { ...CORE_INDIVIDUAL, email: "not-an-email" }],
      ["half an address", { ...CORE_INDIVIDUAL, home_address: { street: "Rue Haute", number: "", postcode: "", city: "" } }],
      ["half a manager", { ...CORE_COMPANY, manager: { name: "Marie", surname: "Dubois" } }],
      ["a manager whose name is made of spaces", { ...CORE_COMPANY, manager: { ...MANAGER, name: "   " } }],
      ["a manager with a malformed email", { ...CORE_COMPANY, manager: { ...MANAGER, email: "marie.dubois" } }],
      ["an address whose street is made of spaces", { ...CORE_COMPANY, home_address: { ...ADDRESS, street: "  " } }],
      ["an address whose city is made of spaces", { ...CORE_COMPANY, home_address: { ...ADDRESS, city: "  " } }],
      ["an address whose postcode is made of spaces", { ...CORE_COMPANY, home_address: { ...ADDRESS, postcode: "  " } }],
    ])("still refuses %s", async (_case, body) => {
      const response = await call("post", "/members/", body);

      await expectWithLog(response, () => expect(response.status).toBe(422));
      expect(await sql("SELECT 1 FROM member WHERE name LIKE 'Core%'")).toEqual([]);
    });
  });

  describe("completion", () => {
    it("fills in an individual field after field, until nothing is missing", async () => {
      const id = await create(CORE_INDIVIDUAL);

      await expectSuccess(await call("put", "/members/", { id, iban: "BE71096123456769", NRN: "85.07.30-033.28" }));
      expect((await detail(id)).missing_fields).toEqual(["email", "home_address", "billing_address"]);

      // Nothing to clear on the fields still empty: a null there changes nothing.
      await expectSuccess(
        await call("put", "/members/", { id, ...CORE_INDIVIDUAL, email: "ida@test.com", home_address: ADDRESS, billing_address: null }),
      );
      expect((await detail(id)).missing_fields).toEqual(["billing_address"]);

      await expectSuccess(await call("put", "/members/", { id, billing_address: ADDRESS }));
      const complete = await detail(id);
      expect(complete.missing_fields).toEqual([]);
      expect(complete).toMatchObject({ iban: "BE71096123456769", NRN: "85.07.30-033.28", email: "ida@test.com", billing_address: ADDRESS });
    });

    it("gives a company its representative", async () => {
      const id = await create(CORE_COMPANY);

      // `member_type` travels with a wizard update, and used to make the manager mandatory here.
      await expectSuccess(await call("put", "/members/", { id, member_type: MemberType.COMPANY, vat_number: "BE0762031208" }));
      expect((await detail(id)).missing_fields).toEqual(["iban", "manager", "home_address", "billing_address"]);

      await expectSuccess(await call("put", "/members/", { id, member_type: MemberType.COMPANY, manager: MANAGER }));
      expect(await detail(id)).toMatchObject({ manager: MANAGER, missing_fields: ["iban", "home_address", "billing_address"] });
    });

    it("refuses part of an address to a member that has none, and changes nothing", async () => {
      const id = await create(CORE_INDIVIDUAL);

      const response = await call("put", "/members/", { id, name: "Renamed", home_address: { street: "Rue Haute", number: "12A" } });

      await expectWithLog(response, () => {
        expect(response.status).toBe(400);
        expect(response.body.error_code).toBe(MEMBER_ERRORS.UPDATE_MEMBER.ADDRESS_INCOMPLETE.errorCode);
        expect(response.body.data).not.toContain("member:");
      });
      expect(await detail(id)).toMatchObject({ name: "Core", home_address: null });
    });

    it("still merges part of an address into the one the member has", async () => {
      await expectSuccess(await call("put", "/members/", { id: existingIndividualId, home_address: { number: "99" } }));

      expect((await detail(existingIndividualId)).home_address).toMatchObject({
        street: "Main St",
        number: "99",
        postcode: "1000",
        city: "Brussels",
      });
    });

    it("does not report a field sent empty as a change", async () => {
      const id = await create(CORE_INDIVIDUAL);

      await expectSuccess(await call("put", "/members/", { id, ...CORE_INDIVIDUAL, iban: "BE71096123456769", NRN: "", email: "", vat_number: "" }));

      const [{ changed }] = await sql<{ changed: string[] }>(
        "SELECT payload->'changed_fields' AS changed FROM audit_log WHERE action = 'crm.member.updated' ORDER BY id DESC LIMIT 1",
      );
      expect(changed).toEqual(["name", "status", "iban", "first_name"]);
    });
  });

  // PUT /members: a field left out is unchanged, an optional one sent null (or blank) is cleared.
  describe("clearing", () => {
    const COMPLETE_INDIVIDUAL = {
      ...CORE_INDIVIDUAL,
      iban: "BE71096123456769",
      NRN: "85.07.30-033.28",
      email: "ida@test.com",
      phone_number: "0470111222",
      social_rate: true,
      home_address: ADDRESS,
      billing_address: { ...ADDRESS, number: "14" },
      manager: { ...MANAGER, phone_number: "0470999999" },
    };
    const COMPLETE_COMPANY = {
      ...CORE_COMPANY,
      iban: "BE71096123456769",
      vat_number: "BE0762031208",
      home_address: ADDRESS,
      billing_address: { ...ADDRESS, number: "14" },
      manager: { ...MANAGER, phone_number: "0470999999" },
    };

    async function lastChangedFields(): Promise<string[]> {
      const [{ changed }] = await sql<{ changed: string[] }>(
        "SELECT payload->'changed_fields' AS changed FROM audit_log WHERE action = 'crm.member.updated' ORDER BY id DESC LIMIT 1",
      );
      return changed;
    }

    it.each([
      ["iban", "an individual", COMPLETE_INDIVIDUAL, "iban", "iban"],
      ["NRN", "an individual", COMPLETE_INDIVIDUAL, "nrn", "nrn"],
      ["email", "an individual", COMPLETE_INDIVIDUAL, "email", "email"],
      ["phone_number", "an individual", COMPLETE_INDIVIDUAL, "phone_number", null],
      ["home_address", "an individual", COMPLETE_INDIVIDUAL, "home_address", "home_address"],
      ["billing_address", "an individual", COMPLETE_INDIVIDUAL, "billing_address", "billing_address"],
      ["iban", "a company", COMPLETE_COMPANY, "iban", "iban"],
      ["vat_number", "a company", COMPLETE_COMPANY, "vat_number", "vat_number"],
      ["home_address", "a company", COMPLETE_COMPANY, "home_address", "home_address"],
    ])("clears the %s of %s, and nothing else", async (field, _who, body, audited, missing) => {
      const id = await create(body);
      const before = await detail(id);

      await expectSuccess(await call("put", "/members/", { id, [field]: null }));

      expect(await detail(id)).toEqual({ ...before, [field]: null, missing_fields: missing ? [missing] : [] });
      expect(await lastChangedFields()).toEqual([audited]);
    });

    it.each([
      ["the guardian of an individual", COMPLETE_INDIVIDUAL, "individual", []],
      ["the representative of a company", COMPLETE_COMPANY, "company", ["manager"]],
    ])("detaches %s", async (_who, body, table, missing) => {
      const id = await create(body);
      const { manager, ...before } = await detail(id);

      await expectSuccess(await call("put", "/members/", { id, manager: null }));

      expect(await detail(id)).toEqual({ ...before, missing_fields: missing });
      expect(await sql(`SELECT id_manager FROM ${table} WHERE id = $1`, [id])).toEqual([{ id_manager: null }]);
      expect(await lastChangedFields()).toEqual(["manager"]);
      // Nothing in the CRM deletes an orphan manager, deleting a member included.
      expect(await sql("SELECT 1 FROM manager WHERE id = $1", [manager?.id])).toHaveLength(1);
    });

    it("reads a blank text as null", async () => {
      const id = await create(COMPLETE_INDIVIDUAL);

      await expectSuccess(await call("put", "/members/", { id, iban: "", NRN: "  ", email: "", phone_number: "" }));

      expect(await detail(id)).toMatchObject({ iban: null, NRN: null, email: null, phone_number: null });
      expect(await lastChangedFields()).toEqual(["iban", "email", "phone_number", "nrn"]);
    });

    it("leaves every field absent from the body alone", async () => {
      const id = await create(COMPLETE_INDIVIDUAL);
      const before = await detail(id);

      await expectSuccess(await call("put", "/members/", { id, name: "Renamed" }));

      expect(await detail(id)).toEqual({ ...before, name: "Renamed" });
    });

    it.each([
      ["the name, sent null", { name: null }],
      ["the name, sent blank", { name: "  " }],
      ["the status", { status: null }],
      ["the first name of an individual, sent null", { first_name: null }],
      ["the first name of an individual, sent blank", { first_name: "" }],
    ])("refuses to clear %s", async (_what, change) => {
      const id = await create(COMPLETE_INDIVIDUAL);
      const before = await detail(id);

      const response = await call("put", "/members/", { id, iban: null, ...change });

      await expectWithLog(response, () => {
        expect(response.status).toBe(422);
        expect(response.body.error_code).toBe(MEMBER_ERRORS.GENERIC_VALIDATION.EMPTY.errorCode);
        expect(response.body.data).toContain(Object.keys(change)[0]);
      });
      expect(await detail(id)).toEqual(before);
    });

    // What the member wizard of before this version sends for a company.
    it("ignores the fields a company does not have", async () => {
      const id = await create(COMPLETE_COMPANY);

      await expectSuccess(await call("put", "/members/", { id, first_name: "", NRN: "", email: "", phone_number: "", name: "Renamed" }));

      expect(await lastChangedFields()).toEqual(["name"]);
    });

    it("keeps a detached address that another member lives at", async () => {
      const id = await create(COMPLETE_INDIVIDUAL);
      const neighbour = await create({ ...CORE_COMPANY, home_address: ADDRESS });

      await expectSuccess(await call("put", "/members/", { id, home_address: null }));

      expect((await detail(neighbour)).home_address).toMatchObject(ADDRESS);
    });

    it("clears the box number of an address", async () => {
      const id = await create({ ...CORE_INDIVIDUAL, home_address: { ...ADDRESS, supplement: "Bte 3" } });

      await expectSuccess(await call("put", "/members/", { id, home_address: { ...ADDRESS, supplement: "" } }));

      expect((await detail(id)).home_address).toMatchObject({ ...ADDRESS, supplement: null });
    });

    describe("the manager's own fields", () => {
      it.each([null, "", "  "])("clears the phone number (%j)", async (phone_number) => {
        const id = await create(COMPLETE_COMPANY);

        await expectSuccess(await call("put", "/members/", { id, manager: { ...MANAGER, phone_number } }));

        expect((await detail(id)).manager).toMatchObject({ ...MANAGER, phone_number: null });
      });

      it("leaves alone those absent from the body", async () => {
        const id = await create(COMPLETE_COMPANY);

        await expectSuccess(await call("put", "/members/", { id, manager: { name: "Anne" } }));

        expect((await detail(id)).manager).toMatchObject({ ...MANAGER, name: "Anne", phone_number: "0470999999" });
      });

      it.each([
        ["a blank name", { name: " " }, MEMBER_ERRORS.GENERIC_VALIDATION.EMPTY.errorCode],
        ["a malformed email", { email: "marie" }, MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.EMAIL.errorCode],
      ])("refuses %s", async (_what, change, error_code) => {
        const id = await create(COMPLETE_COMPANY);

        const response = await call("put", "/members/", { id, manager: change });

        await expectWithLog(response, () => {
          expect(response.status).toBe(422);
          expect(response.body.error_code).toBe(error_code);
        });
        expect((await detail(id)).manager).toMatchObject(MANAGER);
      });

      it("needs a whole one when the member has none", async () => {
        const id = await create(CORE_COMPANY);

        const response = await call("put", "/members/", { id, manager: { name: "Marie" } });

        await expectWithLog(response, () => expect(response.status).toBe(422));
        expect((await detail(id)).manager).toBeUndefined();
      });
    });

    // Rows saved before a rule existed: only what an update changes is checked.
    describe("an old record", () => {
      it("stays editable when its manager's email is malformed, but cannot be given another one", async () => {
        const id = await create(COMPLETE_COMPANY);
        await sql("UPDATE manager SET email = 'marie at test', name = '' WHERE id = (SELECT id_manager FROM company WHERE id = $1)", [id]);
        const old = { ...MANAGER, email: "marie at test", name: "" };

        await expectSuccess(await call("put", "/members/", { id, manager: { ...old, phone_number: "0470000000" } }));
        expect((await detail(id)).manager).toMatchObject({ ...old, phone_number: "0470000000" });

        const response = await call("put", "/members/", { id, manager: { ...old, email: "still wrong" } });
        await expectWithLog(response, () => expect(response.status).toBe(422));
      });

      it("is not invited at a malformed email", async () => {
        const id = await create(COMPLETE_COMPANY);
        await sql("UPDATE manager SET email = 'marie at test' WHERE id = (SELECT id_manager FROM company WHERE id = $1)", [id]);

        const response = await call("patch", "/members/invite", { id_member: id });

        await expectWithLog(response, () => {
          expect(response.status).toBe(422);
          expect(response.body.error_code).toBe(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.EMAIL.errorCode);
        });
        expect(await sql("SELECT 1 FROM user_member_invitation WHERE member_id = $1", [id])).toEqual([]);
      });

      it("stays editable when its address has no city", async () => {
        const id = await create(COMPLETE_INDIVIDUAL);
        await sql("UPDATE address SET city = '' WHERE id = (SELECT id_home_address FROM member WHERE id = $1)", [id]);

        await expectSuccess(await call("put", "/members/", { id, home_address: { ...ADDRESS, city: "", number: "99" } }));

        expect((await detail(id)).home_address).toMatchObject({ street: ADDRESS.street, number: "99", city: "" });
      });
    });

    // Both tables hold the address an account was linked or invited with, and no edit of the record
    // has ever touched them. Clearing an email is no different from replacing it.
    it.each([
      ["replacing", "other@test.com"],
      ["clearing", null],
    ])("%s an email leaves the invitation and the link as they are", async (_how, email) => {
      const invited = await create(COMPLETE_INDIVIDUAL);
      await expectSuccess(await call("patch", "/members/invite", { id_member: invited }));
      const linked = await create(COMPLETE_INDIVIDUAL);
      await linkToMemberUser(linked);

      await expectSuccess(await call("put", "/members/", { id: invited, email }));
      await expectSuccess(await call("put", "/members/", { id: linked, email }));

      expect(await sql("SELECT user_email FROM user_member_invitation WHERE member_id = $1", [invited])).toEqual([{ user_email: "ida@test.com" }]);
      expect(await sql("SELECT 1 FROM user_member_link WHERE id_member = $1", [linked])).toHaveLength(1);
    });
  });

  describe("reads", () => {
    it("lists it with what it lacks, next to the complete ones", async () => {
      const id = await create(CORE_INDIVIDUAL);
      const id_company = await create(CORE_COMPANY);

      const { members } = await list();
      const missing = (id_member: number): string[] | undefined => members.find((m) => m.id === id_member)?.missing_fields;
      expect(missing(id)).toEqual(MISSING_INDIVIDUAL);
      expect(missing(id_company)).toEqual(MISSING_COMPANY);
      expect(missing(existingIndividualId)).toEqual([]);
      expect(missing(existingCompanyId)).toEqual([]);
    });

    it("filters on `incomplete`, and agrees with the dashboard's count", async () => {
      const id = await create(CORE_INDIVIDUAL);
      const id_company = await create(CORE_COMPANY);
      // A tab is blank for JavaScript's trim() and for SQL's \s, not for SQL's TRIM().
      await sql("UPDATE member SET iban = E'\\t' WHERE id = $1", [existingIndividualId]);

      const everyone = await list();
      const incomplete = await list({ incomplete: true });
      const complete = await list({ incomplete: false });
      const dashboard = await call("get", "/communities/dashboard");

      expect(incomplete.members.map((m) => m.id).sort((a, b) => a - b)).toEqual([existingIndividualId, id, id_company]);
      expect(incomplete.members.every((m) => (m.missing_fields ?? []).length > 0)).toBe(true);
      expect(complete.members.every((m) => m.missing_fields?.length === 0)).toBe(true);
      expect(incomplete.total + complete.total).toBe(everyone.total);
      expect((dashboard.body.data as CommunityDashboardDTO).members.incomplete).toBe(incomplete.total);
    });

    // Read as false, "1" listed the complete records: the opposite of what it asks for.
    it.each(["1", "0", "yes", "TRUE"])("refuses `incomplete=%s`", async (incomplete) => {
      const response = await call("get", "/members/", { page: 1, limit: 10, incomplete });

      await expectWithLog(response, () => {
        expect(response.status).toBe(422);
        expect(response.body.error_code).toBe(MEMBER_ERRORS.GENERIC_VALIDATION.WRONG_TYPE.BOOLEAN.errorCode);
      });
    });

    it("pages the filtered list without losing a row to the joins", async () => {
      await create(CORE_INDIVIDUAL);
      await create(CORE_COMPANY);

      const first = await list({ incomplete: true, limit: 1 });
      const second = await list({ incomplete: true, limit: 1, page: 2 });

      expect([first.members.length, second.members.length, first.total]).toEqual([1, 1, 2]);
      expect(first.members[0].id).not.toBe(second.members[0].id);
    });

    it("shows it to its own user, in the list and in the detail", async () => {
      const id = await create(CORE_INDIVIDUAL);
      const id_company = await create(CORE_COMPANY);
      await linkToMemberUser(id);
      await linkToMemberUser(id_company);

      const mine = await asMember("/me/members");
      await expectSuccess(mine);
      const missing = new Map((mine.body.data as MembersPartialDTO[]).map((m) => [m.id, m.missing_fields]));
      expect(missing.get(id)).toEqual(MISSING_INDIVIDUAL);
      expect(missing.get(id_company)).toEqual(MISSING_COMPANY);

      for (const id_member of [id, id_company]) {
        const response = await asMember(`/me/members/${id_member}`);
        await expectSuccess(response);
        expect(response.body.data).toMatchObject({ id: id_member, iban: null, home_address: null, billing_address: null });
      }
    });

    // The query behind GET /me/members/:id never loaded the manager, and the mapper read it: a 500.
    it("shows a company's user its representative", async () => {
      await linkToMemberUser(existingCompanyId);

      const response = await asMember(`/me/members/${existingCompanyId}`);

      await expectSuccess(response);
      expect(response.body.data).toMatchObject({ id: existingCompanyId, manager: { email: "mgr1@test.com" }, missing_fields: [] });
    });

    it("exports it with its fields at null", async () => {
      const id = await create(CORE_COMPANY);
      const { member } = await import("../../../src/modules/exports/crm/crm-export.mappers.js");
      const { AppDataSource } = await import("../../../src/shared/database/database.connector.js");
      const { Member } = await import("../../../src/modules/members/domain/member.models.js");

      const loaded = await AppDataSource.manager.findOneOrFail(Member, {
        where: { id },
        relations: ["community", "home_address", "billing_address", "individual_details", "company_details", "company_details.manager"],
      });

      expect(member(loaded)).toMatchObject({
        iban: null,
        home_address: null,
        billing_address: null,
        individual: null,
        company: { vat_number: null, manager: null },
      });
    });
  });

  describe("lifecycle", () => {
    it.each([
      ["individual", CORE_INDIVIDUAL],
      ["company", CORE_COMPANY],
    ])("deactivates, reactivates and deletes a bare %s", async (_type, body) => {
      const id = await create(body);

      await expectSuccess(await call("patch", "/members/status", { id_member: id, status: MemberStatus.INACTIVE }));
      expect((await detail(id)).status).toBe(MemberStatus.INACTIVE);
      await expectSuccess(await call("patch", "/members/status", { id_member: id, status: MemberStatus.ACTIVE }));
      await expectSuccess(await call("delete", `/members/${id}`));
      expect(await sql("SELECT 1 FROM member WHERE id = $1", [id])).toEqual([]);
    });
  });

  describe("invitation", () => {
    const invited = (id: number): Promise<{ user_email: string }[]> =>
      sql("SELECT user_email FROM user_member_invitation WHERE member_id = $1", [id]);

    it.each([
      ["individual", CORE_INDIVIDUAL],
      ["company", CORE_COMPANY],
    ])("says so when the record of an %s has no email", async (_type, body) => {
      const id = await create(body);

      for (const user_email of [undefined, null, ""]) {
        const response = await call("patch", "/members/invite", { id_member: id, user_email });
        await expectWithLog(response, () => {
          expect(response.status).toBe(400);
          expect(response.body.error_code).toBe(MEMBER_ERRORS.PATCH_MEMBER_LINK.MEMBER_WITHOUT_EMAIL.errorCode);
          expect(response.body.data).not.toContain("member:");
        });
      }
      expect(await invited(id)).toEqual([]);
    });

    it("invites the email on the record when none is given", async () => {
      const id = await create({ ...CORE_INDIVIDUAL, email: "Ida@test.com" });
      const id_company = await create({ ...CORE_COMPANY, manager: MANAGER });

      await expectSuccess(await call("patch", "/members/invite", { id_member: id }));
      await expectSuccess(await call("patch", "/members/invite", { id_member: id_company }));

      expect(await invited(id)).toEqual([{ user_email: "ida@test.com" }]);
      expect(await invited(id_company)).toEqual([{ user_email: MANAGER.email }]);
    });

    it("invites another address than the record's when one is given", async () => {
      const id = await create(CORE_INDIVIDUAL);

      await expectSuccess(await call("patch", "/members/invite", { id_member: id, user_email: "someone@test.com" }));

      expect(await invited(id)).toEqual([{ user_email: "someone@test.com" }]);
    });
  });

  describe("link of a member without an email", () => {
    it("finds the account linked to it, then the pending invitation, then nothing", async () => {
      const linked = await create(CORE_INDIVIDUAL);
      await linkToMemberUser(linked);
      const pending = await create(CORE_INDIVIDUAL);
      await expectSuccess(await call("patch", "/members/invite", { id_member: pending, user_email: "someone@test.com" }));
      const alone = await create(CORE_INDIVIDUAL);

      const link = async (id: number): Promise<unknown> => (await call("get", `/members/${id}/link`)).body.data;
      expect(await link(linked)).toMatchObject({ status: MemberStatus.ACTIVE, user_email: "member@test.com" });
      expect(await link(pending)).toMatchObject({ status: MemberStatus.PENDING, user_email: "someone@test.com" });
      expect(await link(alone)).toEqual({ status: MemberStatus.INACTIVE });
    });

    // The guardian is linked and invited through the same tables, and has their own line on the page.
    describe("when it has a guardian", () => {
      const withGuardian = { ...CORE_INDIVIDUAL, manager: { ...MANAGER, email: "Member@test.com" } };
      const link = async (id: number, query: object = {}): Promise<unknown> => (await call("get", `/members/${id}/link`, query)).body.data;

      it("does not take the guardian's account for the individual's", async () => {
        const id = await create(withGuardian);
        await linkToMemberUser(id);

        expect(await link(id)).toEqual({ status: MemberStatus.INACTIVE });
        expect(await link(id, { email: "member@test.com" })).toMatchObject({ status: MemberStatus.ACTIVE });
      });

      it("does not take the guardian's invitation for the individual's", async () => {
        const id = await create({ ...withGuardian, manager: MANAGER });
        await expectSuccess(await call("patch", "/members/invite", { id_member: id, user_email: MANAGER.email }));

        expect(await link(id)).toEqual({ status: MemberStatus.INACTIVE });
        expect(await link(id, { email: MANAGER.email })).toMatchObject({ status: MemberStatus.PENDING });
      });

      it("finds the individual's own account beside the guardian's", async () => {
        const id = await create(withGuardian);
        await sql("INSERT INTO user_member_link (id_user, id_member) SELECT id, $1 FROM app_user WHERE email = 'manager@test.com'", [id]);
        await linkToMemberUser(id);

        expect(await link(id)).toMatchObject({ status: MemberStatus.ACTIVE, user_email: "manager@test.com" });
      });

      it("finds the account of a company at its manager's email", async () => {
        const id = await create({ ...CORE_COMPANY, manager: withGuardian.manager });
        await linkToMemberUser(id);

        expect(await link(id)).toMatchObject({ status: MemberStatus.ACTIVE, user_email: "member@test.com" });
      });
    });
  });

  it("lets an invited user encode themself with the core alone", async () => {
    const [{ id }] = await sql<{ id: number }>(
      `INSERT INTO user_member_invitation (member_id, member_name, user_email, id_user, to_be_encoded, id_community)
       SELECT NULL, NULL, u.email, u.id, TRUE, 1 FROM app_user u WHERE u.auth_user_id = 'auth0|member' RETURNING id`,
    );
    const { default: app } = await import("../../../src/app.js");

    const response = await request(app)
      .post("/me/invitations/accept/encoded")
      .send({ invitation_id: id, member: { ...CORE_INDIVIDUAL, iban: "", home_address: null } })
      .set("x-user-id", "auth0|member");

    await expectSuccess(response);
    const mine = await asMember("/me/members");
    expect((mine.body.data as MembersPartialDTO[]).find((m) => m.name === CORE_INDIVIDUAL.name)?.missing_fields).toEqual(MISSING_INDIVIDUAL);
  });
});
