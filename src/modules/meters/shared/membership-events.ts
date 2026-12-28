import { CORE_EVENTS, type MeterMembershipPayload, type MeterMembershipReason } from "../../../shared/outbox/core-events.js";
import type { OutboxEventInput } from "../../../shared/outbox/i-outbox.writer.js";

/** The configuration fields a consumer needs to file the change without reading the CRM back. */
export interface MembershipSnapshot {
  ean: string;
  effective_date: string;
  id_member: number | null;
  grd: string | null;
  injection_status: number | null;
  status: number | null;
}

/**
 * The events a change of a meter's sharing operation produces: leaving the
 * previous one, then joining the next. A move between two operations is both,
 * in that order. No change of operation (a holder, rate or GRD correction)
 * produces nothing — those are not regulatory changes of the sharing.
 *
 * `already_authorised` marks the entry only: leaving the previous operation is still to be notified.
 */
export function membershipEvents(
  id_community: number,
  before: number | null,
  after: number | null,
  snapshot: MembershipSnapshot,
  reason: MeterMembershipReason,
  already_authorised = false,
): OutboxEventInput[] {
  if (before === after) {
    return [];
  }
  const events: OutboxEventInput[] = [];
  if (before !== null) {
    events.push({
      id_community,
      aggregate_type: "operation",
      aggregate_id: before,
      event_type: CORE_EVENTS.OPERATION_METER_REMOVED,
      payload: { ...snapshot, id_sharing_operation: before, reason } satisfies MeterMembershipPayload,
    });
  }
  if (after !== null) {
    events.push({
      id_community,
      aggregate_type: "operation",
      aggregate_id: after,
      event_type: CORE_EVENTS.OPERATION_METER_ADDED,
      payload: {
        ...snapshot,
        id_sharing_operation: after,
        reason,
        ...(already_authorised && { already_authorised: true as const }),
      } satisfies MeterMembershipPayload,
    });
  }
  return events;
}

/**
 * The correction of the day a meter already active in an operation entered it. The meter is in the
 * operation before and after, and leaves no other one: there is nothing to take back or to notify,
 * only a day to put right. `previous_effective_date` is the day it was on. See `already_authorised`
 * in the payload.
 */
export function knownEntryCorrection(
  id_community: number,
  operation: number,
  snapshot: MembershipSnapshot,
  previous_effective_date: string,
  correction_id: string,
): OutboxEventInput {
  return {
    id_community,
    aggregate_type: "operation",
    aggregate_id: operation,
    event_type: CORE_EVENTS.OPERATION_METER_ADDED,
    payload: {
      ...snapshot,
      id_sharing_operation: operation,
      reason: "configuration",
      correction_id,
      correction_last: true, // its only event
      already_authorised: true,
      previous_effective_date,
    } satisfies MeterMembershipPayload,
  };
}

/**
 * One crossing of a meter's timeline: from `date` on, it is in operation `after` instead of
 * `before` (null = in none). `entering` describes the configuration that starts there, `leaving`
 * the one it replaces.
 */
export interface MembershipCrossing {
  date: string;
  before: number | null;
  after: number | null;
  entering: Omit<MembershipSnapshot, "effective_date">;
  leaving: Omit<MembershipSnapshot, "effective_date">;
}

/** What a crossing means for one operation. */
interface OperationStep {
  operation: number;
  direction: "in" | "out";
  crossing: MembershipCrossing;
}

/**
 * The events that bring what was announced (`announced`) in line with the timeline as it is now
 * (`current`), both in chronological order: ONE correction, every event of which carries
 * `correction_id`. Both run from the record before the change to the END of the meter's timeline:
 * cut short, they would leave out the later steps of a changed operation, and its last event would
 * no longer be where the meter ends up.
 *
 * A consumer follows a meter per operation by the order of the events: it never compares dates. So
 * for each operation, everything from the first step that changed is taken back, latest first (an
 * entry by a removal, an exit by an addition, on the date it was announced for), then announced
 * again as it is now, in chronological order. The sequence sent for an operation is therefore
 * unbroken (in, out, in…) and its last event is where the meter ends up; one whose steps did not
 * change is sent nothing. That last event says so (`correction_last: true`), one per operation, the
 * others being `false`: until it is read, what the events add up to is a state the meter was never in.
 *
 * Every changed step is corrected that way, whatever became of it downstream: an entry or an exit
 * still in a draft, deferred by the manager, or already sent to the GRD or the regulator. The core
 * does not decide what the move means for a procedure; `correction_id` lets the consumer tell one
 * step moved from two moves. administrative-document files the step taken back and the step
 * announced again as one corrective change: a draft follows the new date, a change the manager
 * deferred stays deferred, and one already sent gets a corrective draft for the manager to check
 * and send.
 */
export function membershipCorrection(
  id_community: number,
  announced: MembershipCrossing[],
  current: MembershipCrossing[],
  reasons: { taken_back: MeterMembershipReason; announced: MeterMembershipReason },
  correction_id: string,
): OutboxEventInput[] {
  const was = stepsOf(announced);
  const is = stepsOf(current);
  const changed = (steps: OperationStep[], others: OperationStep[]): OperationStep[] => steps.filter((step) => !isUnchanged(step, steps, others));
  const sent = [
    ...changed(was, is)
      .reverse()
      .map((step) => ({ step, taken_back: true })),
    ...changed(is, was).map((step) => ({ step, taken_back: false })),
  ];
  return sent.map(({ step, taken_back }, i) => {
    const last = !sent.slice(i + 1).some((next) => next.step.operation === step.operation);
    return stepEvent(id_community, step, taken_back, taken_back ? reasons.taken_back : reasons.announced, correction_id, last);
  });
}

function stepsOf(crossings: MembershipCrossing[]): OperationStep[] {
  return crossings
    .filter((crossing) => crossing.before !== crossing.after)
    .flatMap((crossing) => [
      ...(crossing.before !== null ? [{ operation: crossing.before, direction: "out" as const, crossing }] : []),
      ...(crossing.after !== null ? [{ operation: crossing.after, direction: "in" as const, crossing }] : []),
    ]);
}

/** Whether `step` and every earlier step of its operation are the same in the other timeline. */
function isUnchanged(step: OperationStep, steps: OperationStep[], others: OperationStep[]): boolean {
  const own = steps.filter((s) => s.operation === step.operation);
  const other = others.filter((s) => s.operation === step.operation);
  return own
    .slice(0, own.indexOf(step) + 1)
    .every((s, i) => other.length > i && other[i].direction === s.direction && other[i].crossing.date === s.crossing.date);
}

/** Taking back an exit puts the meter back in the configuration it was leaving. */
function stepEvent(
  id_community: number,
  step: OperationStep,
  taken_back: boolean,
  reason: MeterMembershipReason,
  correction_id: string,
  last: boolean,
): OutboxEventInput {
  const { operation, direction, crossing } = step;
  const snapshot = taken_back && direction === "out" ? crossing.leaving : crossing.entering;
  return {
    id_community,
    aggregate_type: "operation",
    aggregate_id: operation,
    event_type: (direction === "in") !== taken_back ? CORE_EVENTS.OPERATION_METER_ADDED : CORE_EVENTS.OPERATION_METER_REMOVED,
    payload: {
      ...snapshot,
      effective_date: crossing.date,
      id_sharing_operation: operation,
      reason,
      correction_id,
      correction_last: last,
    } satisfies MeterMembershipPayload,
  };
}
