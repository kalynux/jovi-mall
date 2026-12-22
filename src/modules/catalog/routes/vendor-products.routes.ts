import { Router } from 'express';
import { requireAuth, requireRole } from '../../../api/middlewares/auth.middleware';
import { requireVendorKind } from '../../../api/middlewares/vendor-kind.middleware';
import { requirePermission } from '../../../api/middlewares/team-permission.middleware';
import { uploadSingle } from '../../../api/middlewares/upload.middleware';
import { VendorProductController } from '../controllers/vendor-product.controller';
import { VendorProductShareController } from '../controllers/vendor-product-share.controller';
import { VendorSimpleProductController } from '../controllers/vendor-simple-product.controller';
import { VendorDigitalAssetController } from '../controllers/vendor-digital-asset.controller';
import { VendorServiceCalendarController } from '../controllers/vendor-service-calendar.controller';
import { requireProductEditable } from '../middlewares/require-product-editable.middleware';
import { productParamInScope, requireUnlocatedScope } from '../../team/services/team-scope-context.service';
import { ERROR_CODES } from '../../../core/error-codes';

const router = Router();

/**
 * Vendor Product Management Routes
 * 
 * All routes require authentication and vendor role.
 * Vendor can only access/modify their own products.
 * 
 * CRITICAL: No productId-based access control needed in routes.
 * Identity flow: token → vendor → products (filtered by vendorId in services)
 */

// Apply authentication to all routes
router.use(requireAuth);
router.use(requireRole(['vendor']));
// Vendor kind (SERVICE-LISTINGS-PLAN § C-1): SELLER — products are sold through Wi-Mall; a provider publishes listings instead (L-3).
router.use(requireVendorKind('seller'));

/**
 * Location scope (TEAM-ACCOUNTS-PLAN WP-6). A location-limited team member reaching a product
 * collected from a place outside their locations gets `404 CATALOG_PRODUCT_NOT_FOUND` — on
 * EVERY `:id` / `:productId` route of this router (detail, edit, status, archive, delete,
 * variants, options, digital assets, shipping, share, vectorisation, availability rules,
 * calendar status, simple mode), before the route runs. `router.param` fires only for routes
 * that declare the parameter, so the list and bulk routes (scoped in their controllers) and
 * `/availability-rules/:ruleId` are untouched. A rule belongs to a SERVICE product, which is in
 * the "online & services" bucket (Q-2). The owner passes at once.
 */
router.param('id', productParamInScope);
router.param('productId', productParamInScope);
router.param('ruleId', (req, res, next) =>
    requireUnlocatedScope(ERROR_CODES.AVAILABILITY_RULE_NOT_FOUND, {}, 'Availability rule not found')(req, res, next));

/**
 * ==========================================
 * PRODUCT CRUD OPERATIONS
 * ==========================================
 */

/**
 * GET /api/vendor/products
 * List products with filters, search, and sorting
 * 
 * Query params:
 * - type: physical | digital | service
 * - status: draft | active | archived
 * - q: search text
 * - sortBy: createdAt | updatedAt | title
 * - sortOrder: asc | desc
 * - page: number
 * - limit: number
 */
router.get('/', requirePermission('catalog.read'), VendorProductController.listProducts);

/**
 * POST /api/vendor/products
 * Create a new product (starts in draft status)
 * 
 * Body: {
 *   type,
 *   title,
 *   description?,
 *   seoTitle?,
 *   seoDescription?,
 *   digitalConfig?,
 *   serviceConfig?
 * }
 */
router.post('/', requirePermission('catalog.manage'), VendorProductController.createProduct);

/**
 * ==========================================
 * SIMPLE MODE
 * ==========================================
 *
 * One-shot editor for a physical product with a single price and no options —
 * the corner-shop case, where the six-step flow above is all overhead. Creates
 * the product, its lone variant and its delivery config in one transaction,
 * then attempts to publish; an incomplete delivery setup leaves it as a draft
 * with the blockers listed rather than failing the call.
 *
 * Products created here carry `mode: 'simple'`, which locks them to exactly one
 * variant and zero options until POST /:id/convert-to-advanced is called.
 * See api-doc/vendor/simple-products.md.
 *
 * Declared before '/:id/...' routes: '/simple' is a literal single segment and
 * would otherwise be a candidate for the ':id' parameter on any same-shape route.
 */
router.post('/simple', requirePermission('catalog.manage'), VendorSimpleProductController.createSimpleProduct);

