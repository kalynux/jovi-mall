import { Router } from 'express';
import { requireOnboardingPhone } from '../../../api/middlewares/onboarding-phone.middleware';
import { requireAuth, requireRole } from '../../../api/middlewares/auth.middleware';
import { requireVendorKind } from '../../../api/middlewares/vendor-kind.middleware';
import { requirePermission } from '../../../api/middlewares/team-permission.middleware';
import { VendorListingController } from '../controllers/vendor-listing.controller';
import { PublicReviewController } from '../../reviews/controllers/public-review.controller';
import { emptyPageWithPages, requireUnlocatedScope } from '../../team/services/team-scope-context.service';
import { ERROR_CODES } from '../../../core/error-codes';

/**
 * `/api/vendor/listings` — a service provider's listings (SERVICE-LISTINGS-PLAN § C-3).
 *
 * Mounted at its OWN prefix, so a router-level `requireVendorKind('provider')` is safe here: it
 * runs only for requests entering `/vendor/listings`, never for a later `/vendor/*` mount (the
 * trap § C-1 describes is specific to the three routers mounted at bare `/vendor`). A seller
 * reaching this surface gets `403 AUTH_VENDOR_KIND_FORBIDDEN`.
 */
const router = Router();
router.use(requireAuth);
router.use(requireRole(['vendor']));
router.use(requireVendorKind('provider'));
// Location scope (TEAM-ACCOUNTS-PLAN WP-6, Q-2): listings are "online & services". A
// location-limited member without that location gets an empty list and 404 on any listing.
router.use(requireUnlocatedScope(ERROR_CODES.LISTING_NOT_FOUND, { '/': emptyPageWithPages }));

// Team permission (TEAM-ACCOUNTS-PLAN WP-1): `listings.manage` (there is no listings.read key);
// the listing's reviews are the reviews family's `reviews.reply`.
router.get('/', requirePermission('listings.manage'), VendorListingController.list);
router.post('/', requirePermission('listings.manage'), VendorListingController.create);
router.get('/:id', requirePermission('listings.manage'), VendorListingController.get);
router.patch('/:id', requirePermission('listings.manage'), VendorListingController.update);
router.post('/:id/submit', requirePermission('listings.manage'), requireOnboardingPhone, VendorListingController.submit);
router.post('/:id/withdraw', requirePermission('listings.manage'), VendorListingController.withdraw);
router.delete('/:id/revision', requirePermission('listings.manage'), VendorListingController.discardRevision);
router.post('/:id/archive', requirePermission('listings.manage'), VendorListingController.archive);
// The provider's reviews of their own listing, any status (owner RS-12, 2026-11-08). The rows and
// the rating are the reviews module's; this router only lends it the provider guards above.
router.get('/:id/reviews', requirePermission('reviews.reply'), PublicReviewController.listForOwnListing);

export default router;
