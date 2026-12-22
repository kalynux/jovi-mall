import { Types } from 'mongoose';
import { TeamContext } from '../../team/domain/team-context.types';
import { EarningsAllocationModel } from '../../earnings/models/earnings-allocation.model';
import { OrderModel } from '../../orders/order.model';
import { VendorAnalyticsService } from '../services/vendor-analytics.service';
import { AnalyticsPeriod, daysOf } from './net-revenue';
import { LocationSalesService, inScopeOrderVariants, locationSalesService } from './location-sales.service';
import {
    AnalyticsView,
    analyticsViewOf,
    mergeLocationRows,
    repeatCustomers,
    scopeLocationKeys,
    stripDashboardMoney,
    stripSalesMoney,
} from './team-insights';

/**
 * `/api/vendor/analytics/*` per SESSION (TEAM-ACCOUNTS-PLAN WP-8, owner decisions Q-4 / Q-4b).
 *
 *   `full`            the owner, or an all-locations member holding `money.read`: exactly the
 *                     existing responses (`VendorAnalyticsService`, untouched) plus `meta.view`.
 *   `sales`           an all-locations member without `money.read`: the same responses with every
 *                     net-money figure removed (`stripDashboardMoney` / `stripSalesMoney`).
 *   `location_sales`  a location-limited member: SALES of their locations only, from
 *                     `vendor_location_sales_daily` — gross item amounts, orders, units, customers.
 *                     Never a money figure, whatever permissions they hold.
 *
 * `/products` and `/customers` carry no money in any view; for a limited member they are narrowed
 * to the lines and orders sold from their locations.
 */
export class ScopedVendorAnalyticsService {
    constructor(
        private readonly analytics: VendorAnalyticsService = new VendorAnalyticsService(),
        private readonly locations: LocationSalesService = locationSalesService,
    ) {}

    private async locationMeta(vendorId: string, period: AnalyticsPeriod, keys: string[], extra: Record<string, unknown> = {}) {
        const any = await EarningsAllocationModel.findOne({ beneficiary_type: 'vendor', beneficiary_id: new Types.ObjectId(vendorId) })
            .select('currency')
            .lean<{ currency?: string } | null>()
            .exec();
        return {
            from: period.from,
            to: period.to,
            timezone: period.timezone,
            computedAt: new Date().toISOString(),
            fiscalCalendar: 'gregorian' as const,
            currency: any?.currency ?? 'XAF',
            view: 'location_sales' as AnalyticsView,
            locations: keys,
            ...extra,
        };
    }

    private viewed<T extends { meta: Record<string, unknown> }>(result: T, view: AnalyticsView): T {
        return { ...result, meta: { ...result.meta, view } };
    }

    /** GET /dashboard */
    async dashboard(vendorId: string, period: AnalyticsPeriod, team: TeamContext) {
        const view = analyticsViewOf(team);
        if (view === 'location_sales') {
            const keys = scopeLocationKeys(team) ?? [];
            const rows = await this.locations.rowsFor(vendorId, period, keys);
            // The owner dashboard's shape: products under `sales`, bookings beside them (O-16).
            const { bookings, ...sales } = mergeLocationRows(rows);
            return { data: { sales, bookings }, meta: await this.locationMeta(vendorId, period, keys) };
        }
        const full = await this.analytics.getDashboardMetrics(vendorId, period);
        return view === 'full' ? this.viewed(full, view) : this.viewed(stripDashboardMoney(full), view);
    }

    /** GET /sales */
    async sales(vendorId: string, period: AnalyticsPeriod, breakdown: boolean, team: TeamContext) {
        const view = analyticsViewOf(team);
        if (view === 'location_sales') {
            const keys = scopeLocationKeys(team) ?? [];
            const rows = await this.locations.rowsFor(vendorId, period, keys);
            const totals = mergeLocationRows(rows);
            const meta = await this.locationMeta(vendorId, period, keys, { breakdown: breakdown ? 'daily' : 'none' });
            if (!breakdown) return { data: { totals }, meta };
            const daily = daysOf(period).map((date) => ({ date, ...mergeLocationRows(rows.filter((r) => r.day === date)) }));
            return { data: { totals, daily }, meta };
        }
        const full = await this.analytics.getSalesMetrics(vendorId, period, breakdown);
        return view === 'full' ? this.viewed(full, view) : this.viewed(stripSalesMoney(full), view);
    }

    /** GET /products — no money in any view; a limited member keeps the lines sold from their locations. */
    async products(vendorId: string, period: AnalyticsPeriod, limit: number, team: TeamContext) {
        const view = analyticsViewOf(team);
        const keys = scopeLocationKeys(team);
        const result = await this.analytics.getProductMetrics(
            vendorId,
            period,
            limit,
            keys === null
                ? undefined
                : async (lines) => {
                      const pairs = await inScopeOrderVariants(vendorId, lines.map((l) => l.orderId), keys);
                      return lines.filter((l) => pairs.has(`${l.orderId}:${l.variantId}`));
                  },
        );
        return this.viewed(view === 'full' ? result : { ...result, meta: withoutFormula(result.meta) }, view);
    }

    /** GET /customers — no money in any view; a limited member counts the orders sold from their locations. */
    async customers(vendorId: string, period: AnalyticsPeriod, team: TeamContext) {
        const view = analyticsViewOf(team);
        if (view === 'location_sales') {
            const keys = scopeLocationKeys(team) ?? [];
            const rows = await this.locations.rowsFor(vendorId, period, keys);
            const orderIds = [...new Set(rows.flatMap((r) => r.orders))];
            const orders = orderIds.length
                ? await OrderModel.find({ _id: { $in: orderIds.map((id) => new Types.ObjectId(id)) }, vendor_id: new Types.ObjectId(vendorId) })
                      .select('customer_id')
                      .lean<Array<{ _id: Types.ObjectId; customer_id?: Types.ObjectId | null }>>()
                      .exec()
                : [];
            const customerOf = new Map(orders.map((o) => [String(o._id), o.customer_id ? String(o.customer_id) : '']));
            return { data: repeatCustomers(customerOf), meta: await this.locationMeta(vendorId, period, keys) };
        }
        const result = await this.analytics.getCustomerMetrics(vendorId, period);
        return this.viewed(view === 'full' ? result : { ...result, meta: withoutFormula(result.meta) }, view);
    }
}

function withoutFormula(meta: Record<string, unknown>): Record<string, unknown> {
    const { netFormula: _netFormula, ...rest } = meta;
    return rest;
}

export const scopedVendorAnalyticsService = new ScopedVendorAnalyticsService();
