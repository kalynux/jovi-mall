import { Request, Response } from 'express';
import { asyncHandler } from '../../../api/middlewares/async-handler';
import { stockRequestService } from '../services/stock-request.service';
import { StockRequestActor } from '../services/stock-request.service';
import { StockRequestParty } from '../models/stock-adjustment-request.model';
import {
  CreateStockRequestSchema,
  RejectStockRequestSchema,
  StockRequestIdParamSchema,
  StockRequestQuerySchema,
} from '../validators/stock-request.validator';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { StockAdjustmentRequestModel } from '../models/stock-adjustment-request.model';
import { teamContextOf } from '../../../api/middlewares/team-permission.middleware';
import {
  agencyDepotScopeOf,
  agencyInScopeProductIds,
  inScopeProductIds,
} from '../../team/services/team-scope-context.service';

/**
 * Both roles' handlers, from one factory.
 *
 * The two routers are an endpoint-for-endpoint mirror and the service is symmetric,
 * so the only thing that differs is which party the caller is — and that comes from
 * the token, never the path. Writing this twice would be two places for the
 * authority table to be read differently.
 */
const actorOf = (role: StockRequestParty) => (req: Request): StockRequestActor => ({
  role,
  ownerId: req.auth!.role_entity._id.toString(),
  userId: req.auth!.user._id.toString(),
});

/**
 * Location scope (TEAM-ACCOUNTS-PLAN WP-6): the products a location-limited team member may
 * raise and answer stock requests on, or `null` for all (the owner, "all locations").
 *   - vendor member → the vendor's products collected from their locations;
 *   - agency member → the products this agency stores at their depots (stock rows).
 */
async function scopeProductIdsOf(role: StockRequestParty, req: Request): Promise<string[] | null> {
  const ownerId = req.auth!.role_entity._id.toString();
  return role === 'vendor'
    ? inScopeProductIds(ownerId, teamContextOf(req))
    : agencyInScopeProductIds(ownerId, agencyDepotScopeOf(req));
}

/** A request on a product outside the member's locations reads as not found. */
async function assertRequestInScope(role: StockRequestParty, req: Request, requestId: string): Promise<void> {
  const allowed = await scopeProductIdsOf(role, req);
  if (allowed === null) return;
  const row = await StockAdjustmentRequestModel.findById(requestId).select('product_id').lean().exec();
  if (!row || !allowed.includes(String(row.product_id))) {
    throw createAppError(ERROR_CODES.STOCK_REQUEST_NOT_FOUND, 404, 'Stock adjustment request not found.');
  }
}

export function buildStockRequestController(role: StockRequestParty) {
  const actor = actorOf(role);

  return {
    /** POST / — raise a request. */
    create: asyncHandler(async (req: Request, res: Response) => {
      const input = CreateStockRequestSchema.parse(req.body);
      const allowed = await scopeProductIdsOf(role, req);
      if (allowed !== null && !allowed.includes(input.productId)) {
        throw role === 'vendor'
          ? createAppError(ERROR_CODES.CATALOG_PRODUCT_NOT_FOUND, 404)
          : createAppError(ERROR_CODES.INVENTORY_PRODUCT_NOT_STORED_HERE, 404, 'No agency-storage arrangement was found for this product.');
      }
      const request = await stockRequestService.raise(actor(req), input);
      res.status(201).json({ success: true, data: request });
    }),

    /** GET / — this party's inbox. Every status by default. */
    list: asyncHandler(async (req: Request, res: Response) => {
      const query = StockRequestQuerySchema.parse(req.query);
      const scopeProductIds = await scopeProductIdsOf(role, req);
      const page = await stockRequestService.list(
        actor(req),
        {
          status: query.status,
          productId: query.productId,
          variantId: query.variantId,
          direction: query.direction,
          search: query.search,
          ...(scopeProductIds !== null ? { scopeProductIds } : {}),
        },
        { page: query.page, limit: query.limit },
      );
      res.json({
        success: true,
        data: page.data,
        // `pages` at the repository layer, `totalPages` on the wire — the existing
        // convention across the connection and contract lists.
        meta: {
          total: page.meta.total,
          page: page.meta.page,
          limit: page.meta.limit,
          totalPages: page.meta.pages,
        },
      });
    }),

    /** GET /:id */
    getById: asyncHandler(async (req: Request, res: Response) => {
      const { id } = StockRequestIdParamSchema.parse(req.params);
      await assertRequestInScope(role, req, id);
      const request = await stockRequestService.getById(actor(req), id);
      res.json({ success: true, data: request });
    }),

    /** POST /:id/approve — counterparty only. Applies the change. */
    approve: asyncHandler(async (req: Request, res: Response) => {
      const { id } = StockRequestIdParamSchema.parse(req.params);
      await assertRequestInScope(role, req, id);
      const request = await stockRequestService.approve(actor(req), id);
      res.json({ success: true, data: request });
    }),

    /** POST /:id/reject — counterparty only. */
    reject: asyncHandler(async (req: Request, res: Response) => {
      const { id } = StockRequestIdParamSchema.parse(req.params);
      const { reason } = RejectStockRequestSchema.parse(req.body ?? {});
      await assertRequestInScope(role, req, id);
      const request = await stockRequestService.reject(actor(req), id, reason ?? null);
      res.json({ success: true, data: request });
    }),

    /** POST /:id/withdraw — author only. */
    withdraw: asyncHandler(async (req: Request, res: Response) => {
      const { id } = StockRequestIdParamSchema.parse(req.params);
      await assertRequestInScope(role, req, id);
      const request = await stockRequestService.withdraw(actor(req), id);
      res.json({ success: true, data: request });
    }),
  };
}
