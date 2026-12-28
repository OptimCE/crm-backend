import { describe, expect, it, jest } from "@jest/globals";
import request from "supertest";
import type { Response } from "supertest";
import type { DataSource } from "typeorm";
import { useFunctionalTestDb } from "../../utils/test.functional.wrapper.js";
import { expectWithLog } from "../../utils/helper.js";
import { AUTH_COMMUNITY_1, ORGS_GESTIONNAIRE, ORGS_MEMBER } from "../../utils/shared.consts.js";
import { RegulatoryStatus, RegulatorySubjectType } from "../../../src/modules/regulatory/domain/regulatory-link-status.models.js";
import { addDaysISO, appTodayISO } from "../../../src/shared/utils/date.utils.js";

// Seeded (tests/sql/init.sql): community 1 (AUTH_COMMUNITY_1) owns operations 1 and 2.
const EAN = "123456789012345678";
const OTHER_EAN = "123456789012345679";

async function db(): Promise<DataSource> {
  return (await import("../../../src/shared/database/database.connector.js")).AppDataSource;
}

async function subscribe(active: boolean): Promise<void> {
  await (
    await db()
  ).query(
    `INSERT INTO community_subscription (id_community, feature, is_active)
     VALUES (1, 'administrative-document', $1)
     ON CONFLICT (id_community, feature) DO UPDATE SET is_active = EXCLUDED.is_active`,
    [active],
  );
}

