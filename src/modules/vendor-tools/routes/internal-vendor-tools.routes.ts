import { Router } from 'express';
import { requireVendorToolsToken } from '../middlewares/vendor-tools-token.middleware';
import { InternalVendorToolsController } from '../controllers/internal-vendor-tools.controller';

/**
 * Internal Vendor Tools API — mounted at `/api/internal/vendor-tools`.
 *
 * The caller is Vendor Tools (the WhatsApp assistant service, its n8n workflows). Contract:
 * `api-doc/n8n/vendor-tools/README.md`.
 *
 * ── Its own credential, and why ───────────────────────────────────────────────
 * `VENDOR_TOOLS_SERVICE_TOKEN`, not `INTERNAL_SERVICE_TOKEN`. `/alerts` puts words into any
 * account's app and phone by phone number, and those words are a vendor's group messages. A
 * leak of geo-tracker's or the vectoriser's secret must not open that, nor the reverse.
 *
 * ── POST everywhere ─────────────────────────────────────────────────────────
 * Even the read (`/products`): its key is a person's phone number, and a query string is
 * written into every access log. Same reason as the bot surface.
 *
 * ── Not on the maintenance-mode exemption list ───────────────────────────────
 * Refusing these during a window delays alerts (the Notify worker retries) and the product
 * refresh; nobody's real-time service stops.
 */
const router = Router();

router.use(requireVendorToolsToken);

/** Body: `NotifyAlertSchema`. → `{ status: 'delivered', app, alert, pushed, repeat } | { status: 'no_account' } | { status: 'not_verified', need: 'activate_vendor' | 'write_to_bot' }` */
router.post('/alerts', InternalVendorToolsController.deliverAlert);

/** Body: `{ ids: number[], reason?: 'done' | 'expired' }` → `{ closed }` */
router.post('/alerts/close', InternalVendorToolsController.closeAlerts);

/** Body: `{ phone }` → `{ status: 'ok', store, products, total } | { status: 'no_account' | 'not_vendor' | 'no_store' } | { status: 'not_verified', need }` */
router.post('/products', InternalVendorToolsController.products);

/**
 * Body: `{ phone, refs: string[1..5] }` → `{ status: 'ok', products, missing } | { status: 'no_account' | 'not_vendor' | 'no_store' } | { status: 'not_verified', need }`
 * The products the assistant was asked about, in full. Only the phone's own store: any other ref is `missing`.
 */
router.post('/products/details', InternalVendorToolsController.productDetails);

export default router;
