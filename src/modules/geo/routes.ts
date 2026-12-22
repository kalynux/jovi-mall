import { Router } from 'express';
import { requireAuth } from '../../api/middlewares/auth.middleware';
import { requirePermission } from '../../api/middlewares/team-permission.middleware';
import { GeoController } from './controllers/geo.controller';

/**
 * Geocoding routes — the address-search workflow shared by every role. Any
 * signed-in user (customer, vendor, agency, agent, admin) can search for an
 * address to attach to their profile/order, so this is gated on auth only, not
 * on a specific role.
 */
const router = Router();

router.use(requireAuth);

/** GET /api/geo/search — free-form text → candidate locations. */
// Team permission (TEAM-ACCOUNTS-PLAN WP-1): personal — a lookup that reads and writes no
// business data; the editor that SAVES the address is what its permission guards.
router.get('/search', requirePermission.personal(), GeoController.search);

/** GET /api/geo/reverse — coordinate → best-matching address. */
router.get('/reverse', requirePermission.personal(), GeoController.reverse);

export default router;
