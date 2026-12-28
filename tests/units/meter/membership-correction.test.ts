import { describe, expect, it } from "@jest/globals";
import { type MembershipCrossing, membershipCorrection } from "../../../src/modules/meters/shared/membership-events.js";
import type { OutboxEventInput } from "../../../src/shared/outbox/i-outbox.writer.js";

const REASONS = { taken_back: "configuration_deleted", announced: "configuration" } as const;
const D1 = "2027-03-01";
const D2 = "2027-04-01";
const LATER = "2027-06-01";
const CORRECTION = "6f1c2a4e-0b7d-4c55-9a3e-2f8d1b6c7e90";

const snapshot = (id_member: number): MembershipCrossing["entering"] => ({
  ean: "541448200000000001",
  id_member,
  grd: "ores",
  injection_status: null,
  status: 3,
});
/** From `date` on, the meter is in `after` (held by member 2) instead of `before` (member 1). */
const at = (date: string, before: number | null, after: number | null): MembershipCrossing => ({
  date,
  before,
  after,
  entering: snapshot(2),
  leaving: snapshot(1),
});

const read = (events: OutboxEventInput[]): string[] =>
  events.map((e) => `${e.event_type.replace("operation.meter_", "")} ${e.aggregate_id} ${String(e.payload.effective_date)}`);
const correct = (announced: MembershipCrossing[], current: MembershipCrossing[]): string[] =>
  read(membershipCorrection(1, announced, current, REASONS, CORRECTION));

describe("(Unit) Correcting announced meter memberships", () => {
  it("says nothing when the timeline did not change", () => {
    expect(correct([at(D1, null, 1)], [at(D1, null, 1)])).toEqual([]);
    expect(correct([at(D1, 1, 1)], [at(D2, 1, 1)])).toEqual([]);
  });

  it("takes an entry back on its date, then announces it on the new one", () => {
    expect(correct([at(D1, null, 1)], [at(D2, null, 1)])).toEqual([`removed 1 ${D1}`, `added 1 ${D2}`]);
  });

  it("takes an exit back, then announces it on the new date", () => {
    expect(correct([at(D1, 1, null)], [at(D2, 1, null)])).toEqual([`added 1 ${D1}`, `removed 1 ${D2}`]);
  });

  it("unwinds a move between two operations in reverse", () => {
    expect(correct([at(D1, 1, 2)], [at(D2, 1, 2)])).toEqual([`removed 2 ${D1}`, `added 1 ${D1}`, `removed 1 ${D2}`, `added 2 ${D2}`]);
  });

  it("leaves the exit alone when only the destination changes", () => {
    expect(correct([at(D1, 1, 2)], [at(D1, 1, 3)])).toEqual([`removed 2 ${D1}`, `added 3 ${D1}`]);
    expect(correct([at(D1, 1, 2)], [at(D1, 1, null)])).toEqual([`removed 2 ${D1}`]);
  });

  it("cancels a move when the meter ends up staying where it was", () => {
    expect(correct([at(D1, 1, 2)], [at(D1, 1, 1)])).toEqual([`removed 2 ${D1}`, `added 1 ${D1}`]);
  });

  it("ends on the last state of the timeline when a later change follows", () => {
    // In operation 1 from D1 (moved to D2), out of it LATER: the last word must stay "out".
    expect(correct([at(D1, null, 1), at(LATER, 1, null)], [at(D2, null, 1), at(LATER, 1, null)])).toEqual([
      `added 1 ${LATER}`,
      `removed 1 ${D1}`,
      `added 1 ${D2}`,
      `removed 1 ${LATER}`,
    ]);
  });

  it("does not disturb the operation the later change leads to", () => {
    const events = correct([at(D1, null, 1), at(LATER, 1, 2)], [at(D2, null, 1), at(LATER, 1, 2)]);
    expect(events.filter((e) => e.includes(" 2 "))).toEqual([]);
  });

  it("joins the neighbours of a configuration taken out of the middle", () => {
    expect(correct([at(D1, 1, 2), at(LATER, 2, 3)], [at(LATER, 1, 3)])).toEqual([
      `added 2 ${LATER}`,
      `removed 2 ${D1}`,
      `added 1 ${D1}`,
      `removed 1 ${LATER}`,
    ]);
  });

  it("marks every event of the correction with its one id, in every operation it touches", () => {
    const events = membershipCorrection(1, [at(D1, null, 1), at(LATER, 1, 2)], [at(D2, null, 1), at(LATER, 1, 2)], REASONS, CORRECTION);
    expect(events).toHaveLength(4);
    expect(events.map((e) => e.payload.correction_id)).toEqual(Array(4).fill(CORRECTION));
    // The same correction with an exit: the pair carries the id too.
    expect(membershipCorrection(1, [at(D1, 1, null)], [at(D2, 1, null)], REASONS, CORRECTION).map((e) => e.payload.correction_id)).toEqual([
      CORRECTION,
      CORRECTION,
    ]);
  });

  it.each<[string, MembershipCrossing[], MembershipCrossing[], string[], number[]]>([
    [
      "one operation",
      [at(D1, null, 1), at(LATER, 1, null)],
      [at(D2, null, 1), at(LATER, 1, null)],
      [`added 1 ${LATER}`, `removed 1 ${D1}`, `added 1 ${D2}`, `removed 1 ${LATER}`],
      [3],
    ],
    [
      "two operations interleaved",
      [at(D1, 1, 2), at(LATER, 2, 1)],
      [at(D2, 1, 2), at(LATER, 2, 1)],
      [
        `removed 1 ${LATER}`,
        `added 2 ${LATER}`,
        `removed 2 ${D1}`,
        `added 1 ${D1}`,
        `removed 1 ${D2}`,
        `added 2 ${D2}`,
        `removed 2 ${LATER}`,
        `added 1 ${LATER}`,
      ],
      [6, 7],
    ],
    [
      "a deletion that announces nothing again in one of them: its last take-back",
      [at(D1, 1, 2), at(LATER, 2, 3)],
      [at(LATER, 1, 3)],
      [`added 2 ${LATER}`, `removed 2 ${D1}`, `added 1 ${D1}`, `removed 1 ${LATER}`],
      [1, 3],
    ],
    ["a correction of one event, its own last", [at(D1, 1, 2)], [at(D1, 1, null)], [`removed 2 ${D1}`], [0]],
  ])("marks the last event of each operation, and no other: %s", (_label, announced, current, sent, last) => {
    const events = membershipCorrection(1, announced, current, REASONS, CORRECTION);
    expect(read(events)).toEqual(sent);
    // false elsewhere, not absent: absent is an older crm-backend.
    expect(events.map((e) => e.payload.correction_last)).toEqual(sent.map((_event, i) => last.includes(i)));
  });

  it("describes the configuration each event is about, with the reason it was sent", () => {
    const events = membershipCorrection(1, [at(D1, 1, 2)], [at(D2, 1, 2)], REASONS, CORRECTION);
    expect(events.map((e) => [e.payload.id_member, e.payload.reason, e.payload.id_sharing_operation])).toEqual([
      [2, "configuration_deleted", 2], // the entry taken back: the holder it was announced with
      [1, "configuration_deleted", 1], // back under the configuration it was leaving
      [2, "configuration", 1],
      [2, "configuration", 2],
    ]);
    expect(events[0]).toMatchObject({ id_community: 1, aggregate_type: "operation", payload: { ean: "541448200000000001", grd: "ores", status: 3 } });
  });
});
