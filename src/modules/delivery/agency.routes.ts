import { Router } from 'express';
import { requireOnboardingPhone } from '../../api/middlewares/onboarding-phone.middleware';
import { requireAuth, requireRole } from '../../api/middlewares/auth.middleware';
import { requirePermission } from '../../api/middlewares/team-permission.middleware';
import { DeliveryAnalyticsController } from '../earnings/analytics/delivery-analytics.controller';
import { AgencyProfileController, uploadAgencyPolicyDocuments } from './controllers/agency-profile.controller';
import { AgencyNetworkController } from './controllers/agency-network.controller';
import { AgencyNotificationController } from './controllers/agency-notification.controller';
import { ShipmentController } from '../shipments/shipment.controller';
import { AgencyDeliveryProofController } from '../shipments/agent-delivery-proof.controller';
import { AgencyAssignmentController } from '../shipment-assignment/controllers/agency-assignment.controller';
import { AgencyCodController } from '../cod/controllers/agency-cod.controller';
import { uploadCodCashProof } from '../cod/controllers/cod-proof.http';
import { TrackingController } from '../tracking-integration/controllers/tracking.controller';
import { AgencyDeliveryFeeProposalController, AgencyCombinedDeliveryRequestController, AgencyDeliveryFeeProposalInboxController } from '../delivery-fee-proposals/controllers/delivery-fee-proposal.controller';
import { DeviceTokenController } from '../notifications/controllers/device-token.controller';

const router = Router();

router.use(requireAuth);
router.use(requireRole(['agency']));
// Team permission (TEAM-ACCOUNTS-PLAN WP-1): declared PER ROUTE. Never `router.use(requirePermission…)`
// here — this router is mounted at bare /agency, so its `use` would run for every later /agency/*
// mount too. `test:team-routes` requires exactly one declaration on each route below.

// ─── Agency Creation ──────────────────────────────────────────────────────────

/**
 * POST /api/agency
 * Initialize agency onboarding (sets agency_name on existing doc).
 * Body: { agency_name: string }
 */
router.post('/', requirePermission.ownerOnly(), AgencyProfileController.createAgency);

// ─── Profile ──────────────────────────────────────────────────────────────────

/** GET /api/agency/profile */
router.get('/profile', requirePermission('magazin.edit'), AgencyProfileController.getProfile);

/** PATCH /api/agency/profile */
// Owner decision 2026-11-27: agency-page staff may edit the profile; payout, KYC and the
// agency's policies (its prices and cash-on-delivery rules) stay the owner's.
const PROFILE_OWNER_ONLY = { ownerOnlyFields: ['payout_details', 'kyc_details', 'policies'] };
router.patch('/profile', requirePermission('magazin.edit', PROFILE_OWNER_ONLY), AgencyProfileController.updateProfile);

/**
 * GET /api/agency/assignment-settings
 * The stored auto-assignment toggle. Response: { autoAssignEnabled: boolean }
 */
router.get('/assignment-settings', requirePermission('shipments.read'), AgencyAssignmentController.getSettings);

/**
 * PATCH /api/agency/assignment-settings
 * Toggle auto-assignment: when on, a shipment handed to this agency is
 * auto-offered to the top-ranked eligible agent. Body: { autoAssignEnabled: boolean }
 */
router.patch('/assignment-settings', requirePermission('shipments.dispatch'), AgencyAssignmentController.updateSettings);

// ─── Onboarding ───────────────────────────────────────────────────────────────

/**
 * GET /api/agency/onboarding/status
 * Full onboarding state: current step, progress %, completed/missing fields, warnings
 */
router.get('/onboarding/status', requirePermission.personal(), AgencyProfileController.getOnboardingStatus);

/**
 * PUT /api/agency/onboarding/logistics
 * Step 1 (Required): coverage_areas (min 1), headquarters_addresses (min 1; first = primary)
 * Optional: { version } for optimistic concurrency
 */
router.put('/onboarding/logistics', requirePermission('magazin.edit'), requireOnboardingPhone, AgencyProfileController.completeLogisticsSetup);

/**
 * PUT /api/agency/onboarding/payout
 * Step 2 (Required): payout_details
 * Optional: { version } for optimistic concurrency
 */
router.put('/onboarding/payout', requirePermission.ownerOnly(), requireOnboardingPhone, AgencyProfileController.completePayoutSetup);

