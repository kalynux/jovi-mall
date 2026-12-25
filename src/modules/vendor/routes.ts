import { Router } from 'express';
import { requireAuth, requireRole } from '../../api/middlewares/auth.middleware';
import { requireVendorKind } from '../../api/middlewares/vendor-kind.middleware';
import { requirePermission } from '../../api/middlewares/team-permission.middleware';
import { requireOnboardingPhone } from '../../api/middlewares/onboarding-phone.middleware';
import { VendorProfileController, uploadVendorPolicyDocuments } from './controller/vendor-profile.controller';
import { VendorCalendarController } from './controller/vendor-calendar.controller';
import { VendorOrderController } from './controller/vendor-order.controller';
import { VendorNotificationController } from './controller/vendor-notification.controller';
import { DeviceTokenController } from '../notifications/controllers/device-token.controller';
import { VendorCustomerController } from './controller/vendor-customer.controller';
import { VendorProductReviewController } from '../reviews/controllers/vendor-product-review.controller';
import { UserController } from '../users/user.controller';
import { VendorDeliveryFeeProposalController, VendorPayerProposalController } from '../delivery-fee-proposals/controllers/delivery-fee-proposal.controller';
import { orderParamInScope, requireUnlocatedScope } from '../team/services/team-scope-context.service';
import { ERROR_CODES } from '../../core/error-codes';

const router = Router();

/**
 * Vendor Profile Routes
 * 
 * All routes require authentication and vendor role.
 * Vendor can only access/modify their own profile.
 */

// Apply authentication to all routes
router.use(requireAuth);
router.use(requireRole(['vendor']));

/**
 * Vendor KIND, declared PER ROUTE (SERVICE-LISTINGS-PLAN § C-1).
 *
 * ⚠ Never as `router.use(requireVendorKind('seller'))`: this router is mounted at bare
 * `/vendor`, and a sub-router's `use` runs for every request that enters it — including the
 * provider-facing `/vendor/listings`, `/vendor/kyc` and `/vendor/tickets` mounted after it.
 * `test:service-listings` refuses that form here and requires every route below to carry
 * SELLER or BOTH. A provider holds a profile, notifications and devices (BOTH); everything
 * about orders, delivery, stores, policies, calendars and customers is a seller's (L-2).
 */
const SELLER = requireVendorKind('seller');
const BOTH = requireVendorKind('both');

/**
 * Team permission, declared PER ROUTE for the same bare-`/vendor` reason as the kind above
 * (TEAM-ACCOUNTS-PLAN WP-1). `test:team-routes` requires exactly one declaration on each.
 * `PATCH /profile` and onboarding step 1 are owner-only because their bodies carry
 * `payout_details` (payout setup is owner-only, D-5) — and `PATCH /profile` also `kyc_details`.
 */

/**
 * GET /api/vendor/profile
 * 
 * Get authenticated vendor's profile
 */
router.get('/profile', BOTH, requirePermission('store.edit'), VendorProfileController.getProfile);

/**
 * GET /api/vendor/profile/completion-status
 *
 * Get onboarding step + missing fields for the authenticated vendor.
 * Frontend uses this to route to the correct onboarding screen.
 */
router.get('/profile/completion-status', BOTH, requirePermission.personal(), VendorProfileController.getCompletionStatus);

/**
 * PATCH /api/vendor/profile
 *
 * Update authenticated vendor's profile (general, outside onboarding flow).
 * Body: { displayName?, businessDescription?, email?, phone?, branding?, socialLinks?, ... version }
 */
// Owner decision 2026-11-27: business-page staff may edit the page; payout, KYC and the shared
// notification channel stay the owner's (D-5, and the shared-preference trap). One line: the
// vendor-kind scan in test:service-listings reads each route as a single line.
const PROFILE_OWNER_ONLY = { ownerOnlyFields: ['payout_details', 'kyc_details', 'notificationPreferences'] };
router.patch('/profile', BOTH, requirePermission('store.edit', PROFILE_OWNER_ONLY), VendorProfileController.updateProfile);

