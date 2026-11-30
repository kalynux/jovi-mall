import mongoose, { Schema, Document } from 'mongoose';
import { MODELS, COLLECTIONS } from '../../../core/database/collections';

/**
 * TrackingOutbox — the durable buffer of lifecycle events destined for the
 * geo-tracker service. Events are written here (in the same request that
 * observed the shipment change) and drained asynchronously by
 * TrackingDispatchWorker, which POSTs each to geo-tracker's webhook. The
 * outbox gives crash-durability the in-memory event bus lacks: a process
 * restart never loses a pending revocation.
 */
export type TrackingOutboxStatus = 'pending' | 'sent' | 'failed';

export type TrackingEventType =
  | 'shipment.status_changed'
  | 'payment.received.full'
  | 'payment.received.partial'
  | 'cod.collection.recorded'
  | 'agent_agency.membership_changed'
  // Phase 6: an agent shipment action (pickup/delivery/return/cancel) and its
  // outcome. Routed to geo-tracker's agent-action audit endpoint, not the
  // tracking webhook — the dispatcher branches on this type.
  | 'agent.action'
  // Phase 9: an administrator changed `tracking.allowed`.
  //
  // The one event on this list that is about the AGENT rather than a shipment. Before it,
  // the flag was enforced in jovi-mall only — `assertEligible` refused new dispatch — and
  // geo-tracker never learned, so an agent whose tracking an administrator had just
  // revoked went on streaming their position and go on being broadcast. Nothing else
  // closed that gap: `visible-agents` does not consult the flag either, so even
  // geo-tracker's revocation sweep kept every watcher.
  | 'agent.tracking_allow_changed'
  // Team accounts (TEAM-ACCOUNTS-PLAN D-10, WP-11b): one agency STAFF session lost tracking
  // access — removed, suspended (owner, administrator, plan quota), left, lost `tracking.view`,
  // or the account closed. About a VIEWER, not an agent or a shipment: it carries
  // `viewer_user_id` + `viewer_team_member_id` and none of the shipment verdicts, and the
  // dispatcher sends it with its own five-key body. geo-tracker drops every watcher of that
  // (user, tm) pair with `authorization_expired` and clears its permission cache.
  //
  // ⚠ geo-tracker accepts an UNKNOWN type with a 204 and marks it processed, so this producer
  // must never reach a geo-tracker older than its consumer (geo-tracker `afe5497`, WP-11a).
  | 'viewer.revoked';

/** Agent shipment action kind (Phase 6). */
export type AgentActionKind = 'pickup' | 'delivery' | 'return' | 'cancel';

/** Outcome of an agent shipment action (Phase 6). */
export type AgentActionOutcome =
  | 'attempt'
  | 'success'
  | 'failure'
  | 'validation_failure'
  | 'authorization_failure'
  | 'system_failure';

/**
 * The shipment-ending outcome geo-tracker stamps on the tracking session this
 * event closes. Mirrors ShipmentTerminal in visible-agents.service.
 */
export type ShipmentTerminalStatus = 'delivered' | 'returned' | 'cancelled' | 'failed';

export interface ITrackingOutbox extends Document {
  event_id: string; // stable UUID — geo-tracker dedups on this
  type: TrackingEventType;
  shipment_id: string | null;
  agent_id: string | null;
  agency_id: string | null;
  customer_id: string | null;

  // ─── the per-shipment tracking-session signals ─────────────────────────
  //
  // A geo-tracker tracking session spans exactly ONE shipment: it opens when
  // shipment_trackable turns true and closes when shipment_terminal is set (or
  // when shipment_trackable turns false without one — the shipment left this
  // agent). geo-tracker has no shipment model and cannot derive either; these
  // are computed here, in the source of truth, from TRACKABLE_SHIPMENT_STATUSES.
  //
  // Whether THIS shipment is in a trackable state, after this change. null when
  // not applicable (no shipment on the event).
  shipment_trackable: boolean | null;
  // The outcome, when this change ENDED the shipment; null otherwise. Note that
  // `rejected` / `pending_agency_reassignment` are NOT terminal — the shipment is
  // not over, it just left this agent, so it releases the session instead.
  shipment_terminal: ShipmentTerminalStatus | null;