/**
 * PATCH /api/vendor/products/:id/simple
 * Edit a simple product and its single variant from one flat body.
 * 409 CATALOG_PRODUCT_NOT_SIMPLE_MODE on an advanced product.
 */
router.patch('/:id/simple', requirePermission('catalog.manage'), requireProductEditable, VendorSimpleProductController.updateSimpleProduct);

/**
 * POST /api/vendor/products/:id/convert-to-advanced
 * Unlock the full variant/option API for a simple product. Idempotent, one-way.
 */
router.post('/:id/convert-to-advanced', requirePermission('catalog.manage'), requireProductEditable, VendorSimpleProductController.convertToAdvanced);

/**
 * GET /api/vendor/products/:id
 * Get a single product
 */
router.get('/:id', requirePermission('catalog.read'), VendorProductController.getProduct);

/**
 * PATCH /api/vendor/products/:id
 * Update a product
 * 
 * Body: {
 *   title?,
 *   description?,
 *   images?, // NOTE: Full array replacement
 *   seoTitle?,
 *   seoDescription?,
 *   digitalConfig?,
 *   serviceConfig?
 * }
 */
router.patch('/:id', requirePermission('catalog.manage'), requireProductEditable, VendorProductController.updateProduct);

/**
 * PATCH /api/vendor/products/:id/status
 * Change product status
 *
 * Body: { status }
 *
 * Validation rules:
 * - Cannot activate digital product without asset
 * - Cannot activate service product without duration
 */
router.patch('/:id/status', requirePermission('catalog.manage'), requireProductEditable, VendorProductController.changeStatus);

/**
 * PATCH /api/vendor/products/:id/default-variant
 * Set the default variant for display and pricing
 *
 * Body: { variantId: string }
 *
 * The default variant is auto-set to the first created variant.
 * Use this endpoint to manually reassign it.
 */
router.patch('/:id/default-variant', requirePermission('catalog.manage'), requireProductEditable, VendorProductController.setDefaultVariant);

/**
 * POST /api/vendor/products/:id/duplicate
 * Duplicate a product
 * 
 * Creates a copy with:
 * - status = draft
 * - title = "Original title (copy)"
 * - slug = intelligent collision prevention (original-slug-copy, -copy-2, etc.)
 */
router.post('/:id/duplicate', requirePermission('catalog.manage'), requireProductEditable, VendorProductController.duplicateProduct);

/**
 * POST /:id/share — body `{ channel: 'whatsapp' | 'telegram' }`.
 *
 * Sends the product, formatted for that chat app, to the vendor's OWN connected identity;
 * they forward it. There is deliberately no recipient field — neither channel can address
 * a stranger (WhatsApp needs an approved template outside its 24-hour window, Telegram
 * needs a `chat_id` that only exists once somebody has started the bot).
 *
 * Not behind `requireProductEditable`: sharing reads a product, it does not edit one, and
 * an `active` product is exactly the one a vendor wants to send.
 */
router.post('/:id/share', requirePermission('catalog.manage'), VendorProductShareController.share);

/**
 * DELETE /api/vendor/products/:id
 * Archive a product (soft delete)
 *
 * Sets status to 'archived'
 *
 * ⚠ This route ARCHIVES and must keep doing so. Every dashboard already calls it to mean
 * "archive"; giving it permanent-delete semantics would turn each of those buttons into an
 * irreversible delete. Permanent deletion is the separate route below.
 */
router.delete('/:id', requirePermission('catalog.manage'), requireProductEditable, VendorProductController.archiveProduct);

/**
 * DELETE /api/vendor/products/:id/permanent — body `{ confirm: true }`
 * Permanently delete an ARCHIVED product that was never ordered, booked, downloaded or
 * reviewed. Immediate: no soft delete, no retention window. 422
 * `CATALOG_PRODUCT_DELETE_BLOCKED` with every reason in `details.blockers[]` otherwise.
 *
 * Behind `requireProductEditable`: a vectorisation in flight would call back onto a
 * product that no longer exists.
 */
router.delete('/:id/permanent', requirePermission('catalog.manage'), requireProductEditable, VendorProductController.deleteProductPermanently);

/**
 * ==========================================
 * VECTORISATION (per product)
 * ==========================================
 */

/**
 * GET /api/vendor/products/:id/vectorisation/status
 * Read the current vectorisation snapshot for a product.
 */