/**
 * PATCH /api/vendor/profile/password
 *
 * DEPRECATED alias — use PATCH /api/me/password (role-agnostic, same handler).
 * Kept so existing vendor frontends keep working.
 * Body: { oldPassword, newPassword }
 */
router.patch('/profile/password', BOTH, requirePermission.personal(), UserController.updatePassword);

/**
 * GET /api/vendor/delivery-agencies
 *
 * List delivery agencies available for selection during onboarding or at any time.
 * Only returns agencies that are NOT inactive and have completed onboarding (step 0).
 *
 * Query params:
 *   page                    (integer, default 1)
 *   limit                   (integer, default 20, max 50)
 *   search                  (string)  — free-text: matches name, region, city, address
 *   region                  (string)  — filter by coverage area
 *   hq_city                 (string)  — filter by primary HQ city
 *   storage_based           ('true')  — only agencies with storage-based pricing enabled
 *   pickup_based            ('true')  — only agencies with pickup-based pricing enabled
 *   returns_payer           ('vendor'|'agency'|'customer') — filter by returns payer
 *   min_claim_deadline_days (integer) — minimum damage claim window in days
 */
router.get('/delivery-agencies', SELLER, requirePermission('delivery.manage'), VendorProfileController.listDeliveryAgencies);

/**
 * GET /api/vendor/delivery-agencies/:agencyId/locations
 *
 * The agency's physical locations (depots/warehouses), so the product editor can
 * ask WHICH one holds an agency-warehoused product — the value that goes into
 * `delivery.pickupLocation.agencyAddressId`. Index 0 is flagged `isPrimary` and
 * is what a product resolves to when it names no depot.
 *
 * Requires an ACTIVE connection with the agency (422 CONNECTION_NOT_ACTIVE):
 * pointing a product at an agency already requires one, so an unconnected
 * vendor could not act on any option here. Unpaginated.
 *
 * This is the one vendor-facing endpoint that goes past the primary HQ — the
 * listing endpoint above deliberately still shows only index 0.
 */
router.get('/delivery-agencies/:agencyId/locations', SELLER, requirePermission('catalog.read'), VendorProfileController.listAgencyLocations);

/**
 * GET /api/vendor/profile/default-delivery-agency
 *
 * Returns the vendor's currently-configured default delivery agency (or null).
 * Used by the frontend to show the agency in profile settings and preselect it
 * on the product editor.
 */
router.get('/profile/default-delivery-agency', SELLER, requirePermission('delivery.manage'), VendorProfileController.getDefaultDeliveryAgency);

/**
 * PUT /api/vendor/profile/default-delivery-agency
 *
 * Set or change the vendor's default delivery agency outside the onboarding flow.
 * Vendors can only change their default, never clear it — the only way it becomes
 * unset is a system cascade when the underlying agency is deactivated by an admin.
 * Body: { agencyId: string }
 */
router.put('/profile/default-delivery-agency', SELLER, requirePermission('delivery.manage'), VendorProfileController.setDefaultDeliveryAgency);

/**
 * GET /api/vendor/profile/auto-redirect-orders
 *
 * Returns whether paid physical orders auto-dispatch to the agency in charge,
 * plus the optional max-order-total cap.
 * Response: { autoRedirectOrdersToAgency: boolean, autoRedirectThresholdAmount: number | null }
 */
router.get('/profile/auto-redirect-orders', SELLER, requirePermission('delivery.manage'), VendorProfileController.getAutoRedirectOrders);

/**
 * PUT /api/vendor/profile/auto-redirect-orders
 *
 * Enable/disable auto-dispatch of paid physical orders to their agency, and
 * optionally set the max order total above which auto-dispatch is skipped.
 * Body: { enabled: boolean, thresholdAmount?: number | null }
 */