/**
 * PUT /api/agency/onboarding/branding
 * Step 3 (Optional/Skippable): { skip?: boolean, logo_file_id?, timezone? }
 * Optional: { version } for optimistic concurrency
 */
router.put('/onboarding/branding', requirePermission('magazin.edit'), requireOnboardingPhone, AgencyProfileController.completeBrandingSetup);

/**
 * PUT /api/agency/onboarding/policies
 * Step 4 (Required): { policies: { pricing, returns, damage } }
 * Optional: { version } for optimistic concurrency
 */
router.put('/onboarding/policies', requirePermission('magazin.edit'), requireOnboardingPhone, AgencyProfileController.completePolicySetup);

/**
 * POST /api/agency/profile/policy-documents
 * Upload 1-2 supporting PDF documents (max 5MB each, field name "documents").
 * Standalone upload path, unrelated to the product/ticket media pipeline.
 * Returns public URLs to submit via `policies.documents` on the policy-setup
 * or profile-update endpoints.
 */
router.post('/profile/policy-documents', requirePermission('magazin.edit'), uploadAgencyPolicyDocuments, AgencyProfileController.uploadPolicyDocuments);

// ─── Agents (roster & invites) ──────────────────────────────────────────────

/**
 * Roster management (/api/agency/agents/**) moved to the agent domain —
 * see modules/agents/routes/agency-roster.routes.ts, mounted in api/index.ts.
 *
 * It grew well past "invite and unlink": approval of join requests, suspension
 * and reinstatement, employment terms, per-membership COD caps, eligibility
 * diagnostics and history. Those are agent-domain concerns, and an agent may
 * now serve several agencies, so the roster is a membership collection rather
 * than a foreign key on the agent.
 */

// ─── Shipments ──────────────────────────────────────────────────────────────

/**
 * GET /api/agency/shipments
 * Shipments assigned to this agency (requirement #1).
 * Query: status?, q?, dropoffRegion?, pickupRegion?, depot?, page?, limit?
 * The three delivery filters (TEAM-ACCOUNTS-PLAN WP-7) take a region KEY from
 * GET /api/agency/regions and a depot id from the agency's Magazin; `pickupRegion` and
 * `depot` match when ANY of the shipment's pickups does.
 */
router.get('/shipments', requirePermission('shipments.read'), ShipmentController.listForAgency);

/**
 * GET /api/agency/regions
 * The regions (key + label) of the agency's registered country — the values the
 * `dropoffRegion` / `pickupRegion` filters above take. Empty when the country is not set.
 */
router.get('/regions', requirePermission('shipments.read'), ShipmentController.listRegionsForAgency);

/**
 * GET /api/agency/shipments/:id
 * Full detail: items, vendor (#4), customer + delivery address (#5), pickup
 * location (#3), assigned agent, status history, and the order's merged
 * multi-agency timeline.
 */
router.get('/shipments/:id', requirePermission('shipments.read'), ShipmentController.getDetailForAgency);

/**
 * GET /api/agency/shipments/:id/delivery-proof/file
 *
 * The proof image's BYTES, scoped by the SAME `findByIdAndAgency` predicate the detail above
 * uses — the authorization is the shipment's, re-used rather than re-derived. This is the
 * authorized door that replaced the public URL (ADR-A01 D-2): `storage/shipments/` is off
 * `express.static`, so the photo is no longer fetchable by anyone holding its address, and
 * `FileDetail.url` on the detail response is now `null` with `access: 'authorized'`.
 *
 * There is no agency upload/delete twin, deliberately — the proof is the AGENT's record of
 * what they did. The agency reads it; it does not author it.
 */
router.get('/shipments/:id/delivery-proof/file', requirePermission('shipments.read'), AgencyDeliveryProofController.download);

/**
 * PATCH /api/agency/shipments/:id/status
 * Agency-driven status transition (requirement #10).
 * Body: { status: 'picked_up' | 'in_transit' | 'agent_delivered' | 'failed' | 'returned' }
 */
router.patch('/shipments/:id/status', requirePermission('shipments.dispatch'), ShipmentController.updateStatus);

/**
 * POST /api/agency/shipments/:id/reject
 * Reject an assigned (not yet picked up) shipment with a scoped reason (requirement #2).
 * Body: { reason: 'out_of_coverage_area' | 'capacity_exceeded' | 'invalid_address' | 'vendor_item_not_ready' | 'other' }
 */
