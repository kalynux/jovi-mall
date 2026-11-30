import { Types } from 'mongoose';
import { EarningsAllocationModel } from '../../earnings/models/earnings-allocation.model';
import { CashCollectionModel } from '../../cod/models/cash-collection.model';
import { OrderModel } from '../../orders/order.model';
import { AgencyMagazinModel } from '../../magazin/models/magazin.model';
import { VendorModel } from '../vendor.model';
import { depotResolverFromIds, DepotIdsByAgency } from '../../team/domain/team-scope';
import { UNLOCATED_LOCATION_KEY } from '../../team/domain/team-location';
import { AnalyticsPeriod, addDays, daysOf, localDay, toAnalyticsPeriod } from './net-revenue';
import { RefundTransactionModel } from '../../payments/models/refund-transaction.model';
import { RefundRequestModel } from '../../payments/models/refund-request.model';
import {
    BookingSale,
    InsightOrderSource,
    LocationSalesRow,
    MoneyMoments,
    RefundOut,
    buildLocationSalesRows,
    itemLocationKeys,
    refundGoodsShare,
} from './team-insights';
import { VendorLocationSalesDailyModel, locationSalesCoverageKey } from '../models/vendor-location-sales-daily.model';

/**
 * Per-location SALES (TEAM-ACCOUNTS-PLAN WP-8) — the impure half: it loads what
 * `team-insights.ts` decides on, fills `vendor_location_sales_daily` at night and reads it for a
 * location-limited member.
 *
 * It never reads or writes `vendor_money_daily` and never computes money: the rollup is items ×
 * prices, dated by when their money arrived (the allocations' `created_at`, O-2), so a location's
 * sales agree day for day with the gross the owner sees.
 *
 * Since 2026-11-29 (owner decisions O-16 / O-17) it also carries service BOOKINGS (on the
 * "online & services" row, dated by their vendor allocation, the owner's booking rule) and the
 * GOODS part of completed refunds (`refund_transactions`, dated `completedAt`, the owner's refund
 * rule), spread over the refunded order's locations by item amount — a refund request records
 * `attribution.goods` but names no item.
 */

type Id = Types.ObjectId;

const DEFAULT_TIMEZONE = 'Africa/Douala';
/** Same horizons as the money rollup (`aggregation-scheduler.ts`). */
const COVERAGE_DAYS = 366;
const RECOMPUTE_DAYS = 2;

/** The order fields the per-item location rule (`itemLocationKeys`) and the customer reduction read. */
export const INSIGHT_ORDER_FIELDS =
    'customer_id created_at payment_status location_parts items._id items.variant_id items.product_id items.price items.quantity '
    + 'items.delivery.shipment_id items.delivery.agency_id items.delivery.pickup_location.source '
    + 'items.delivery.pickup_location.vendor_address_id items.delivery.pickup_location.agency_address_id';

/** Each agency's depot ids in order (index 0 = primary) — the shape `depotResolverFromIds` takes. */
export async function depotIdsOfOrders(orders: InsightOrderSource[]): Promise<DepotIdsByAgency> {
    const agencyIds = new Set<string>();
    for (const o of orders) {
        for (const i of o.items) {
            if (i.delivery?.pickup_location?.source === 'agency_storage' && i.delivery.agency_id) agencyIds.add(String(i.delivery.agency_id));
        }
    }
    const ids = [...agencyIds].filter((id) => Types.ObjectId.isValid(id));
    const map: DepotIdsByAgency = new Map();
    if (ids.length === 0) return map;
    const rows = await AgencyMagazinModel.find({ agency_id: { $in: ids } })
        .select('agency_id headquarters_addresses._id')
        .lean<Array<{ agency_id: Id; headquarters_addresses?: Array<{ _id?: Id }> }>>()
        .exec();
    for (const row of rows) {
        map.set(String(row.agency_id), (row.headquarters_addresses ?? []).map((d) => String(d._id)).filter(Boolean));
    }
    return map;
}

/** Load these vendor orders with the fields the per-item location rule reads. */
export async function loadInsightOrders(vendorId: string, orderIds: Array<string | Id>): Promise<InsightOrderSource[]> {
    if (orderIds.length === 0) return [];
    return await OrderModel.find({ _id: { $in: orderIds.map((id) => new Types.ObjectId(String(id))) }, vendor_id: new Types.ObjectId(vendorId) })
        .select(INSIGHT_ORDER_FIELDS)
        .lean<InsightOrderSource[]>()
        .exec();
}