router.put('/profile/auto-redirect-orders', SELLER, requirePermission('delivery.manage'), VendorProfileController.setAutoRedirectOrders);

/**
 * GET /api/vendor/profile/auto-cancel-unpaid-days
 *
 * Returns the number of days an order may stay unpaid before auto-cancellation.
 * Response: { autoCancelUnpaidDays: number }
 */
router.get('/profile/auto-cancel-unpaid-days', SELLER, requirePermission('store.edit'), VendorProfileController.getAutoCancelUnpaidDays);

/**
 * PUT /api/vendor/profile/auto-cancel-unpaid-days
 *
 * Set the days an order may stay unpaid before auto-cancellation (min 1, max 90).
 * Body: { days: number }
 */
router.put('/profile/auto-cancel-unpaid-days', SELLER, requirePermission('store.edit'), VendorProfileController.setAutoCancelUnpaidDays);

/**
 * GET /api/vendor/profile/cod-terms
 *
 * The vendor's cash-on-delivery terms (2026-10-02). Defaults when never set:
 * { codEnabled: true, maxCashPerAgency: null, updatedAt: null }.
 */
router.get('/profile/cod-terms', SELLER, requirePermission('delivery.manage'), VendorProfileController.getCodTerms);

/**
 * PUT /api/vendor/profile/cod-terms
 *
 * Replace the vendor's COD terms. Body: { codEnabled: boolean, maxCashPerAgency: number | null }.
 * codEnabled=false refuses COD at checkout (422 COD_VENDOR_NOT_ACCEPTED);
 * maxCashPerAgency caps how much of this vendor's COD cash one agency may hold un-remitted
 * (dispatch gate, 422 COD_AGENCY_LIMIT_EXCEEDED unless force). Separate from `policies`:
 * does NOT bump policy_version or pause agency connections.
 */
router.put('/profile/cod-terms', SELLER, requirePermission('delivery.manage'), VendorProfileController.setCodTerms);

/**
 * GET /api/vendor/profile/partial-payment
 *
 * Whether this vendor accepts orders paid part online and part in cash (2026-11-01). Default when
 * never set: { enabled: false, minPercent: null, updatedAt: null }.
 */
router.get('/profile/partial-payment', SELLER, requirePermission('store.edit'), VendorProfileController.getPartialPayment);

/**
 * PUT /api/vendor/profile/partial-payment
 *
 * Replace it. Body: { enabled: boolean, minPercent: integer 10..90 | null } (required when enabled).
 * Independent of COD terms: a vendor with COD off may still accept partial payment. Separate from
 * `policies`: does NOT bump policy_version or pause agency connections.
 */
router.put('/profile/partial-payment', SELLER, requirePermission('store.edit'), VendorProfileController.setPartialPayment);

/**
 * GET /api/vendor/profile/delivery-terms
 *
 * Who pays delivery for this shop's orders (ADR-A11). Default when never set:
 * { mode: 'always', freeAboveAmount: null, updatedAt: null } — the shop pays.
 */
router.get('/profile/delivery-terms', SELLER, requirePermission('delivery.manage'), VendorProfileController.getDeliveryTerms);

/**
 * PUT /api/vendor/profile/delivery-terms
 *
 * Replace the shop's delivery terms. Body: { mode: 'always' | 'never' | 'above', freeAboveAmount?: number | null }.
 * freeAboveAmount (integer 1..100 000 000) is required with mode 'above' and must be null/absent
 * otherwise. Separate from `policies`: does NOT bump policy_version or pause agency connections.
 */
router.put('/profile/delivery-terms', SELLER, requirePermission('delivery.manage'), VendorProfileController.setDeliveryTerms);

// ─── Onboarding ───────────────────────────────────────────────────────────────

/**
 * GET /api/vendor/onboarding/status
 * Rich onboarding status: steps[], progressPercent, completedFields, warnings.
 * Frontend uses this to render the step indicator and route to the correct screen.
 */
