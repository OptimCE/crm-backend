import { describe, expect, it } from "@jest/globals";
import { readFile } from "node:fs/promises";
import type { DataSource } from "typeorm";
import { useFunctionalTestDb } from "../../utils/test.functional.wrapper.js";
import { RegulatoryStatus, RegulatorySubjectType } from "../../../src/modules/regulatory/domain/regulatory-link-status.models.js";

// Seeded (tests/sql/init.sql): community 1 owns operations 1 and 2.
const EAN = "123456789012345678";

async function db(): Promise<DataSource> {
  return (await import("../../../src/shared/database/database.connector.js")).AppDataSource;
}

interface Episode {
  op: number;
  dossier: number;
  status: RegulatoryStatus;
  from: string | null;
  to: string | null;
  subject_type?: RegulatorySubjectType;
  subject_ref?: string;
  /** The stay in the dossier; the column's default (1) when absent, as an older annexe leaves it. */
  no?: number;
}

/** The annexe's write: an episode insert, exactly as its effects port issues it. */
async function insert(e: Episode): Promise<void> {
  await (
    await db()
  ).query(
    `INSERT INTO regulatory_link_status
       (id_community, id_sharing_operation, subject_type, subject_ref, id_dossier_origin, regulatory_status, valid_from, valid_to${e.no === undefined ? "" : ", episode_no"})
     VALUES (1, $1, $2, $3, $4, $5, $6, $7${e.no === undefined ? "" : ", $8"})`,
    [
      e.op,
      e.subject_type ?? RegulatorySubjectType.METER,
      e.subject_ref ?? EAN,
      e.dossier,
      e.status,
      e.from,
      e.to,
      ...(e.no === undefined ? [] : [e.no]),
    ],
  );
}

/**
 * The invariant of phase 0: an EAN cannot be pending, authorised or active in two operations on
 * the same date. It lives in the core's database (EXCLUDE USING gist), so it holds for every
 * writer — the annexe writes these rows itself, the core never does.
 */