router.get('/:id/vectorisation/status', requirePermission('catalog.read'), VendorProductController.getVectorisationStatus);

/**
 * PATCH /api/vendor/products/:id/vectorisation
 * Set the vectorisation opt-in state for quick toggles.
 *
 * Body: { enabled: boolean }
 *
 * Idempotent — passing the current state returns 200 with a no-op message.
 * For state changes that produce side effects, responds 202 and runs the
 * upstream call (enable→vectorise, disable→delete) after the response.
 *
 * Vendors can also toggle this field as part of PATCH /:id (the regular
 * product update); this dedicated route exists for quick toggles only.
 *
 * Blocked while vectorisationStatus === 'pending'.
 */
router.patch('/:id/vectorisation', requirePermission('catalog.manage'), requireProductEditable, VendorProductController.setVectorisation);

/**
 * POST /api/vendor/products/:id/vectorisation/retry
 * Resubmit the full payload to the vectoriser (fire-and-forget).
 *
 * Blocked while vectorisationStatus === 'pending'.
 */
router.post('/:id/vectorisation/retry', requirePermission('catalog.manage'), requireProductEditable, VendorProductController.retryVectorisation);

/**
 * ==========================================
 * BULK OPERATIONS
 * ==========================================
 */

/**
 * POST /api/vendor/products/bulk/archive
 * Bulk archive products
 * 
 * Body: {
 *   productIds: string[]
 * }
 */
router.post('/bulk/archive', requirePermission('catalog.manage'), VendorProductController.bulkArchive);

/**
 * POST /api/vendor/products/bulk/status
 * Bulk status change
 * 
 * Body: {
 *   productIds: string[],
 *   status: string
 * }
 * 
 * NOTE: Uses validation if status is 'active'
 */
router.post('/bulk/status', requirePermission('catalog.manage'), VendorProductController.bulkStatusChange);

/**
 * ==========================================
 * DIGITAL ASSET MANAGEMENT (per variant)
 * ==========================================
 * Assets are owned per-variant — a digital product can have up to 5 variants,
 * each with its own asset, price, SKU, name, maxDownloads, and expiresAfterDays.
 * A digital variant is `status: 'active'` iff it has an asset uploaded.
 */

/**
 * POST /api/vendor/products/:productId/variants/:variantId/digital/asset
 * Upload a digital asset for a specific variant.
 *
 * Multipart form-data with file field named "file".
 * Rejects if the variant already has an asset (use PUT to replace).
 * On success, the variant transitions to `status: 'active'`.
 */
router.post(
    '/:productId/variants/:variantId/digital/asset',
    requirePermission('catalog.manage'),
    requireProductEditable,
    uploadSingle,
    VendorDigitalAssetController.uploadAsset,
);

/**
 * PUT /api/vendor/products/:productId/variants/:variantId/digital/asset
 * Replace the existing digital asset on a variant. Old asset is deleted after
 * successful upload. The variant stays `status: 'active'`.
 */
router.put(
    '/:productId/variants/:variantId/digital/asset',
    requirePermission('catalog.manage'),
    requireProductEditable,
    uploadSingle,
    VendorDigitalAssetController.replaceAsset,
);

/**
 * DELETE /api/vendor/products/:productId/variants/:variantId/digital/asset
 * Remove the digital asset from a variant. The variant becomes `status: 'archived'`
 * (digital variants cannot be active without an asset).
 */
router.delete(
    '/:productId/variants/:variantId/digital/asset',
    requirePermission('catalog.manage'),
    requireProductEditable,
    VendorDigitalAssetController.removeAsset,
);

/**
 * PATCH /api/vendor/products/:productId/variants/:variantId/digital/config
 * Update download limits (maxDownloads, expiresAfterDays) for a variant.
 * Body: { maxDownloads?: number|null, expiresAfterDays?: number|null }
 */
router.patch(
    '/:productId/variants/:variantId/digital/config',
    requirePermission('catalog.manage'),
    requireProductEditable,
    VendorDigitalAssetController.updateDigitalConfig,
);

/**
 * ==========================================
 * VARIANT MANAGEMENT (Physical Products)
 * ==========================================
 */

import { VendorVariantController } from '../controllers/vendor-variant.controller';

/**
 * POST /api/vendor/products/:id/variants
 * Create a new variant
 * 
 * Body: {
 *   sku, price, compareAtPrice?, stock, isInfiniteStock,
 *   weight?, length?, width?, height?,
 *   optionValueIds?
 * }
 */