router.get('/onboarding/status', BOTH, requirePermission.personal(), VendorProfileController.getOnboardingStatus);

/**
 * PUT /api/vendor/onboarding/basic-setup
 * Step 1 (Required): country, timezone, payout_details
 * Optional: { version } for optimistic concurrency
 */
router.put('/onboarding/basic-setup', SELLER, requirePermission.ownerOnly(), requireOnboardingPhone, VendorProfileController.completeBasicSetup);

/**
 * PUT /api/vendor/onboarding/delivery-linking
 * Step 2 (Optional/Skippable): { skip?: boolean, default_delivery_agency_id? }
 * Optional: { version } for optimistic concurrency
 */
router.put('/onboarding/delivery-linking', SELLER, requirePermission('delivery.manage'), requireOnboardingPhone, VendorProfileController.completeDeliveryLinking);

/**
 * PUT /api/vendor/onboarding/branding
 * Step 3 (Optional/Skippable): { skip?: boolean, branding?, business_addresses? }
 * Optional: { version } for optimistic concurrency
 */
router.put('/onboarding/branding', SELLER, requirePermission('store.edit'), requireOnboardingPhone, VendorProfileController.completeBrandingSetup);

/**
 * PUT /api/vendor/onboarding/policy-setup
 * Step 4 (Optional/Skippable): { skip?: boolean, return_policy?, cancellation_policy?, support_policy? }
 * Optional: { version } for optimistic concurrency
 */
router.put('/onboarding/policy-setup', SELLER, requirePermission('store.edit'), requireOnboardingPhone, VendorProfileController.completePolicySetup);

/**
 * POST /api/vendor/profile/policy-documents
 * Upload 1-2 supporting PDF documents (max 5MB each, field name "documents").
 * Standalone upload path, unrelated to the product/ticket media pipeline.
 * Returns public URLs to submit via `policies.documents` on the policy-setup
 * or profile-update endpoints.
 */
router.post('/profile/policy-documents', SELLER, requirePermission('store.edit'), uploadVendorPolicyDocuments, VendorProfileController.uploadPolicyDocuments);


/**
 * ==========================================
 * CALENDAR INTEGRATION
 * ==========================================
 */

/**
 * GET /api/vendor/calendar/status
 * Get calendar connection status for the vendor
 */
router.get('/calendar/status', SELLER, requirePermission('bookings.read'), VendorCalendarController.getStatus);

/**
 * POST /api/vendor/calendar/connect
 * Initiate OAuth flow for connecting Google Calendar
 */
router.post('/calendar/connect', SELLER, requirePermission.ownerOnly(), VendorCalendarController.initiateConnect);

/**
 * POST /api/vendor/calendar/disconnect
 * Disconnect Google Calendar
 */
router.post('/calendar/disconnect', SELLER, requirePermission.ownerOnly(), VendorCalendarController.disconnect);

/**
 * ==========================================
 * ORDER MANAGEMENT
 * ==========================================
 */

/**
 * GET /api/vendor/orders
 * List vendor orders with filters and pagination
 */
router.get('/orders', SELLER, requirePermission('orders.read'), VendorOrderController.listOrders);

/**
 * Location scope on every `/orders/:id…` route (TEAM-ACCOUNTS-PLAN WP-6): a location-limited
 * team member reaching an order none of whose parts is at their locations gets the order's
 * existing 404. PATH-SCOPED on purpose — this router is mounted at bare `/vendor`, so a bare
 * `router.use` would run for every later `/vendor/*` mount. A non-id segment (`/orders/bulk/…`)
 * passes through; the owner passes at once. Digital entitlements live in the "online &
 * services" bucket (Q-2).
 */
router.use('/orders/:id', orderParamInScope);
router.use('/entitlements/:id', requireUnlocatedScope(ERROR_CODES.DIGITAL_ENTITLEMENT_NOT_FOUND));

