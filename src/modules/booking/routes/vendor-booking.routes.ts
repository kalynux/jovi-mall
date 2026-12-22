import { Router } from 'express';
import { requireAuth, requireRole } from '../../../api/middlewares/auth.middleware';
import { requireVendorKind } from '../../../api/middlewares/vendor-kind.middleware';
import { requirePermission } from '../../../api/middlewares/team-permission.middleware';
import { VendorBookingController } from '../controllers/vendor-booking.controller';
import { emptyPageWithTotalPages, requireUnlocatedScope } from '../../team/services/team-scope-context.service';
import { ERROR_CODES } from '../../../core/error-codes';

const router = Router();

// Apply authentication & vendor role guard to all routes below
router.use(requireAuth);
router.use(requireRole(['vendor']));
// Vendor kind (SERVICE-LISTINGS-PLAN § C-1): SELLER — bookings belong to bookable service PRODUCTS, which a provider has none of (L-2).
router.use(requireVendorKind('seller'));
// Location scope (TEAM-ACCOUNTS-PLAN WP-6, Q-2): bookings belong to the "online & services"
// location. A location-limited member without it sees an empty list and empty calendar, and
// 404 BOOKING_NOT_FOUND on any booking. Safe as router-level: this router has its own prefix.
router.use(requireUnlocatedScope(ERROR_CODES.BOOKING_NOT_FOUND, {
    '/': emptyPageWithTotalPages,
    '/calendar': (_req, res) => { res.json({ success: true, data: [], meta: { timezone: null } }); },
}));

/**
 * BOOKING LISTING & VIEWS
 *
 * IMPORTANT: /bookings/calendar MUST be declared before /bookings/:id
 * to prevent Express treating 'calendar' as a dynamic :id param.
 */

/**
 * GET /api/vendor/bookings/calendar
 * Calendar-grouped view of bookings for a date range.
 * Query: startDate (ISO, required), endDate (ISO, required). Max range: 90 days.
 */
router.get('/calendar', requirePermission('bookings.read'), VendorBookingController.getCalendarView);

/**
 * GET /api/vendor/bookings
 * List vendor bookings with filtering and pagination.
 * Query: status, paymentStatus, productId, startDate, endDate, page, limit.
 */
router.get('/', requirePermission('bookings.read'), VendorBookingController.listBookings);

/**
 * GET /api/vendor/bookings/:id
 * Get a single booking by ID.
 */
router.get('/:id', requirePermission('bookings.read'), VendorBookingController.getBooking);

/**
 * BOOKING MUTATIONS
 */

/**
 * PATCH /api/vendor/bookings/:id/status
 * Transition booking status (state machine enforced, with calendar sync).
 * Body: { status: 'pending' | 'confirmed' | 'completed' | 'no-show' | 'cancelled' }
 */
router.patch('/:id/status', requirePermission('bookings.manage'), VendorBookingController.updateBookingStatus);

/**
 * PATCH /api/vendor/bookings/:id/access
 * Change this booking's meeting link / instructions / reveal margin — this booking only.
 * Body: { instructions?: string|null, meetingUrl?: https-url|null, revealMinutesBefore?: 0–1440 }
 * 409 BOOKING_ACCESS_NOT_EDITABLE on a cancelled, completed or no-show booking.
 */
router.patch('/:id/access', requirePermission('bookings.manage'), VendorBookingController.updateBookingAccess);

/**
 * POST /api/vendor/bookings/:id/complete
 * Mark a service appointment completed and settle its final price (recomputed from the
 * actual elapsed duration, or a flat fixedPrice).
 * Body (all optional): { actualEndAt?: ISO, additionalMinutes?: number, fixedPrice?: number }
 */
router.post('/:id/complete', requirePermission('bookings.manage'), VendorBookingController.completeBooking);

/**
 * PATCH /api/vendor/bookings/:id/payment-status
 * Mark a cash booking as paid.
 * Rules: paymentMethod must be 'cash' or unset, booking must be unpaid.
 */
router.patch('/:id/payment-status', requirePermission('bookings.manage'), VendorBookingController.markAsPaid);

/**
 * POST /api/vendor/bookings/:id/settle-balance
 * Record the completion balance as collected in cash.
 * Body (optional): { amount?: number } — defaults to the whole outstanding balance.
 * Distinct from /payment-status, which settles the ORIGINAL price.
 */
router.post('/:id/settle-balance', requirePermission('bookings.manage'), VendorBookingController.settleBalanceByCash);

/**
 * POST /api/vendor/bookings/:id/slot-hold
 * Hold any time this shop's own rule allows — same length as the appointment, in the future,
 * free — so it can then be rescheduled onto it. Published opening hours are NOT consulted; that
 * is what this door is for, and it is why the storefront's lock route cannot serve it.
 * Body: { slotId: string }
 */
router.post('/:id/slot-hold', requirePermission('bookings.manage'), VendorBookingController.holdSlot);

/**
 * PATCH /api/vendor/bookings/:id/reschedule
 * Reschedule to a new slot. The vendor must have locked the slot first — inside published hours
 * through the storefront's lock route, or anywhere the shop rule allows through /slot-hold above.
 * Body: { newSlotId: string }
 * Eligibility: pending or confirmed bookings only.
 */
router.patch('/:id/reschedule', requirePermission('bookings.manage'), VendorBookingController.rescheduleBooking);

/**
 * ⚠ Since 2026-10-26 the reschedule above PROPOSES rather than moves (owner decision D-9): the
 * customer accepts or declines, and with no answer by the original start the original time stands.
 *
 * POST   /api/vendor/bookings/:id/reschedule-proposal/accept   — accept a CUSTOMER's request (manual-mode services)
 * POST   /api/vendor/bookings/:id/reschedule-proposal/decline  — decline it; the original time stands
 * DELETE /api/vendor/bookings/:id/reschedule-proposal          — withdraw the shop's own proposal
 */
router.post('/:id/reschedule-proposal/accept', requirePermission('bookings.manage'), VendorBookingController.acceptProposal);
router.post('/:id/reschedule-proposal/decline', requirePermission('bookings.manage'), VendorBookingController.declineProposal);
router.delete('/:id/reschedule-proposal', requirePermission('bookings.manage'), VendorBookingController.withdrawProposal);

/**
 * POST   /api/vendor/bookings/:id/price-proposal — propose a different price before approving.
 *        Body: { price }, above what the customer booked at. Manual services only.
 * DELETE /api/vendor/bookings/:id/price-proposal — withdraw it.
 * 422 BOOKING_PRICE_BELOW_FLOOR · 409 BOOKING_PRICE_NOT_PROPOSABLE · 404 BOOKING_PRICE_PROPOSAL_NOT_FOUND
 */
router.post('/:id/price-proposal', requirePermission('bookings.manage'), VendorBookingController.proposePrice);
router.delete('/:id/price-proposal', requirePermission('bookings.manage'), VendorBookingController.withdrawPrice);

/**
 * POST /api/vendor/bookings/:id/reminder
 * Send the customer the shop's one reminder for this appointment. No body: the message is fixed.
 * 409 BOOKING_REMINDER_ALREADY_SENT · 409 BOOKING_REMINDER_NOT_APPLICABLE
 */
router.post('/:id/reminder', requirePermission('bookings.manage'), VendorBookingController.sendReminder);

/**
 * POST /api/vendor/bookings/:id/cancel
 * Cancel a booking with an optional reason.
 * Returns 409 on double-cancel or terminal state.
 * Body: { reason?: string }
 */
router.post('/:id/cancel', requirePermission('bookings.manage'), VendorBookingController.cancelBooking);

export default router;