router.post('/shipments/:id/reject', requirePermission('shipments.dispatch'), ShipmentController.reject);

/**
 * Delivery-fee proposals (modules/delivery-fee-proposals) — renegotiate THIS shipment's fee
 * before pickup; the vendor approves or rejects. While one is pending the shipment cannot
 * be picked up (409 SHIPMENT_DELIVERY_FEE_PENDING). See api-doc/agency/shipments.md.
 *   GET  /api/agency/shipments/:id/delivery-fee-proposals
 *   POST /api/agency/shipments/:id/delivery-fee-proposals                 { proposedFee, reason }
 *   POST /api/agency/shipments/:id/delivery-fee-proposals/:proposalId/withdraw
 */
router.get('/shipments/:id/delivery-fee-proposals', requirePermission('shipments.read'), AgencyDeliveryFeeProposalController.list);
router.post('/shipments/:id/delivery-fee-proposals', requirePermission('shipments.dispatch'), AgencyDeliveryFeeProposalController.create);
router.post('/shipments/:id/delivery-fee-proposals/:proposalId/withdraw', requirePermission('shipments.dispatch'), AgencyDeliveryFeeProposalController.withdraw);
// Edit any pending proposal on this shipment (its agent's too — it becomes agency-owned).
router.patch('/shipments/:id/delivery-fee-proposals/:proposalId', requirePermission('shipments.dispatch'), AgencyDeliveryFeeProposalController.edit);
// 2026-10-14 — the one who PAYS the delivery (vendor or customer) proposed a fee: accept or decline
// it, with the version you saw. Pickup waits for the answer. The inbox lists every such proposal.
router.get('/delivery-fee-proposals', requirePermission('shipments.read'), AgencyDeliveryFeeProposalInboxController.list);
router.post('/shipments/:id/delivery-fee-proposals/:proposalId/approve', requirePermission('shipments.dispatch'), AgencyDeliveryFeeProposalController.approve);
router.post('/shipments/:id/delivery-fee-proposals/:proposalId/reject', requirePermission('shipments.dispatch'), AgencyDeliveryFeeProposalController.reject);

/**
 * Combined delivery-price requests (ADR-A11 D-8): a customer asks for ONE price on several of
 * their parcels this agency carries from one checkout. The agency lowers fees (applied at once)
 * or declines. See api-doc/agency/shipments.md § Combined delivery-price requests.
 *   GET  /api/agency/combined-delivery-requests?status=&page=&limit=
 *   POST /api/agency/combined-delivery-requests/:requestId/respond   { fees:[{shipmentId,proposedFee}] } | { decline: true }, note?
 */
router.get('/combined-delivery-requests', requirePermission('shipments.read'), AgencyCombinedDeliveryRequestController.list);
router.post('/combined-delivery-requests/:requestId/respond', requirePermission('shipments.dispatch'), AgencyCombinedDeliveryRequestController.respond);

/**
 * PATCH /api/agency/shipments/:id/assign-agent
 * Offer this shipment to one of the agency's agents (agent-acceptance workflow).
 * No longer a direct assignment: it creates an OFFER the agent must accept
 * (unless the agent has auto-accept enabled). Body: { agentId: string }
 */
router.patch('/shipments/:id/assign-agent', requirePermission('shipments.dispatch'), AgencyAssignmentController.offerAgent);

/**
 * POST /api/agency/shipments/assign-agent
 * Bulk form of the above: offer ONE agent up to 10 shipments at once.
 * Body: { agentId, shipmentIds: string[1..10], force? }. Partial success — 200 with one
 * `items` entry per shipment (offered / auto-accepted / error). Refused as a whole only for
 * the agent itself, or with 422 AGENT_AT_CAPACITY when the offerable shipments exceed the
 * agent's free slots (nothing is offered then). The agent gets ONE grouped notification.
 * A literal second segment, so it never collides with `/shipments/:id`.
 */
router.post('/shipments/assign-agent', requirePermission('shipments.dispatch'), AgencyAssignmentController.offerAgentBulk);

/**
 * POST /api/agency/shipments/:id/auto-assign
 * Let the system pick: rank eligible agents (closest to pickup, free capacity,
 * trust, COD-clearable) and offer the top one now.
 */