/**
 * POST /api/vendor/orders/bulk/status
 * Bulk-update fulfillment status for many orders at once. Each order is
 * validated independently — partial success is expected, see api-doc.
 *
 * NOTE: registered ABOVE the /orders/:id/... routes below. POST /orders/:id/dispatch
 * shares its path shape with POST /orders/bulk/dispatch — if the bulk routes were
 * registered after the :id routes, Express would match "bulk" as the :id value and
 * the bulk handler would never be reached.
 */
router.post('/orders/bulk/status', SELLER, requirePermission('orders.manage'), VendorOrderController.bulkUpdateFulfillmentStatus);

/**
 * POST /api/vendor/orders/bulk/dispatch
 * Bulk-dispatch many paid physical orders to their delivery agency/agencies.
 */
router.post('/orders/bulk/dispatch', SELLER, requirePermission('orders.manage'), VendorOrderController.bulkDispatchToAgency);

/**
 * GET /api/vendor/orders/:id
 * Get order details
 */
router.get('/orders/:id', SELLER, requirePermission('orders.read'), VendorOrderController.getOrderDetails);

/**
 * PATCH /api/vendor/orders/:id/status
 * Update fulfillment status
 */
router.patch('/orders/:id/status', SELLER, requirePermission('orders.manage'), VendorOrderController.updateFulfillmentStatus);

/**
 * POST /api/vendor/orders/:id/parts/:partId/confirm
 * POST /api/vendor/orders/:id/parts/:partId/cannot-fulfil   { reason }
 * Each LOCATION answers its own part of an order (TEAM-ACCOUNTS-PLAN WP-6, Q-1b). The last
 * part's confirm moves the order to processing through the status change above.
 */
router.post('/orders/:id/parts/:partId/confirm', SELLER, requirePermission('orders.manage'), VendorOrderController.confirmPart);
router.post('/orders/:id/parts/:partId/cannot-fulfil', SELLER, requirePermission('orders.manage'), VendorOrderController.cannotFulfilPart);

/**
 * POST /api/vendor/orders/:id/dispatch
 * Explicitly dispatch a reviewed, paid order to its delivery agency (advances
 * pending shipments to assigned — the vendor's manual review/approval gate).
 */
router.post('/orders/:id/dispatch', SELLER, requirePermission('orders.manage'), VendorOrderController.dispatchToAgency);

/**
 * GET /api/vendor/orders/:id/timeline
 * Get order timeline (audit trail)
 */
router.get('/orders/:id/timeline', SELLER, requirePermission('orders.read'), VendorOrderController.getTimeline);

/**
 * POST /api/vendor/orders/:id/notes
 * Add vendor-internal note
 */
router.post('/orders/:id/notes', SELLER, requirePermission('orders.manage'), VendorOrderController.addNote);

/**
 * GET /api/vendor/orders/:id/notes
 * Get vendor-internal notes
 */
router.get('/orders/:id/notes', SELLER, requirePermission('orders.read'), VendorOrderController.getNotes);

/**
 * GET /api/vendor/orders/:id/notes/:noteId
 * Get a single vendor-internal note by ID (useful when following a timeline noteId reference)
 */
router.get('/orders/:id/notes/:noteId', SELLER, requirePermission('orders.read'), VendorOrderController.getNote);

/**
 * PATCH /api/vendor/orders/:id/delivery-agency
 * Update delivery agency for physical order (NEW: Phase 1)
 */
router.patch('/orders/:id/delivery-agency', SELLER, requirePermission('orders.manage'), VendorOrderController.updateDeliveryAgency);

/**
 * GET /api/vendor/orders/:id/refund-eligibility
 * Check whether the order can be refunded (vendor return policy + order state)
 */
router.get('/orders/:id/refund-eligibility', SELLER, requirePermission('orders.read'), VendorOrderController.getRefundEligibility);

