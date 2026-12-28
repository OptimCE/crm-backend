import { describe, expect, it } from "@jest/globals";
import type { NextFunction, Request, Response } from "express";
import { useFunctionalTestDb } from "../../utils/test.functional.wrapper.js";
import { AUTH_COMMUNITY_1, ORGS_GESTIONNAIRE } from "../../utils/shared.consts.js";
import { contextMiddleware } from "../../../src/shared/middlewares/context.js";
import { addDaysISO, appTodayISO } from "../../../src/shared/utils/date.utils.js";
import { RegulatoryStatus, RegulatorySubjectType } from "../../../src/modules/regulatory/domain/regulatory-link-status.models.js";
import type { IRegulatoryRepository } from "../../../src/modules/regulatory/domain/i-regulatory.repository.js";

/**
 * Two reads of the same rows must tell the manager the same thing. `latestBySubject` gives the web
 * app the row whose status it shows, and by which it hides the hand controls (`drivesStatus` in
 * regulatory-badge.format.ts: any status but ended and withdrawn). `drivesMeter` decides whether the
 * API accepts a change made by hand. Checked here on every pair and triple of rows a meter may have
 * in an operation, whatever the order of their ids.
 */

const { ENDED, REFUSED, WITHDRAWN } = RegulatoryStatus;
const STATUSES = [1, 2, 3, 4, 5, 6, 7, 8, 9] as RegulatoryStatus[];
type Dates = "today" | "other days" | "none";
interface Kind {
  status: RegulatoryStatus;
  dates: Dates;
}
interface Case {
  ean: string;
  rows: Kind[]; // the lowest id first
}

const KINDS: Kind[] = STATUSES.flatMap((status) => (["today", "other days", "none"] as const).map((dates) => ({ status, dates })));
/** The core lets one row of a meter pending, authorised or active (2 to 5) stand on a given day. */
const exclusive = ({ status }: Kind): boolean => status >= 2 && status <= 5;
/** Rows dated on other days get days of their own, so only these pairs meet. */
const meet = (a: Kind, b: Kind): boolean => a.dates === "none" || b.dates === "none" || (a.dates === "today" && b.dates === "today");
const possible = (rows: Kind[]): boolean => rows.every((a, i) => rows.slice(i + 1).every((b) => !(exclusive(a) && exclusive(b) && meet(a, b))));

const CASES: Case[] = [...KINDS.flatMap((a) => KINDS.map((b) => [a, b])), ...KINDS.flatMap((a) => KINDS.flatMap((b) => KINDS.map((c) => [a, b, c])))]
  .filter(possible)
  .map((rows, i) => ({ ean: `5414${String(i).padStart(14, "0")}`, rows }));

const covers = (row: Kind): boolean => row.dates === "today" && row.status <= ENDED;
/** The rule as the contract words it, read on the kinds: the index of the row shown today. */
function shown(rows: Kind[]): number {
  const rank = (row: Kind): number => (covers(row) ? 0 : row.status < ENDED ? 1 : row.status < WITHDRAWN ? 2 : 3);
  const best = Math.min(...rows.map(rank));
  return rows.findLastIndex((row) => rank(row) === best);
}

async function inCommunity<T>(fn: () => Promise<T>): Promise<T> {
  const headers = { "x-user-id": "auth0|manager", "x-community-id": AUTH_COMMUNITY_1, "x-user-orgs": ORGS_GESTIONNAIRE };
  return new Promise<T>((resolve, reject) => {
    contextMiddleware()({ headers } as unknown as Request, {} as Response, (() => void fn().then(resolve, reject)) as NextFunction);
  });
}

const OPERATIONS = 150; // no index on the EAN alone: few rows per operation keep each read short