/** `(orderId, variantId)` pairs of these orders whose item is at one of `keys`. */
export async function inScopeOrderVariants(vendorId: string, orderIds: string[], keys: string[]): Promise<Set<string>> {
    const orders = await loadInsightOrders(vendorId, [...new Set(orderIds)].filter((id) => Types.ObjectId.isValid(id)));
    const resolveDepot = depotResolverFromIds(await depotIdsOfOrders(orders));
    const pairs = new Set<string>();
    for (const order of orders) {
        const located = itemLocationKeys(order, resolveDepot);
        order.items.forEach((item, i) => {
            const id = item._id !== undefined && item._id !== null ? String(item._id) : `#${i}`;
            if (keys.includes(located.get(id) ?? UNLOCATED_LOCATION_KEY)) pairs.add(`${String(order._id)}:${String(item.variant_id)}`);
        });
    }
    return pairs;
}

export class LocationSalesService {
    /**
     * Every location's sales for each local day of `period`, from the source records. Used by the
     * nightly job (to store) and by reads (for the days not stored — normally only today).
     */
    async compute(vendorId: string, period: AnalyticsPeriod): Promise<LocationSalesRow[]> {
        const vendor = new Types.ObjectId(vendorId);
        const window = { $gte: period.start, $lt: period.end };

        // 1. Which orders had money arrive in the period (prepaid allocation, or a COD collection),
        //    which BOOKINGS did (O-16), and which refunds were completed in it (O-17).
        const [inWindow, refundsInWindow] = await Promise.all([
            EarningsAllocationModel.find({
                beneficiary_type: 'vendor',
                beneficiary_id: vendor,
                source_type: { $in: ['order', 'cod_collection', 'booking'] },
                created_at: window,
            })
                .select('source_type source_id gross_snapshot created_at')
                .lean<Array<{ source_type: string; source_id: Id; gross_snapshot: number; created_at: Date }>>()
                .exec(),
            RefundTransactionModel.find({ vendorId: vendor, status: 'completed', completedAt: window })
                .select('orderId bookingId refundAmount refundRequestId completedAt')
                .lean<Array<{ orderId?: Id | null; bookingId?: Id | null; refundAmount: number; refundRequestId?: Id | null; completedAt: Date }>>()
                .exec(),
        ]);
        if (inWindow.length === 0 && refundsInWindow.length === 0) return [];
        const bookings: BookingSale[] = inWindow
            .filter((a) => a.source_type === 'booking')
            .map((a) => ({ bookingId: String(a.source_id), at: a.created_at, gross: a.gross_snapshot ?? 0 }));
        const collectionsInWindow = inWindow.filter((a) => a.source_type === 'cod_collection').map((a) => a.source_id);
        const windowCollections = collectionsInWindow.length
            ? await CashCollectionModel.find({ _id: { $in: collectionsInWindow } }).select('order_id').lean<Array<{ order_id: Id }>>().exec()
            : [];
        const orderIds = [
            ...new Set([
                ...inWindow.filter((a) => a.source_type === 'order').map((a) => String(a.source_id)),
                ...windowCollections.map((c) => String(c.order_id)),
            ]),
        ];

        // 2. When EACH item of those orders was sold — over ALL their money, not only this
        //    window's, so an item is dated the same whichever night computes it.
        const collections = await CashCollectionModel.find({ order_id: { $in: orderIds.map((id) => new Types.ObjectId(id)) } })
            .select('order_id shipment_id')
            .lean<Array<{ _id: Id; order_id: Id; shipment_id: Id }>>()
            .exec();
        const allocations = await EarningsAllocationModel.find({
            beneficiary_type: 'vendor',
            beneficiary_id: vendor,
            $or: [
                { source_type: 'order', source_id: { $in: orderIds.map((id) => new Types.ObjectId(id)) } },
                ...(collections.length ? [{ source_type: 'cod_collection', source_id: { $in: collections.map((c) => c._id) } }] : []),
            ],
        })
            .select('source_type source_id created_at')
            .lean<Array<{ source_type: string; source_id: Id; created_at: Date }>>()
            .exec();
        const collectionById = new Map(collections.map((c) => [String(c._id), c]));
        const moments: MoneyMoments = { byOrder: new Map(), byShipment: new Map() };
        const earliest = (map: Map<string, Date>, key: string, at: Date) => {
            const prior = map.get(key);
            if (!prior || at.getTime() < prior.getTime()) map.set(key, at);
        };
        for (const a of allocations) {
            if (a.source_type === 'order') {
                earliest(moments.byOrder, String(a.source_id), a.created_at);
            } else {
                const c = collectionById.get(String(a.source_id));
                if (!c) continue;
                earliest(moments.byShipment, String(c.shipment_id), a.created_at);
                earliest(moments.byOrder, String(c.order_id), a.created_at);
            }
        }

        // 3. The refunded orders too (a refund lands on its order's locations even when that
        //    order's money arrived on an earlier day), and each refund's goods share.
        const refundOrderIds = refundsInWindow.filter((r) => r.orderId).map((r) => String(r.orderId));
        const orders = await loadInsightOrders(vendorId, [...new Set([...orderIds, ...refundOrderIds])]);
        const resolveDepot = depotResolverFromIds(await depotIdsOfOrders(orders));
        const requestIds = refundsInWindow.filter((r) => r.refundRequestId).map((r) => r.refundRequestId as Id);
        const requests = requestIds.length
            ? await RefundRequestModel.find({ _id: { $in: requestIds } })
                  .select('gross_amount attribution')
                  .lean<Array<{ _id: Id; gross_amount: number; attribution?: { goods?: number } | null }>>()
                  .exec()
            : [];
        const requestById = new Map(requests.map((r) => [String(r._id), r]));
        const itemsTotalOf = new Map(orders.map((o) => [String(o._id), o.items.reduce((s, i) => s + (i.price ?? 0) * (i.quantity ?? 0), 0)]));
        const refunds: RefundOut[] = refundsInWindow.map((r) => {
            const orderId = r.orderId ? String(r.orderId) : null;
            return {
                at: r.completedAt,
                orderId,
                bookingId: r.bookingId ? String(r.bookingId) : null,
                goodsAmount: refundGoodsShare(
                    r.refundAmount,
                    r.refundRequestId ? requestById.get(String(r.refundRequestId)) ?? null : null,
                    orderId ? itemsTotalOf.get(orderId) ?? null : null,
                ),
            };
        });

        // 4. Group the items, bookings and refunds by (location, day).
        return buildLocationSalesRows(orders, moments, resolveDepot, period.timezone, new Set(daysOf(period)), { bookings, refunds });
    }