/**
 * Delivery-fee proposals (modules/delivery-fee-proposals) — an agency (or its agent)
 * proposing a different delivery fee for one shipment of this order. The vendor pays the
 * fee out of their net, so every change needs the vendor's answer. See
 * api-doc/vendor/delivery-fee-proposals.md.
 *   GET  /api/vendor/delivery-fee-proposals?status=pending      — the inbox, across orders
 *   GET  /api/vendor/orders/:id/delivery-fee-proposals
 *   POST /api/vendor/orders/:id/delivery-fee-proposals/:proposalId/approve
 *   POST /api/vendor/orders/:id/delivery-fee-proposals/:proposalId/reject   { note? }
 */
router.get('/delivery-fee-proposals', SELLER, requirePermission('delivery.manage'), VendorDeliveryFeeProposalController.list);
router.get('/orders/:id/delivery-fee-proposals', SELLER, requirePermission('delivery.manage'), VendorDeliveryFeeProposalController.listForOrder);
router.post('/orders/:id/delivery-fee-proposals/:proposalId/approve', SELLER, requirePermission('delivery.manage'), VendorDeliveryFeeProposalController.approve);
router.post('/orders/:id/delivery-fee-proposals/:proposalId/reject', SELLER, requirePermission('delivery.manage'), VendorDeliveryFeeProposalController.reject);
// ADR-A11 D-10: take a change-agency difference on yourself (customer-paid orders only).
router.post('/orders/:id/delivery-fee-proposals/:proposalId/cover', SELLER, requirePermission('delivery.manage'), VendorDeliveryFeeProposalController.cover);
// 2026-10-14 — propose YOUR delivery fee to the agency on a parcel whose delivery you pay (higher
// or lower); the agency (or its agent, if allowed) answers, and pickup waits for that answer.
router.post('/orders/:id/shipments/:shipmentId/delivery-fee-proposals', SELLER, requirePermission('delivery.manage'), VendorPayerProposalController.propose);
router.patch('/orders/:id/delivery-fee-proposals/:proposalId', SELLER, requirePermission('delivery.manage'), VendorPayerProposalController.edit);
router.post('/orders/:id/delivery-fee-proposals/:proposalId/withdraw', SELLER, requirePermission('delivery.manage'), VendorPayerProposalController.withdraw);

/**
 * POST /api/vendor/orders/:id/refund
 * Action a refund on a paid, refundable order.
 * Body: { amount?, reason? } — amount defaults to the policy-computed maximum.
 */
router.post('/orders/:id/refund', SELLER, requirePermission('orders.refund'), VendorOrderController.refundOrder);

/**
 * GET /api/vendor/orders/:id/entitlements
 * Get digital entitlements for order (NEW: Phase 2)
 */
router.get('/orders/:id/entitlements', SELLER, requirePermission('orders.read'), VendorOrderController.getOrderEntitlements);

/**
 * POST /api/vendor/entitlements/:id/revoke
 * Revoke digital entitlement (NEW: Phase 2)
 */
router.post('/entitlements/:id/revoke', SELLER, requirePermission('orders.manage'), VendorOrderController.revokeEntitlement);

/**
 * POST /api/vendor/entitlements/:id/restore
 * Restore revoked digital entitlement (NEW: Phase 2)
 */
router.post('/entitlements/:id/restore', SELLER, requirePermission('orders.manage'), VendorOrderController.restoreEntitlement);

/**
 * ==========================================
 * CUSTOMER MANAGEMENT
 * ==========================================
 */

/**
 * Vendor-defined customer flags (customizable color-coded tags/groups).
 *
 * GET    /api/vendor/customer-flags        List flags
 * POST   /api/vendor/customer-flags        Create flag  { name, color, description? }
 * PATCH  /api/vendor/customer-flags/:id    Update flag  { name?, color?, description? }
 * DELETE /api/vendor/customer-flags/:id    Soft-delete flag (and detach from customers)
 */
