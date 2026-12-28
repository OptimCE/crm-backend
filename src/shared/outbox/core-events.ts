/**
 * The domain events the core publishes, and how they reach the broker.
 *
 * Each event is written to `outbox_event` IN THE SAME TRANSACTION as the CRM
 * change it describes (see OutboxWriter), then published by crm-outbox-relay on
 * `core.evt.<event_type>` with the event id as `Nats-Msg-Id`. The core does not
 * know who consumes them: the administrative annexe is one consumer among
 * possible others, and it filters by community activation on its side.
 *
 * Reserved, no emitter yet (the CRM has no such concept today): `operation.closed`,
 * `operation.installation_added` / `_removed` (an injection meter is a meter, its
 * `injection_status` travels in the meter events).
 *
 * The community's representative, statutes and internal rules (2026-11-01): emitted by
 * `CommunityService.updateCommunity` when a RECORDED value changes. Recording one for the
 * first time is the CRM catching up, not a change the regulator must hear about.
 */
export const CORE_EVENTS = {
  OPERATION_CREATED: "operation.created",
  OPERATION_DELETED: "operation.deleted",
  OPERATION_METER_ADDED: "operation.meter_added",
  OPERATION_METER_REMOVED: "operation.meter_removed",
  OPERATION_KEY_ASSIGNED: "operation.key_assigned",
  COMMUNITY_CREATED: "community.created",
  COMMUNITY_MEMBER_JOINED: "community.member_joined",
  COMMUNITY_MEMBER_LEFT: "community.member_left",
  COMMUNITY_REPRESENTATIVE_CHANGED: "community.representative_changed",
  COMMUNITY_STATUTES_CHANGED: "community.statutes_changed",
  COMMUNITY_ROI_CHANGED: "community.roi_changed",
} as const;

export type CoreEventType = (typeof CORE_EVENTS)[keyof typeof CORE_EVENTS];

export type OutboxAggregateType = "operation" | "community";

/** The JetStream stream the relay owns; consumers bind to it, never create it. */
export const CORE_EVENTS_STREAM = "CORE_EVENTS";
export const CORE_EVENT_SUBJECT_PREFIX = "core.evt.";
/** Bumped only on a breaking change of the envelope below. */
export const CORE_EVENT_SCHEMA_VERSION = 1;

export function subjectFor(event_type: string): string {
  return `${CORE_EVENT_SUBJECT_PREFIX}${event_type}`;
}

/** What goes on the wire. `payload` is event-specific and carries its own snapshot. */
export interface CoreEventEnvelope {
  event_id: string;
  event_type: string;
  schema_version: number;
  occurred_at: string;
  id_community: number;
  aggregate: { type: string; id: string };
  payload: Record<string, unknown>;
}

/** Why a meter entered or left an operation, so a consumer can tell a correction from a move. */
export type MeterMembershipReason = "configuration" | "configuration_deleted" | "meter_deleted";

/** The payload of `operation.meter_added` and `operation.meter_removed`. */
export type MeterMembershipPayload = {
  ean: string;
  effective_date: string;
  id_member: number | null;
  grd: string | null;
  injection_status: number | null;
  status: number | null;
  id_sharing_operation: number;
  reason: MeterMembershipReason;
  /**
   * One UUID per correction of what was announced: the same value on every event of it (the steps
   * taken back and the steps announced again after one edit or one deletion of a dated record), so
   * a consumer can tell that a removal and an addition are one change moved, not two moves. Absent
   * on an ordinary event (a new dated change, a meter added to or removed from an operation, a
   * meter deleted).
   */
  correction_id?: string;
  /**
   * With `correction_id` only, on every event of the correction: `true` on the last one for its
   * operation, which now reads as the CRM has it, `false` when another follows there. Between two
   * events of a correction an operation is in a state that never existed (its exit taken back, not
   * announced again yet), so a consumer that keeps something in step with it waits for `true`.
   * Absent, the sender knows nothing of it (an older crm-backend, or an ordinary event).
   */
  correction_last?: boolean;
  /**
   * On `operation.meter_added` only: the GRD already knows the meter in this operation since
   * `effective_date`, so there is nothing to notify. Without `correction_id`, the manager said so
   * when adding the meter. With one, the start of a meter already active there was corrected: it is
   * the only event of that correction, and `effective_date` is the corrected day.
   */
  already_authorised?: true;
  /**
   * With `already_authorised` and `correction_id` only: the day the corrected entry was on. A meter
   * that left the operation and came back has several entries there, and this says which one moved.
   */
  previous_effective_date?: string;
};