router.post('/:id/variants', requirePermission('catalog.manage'), requireProductEditable, VendorVariantController.createVariant);

/**
 * GET /api/vendor/products/:id/variants
 * List all variants for a product
 * 
 * Query: status?, page?, limit?
 */
router.get('/:id/variants', requirePermission('catalog.read'), VendorVariantController.listVariants);

/**
 * GET /api/vendor/products/:productId/variants/:variantId
 * Get a single variant
 */
router.get('/:productId/variants/:variantId', requirePermission('catalog.read'), VendorVariantController.getVariant);

/**
 * PATCH /api/vendor/products/:productId/variants/:variantId
 * Update a variant
 * 
 * Body: partial variant updates
 */
router.patch('/:productId/variants/:variantId', requirePermission('catalog.manage'), requireProductEditable, VendorVariantController.updateVariant);

/**
 * PATCH /api/vendor/products/:productId/variants/:variantId/service/config
 * Update the service variant's scheduling + peak-hours config (service products only).
 * Body: partial { durationMinutes?, bufferBeforeMinutes?, bufferAfterMinutes?, bookingMode?, peakHours?|null }
 */
router.patch(
    '/:productId/variants/:variantId/service/config',
    requirePermission('catalog.manage'),
    requireProductEditable,
    VendorVariantController.updateServiceConfig,
);

/**
 * PATCH /api/vendor/products/:productId/variants/:variantId/status
 * Toggle variant between active and archived (e.g. vendor temporarily disabling
 * a variant during a stock shortage). Activation enforces the same rules as
 * promoting the product to active (price > 0, digital variants require an asset).
 *
 * Body: { status: 'active' | 'archived' }
 */
router.patch(
    '/:productId/variants/:variantId/status',
    requirePermission('catalog.manage'),
    requireProductEditable,
    VendorVariantController.changeStatus,
);

/**
 * DELETE /api/vendor/products/:productId/variants/:variantId
 * Archive a variant (soft delete)
 */
router.delete('/:productId/variants/:variantId', requirePermission('catalog.manage'), requireProductEditable, VendorVariantController.archiveVariant);

/**
 * ==========================================
 * PRODUCT OPTIONS (Physical Products)
 * ==========================================
 */

import { VendorOptionController } from '../controllers/vendor-option.controller';

/**
 * POST /api/vendor/products/:productId/options
 * Create a new option for a product
 * 
 * Body: { name, position? }
 */
router.post('/:productId/options', requirePermission('catalog.manage'), requireProductEditable, VendorOptionController.createOption);

/**
 * GET /api/vendor/products/:productId/options
 * List all options for a product
 */
router.get('/:productId/options', requirePermission('catalog.read'), VendorOptionController.listOptions);

/**
 * PATCH /api/vendor/products/:productId/options/:optionId
 * Update an option
 * 
 * Body: { name?, position? }
 */
router.patch('/:productId/options/:optionId', requirePermission('catalog.manage'), requireProductEditable, VendorOptionController.updateOption);

/**
 * PUT /api/vendor/products/:productId/options/reorder
 * Reorder options
 * 
 * Body: { optionIds: string[] }
 */
router.put('/:productId/options/reorder', requirePermission('catalog.manage'), requireProductEditable, VendorOptionController.reorderOptions);

/**
 * DELETE /api/vendor/products/:productId/options/:optionId
 * Delete an option (cascade deletes its values)
 */
router.delete('/:productId/options/:optionId', requirePermission('catalog.manage'), requireProductEditable, VendorOptionController.deleteOption);

/**
 * POST /api/vendor/products/:productId/options/:optionId/values
 * Create a single option value
 * 
 * Body: { value }
 */
router.post('/:productId/options/:optionId/values', requirePermission('catalog.manage'), requireProductEditable, VendorOptionController.createOptionValue);

/**
 * POST /api/vendor/products/:productId/options/:optionId/values/bulk
 * Bulk create option values
 * 
 * Body: { values: string[] }
 */
router.post('/:productId/options/:optionId/values/bulk', requirePermission('catalog.manage'), requireProductEditable, VendorOptionController.bulkCreateOptionValues);

/**
 * GET /api/vendor/products/:productId/options/:optionId/values
 * List all values for an option
 */
router.get('/:productId/options/:optionId/values', requirePermission('catalog.read'), VendorOptionController.listOptionValues);