/** An episode as the administrative annexe writes it. */
async function episode(e: {
  dossier: number;
  status: RegulatoryStatus;
  from?: string | null;
  to?: string | null;
  ref?: string;
  op?: number;
  type?: RegulatorySubjectType;
  no?: number;
}): Promise<void> {
  await (
    await db()
  ).query(
    `INSERT INTO regulatory_link_status
       (id_community, id_sharing_operation, subject_type, subject_ref, id_dossier_origin,
        regulatory_status, valid_from, valid_to, regulatory_ref, episode_no)
     VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [e.op ?? 1, e.type ?? RegulatorySubjectType.METER, e.ref ?? EAN, e.dossier, e.status, e.from ?? null, e.to ?? null, String(e.dossier), e.no ?? 1],
  );
}

async function status(query: string, orgs: string = ORGS_GESTIONNAIRE): Promise<Response> {
  const app = (await import("../../../src/app.js")).default;
  return request(app)
    .get(`/regulatory/status?${query}`)
    .set("x-user-id", "auth0|manager")
    .set("x-community-id", AUTH_COMMUNITY_1)
    .set("x-user-orgs", orgs);
}

interface Row {
  subject_ref: string;
  regulatory_status: number;
  valid_from: string | null;
  valid_to: string | null;
  regulatory_ref: string | null;
}

const inDays = (days: number): string => addDaysISO(appTodayISO(), days);

/**
 * The badges' read (phase 3 of the espace administratif): what the core holds
 * as authorised for an operation's meters and keys, one row per subject.
 */
describe("(Functional) GET /regulatory/status", () => {
  useFunctionalTestDb();

  it("gives a meter in force as active from its effect date", async () => {
    await subscribe(true);
    await episode({ dossier: 10, status: RegulatoryStatus.ACTIVE, from: "2026-11-02" });

    const response = await status("id_sharing_operation=1");

    await expectWithLog(response, () => {
      expect(response.status).toBe(200);
      const rows = response.body.data as Row[];
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        subject_ref: EAN,
        regulatory_status: RegulatoryStatus.ACTIVE,
        valid_from: "2026-11-02",
        valid_to: null,
        regulatory_ref: "10",
      });
    });
  });

  it("keeps one row per subject: the newest episode", async () => {
    await subscribe(true);
    await episode({ dossier: 10, status: RegulatoryStatus.REFUSED });
    await episode({ dossier: 11, status: RegulatoryStatus.TO_NOTIFY });
    await episode({ dossier: 12, status: RegulatoryStatus.PENDING_GRD, ref: OTHER_EAN });

    const response = await status("id_sharing_operation=1");

    const rows = (response.body.data as Row[]).map((r) => [r.subject_ref, r.regulatory_status]);
    expect(rows).toEqual([
      [EAN, RegulatoryStatus.TO_NOTIFY],
      [OTHER_EAN, RegulatoryStatus.PENDING_GRD],
    ]);
  });

  it("on a date, prefers the episode that covers it", async () => {
    await subscribe(true);
    await episode({ dossier: 10, status: RegulatoryStatus.ENDED, from: "2026-01-01", to: "2026-05-31" });
    await episode({ dossier: 11, status: RegulatoryStatus.TO_NOTIFY });

    const response = await status(`id_sharing_operation=1&subject_ref=${EAN}&date=2026-03-01`);

    const rows = response.body.data as Row[];
    expect(rows.map((r) => r.regulatory_status)).toEqual([RegulatoryStatus.ENDED]);
  });

  describe("a pending episode the annexe wrote with the days it asks for", () => {
    // The annexe dates a pending row only when the meter has another tracked episode: from the
    // entry's own day to the day before the meter's next move. Here an ended episode, then a
    // pending one dated, and nothing else.
    async function twoEpisodes(): Promise<void> {
      await subscribe(true);
      await episode({ dossier: 10, status: RegulatoryStatus.ENDED, from: inDays(-300), to: inDays(-200) });
      await episode({ dossier: 11, status: RegulatoryStatus.PENDING_GRD, from: inDays(100), to: inDays(200) });
    }
    const statusOn = async (date?: string): Promise<Row[]> =>
      (await status(`id_sharing_operation=1&subject_ref=${EAN}${date ? `&date=${date}` : ""}`)).body.data as Row[];

    it("is chosen on a day inside them", async () => {
      await twoEpisodes();
      const rows = await statusOn(inDays(150));
      expect(rows.map((r) => [r.regulatory_status, r.valid_from, r.valid_to])).toEqual([[RegulatoryStatus.PENDING_GRD, inDays(100), inDays(200)]]);
    });

    it("leaves a day the ended episode covers to it", async () => {
      await twoEpisodes();
      expect((await statusOn(inDays(-250))).map((r) => r.regulatory_status)).toEqual([RegulatoryStatus.ENDED]);
    });

    it("comes before the ended one on a day neither covers, today being one", async () => {
      await twoEpisodes();
      expect((await statusOn(inDays(50))).map((r) => r.regulatory_status)).toEqual([RegulatoryStatus.PENDING_GRD]);
      expect((await statusOn()).map((r) => r.regulatory_status)).toEqual([RegulatoryStatus.PENDING_GRD]);
    });
  });

  /** `held`: by one procedure (two numbers) or by two, which must read the same. */
  describe.each([
    ["one procedure", 10, 2],
    ["two procedures", 11, 1],
  ])("two stays of a meter in an operation, held by %s", (_label, dossier, no) => {
    const statusOn = async (date?: string): Promise<number[]> => {
      const response = await status(`id_sharing_operation=1&subject_ref=${EAN}${date ? `&date=${date}` : ""}`);
      return (response.body.data as Row[]).map((r) => r.regulatory_status);
    };

    it("over, then in force: each on its days, the one in force today", async () => {
      await subscribe(true);
      await episode({ dossier: 10, status: RegulatoryStatus.ENDED, from: inDays(-90), to: inDays(-31) });
      await episode({ dossier, no, status: RegulatoryStatus.ACTIVE, from: inDays(-10) });
      expect(await statusOn(inDays(-31))).toEqual([RegulatoryStatus.ENDED]);
      expect(await statusOn(inDays(-10))).toEqual([RegulatoryStatus.ACTIVE]);
      expect(await statusOn()).toEqual([RegulatoryStatus.ACTIVE]);
    });

    it.each([
      ["dated", RegulatoryStatus.AUTHORIZED, 60],
      ["with no dates", RegulatoryStatus.TO_NOTIFY, null],
    ])("in force, then to come %s: today the one in force, though the other is newer", async (_dates, coming, from) => {
      await subscribe(true);
      await episode({ dossier: 10, status: RegulatoryStatus.LEAVING, from: inDays(-90), to: inDays(29) });
      await episode({ dossier, no, status: coming, from: from === null ? null : inDays(from) });
      expect(await statusOn()).toEqual([RegulatoryStatus.LEAVING]);
      expect(await statusOn(inDays(29))).toEqual([RegulatoryStatus.LEAVING]);
      // Between them no row covers the day, and from its first day the comeback does: the newest, or it.
      expect(await statusOn(inDays(30))).toEqual([coming]);
      expect(await statusOn(inDays(60))).toEqual([coming]);
    });

    it("no row covering today: the newest of the live ones", async () => {
      await subscribe(true);
      await episode({ dossier: 10, status: RegulatoryStatus.AUTHORIZED, from: inDays(30), to: inDays(59) });
      await episode({ dossier, no, status: RegulatoryStatus.TO_NOTIFY });
      expect(await statusOn()).toEqual([RegulatoryStatus.TO_NOTIFY]);
      expect(await statusOn(inDays(30))).toEqual([RegulatoryStatus.AUTHORIZED]);
    });
  });

  /** A cancelled or excluded entry leaves its own row, withdrawn; some keep the day they were for. */
  describe.each([
    ["one procedure", 10, 2],
    ["two procedures", 11, 1],
  ])("a stay, then a later one withdrawn, held by %s", (_label, dossier, no) => {
    /** Today and in ten days. */
    const reads = async (): Promise<number[][]> => {
      const read = async (query: string): Promise<number[]> =>
        ((await status(`id_sharing_operation=1&subject_ref=${EAN}${query}`)).body.data as Row[]).map((r) => r.regulatory_status);
      return [await read(""), await read(`&date=${addDaysISO(appTodayISO(), 10)}`)];
    };

    it.each<[string, RegulatoryStatus, number | null, number | null]>([
      ["to notify, with no dates", RegulatoryStatus.TO_NOTIFY, null, null],
      ["pending, with no dates", RegulatoryStatus.PENDING_GRD, null, null],
      ["authorised for a day to come", RegulatoryStatus.AUTHORIZED, 60, 90],
      ["refused", RegulatoryStatus.REFUSED, null, null],
      ["over", RegulatoryStatus.ENDED, -90, -31],
    ])("does not hide the first, %s, whether it kept a date or not", async (_first, first, from, to) => {
      const day = (days: number | null): string | null => (days === null ? null : inDays(days));
      await subscribe(true);
      await episode({ dossier: 10, status: first, from: day(from), to: day(to) });
      await episode({ dossier, no, status: RegulatoryStatus.WITHDRAWN });
      expect(await reads()).toEqual([[first], [first]]);
      await (await db()).query("UPDATE regulatory_link_status SET valid_from = $1 WHERE regulatory_status = 9", [inDays(-60)]);
      expect(await reads()).toEqual([[first], [first]]);
    });

    it("is what is left when every stay is withdrawn: the newest, for which the web app shows nothing", async () => {
      await subscribe(true);
      await episode({ dossier: 10, status: RegulatoryStatus.WITHDRAWN });
      await episode({ dossier, no, status: RegulatoryStatus.WITHDRAWN });
      const [row] = (await status("id_sharing_operation=1")).body.data as Row[];
      expect([row.regulatory_status, row.regulatory_ref]).toEqual([RegulatoryStatus.WITHDRAWN, String(dossier)]);
      expect(await reads()).toEqual([[RegulatoryStatus.WITHDRAWN], [RegulatoryStatus.WITHDRAWN]]);
    });
  });

  it("a live row comes before a closed one recorded after it (a baseline confirming a past stay)", async () => {
    await subscribe(true);
    await episode({ dossier: 11, status: RegulatoryStatus.TO_NOTIFY });
    await episode({ dossier: 10, status: RegulatoryStatus.ENDED, from: inDays(-90), to: inDays(-31) });
    const [row] = (await status("id_sharing_operation=1")).body.data as Row[];
    expect(row.regulatory_status).toBe(RegulatoryStatus.TO_NOTIFY);
  });

  /** Several rows of one key: it took effect, then a later filing of the same key. */
  it.each<[string, [RegulatoryStatus, number | null, number | null][], RegulatoryStatus]>([
    [
      "in force, a later filing refused: in force",
      [
        [RegulatoryStatus.ACTIVE, -90, null],
        [RegulatoryStatus.REFUSED, null, null],
      ],
      RegulatoryStatus.ACTIVE,
    ],
    [
      "in force, a later filing pending: in force",
      [
        [RegulatoryStatus.ACTIVE, -90, null],
        [RegulatoryStatus.PENDING_GRD, null, null],
      ],
      RegulatoryStatus.ACTIVE,
    ],
    [
      "in force, a later filing withdrawn that kept its day: in force",
      [
        [RegulatoryStatus.ACTIVE, -90, null],
        [RegulatoryStatus.WITHDRAWN, -10, null],
      ],
      RegulatoryStatus.ACTIVE,
    ],
    [
      "replaced, a later filing refused: refused",
      [
        [RegulatoryStatus.ENDED, -90, -31],
        [RegulatoryStatus.REFUSED, null, null],
      ],
      RegulatoryStatus.REFUSED,
    ],
    ["withdrawn alone, its day kept: withdrawn, the previous key stays", [[RegulatoryStatus.WITHDRAWN, -10, null]], RegulatoryStatus.WITHDRAWN],
  ])("a key %s", async (_label, filings, expected) => {
    await subscribe(true);
    for (const [i, [filed, from, to]] of filings.entries()) {
      const day = (days: number | null): string | null => (days === null ? null : inDays(days));
      await episode({ dossier: 10 + i, status: filed, from: day(from), to: day(to), type: RegulatorySubjectType.KEY, ref: "7" });
    }
    const response = await status(`id_sharing_operation=1&subject_type=${RegulatorySubjectType.KEY}`);
    expect((response.body.data as Row[]).map((r) => r.regulatory_status)).toEqual([expected]);
  });

  it("reads today on the Belgian calendar: past midnight there, still the day before in UTC", async () => {
    await subscribe(true);
    await episode({ dossier: 10, status: RegulatoryStatus.LEAVING, from: "2026-01-01", to: "2026-12-17" });
    await episode({ dossier: 11, status: RegulatoryStatus.AUTHORIZED, from: "2026-12-18", to: "2026-12-31" });
    await episode({ dossier: 12, status: RegulatoryStatus.WITHDRAWN }); // the newest, covering nothing
    // Only the date is faked: the timers of the database and of the server stay real.
    jest.useFakeTimers({
      now: new Date("2026-12-17T23:30:00Z"),
      doNotFake: [
        "hrtime",
        "nextTick",
        "performance",
        "queueMicrotask",
        "setImmediate",
        "clearImmediate",
        "setInterval",
        "clearInterval",
        "setTimeout",
        "clearTimeout",
      ],
    });
    try {
      expect(appTodayISO()).toBe("2026-12-18");
      const response = await status("id_sharing_operation=1");
      expect((response.body.data as Row[]).map((r) => r.regulatory_status)).toEqual([RegulatoryStatus.AUTHORIZED]);
    } finally {
      jest.useRealTimers();
    }
  });

  it("filters on a subject type", async () => {
    await subscribe(true);
    await episode({ dossier: 10, status: RegulatoryStatus.ACTIVE, from: "2026-01-01" });
    await episode({ dossier: 10, status: RegulatoryStatus.ACTIVE, from: "2026-01-01", type: RegulatorySubjectType.KEY, ref: "7" });

    const response = await status(`id_sharing_operation=1&subject_type=${RegulatorySubjectType.KEY}`);

    expect((response.body.data as Row[]).map((r) => r.subject_ref)).toEqual(["7"]);
  });

  it("shows nothing while the module is not active for the community", async () => {
    await subscribe(false);
    await episode({ dossier: 10, status: RegulatoryStatus.ACTIVE, from: "2026-01-01" });

    const response = await status("id_sharing_operation=1");

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual([]);
  });

  it("is for managers", async () => {
    await subscribe(true);

    const response = await status("id_sharing_operation=1", ORGS_MEMBER);

    expect(response.status).toBe(403);
  });

  it("refuses an operation that is not an id", async () => {
    await subscribe(true);

    const response = await status("id_sharing_operation=abc");

    expect(response.status).toBe(422);
  });
});