// Flag and name writes need `customers.manage` (owner decision 2026-11-27); reads `customers.read`.
router.get('/customer-flags', SELLER, requirePermission('customers.read'), VendorCustomerController.listFlags);
router.post('/customer-flags', SELLER, requirePermission('customers.manage'), VendorCustomerController.createFlag);
router.patch('/customer-flags/:id', SELLER, requirePermission('customers.manage'), VendorCustomerController.updateFlag);
router.delete('/customer-flags/:id', SELLER, requirePermission('customers.manage'), VendorCustomerController.deleteFlag);

/**
 * Customers who have ordered from this vendor (derived from orders).
 *
 * GET   /api/vendor/customers              List customers  ?search=&flagId=&page=&limit=&sortBy=&sortOrder=
 * GET   /api/vendor/customers/:id          Customer detail (profile + stats + flags)
 * PATCH /api/vendor/customers/:id/name     Set/clear vendor-local name override  { displayName }
 * PUT   /api/vendor/customers/:id/flags    Replace the customer's assigned flags  { flagIds }
 *
 * To view a customer's orders, call GET /api/vendor/orders?customerId=:id
 */
router.get('/customers', SELLER, requirePermission('customers.read'), VendorCustomerController.listCustomers);
router.get('/customers/:id', SELLER, requirePermission('customers.read'), VendorCustomerController.getCustomerDetail);
router.patch('/customers/:id/name', SELLER, requirePermission('customers.manage'), VendorCustomerController.updateCustomerName);
router.put('/customers/:id/flags', SELLER, requirePermission('customers.manage'), VendorCustomerController.setCustomerFlags);

/**
 * GET /api/vendor/product-reviews   Reviews customers wrote about this seller's products
 *                                    ?productId=&rating=1..5&page=&limit=
 *
 * TEAM-ACCOUNTS-PLAN WP-8 (owner decision O-7). Published rows only, no author identity; a
 * location-limited member sees the products currently at their locations. Not under `/reviews`:
 * that prefix is the reviews router's (the ratings a vendor GIVES deliveries).
 */
router.get('/product-reviews', SELLER, requirePermission('reviews.reply'), VendorProductReviewController.list);

/**
 * ==========================================
 * NOTIFICATIONS & PREFERENCES
 * ==========================================
 */

/**
 * GET /api/vendor/notifications
 * List vendor notifications with filters and pagination
 */
router.get('/notifications', BOTH, requirePermission.personal(), VendorNotificationController.listNotifications);

/**
 * PATCH /api/vendor/notifications/:id/read
 * Mark single notification as read
 */
router.patch('/notifications/:id/read', BOTH, requirePermission.personal(), VendorNotificationController.markAsRead);

/**
 * POST /api/vendor/notifications/read-all
 * Bulk mark all notifications as read
 */
router.post('/notifications/read-all', BOTH, requirePermission.personal(), VendorNotificationController.markAllAsRead);

/**
 * GET /api/vendor/notification-preferences
 * Get vendor notification preferences
 */
router.get('/notification-preferences', BOTH, requirePermission.personal(), VendorNotificationController.getPreferences);

/**
 * PATCH /api/vendor/notification-preferences
 * Update vendor notification preferences
 */
// The business's secondary channel is the OWNER's choice; staff must not change it (§ 7).
router.patch('/notification-preferences', BOTH, requirePermission.ownerOnly(), VendorNotificationController.updatePreferences);

/**
 * POST /api/vendor/devices
 * Register/refresh an FCM device token for push notifications
 */
router.post('/devices', BOTH, requirePermission.personal(), DeviceTokenController.register);

/**
 * DELETE /api/vendor/devices
 * Unregister an FCM device token (e.g. on logout)
 */
router.delete('/devices', BOTH, requirePermission.personal(), DeviceTokenController.unregister);

/**
 * ==========================================
 * ANALYTICS
 * ==========================================
 */

import { vendorAnalyticsRouter } from '../vendors/routes/vendor-analytics.routes';
router.use('/analytics', vendorAnalyticsRouter);

export default router;