    /**
     * The rows of a period at these location keys: stored finished days where the nightly job
     * covered them, the rest computed live. Never different numbers from a fully live read.
     */
    async rowsFor(vendorId: string, period: AnalyticsPeriod, keys: string[]): Promise<LocationSalesRow[]> {
        if (keys.length === 0) return [];
        const today = localDay(new Date(), period.timezone);
        const days = daysOf(period);
        const finished = days.filter((d) => d < today);

        const [stored, markers] = finished.length
            ? await Promise.all([
                  VendorLocationSalesDailyModel.find({
                      vendor_id: new Types.ObjectId(vendorId),
                      timezone: period.timezone,
                      location_key: { $in: keys },
                      day: { $gte: finished[0], $lt: today },
                  })
                      .lean<Array<LocationSalesRow & { orders: Id[]; customers: Id[]; bookings?: Id[] }>>()
                      .exec(),
                  VendorLocationSalesDailyModel.find({
                      vendor_id: null,
                      location_key: locationSalesCoverageKey(period.timezone),
                      day: { $gte: finished[0], $lt: today },
                  })
                      .select('day')
                      .lean<Array<{ day: string }>>()
                      .exec(),
              ])
            : [[], []];

        const covered = new Set(markers.map((m) => m.day));
        const rows: LocationSalesRow[] = stored
            .filter((r) => covered.has(r.day))
            .map((r) => ({
                location_key: r.location_key,
                day: r.day,
                orders: (r.orders ?? []).map(String),
                customers: (r.customers ?? []).map(String),
                units: r.units ?? 0,
                gross_items_amount: r.gross_items_amount ?? 0,
                bookings: (r.bookings ?? []).map(String),
                booking_amount: r.booking_amount ?? 0,
                refunded_amount: r.refunded_amount ?? 0,
                booking_refunded_amount: r.booking_refunded_amount ?? 0,
            }));

        const missing = days.filter((d) => !covered.has(d));
        if (missing.length) {
            const live = await this.compute(vendorId, toAnalyticsPeriod(missing[0], missing[missing.length - 1], period.timezone));
            const wanted = new Set(missing);
            for (const r of live) if (wanted.has(r.day) && keys.includes(r.location_key)) rows.push(r);
        }
        return rows;
    }