router.post('/shipments/:id/auto-assign', requirePermission('shipments.dispatch'), AgencyAssignmentController.autoAssign);

/**
 * GET /api/agency/shipments/:id/assignment-candidates
 * Preview the ranked candidate agents for this shipment (with score breakdown).
 */
router.get('/shipments/:id/assignment-candidates', requirePermission('shipments.dispatch'), AgencyAssignmentController.previewCandidates);

/**
 * POST /api/agency/shipments/:id/offer/cancel
 * Withdraw the shipment's live offer, returning it to the agency queue.
 */
router.post('/shipments/:id/offer/cancel', requirePermission('shipments.dispatch'), AgencyAssignmentController.cancelOffer);

/**
 * POST /api/agency/shipments/:id/reassign
 * Change agents: detach the current agent (releasing their tracking session) and
 * offer the shipment to a replacement, who must accept before their tracking
 * starts. Body: { agentId?, reason }. `agentId` is required once the parcel has
 * been picked up (manual only — the shipment enters `handing_over` until the new
 * agent picks it up); omit it pre-pickup to auto-assign. `reason` is mandatory.
 */
router.post('/shipments/:id/reassign', requirePermission('shipments.dispatch'), AgencyAssignmentController.reassign);

// NOTE: PATCH /shipments/:id/tracking-number is GONE. A shipment's tracking
// number is generated when the shipment is created and is read-only — it is
// returned on every shipment payload (`trackingNumber`) and never accepted on
// one. See TrackingNumberGenerator.

// ─── Live tracking ──────────────────────────────────────────────────────────

/**
 * GET /api/agency/tracking/board
 * The live-tracking map's one load: every agent this agency may currently watch
 * and each of their active shipments, with the pickup and drop-off pins that
 * draw the delivery.
 *
 * Positions are NOT here — live movement comes from geo-tracker's WebSocket
 * (`subscribe {agentId}` → `location_broadcast`). The agent set is exactly the
 * one GET /api/tracking/visible-agents grants, which is what geo-tracker gates
 * that subscription on. See api-doc/agency/live-tracking.md.
 */
router.get('/tracking/board', requirePermission('tracking.view'), TrackingController.getAgencyBoard);

// ─── Analytics (2026-09-27) ───────────────────────────────────────────────────

/**
 * GET /api/agency/analytics?from=YYYY-MM-DD&to=YYYY-MM-DD&timezone?
 * Earnings read from the allocations (fee earned, COD fees, agents' shares, net), delivery
 * outcomes, COD cash position, a per-agent breakdown, payouts. See
 * `api-doc/agency/analytics.md`.
 */
// `analytics.read` (TEAM-ACCOUNTS-PLAN WP-8): the response carries earnings, net, payouts and the
// COD cash position, so the controller returns those parts only to a session holding `money.read`
// (the owner always does) and the activity figures to everyone else.
router.get('/analytics', requirePermission('analytics.read'), DeliveryAnalyticsController.agency);

// ─── COD (cash management) ────────────────────────────────────────────────────

/**
 * GET /api/agency/cod/summary
 * The agency's cash position: liability to the platform, cash out with each
 * agent, and collected cash not yet covered by a confirmed remittance.
 */
router.get('/cod/summary', requirePermission('cod.manage'), AgencyCodController.summary);

/**
 * GET /api/agency/cod/limit
 * The agency's COD cash limit (default 1 000 000, or an administrator's pin) and its
 * live exposure: in-flight COD shipments + collected cash not yet remitted (2026-10-02).
 */
router.get('/cod/limit', requirePermission('cod.manage'), AgencyCodController.limit);

/**
 * POST /api/agency/cod/deposits
 * Record cash physically received from one of this agency's agents.
 * Body: { agentId, amount, note? }
 */
router.post('/cod/deposits', requirePermission('cod.manage'), AgencyCodController.recordDeposit);

/**
 * GET /api/agency/cod/deposits — deposit history.
 * Query: agentId?, status?, page?, limit? — `?status=declared` is the inbox of
 * hand-overs agents have declared and this agency has not yet answered.
 */
router.get('/cod/deposits', requirePermission('cod.manage'), AgencyCodController.listDeposits);

/**
 * GET /api/agency/cod/deposits/:id/proof/file
 * The proof image the agent attached to a declared hand-over — what the agency checks
 * before confirming or rejecting it.
 */