describe("(Functional) regulatory_link_status", () => {
  useFunctionalTestDb();

  it("refuses an EAN active in two operations on the same date", async () => {
    await insert({ op: 1, dossier: 10, status: RegulatoryStatus.ACTIVE, from: "2026-01-01", to: null });

    await expect(insert({ op: 2, dossier: 11, status: RegulatoryStatus.ACTIVE, from: "2026-06-01", to: null })).rejects.toThrow(
      /ex_regulatory_link_one_operation/,
    );
  });

  it.each([RegulatoryStatus.PENDING_GRD, RegulatoryStatus.PENDING_REGULATOR, RegulatoryStatus.AUTHORIZED])(
    "refuses a status %s in a second operation while the EAN is active in the first",
    async (status) => {
      await insert({ op: 1, dossier: 10, status: RegulatoryStatus.ACTIVE, from: "2026-01-01", to: null });

      await expect(insert({ op: 2, dossier: 11, status, from: "2026-06-01", to: null })).rejects.toThrow(/ex_regulatory_link_one_operation/);
    },
  );

  it("refuses the overlap when an update closes the gap", async () => {
    await insert({ op: 1, dossier: 10, status: RegulatoryStatus.ACTIVE, from: "2026-01-01", to: "2026-05-31" });
    await insert({ op: 2, dossier: 11, status: RegulatoryStatus.ACTIVE, from: "2026-06-01", to: null });

    await expect((await db()).query("UPDATE regulatory_link_status SET valid_to = '2026-06-15' WHERE id_dossier_origin = 10")).rejects.toThrow(
      /ex_regulatory_link_one_operation/,
    );
  });

  it("accepts a move: the exit and the entry on consecutive dates", async () => {
    await insert({ op: 1, dossier: 10, status: RegulatoryStatus.ENDED, from: "2026-01-01", to: "2026-05-31" });
    await insert({ op: 1, dossier: 12, status: RegulatoryStatus.ACTIVE, from: "2025-01-01", to: "2025-12-31" });

    await expect(insert({ op: 2, dossier: 11, status: RegulatoryStatus.ACTIVE, from: "2026-06-01", to: null })).resolves.toBeUndefined();
  });

  it.each([RegulatoryStatus.TO_NOTIFY, RegulatoryStatus.LEAVING, RegulatoryStatus.ENDED, RegulatoryStatus.REFUSED, RegulatoryStatus.WITHDRAWN])(
    "a status %s does not occupy the EAN",
    async (status) => {
      await insert({ op: 1, dossier: 10, status, from: null, to: null });

      await expect(insert({ op: 2, dossier: 11, status: RegulatoryStatus.ACTIVE, from: "2026-06-01", to: null })).resolves.toBeUndefined();
    },
  );

  it("keys are not EANs: the same key may be active in two operations", async () => {
    const key = { subject_type: RegulatorySubjectType.KEY, subject_ref: "2" };
    await insert({ op: 1, dossier: 10, status: RegulatoryStatus.ACTIVE, from: "2026-01-01", to: null, ...key });

    await expect(insert({ op: 2, dossier: 11, status: RegulatoryStatus.ACTIVE, from: "2026-01-01", to: null, ...key })).resolves.toBeUndefined();
  });

  it("refuses a status outside 1-9", async () => {
    await expect(insert({ op: 1, dossier: 10, status: 10 as RegulatoryStatus, from: null, to: null })).rejects.toThrow(
      /ck_regulatory_link_status_code/,
    );
  });

  it("refuses a validity that ends before it starts", async () => {
    await expect(insert({ op: 1, dossier: 10, status: RegulatoryStatus.ACTIVE, from: "2026-06-01", to: "2026-05-01" })).rejects.toThrow(
      /ck_regulatory_link_validity/,
    );
  });

  it("is idempotent per dossier and subject: a replayed episode insert is refused, not doubled", async () => {
    await insert({ op: 1, dossier: 10, status: RegulatoryStatus.TO_NOTIFY, from: null, to: null });

    await expect(insert({ op: 1, dossier: 10, status: RegulatoryStatus.TO_NOTIFY, from: null, to: null })).rejects.toThrow(
      /uq_regulatory_link_episode/,
    );
  });

  describe("several stays of a meter in one dossier (episode_no)", () => {
    const first = { op: 1, dossier: 10, status: RegulatoryStatus.ENDED, from: "2026-01-01", to: "2026-05-31" };

    it("takes one row per stay, the one that gives no number being the first", async () => {
      await insert(first);
      await insert({ op: 1, dossier: 10, status: RegulatoryStatus.ACTIVE, from: "2026-09-01", to: null, no: 2 });

      const stays = await (
        await db()
      ).query("SELECT episode_no, regulatory_status FROM regulatory_link_status WHERE id_dossier_origin = 10 ORDER BY id");
      expect(stays).toEqual([
        { episode_no: 1, regulatory_status: RegulatoryStatus.ENDED },
        { episode_no: 2, regulatory_status: RegulatoryStatus.ACTIVE },
      ]);
    });

    it("refuses the same stay twice, and a stay below 1", async () => {
      await insert({ ...first, no: 2 });
      await expect(insert({ ...first, no: 2 })).rejects.toThrow(/uq_regulatory_link_episode/);
      await expect(insert({ ...first, no: 0 })).rejects.toThrow(/ck_regulatory_link_episode_no/);
    });

    it.each([RegulatoryStatus.PENDING_GRD, RegulatoryStatus.PENDING_REGULATOR, RegulatoryStatus.AUTHORIZED, RegulatoryStatus.ACTIVE])(
      "refuses a second stay (status %s) that overlaps the first",
      async (status) => {
        await insert({ ...first, status: RegulatoryStatus.ACTIVE });
        await expect(insert({ op: 1, dossier: 10, status, from: "2026-05-31", to: null, no: 2 })).rejects.toThrow(/ex_regulatory_link_one_operation/);
        await insert({ op: 1, dossier: 10, status, from: "2026-06-01", to: null, no: 2 }); // the day after: no overlap
      },
    );
  });

  describe("database_script/2026-12-24_regulatory_episode_no.sql", () => {
    const shape = async (): Promise<unknown> => ({
      columns: await (
        await db()
      ).query(
        `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
          WHERE table_name = 'regulatory_link_status' ORDER BY 1`,
      ),
      constraints: await (
        await db()
      ).query(
        `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE conrelid = 'regulatory_link_status'::regclass ORDER BY 1`,
      ),
      alignment: await (await db()).query("SELECT pg_get_functiondef('align_meter_data_with_regulatory'::regproc) AS def"),
    });

    it("turns the released table into the one of tests/sql/init.sql, its rows being stay 1, and can run twice", async () => {
      const expected = await shape();
      // As released: the first alignment, no column (dropping it drops the constraints that name it),
      // the key on three.
      await (await db()).query(await readFile("database_script/2026-11-01_regulatory_meter_alignment.sql", "utf8"));
      await (
        await db()
      ).query(
        `ALTER TABLE regulatory_link_status DROP COLUMN episode_no;
         ALTER TABLE regulatory_link_status ADD CONSTRAINT uq_regulatory_link_episode UNIQUE (id_dossier_origin, subject_type, subject_ref);`,
      );
      await insert({ op: 1, dossier: 10, status: RegulatoryStatus.ACTIVE, from: "2026-01-01", to: null });

      const script = await readFile("database_script/2026-12-24_regulatory_episode_no.sql", "utf8");
      await (await db()).query(script);
      expect(await shape()).toEqual(expected);
      await (await db()).query(script);
      expect(await shape()).toEqual(expected);

      expect(await (await db()).query("SELECT episode_no FROM regulatory_link_status")).toEqual([{ episode_no: 1 }]);
    });
  });

  it("writing an effect emits no outbox event (no core -> annexe -> core loop)", async () => {
    await insert({ op: 1, dossier: 10, status: RegulatoryStatus.PENDING_GRD, from: "2026-06-01", to: null });
    await (await db()).query("UPDATE regulatory_link_status SET regulatory_status = $1 WHERE id_dossier_origin = 10", [RegulatoryStatus.ACTIVE]);

    const [{ count }] = (await (await db()).query("SELECT count(*)::int AS count FROM outbox_event")) as { count: number }[];
    expect(count).toBe(0);
  });

  it("stamps updated_at on an effect write", async () => {
    await insert({ op: 1, dossier: 10, status: RegulatoryStatus.PENDING_GRD, from: null, to: null });
    await (
      await db()
    ).query("UPDATE regulatory_link_status SET created_at = created_at - interval '1 day', updated_at = updated_at - interval '1 day'");

    await (await db()).query("UPDATE regulatory_link_status SET regulatory_status = $1", [RegulatoryStatus.ACTIVE]);

    const [row] = (await (await db()).query("SELECT updated_at > created_at + interval '12 hours' AS fresh FROM regulatory_link_status")) as {
      fresh: boolean;
    }[];
    expect(row.fresh).toBe(true);
  });
});