  // Aggregate verdict, after this change, on whether the agent still has any
  // active (trackable) shipment. It names no shipment, so geo-tracker uses it
  // only as a BACKSTOP: false closes every session the agent has open (catching
  // a lost terminal event); it can never open one. null when not applicable (no
  // agent on the event).
  agent_has_active_shipment: boolean | null;

  // ─── the agent-level tracking permission (Phase 9) ─────────────────────
  //
  // jovi-mall's `tracking.allowed` for this agent, after the change. Populated only for
  // `agent.tracking_allow_changed`; null everywhere else, and null means "not reported"
  // rather than "revoked" — the same optional-verdict posture as the three fields above,
  // for the same reason: an older row must never read as a decision nobody made.
  //
  // It is deliberately NOT one of the shipment verdicts. This says whether the agent may
  // be located AT ALL — including with no shipment, which is exactly the read that finds
  // the agent nearest a pickup — so it gates the live position rather than any session.
  // A revocation therefore suppresses GPS without ending a delivery, which is the correct
  // outcome: jovi-mall owns whether the shipment is over, and this event does not say.
  tracking_allowed: boolean | null;

  // ─── the viewer whose staff session lost access (team accounts, WP-11b) ─
  //
  // Populated only for `viewer.revoked`; null everywhere else. BOTH are required by geo-tracker
  // for that type (a missing one is a 400, so the row retries and then parks as `failed`). The
  // pair, never the user alone: the same person keeps every socket opened as an owner, a
  // customer or another business's staff, and those carry no `tm` or a different one.
  //
  // `viewer_user_id`        the person's `users._id`.
  // `viewer_team_member_id` the `team_members._id` — the `tm` claim of the revoked session.
  viewer_user_id: string | null;
  viewer_team_member_id: string | null;

  // Agent-action audit fields (Phase 6). Populated only for `agent.action`
  // events; null otherwise.
  action: AgentActionKind | null;
  outcome: AgentActionOutcome | null;
  actor_role: string | null;
  reason: string | null;
  occurred_at: Date;
  status: TrackingOutboxStatus;
  attempts: number;
  last_error: string | null;
  /**
   * The request that produced this row (Phase 15). Nullable forever — worker-produced rows
   * have no ambient request, and every row written before this field existed has none either.
   *
   * **It is deliberately NOT part of the webhook payload.** Both payload builders in
   * `tracking-dispatch.worker.ts` enumerate their fields explicitly, so a new column here is
   * structurally incapable of reaching geo-tracker — which is exactly what makes this a
   * one-repo change rather than an event-shape change requiring `webhook/domain/entity.go` in
   * the same commit. It travels to geo-tracker as an `X-Request-Id` HEADER instead, which is
   * outside the HMAC (computed over the body alone) and therefore changes no signature.
   */
  request_id: string | null;
  created_at: Date;
  updated_at: Date;
}

const TrackingOutboxSchema = new Schema<ITrackingOutbox>(
  {
    event_id: { type: String, required: true, unique: true },
    type: { type: String, required: true },
    shipment_id: { type: String, default: null },
    agent_id: { type: String, default: null },
    agency_id: { type: String, default: null },
    customer_id: { type: String, default: null },
    shipment_trackable: { type: Boolean, default: null },
    shipment_terminal: { type: String, default: null },
    agent_has_active_shipment: { type: Boolean, default: null },
    tracking_allowed: { type: Boolean, default: null },
    // `viewer.revoked` only (WP-11b). Additive and unindexed, like `request_id`.
    viewer_user_id: { type: String, default: null },
    viewer_team_member_id: { type: String, default: null },
    action: { type: String, default: null },
    outcome: { type: String, default: null },
    actor_role: { type: String, default: null },
    reason: { type: String, default: null },
    occurred_at: { type: Date, required: true },
    status: { type: String, enum: ['pending', 'sent', 'failed'], default: 'pending' },
    attempts: { type: Number, default: 0 },
    last_error: { type: String, default: null },
    // Additive and unindexed: it is read one row at a time by the dispatcher, never queried on.
    request_id: { type: String, default: null },
  },
  { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } }
);

// Drain query: pending rows, oldest first.
TrackingOutboxSchema.index({ status: 1, created_at: 1 });

export const TrackingOutboxModel = mongoose.model<ITrackingOutbox>(
  MODELS.TRACKING_OUTBOX,
  TrackingOutboxSchema,
  COLLECTIONS.TRACKING_OUTBOX
);