    /**
     * NIGHTLY, one timezone — called by the `analytics-aggregation` worker inside its lock, after
     * the money rollup. Every finished day not yet covered (up to a year back) plus the last two
     * again, for every vendor of the zone with money in the span; coverage markers only when
     * every vendor succeeded (a marker turns a missing row into a zero).
     */
    async aggregateZone(timezone: string): Promise<{ vendors: number; failures: number }> {
        const today = localDay(new Date(), timezone);
        const yesterday = addDays(today, -1);
        const oldest = addDays(today, -COVERAGE_DAYS);
        const coverageKey = locationSalesCoverageKey(timezone);

        const markers = await VendorLocationSalesDailyModel.find({ vendor_id: null, location_key: coverageKey, day: { $gte: oldest, $lt: today } })
            .select('day')
            .lean<Array<{ day: string }>>()
            .exec();
        const covered = new Set(markers.map((m) => m.day));
        const firstUncovered = daysOf({ from: oldest, to: yesterday }).find((d) => !covered.has(d));
        const recomputeFrom = addDays(today, -RECOMPUTE_DAYS);
        const from = firstUncovered && firstUncovered < recomputeFrom ? firstUncovered : recomputeFrom;
        const period = toAnalyticsPeriod(from, yesterday, timezone);
        const days = daysOf(period);

        // Vendors with a sale, a booking or a completed refund in the span (O-16 / O-17).
        const span = { $gte: period.start, $lt: period.end };
        const [sold, refunded] = await Promise.all([
            EarningsAllocationModel.distinct('beneficiary_id', {
                beneficiary_type: 'vendor',
                source_type: { $in: ['order', 'cod_collection', 'booking'] },
                created_at: span,
            }),
            RefundTransactionModel.distinct('vendorId', { status: 'completed', completedAt: span }),
        ]);
        const activeIds = [...new Set([...(sold as unknown[]), ...(refunded as unknown[])].filter(Boolean).map(String))];
        const inZone = activeIds.length
            ? await VendorModel.find({ _id: { $in: activeIds } }).select('timezone').lean<Array<{ _id: Id; timezone?: string }>>().exec()
            : [];
        const vendorIds = inZone.filter((v) => (v.timezone || DEFAULT_TIMEZONE) === timezone).map((v) => String(v._id));

        let failures = 0;
        for (const vendorId of vendorIds) {
            try {
                const rows = await this.compute(vendorId, period);
                const vendor = new Types.ObjectId(vendorId);
                const now = new Date();
                const writes: unknown[] = rows.map((r) => ({
                    updateOne: {
                        filter: { vendor_id: vendor, location_key: r.location_key, day: r.day },
                        update: {
                            $set: {
                                vendor_id: vendor,
                                location_key: r.location_key,
                                day: r.day,
                                timezone,
                                orders: r.orders.map((id) => new Types.ObjectId(id)),
                                customers: r.customers.map((id) => new Types.ObjectId(id)),
                                units: r.units,
                                gross_items_amount: r.gross_items_amount,
                                bookings: r.bookings.map((id) => new Types.ObjectId(id)),
                                booking_amount: r.booking_amount,
                                refunded_amount: r.refunded_amount,
                                booking_refunded_amount: r.booking_refunded_amount,
                                computed_at: now,
                            },
                        },
                        upsert: true,
                    },
                }));
                // A location with no sale on a day any more (never expected — allocations are not
                // deleted) loses its stale row; a timezone switch re-keys the day.
                for (const day of days) {
                    const keep = rows.filter((r) => r.day === day).map((r) => r.location_key);
                    writes.push({ deleteMany: { filter: { vendor_id: vendor, day, location_key: { $nin: keep } } } });
                }
                if (writes.length) await VendorLocationSalesDailyModel.bulkWrite(writes as never, { ordered: false });
            } catch (error) {
                failures += 1;
                console.error(`[AnalyticsAggregation] location sales: vendor ${vendorId} (${timezone}) failed:`, error);
            }
        }

        if (failures === 0) {
            const now = new Date();
            await VendorLocationSalesDailyModel.bulkWrite(
                days.map((day) => ({
                    updateOne: {
                        filter: { vendor_id: null, location_key: coverageKey, day },
                        update: { $set: { vendor_id: null, location_key: coverageKey, day, timezone, computed_at: now } },
                        upsert: true,
                    },
                })) as never,
                { ordered: false },
            );
        }
        return { vendors: vendorIds.length, failures };
    }
}

export const locationSalesService = new LocationSalesService();
