import { Router } from 'express';
import { requireAuth, requireRole } from '../../../api/middlewares/auth.middleware';
import { requireVendorKind } from '../../../api/middlewares/vendor-kind.middleware';
import { requirePermission } from '../../../api/middlewares/team-permission.middleware';
import { VendorLeadController } from '../controllers/vendor-lead.controller';
import { emptyPageWithPages, requireUnlocatedScope } from '../../team/services/team-scope-context.service';
import { ERROR_CODES } from '../../../core/error-codes';

/**
 * A provider's leads (SERVICE-LISTINGS-PLAN § C-3, walk-order steps 6, 7 and 9).
 *
 *   GET  /api/vendor/leads                    masked list, newest first
 *   POST /api/vendor/leads/:leadId/call-me    the call-me template
 *   POST /api/vendor/leads/:leadId/message    free text, window-aware
 *   POST /api/vendor/leads/:leadId/report     one LISTING_LEAD_REPORT ticket (L-31)
 *
 * Mounted by the lead in wave 0 at its OWN prefix, so the router-level provider guard is safe
 * (it never runs for another `/vendor/*` mount). The messaging builder fills it.
 */
const router = Router();
router.use(requireAuth);
router.use(requireRole(['vendor']));
// Vendor kind (SERVICE-LISTINGS-PLAN § C-1): PROVIDER — leads are a provider's.
router.use(requireVendorKind('provider'));
// Location scope (TEAM-ACCOUNTS-PLAN WP-6, Q-2): leads are "online & services". A
// location-limited member without that location gets an empty list and 404 on any lead.
router.use(requireUnlocatedScope(ERROR_CODES.LISTING_LEAD_NOT_FOUND, { '/': emptyPageWithPages }));

// Team permission (TEAM-ACCOUNTS-PLAN WP-1): `leads.read` — § 3.2 puts the leads AND the lead
// reports under it, and there is no leads.manage key.
router.get('/', requirePermission('leads.read'), VendorLeadController.list);
router.post('/:leadId/call-me', requirePermission('leads.read'), VendorLeadController.callMe);
router.post('/:leadId/message', requirePermission('leads.read'), VendorLeadController.message);
router.post('/:leadId/report', requirePermission('leads.read'), VendorLeadController.report);

export default router;