describe("(Functional) what the badge says and what the API accepts by hand", () => {
  useFunctionalTestDb(false);

  it("agree on every pair and triple of rows, but where an ended stay still covers today", async () => {
    const { AppDataSource } = await import("../../../src/shared/database/database.connector.js");
    await import("../../../src/container/binding.js");
    const { container } = await import("../../../src/container/di-container.js");
    const repository = container.get<IRegulatoryRepository>("RegulatoryRepository");
    await AppDataSource.query("INSERT INTO community_subscription (id_community, feature, is_active) VALUES (1, 'administrative-document', TRUE)");
    const operations = (
      (await AppDataSource.query(
        "INSERT INTO sharing_operation (id_community, name, type) SELECT 1, 'op ' || n, 1 FROM generate_series(1, $1::int) n RETURNING id",
        [OPERATIONS],
      )) as { id: number }[]
    ).map(({ id }) => id);
    const operationOf = (i: number): number => operations[i % OPERATIONS];

    const day = (days: number): string => addDaysISO(appTodayISO(), days);
    const DAYS: Record<Dates, (i: number) => [string | null, string | null]> = {
      today: () => [day(-10), day(10)],
      "other days": (i) => [day(100 * (i + 1)), day(100 * (i + 1) + 50)],
      none: () => [null, null],
    };
    // Position by position, so that the ids follow the order of the rows in each case.
    for (const position of [0, 1, 2]) {
      const batch = CASES.map((c, i) => ({ row: c.rows[position], ean: c.ean, operation: operationOf(i) })).filter(({ row }) => row !== undefined);
      const dates = batch.map(({ row }) => DAYS[row.dates](position));
      await AppDataSource.query(
        `INSERT INTO regulatory_link_status
           (id_community, id_sharing_operation, subject_type, subject_ref, id_dossier_origin, episode_no, regulatory_status, valid_from, valid_to, regulatory_ref)
         SELECT 1, op, ${RegulatorySubjectType.METER}, ean, 1, $1::smallint, status, valid_from, valid_to, $1::text
           FROM unnest($2::int[], $3::text[], $4::smallint[], $5::date[], $6::date[]) AS t (op, ean, status, valid_from, valid_to)`,
        [
          position + 1,
          batch.map((b) => b.operation),
          batch.map((b) => b.ean),
          batch.map((b) => b.row.status),
          dates.map(([from]) => from),
          dates.map(([, to]) => to),
        ],
      );
    }

    const read = await inCommunity(() => repository.latestBySubject({ subject_type: RegulatorySubjectType.METER }));
    const position = new Map(read.map((row) => [row.subject_ref, Number(row.regulatory_ref) - 1]));
    expect(CASES.filter((c) => position.get(c.ean) !== shown(c.rows))).toEqual([]);

    const differ: Case[] = [];
    await inCommunity(async () => {
      for (let from = 0; from < CASES.length; from += 10) {
        await Promise.all(
          CASES.slice(from, from + 10).map(async (c, i) => {
            const { status } = c.rows[position.get(c.ean)!];
            if ((await repository.drivesMeter(operationOf(from + i), c.ean)) !== (status !== ENDED && status !== WITHDRAWN)) differ.push(c);
          }),
        );
      }
    });

    // The badge says "left, active until" that day; the API still holds the meter for what is live,
    // or refused after it.
    const heldElsewhere = (rows: Kind[]): boolean =>
      rows.some((r) => r.status < ENDED) || rows.findLast((r) => r.status !== WITHDRAWN)?.status === REFUSED;
    const expected = CASES.filter((c) => {
      const row = c.rows[shown(c.rows)];
      return row.status === ENDED && row.dates === "today" && heldElsewhere(c.rows);
    });
    const text = (cases: Case[]): string[] => cases.map((c) => c.rows.map((r) => `${r.status} ${r.dates}`).join(" | ")).sort();
    expect(text(differ)).toEqual(text(expected));
    const pairs = differ.filter((c) => c.rows.length === 2);
    // Ended covering today beside: a live row on other days or undated (6 x 2, in both orders), an
    // older live row covering today (6), a newer refused row (3).
    expect(pairs).toHaveLength(33);
  }, 180_000);
});
