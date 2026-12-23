import { Router } from 'express';
import { requireAuth, requireRole } from '../../api/middlewares/auth.middleware';
import { requireVendorKind } from '../../api/middlewares/vendor-kind.middleware';
import { requirePermission } from '../../api/middlewares/team-permission.middleware';
import { StoreProfileController } from './controller/store-profile.controller';

const router = Router();

/**
 * Store Profile Routes
 * 
 * All routes require authentication and vendor role.
 * Vendor can only access/modify their own store.
 * 
 * CRITICAL: No storeId in routes. Identity flow: token → vendor → store.
 */

// Apply authentication to all routes
router.use(requireAuth);
router.use(requireRole(['vendor']));
// Vendor kind (SERVICE-LISTINGS-PLAN § C-1): SELLER — a provider has NO store (L-2) — the store page is what would publish their contacts.
router.use(requireVendorKind('seller'));

/**
 * GET /api/vendor/store
 * 
 * Get authenticated vendor's store profile
 *
 * Every member of the shop may READ it (`personal()`, owner decision 2026-12-23): the name and
 * logo are what every staff screen shows, and the payload is the public store page's data only.
 * EDITING (both PATCHes below) stays `store.edit`.
 */
router.get('/', requirePermission.personal(), StoreProfileController.getStore);

/**
 * PATCH /api/vendor/store
 * 
 * Update authenticated vendor's store profile
 * 
 * Body: {
 *   name?, logoFileId?, bannerFileId?, description?,
 *   supportEmail?, supportPhone?, supportWhatsapp?,
 *   version
 * }
 * logoFileId/bannerFileId are ids of files uploaded via POST /api/files/upload
 * ('' or null clears the slot). The response returns the resolved `logo`/`banner`
 * file objects ({ id, key, url, mimeType, size, originalName } | null).
 *
 * NOT allowed: slug (immutable). Addresses/country live on the vendor
 * profile (business_addresses + set-once country), not on the store.
 */
router.patch('/', requirePermission('store.edit'), StoreProfileController.updateStore);

/**
 * PATCH /api/vendor/store/status
 * 
 * Toggle store vacation mode
 * 
 * Body: { isOpen, version }
 */
router.patch('/status', requirePermission('store.edit'), StoreProfileController.updateStoreStatus);

export default router;
