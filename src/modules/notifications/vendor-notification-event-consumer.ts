import { eventBus } from '../../core/events/event-bus';
import { VendorNotificationEventHandler } from './services/vendor-notification-event-handler.service';
import { assertCatalogComplete } from './catalog/notification-catalog';
import { isFcmConfigured } from '../../config/fcm.config';

let handlerInstance: VendorNotificationEventHandler | null = null;

/**
 * The vendor notification handler. Exposed for the one sender that is not an event: a customer's
 * one-time reminder, whose caller must know whether it was recorded before it can answer them.
 */
export function getVendorNotificationHandler(): VendorNotificationEventHandler {
    if (!handlerInstance) handlerInstance = new VendorNotificationEventHandler();
    return handlerInstance;
}

/**
 * Initialize Vendor Notification Event Consumers
 *
 * Registers all notification event handlers on app startup.
 * 
 * CRITICAL: Payment events are split into partial and full.
 */
export function initializeVendorNotificationEventConsumers(): void {
    // Fail fast on an incomplete localized catalog before wiring handlers.
    assertCatalogComplete();

    const handler = getVendorNotificationHandler();

    // Subscribe to split payment events
    eventBus.subscribe('order.created', handler.handleOrderCreated.bind(handler));
    eventBus.subscribe('order.prepayment.received', handler.handleOrderPrepaymentReceived.bind(handler));
    eventBus.subscribe('order.cancelled', handler.handleOrderCancelled.bind(handler));
    // TEAM-ACCOUNTS-PLAN WP-9: a location of a mixed order cannot fulfil its part (WP-6 publishes it).
    eventBus.subscribe('order.part_cannot_fulfil', handler.handleOrderPartCannotFulfil.bind(handler));
    eventBus.subscribe('booking.created', handler.handleBookingCreated.bind(handler));
    eventBus.subscribe('booking.cancelled', handler.handleBookingCancelled.bind(handler));
    // Appointment moves (2026-10-26, D-8/D-9): each handler filters to the moves the SHOP did not make.
    eventBus.subscribe('booking.rescheduled', handler.handleBookingRescheduled.bind(handler));
    eventBus.subscribe('booking.reschedule_proposed', handler.handleBookingRescheduleProposed.bind(handler));
    eventBus.subscribe('booking.reschedule_answered', handler.handleBookingRescheduleAnswered.bind(handler));
    eventBus.subscribe('booking.price_answered', handler.handleBookingPriceAnswered.bind(handler));
    eventBus.subscribe('payment.received.partial', handler.handlePaymentReceivedPartial.bind(handler));
    eventBus.subscribe('payment.received.full', handler.handlePaymentReceivedFull.bind(handler));
    eventBus.subscribe('vendor.storage.alert', handler.handleStorageAlert.bind(handler));
    eventBus.subscribe('connection.request_received', handler.handleConnectionRequestReceived.bind(handler));
    eventBus.subscribe('connection.approved', handler.handleConnectionApproved.bind(handler));
    eventBus.subscribe('connection.rejected', handler.handleConnectionRejected.bind(handler));
    eventBus.subscribe('connection.reapproval_needed', handler.handleConnectionReapprovalNeeded.bind(handler));
    eventBus.subscribe('payout.requested', handler.handlePayoutRequested.bind(handler));
    eventBus.subscribe('payout.paid', handler.handlePayoutPaid.bind(handler));
    eventBus.subscribe('payout.rejected', handler.handlePayoutRejected.bind(handler));
    /**
     * ⚠ **This event had NO subscriber on any stack** — published by
     * `payout-request.service.ts:580` and consumed by nothing. It is the only payout outcome
     * where silence freezes money: rejected returns the funds, failed leaves them held with
     * the owner unable to re-request.
     */
    eventBus.subscribe('payout.transfer_failed', handler.handlePayoutTransferFailed.bind(handler));
    eventBus.subscribe('shipment.rejected', handler.handleShipmentRejected.bind(handler));
    // Subscription plan lifecycle (owner-typed; handler no-ops on non-vendor owners).
    eventBus.subscribe('plan.expiring', handler.handlePlanExpiring.bind(handler));
    eventBus.subscribe('plan.expired', handler.handlePlanExpired.bind(handler));
    // Agency-warehoused stock. The first three are shared with the agency consumer
    // and discriminated on `recipientRole` — each handler no-ops on payloads that
    // aren't theirs, the same pattern `connection.*` uses. The last three are
    // vendor-only: the agency took the action, so it needs no telling.
    eventBus.subscribe('storage.stock_request.received', handler.handleStockRequestReceived.bind(handler));
    eventBus.subscribe('storage.stock_request.approved', handler.handleStockRequestApproved.bind(handler));
    eventBus.subscribe('storage.stock_request.rejected', handler.handleStockRequestRejected.bind(handler));
    eventBus.subscribe('storage.depot_changed', handler.handleStorageDepotChanged.bind(handler));
    eventBus.subscribe('storage.product_suspended', handler.handleStorageProductSuspended.bind(handler));
    eventBus.subscribe('storage.product_unsuspended', handler.handleStorageProductUnsuspended.bind(handler));
    // 2026-10-02 — COD limits + delivery-fee proposals. The fee events are shared with the
    // agency and agent consumers; each handler decides which payloads are its audience's.
    eventBus.subscribe('shipment.cod_limit_held', handler.handleCodLimitHeld.bind(handler));
    eventBus.subscribe('delivery_fee_proposal.created', handler.handleDeliveryFeeProposalCreated.bind(handler));
    eventBus.subscribe('delivery_fee_proposal.edited', handler.handleDeliveryFeeProposalEdited.bind(handler));
    eventBus.subscribe('delivery_fee_proposal.withdrawn', handler.handleDeliveryFeeProposalWithdrawn.bind(handler));
    // ADR-A11 D-10 — the customer declined a change-agency difference; the vendor covers it.
    eventBus.subscribe('delivery_fee_proposal.rejected', handler.handleDeliveryFeeProposalRejected.bind(handler));
    // 2026-10-14 — the agency answered a fee the VENDOR proposed.
    eventBus.subscribe('delivery_fee_proposal.approved', handler.handleDeliveryFeeProposalApproved.bind(handler));
    // ADR-A10 role closure (published by src/modules/role-closure/, post-commit). Both events
    // are shared by the four stacks; each handler no-ops on payloads that are not its
    // audience's (`role` / `closingRole`), the same pattern `connection.*` uses.
    eventBus.subscribe('role_closure.requested', handler.handleRoleClosureRequested.bind(handler));
    eventBus.subscribe('role_closure.relationships_ended', handler.handleRoleClosureRelationshipsEnded.bind(handler));
    // Team accounts (owner decision 2026-12-23), published post-commit by team/. Shared by the
    // vendor and agency stacks; each handler no-ops on a business type that is not its own.
    eventBus.subscribe('team.invitation_accepted', handler.handleTeamInvitationAnswered.bind(handler));
    eventBus.subscribe('team.invitation_declined', handler.handleTeamInvitationAnswered.bind(handler));
    // Service listings (SERVICE-LISTINGS-PLAN § C-5), published post-commit by `listings/`.
    // `listing.submitted` is deliberately absent: the provider is the one who just submitted.
    // `listing.review_published` comes from the reviews module (2026-11-08, owner RS-8).
    for (const name of ['listing.approved', 'listing.rejected', 'listing.suspended', 'listing.resumed', 'listing.video_unavailable', 'listing.review_published']) {
        eventBus.subscribe(name, handler.handleListingEvent.bind(handler));
    }

    console.log(
        `[VendorNotifications] Event handlers registered successfully (FCM push: ${isFcmConfigured() ? 'enabled' : 'disabled'})`
    );
}