router.get('/cod/deposits/:id/proof/file', requirePermission('cod.manage'), AgencyCodController.downloadDepositProof);

/**
 * POST /api/agency/cod/deposits/:id/confirm
 * Confirm a hand-over an agent declared. This is where the money moves.
 */
router.post('/cod/deposits/:id/confirm', requirePermission('cod.manage'), AgencyCodController.confirmDeposit);

/**
 * POST /api/agency/cod/deposits/:id/reject
 * Reject a declared hand-over (nothing arrived / not that much). Body: { reason }
 */
router.post('/cod/deposits/:id/reject', requirePermission('cod.manage'), AgencyCodController.rejectDeposit);

/**
 * POST /api/agency/cod/remittances
 * Declare a cash transfer to the platform (admin confirms receipt).
 * multipart/form-data: `file` (proof image, REQUIRED) + { amount, reference?, note? }
 */
router.post('/cod/remittances', requirePermission('cod.manage'), uploadCodCashProof, AgencyCodController.declareRemittance);

/** GET /api/agency/cod/remittances/:id/proof/file — the proof image of this agency's remittance. */
router.get('/cod/remittances/:id/proof/file', requirePermission('cod.manage'), AgencyCodController.downloadRemittanceProof);

/** GET /api/agency/cod/remittances — remittance history. Query: status?, page?, limit? */
router.get('/cod/remittances', requirePermission('cod.manage'), AgencyCodController.listRemittances);

/**
 * POST /api/agency/cod/discrepancies
 * Flag a cash problem with one of this agency's agents (applies trust penalty).
 * Body: { agentId, type: 'cash_shortfall' | 'other', amount?, note }
 */
router.post('/cod/discrepancies', requirePermission('cod.manage'), AgencyCodController.raiseDiscrepancy);

/** GET /api/agency/cod/discrepancies — this agency's flags. Query: status?, agentId?, page?, limit? */
router.get('/cod/discrepancies', requirePermission('cod.manage'), AgencyCodController.listDiscrepancies);

// ─── Notifications (multi-channel; see agency-notification.model.ts) ─────────

/** GET /api/agency/notifications */
router.get('/notifications', requirePermission.personal(), AgencyNotificationController.listNotifications);

/** PATCH /api/agency/notifications/:id/read */
router.patch('/notifications/:id/read', requirePermission.personal(), AgencyNotificationController.markAsRead);

/** POST /api/agency/notifications/read-all */
router.post('/notifications/read-all', requirePermission.personal(), AgencyNotificationController.markAllAsRead);

/** GET /api/agency/notification-preferences */
router.get('/notification-preferences', requirePermission.personal(), AgencyNotificationController.getPreferences);

/** PATCH /api/agency/notification-preferences */
// The business's secondary channel is the OWNER's choice; staff must not change it (§ 7).
router.patch('/notification-preferences', requirePermission.ownerOnly(), AgencyNotificationController.updatePreferences);

/**
 * POST /api/agency/devices — register/refresh an FCM device token.
 * DELETE /api/agency/devices — unregister a device token (e.g. on logout).
 * Reuses the existing, already role-agnostic DeviceTokenController as-is.
 */
router.post('/devices', requirePermission.personal(), DeviceTokenController.register);
router.delete('/devices', requirePermission.personal(), DeviceTokenController.unregister);

// ─── Legacy / Backward Compatibility ──────────────────────────────────────────

/** GET /api/agency/profile/completion-status (kept for backward compat) */
router.get('/profile/completion-status', requirePermission.personal(), AgencyProfileController.getCompletionStatus);

/**
 * GET /api/agency/vendors (legacy — narrower than the connections view)
 * Vendors who set this agency as their default delivery agency. Read-only —
 * the agency cannot change this from its side. Still correct post-connections
 * (default_delivery_agency_id can now only point at an actively-connected
 * agency), but a vendor connected to this agency ONLY via a per-product
 * override never appears here. See GET /api/agency/vendor-connections?status=active
 * for the full "who's connected to me" view.
 */
router.get('/vendors', requirePermission('vendors.manage'), AgencyNetworkController.listVendors);

/**
 * GET /api/agency/products (legacy)
 * Products this agency is set up to deliver: explicit per-product override to
 * this agency OR inherited via a vendor's default. Read-only.
 */
router.get('/products', requirePermission('vendors.manage'), AgencyNetworkController.listProducts);

export default router;
