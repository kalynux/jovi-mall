import { Request, Response, NextFunction } from 'express';
import { AnalyticsQuerySchema, SalesQuerySchema, ProductQuerySchema } from '../validators/analytics.validator';
import { IVendor } from '../vendor.model';
import { toAnalyticsPeriod } from '../analytics/net-revenue';
import { scopedVendorAnalyticsService } from '../analytics/scoped-analytics.service';
import { teamContextOf } from '../../../api/middlewares/team-permission.middleware';

/**
 * VendorAnalyticsController — `/api/vendor/analytics/*`.
 *
 * Every endpoint resolves the timezone (query → vendor profile → `Africa/Douala`) and builds the
 * period in it. Since the 2026-09-27 rebuild that timezone is USED — it decides which local day
 * a sale falls on — where the old endpoints echoed it into `meta` and ignored it.
 *
 * Responses keep this mount's historical `{ data, meta }` shape with no `success` key
 * (documented in `api-doc/vendor/analytics.md`).
 *
 * ── Per session (TEAM-ACCOUNTS-PLAN WP-8) ──────────────────────────────────────
 * Every read goes through `scopedVendorAnalyticsService` with the request's team context: the
 * owner (and an all-locations member holding `money.read`) gets the full figures, an
 * all-locations member without it the same figures with net money stripped, and a
 * location-limited member the SALES of their locations only. `meta.view` says which.
 */
export class VendorAnalyticsController {
    private scoped = scopedVendorAnalyticsService;

    private periodOf(req: Request, query: { from: string; to: string; timezone?: string }) {
        const vendor = req.auth?.role_entity as IVendor;
        const timezone = query.timezone || vendor.timezone || 'Africa/Douala';
        return { vendorId: vendor._id.toString(), period: toAnalyticsPeriod(query.from, query.to, timezone) };
    }

    /** GET /api/vendor/analytics/dashboard */
    getDashboard = async (req: Request, res: Response, next: NextFunction) => {
        try {
            const { vendorId, period } = this.periodOf(req, AnalyticsQuerySchema.parse(req.query));
            res.json(await this.scoped.dashboard(vendorId, period, teamContextOf(req)));
        } catch (error) {
            next(error);
        }
    };

    /** GET /api/vendor/analytics/sales?breakdown=daily|none */
    getSales = async (req: Request, res: Response, next: NextFunction) => {
        try {
            const query = SalesQuerySchema.parse(req.query);
            const { vendorId, period } = this.periodOf(req, query);
            res.json(await this.scoped.sales(vendorId, period, query.breakdown === 'daily', teamContextOf(req)));
        } catch (error) {
            next(error);
        }
    };

    /** GET /api/vendor/analytics/products?limit=1..50 */
    getProducts = async (req: Request, res: Response, next: NextFunction) => {
        try {
            const query = ProductQuerySchema.parse(req.query);
            const { vendorId, period } = this.periodOf(req, query);
            res.json(await this.scoped.products(vendorId, period, query.limit, teamContextOf(req)));
        } catch (error) {
            next(error);
        }
    };

    /** GET /api/vendor/analytics/customers */
    getCustomers = async (req: Request, res: Response, next: NextFunction) => {
        try {
            const { vendorId, period } = this.periodOf(req, AnalyticsQuerySchema.parse(req.query));
            res.json(await this.scoped.customers(vendorId, period, teamContextOf(req)));
        } catch (error) {
            next(error);
        }
    };
}