/**
 * PATCH /api/vendor/products/:productId/options/:optionId/values/:valueId
 * Rename an option value
 * 
 * Body: { value: "New Value" }
 * 
 * Safe operation — does not affect variant optionValueIds or optionSignature.
 */
router.patch('/:productId/options/:optionId/values/:valueId', requirePermission('catalog.manage'), requireProductEditable, VendorOptionController.updateOptionValue);

/**
 * DELETE /api/vendor/products/:productId/options/:optionId/values/:valueId
 * Delete an option value
 */
router.delete('/:productId/options/:optionId/values/:valueId', requirePermission('catalog.manage'), requireProductEditable, VendorOptionController.deleteOptionValue);


/**
 * ==========================================
 * SHIPPING CONFIGURATION (Physical Products)
 * ==========================================
 */

import { VendorShippingController } from '../controllers/vendor-shipping.controller';

/**
 * POST /api/vendor/products/:id/shipping
 * Create or update shipping configuration
 * 
 * Body: {
 *   weight, length, width, height, 
 *   originZipCode, handlingDays, shippingEnabled
 * }
 */
router.post('/:id/shipping', requirePermission('catalog.manage'), requireProductEditable, VendorShippingController.upsertShippingConfig);

/**
 * GET /api/vendor/products/:id/shipping
 * Get shipping configuration
 */
router.get('/:id/shipping', requirePermission('catalog.read'), VendorShippingController.getShippingConfig);

/**
 * DELETE /api/vendor/products/:id/shipping
 * Delete shipping configuration
 */
router.delete('/:id/shipping', requirePermission('catalog.manage'), requireProductEditable, VendorShippingController.deleteShippingConfig);

/**
 * ==========================================
 * AVAILABILITY RULES (Service Products)
 * ==========================================
 */

import { VendorAvailabilityController } from '../../booking/controllers/vendor-availability.controller';

/**
 * AVAILABILITY RULES — a service product's weekly working hours.
 *
 * NOTE ON THE PATHS BELOW: this router is mounted at `/api/vendor/products`, so
 * every address here includes that prefix. The comments used to omit it and
 * advertise `/api/vendor/availability-rules/:ruleId`, which 404s — a frontend
 * built from them could not reach these endpoints at all.
 *
 * Times are wall-clock in the rule's `timezone`, defaulting to the vendor's.
 */

/**
 * POST /api/vendor/products/:id/availability-rules
 * Create one rule or a whole week (starts as draft — toggle it on to publish)
 */
router.post('/:id/availability-rules', requirePermission('bookings.manage'), requireProductEditable, VendorAvailabilityController.createRule);

/**
 * GET /api/vendor/products/:id/availability-rules
 * List availability rules
 */
router.get('/:id/availability-rules', requirePermission('bookings.read'), VendorAvailabilityController.listRules);

/**
 * PATCH /api/vendor/products/availability-rules/:ruleId
 * Update availability rule (day/times/timezone; use /toggle for the active flag)
 */
router.patch('/availability-rules/:ruleId', requirePermission('bookings.manage'), VendorAvailabilityController.updateRule);

/**
 * PATCH /api/vendor/products/availability-rules/:ruleId/toggle
 * Set availability rule active state (body: { isActive: boolean })
 */
router.patch('/availability-rules/:ruleId/toggle', requirePermission('bookings.manage'), VendorAvailabilityController.toggleRule);


/**
 * DELETE /api/vendor/products/availability-rules/:ruleId
 * Delete availability rule (soft delete)
 */
router.delete('/availability-rules/:ruleId', requirePermission('bookings.manage'), VendorAvailabilityController.deleteRule);

/**
 * ==========================================
 * SERVICE PRODUCT MANAGEMENT
 * ==========================================
 */

/**
 * GET /api/vendor/products/:id/service/calendar-status
 * Get calendar integration status, in the context of one service product.
 *
 * ⚠ NOT a stub. This said "STUB: Returns placeholder response" until 2026-09-07 and was
 * wrong: `VendorServiceCalendarController.getCalendarStatus` reads the real
 * `ConnectedCalendarAccount`. The controller's own header was corrected on 2026-08-19 and
 * this one was missed — the same half-corrected-page failure mode, one file over.
 * Contract: `api-doc/vendor/calendar.md` § Per-product calendar status.
 */
router.get('/:id/service/calendar-status', requirePermission('bookings.read'), VendorServiceCalendarController.getCalendarStatus);

export default router;
