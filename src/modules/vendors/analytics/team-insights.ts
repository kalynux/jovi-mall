import { TeamContext } from '../../team/domain/team-context.types';
import { DepotResolver, UNLOCATED_LOCATION_KEY, locationKey, orderItemLocation, resolveLocation } from '../../team/domain/team-location';
import { IdLike } from '../../team/domain/team-scope.types';
import { isAllLocations, storedPartLocation, StoredOrderPart } from '../../team/domain/team-scope';
import { localDay } from './net-revenue';

/**
 * Per-location reviews, customers and analytics — the PURE half (TEAM-ACCOUNTS-PLAN WP-8, owner
 * decisions Q-4 / Q-4b / O-7).
 *
 * No model, repository or service import: `test:team-insights` drives every function here under
 * bare ts-node. It reuses WP-0's location pipeline and WP-6's scope helpers rather than writing a
 * second scope rule — the one decision made here is WHAT a session may see of the figures:
 *
 *   owner, or all locations + `money.read`   → `full`            everything, net money included
 *   all locations, no `money.read`           → `sales`           the same figures, money stripped
 *   location-limited (whatever they hold)    → `location_sales`  sales of THEIR locations only,
 *                                                                read from `vendor_location_sales_daily`
 *
 * Net money needs both halves: every location (a location has no share of an order-level
 * commission or fee) AND `money.read` (D-5: money is grantable by name, never by preset).
 */

// ─── Who sees what ──────────────────────────────────────────────────────────────

export type AnalyticsView = 'full' | 'sales' | 'location_sales';

/** May this session see money held by the business (earnings, net, COD cash)? Owner always. */
export function holdsMoneyRead(team: TeamContext | null | undefined): boolean {
  return !team || team.isOwner || team.permissions.has('money.read');
}

export function analyticsViewOf(team: TeamContext | null | undefined): AnalyticsView {
  if (!isAllLocations(team)) return 'location_sales';
  return holdsMoneyRead(team) ? 'full' : 'sales';
}

/**
 * The location keys a limited member covers (`locationKey` of each scope entry, plus
 * `unlocated` for "online & services"); `null` = every location (owner / all).
 */
export function scopeLocationKeys(team: TeamContext | null | undefined): string[] | null {
  if (isAllLocations(team)) return null;
  const keys = new Set(team!.scope.locations.map((l) => locationKey(l)));
  if (team!.scope.include_unlocated) keys.add(UNLOCATED_LOCATION_KEY);
  return [...keys];
}

export const keyInScope = (keys: string[] | null, key: string): boolean => keys === null || keys.includes(key);

// ─── Stripping the money ────────────────────────────────────────────────────────

/** The SALES half of the vendor analytics' `SalesTotals` — what an `analytics.read` session keeps. */
export interface SalesFigures {
  grossSales: number;
  orderCount: number;
  aov: number;
}

const salesOf = (totals: { grossSales: number; orderCount: number; aov: number }): SalesFigures => ({
  grossSales: totals.grossSales,
  orderCount: totals.orderCount,
  aov: totals.aov,
});

/**
 * Remove every net-money figure from a vendor analytics response (`view === 'sales'`):
 * bargain fee, commission, delivery / COD fees, net revenue, booking commission and net, the
 * earnings adjustments and `netEarnings`, and the formula in `meta`. Gross sales, order counts,
 * booking counts and gross, and refunds (what customers got back — a sales figure) stay.
 * Hand-written per field, never a delete-list over a spread: a field added later is not shown
 * until somebody decides it is a sales figure.
 */
export function stripDashboardMoney(result: { data: any; meta: Record<string, unknown> }): { data: unknown; meta: Record<string, unknown> } {
  const d = result.data;
  return {
    data: {
      sales: salesOf(d.sales),
      bookings: { count: d.bookings.count, grossRevenue: d.bookings.grossRevenue },
      refunds: { count: d.refunds.count, amount: d.refunds.amount },
    },
    meta: withoutFormula(result.meta),
  };
}

export function stripSalesMoney(result: { data: any; meta: Record<string, unknown> }): { data: unknown; meta: Record<string, unknown> } {
  const d = result.data;
  return {
    data: {
      totals: salesOf(d.totals),
      ...(Array.isArray(d.daily)
        ? { daily: d.daily.map((row: { date: string; grossSales: number; orderCount: number; aov: number }) => ({ date: row.date, ...salesOf(row) })) }
        : {}),
    },
    meta: withoutFormula(result.meta),
  };
}

function withoutFormula(meta: Record<string, unknown>): Record<string, unknown> {
  const { netFormula: _netFormula, ...rest } = meta;
  return rest;
}

// ─── Where each order item is ───────────────────────────────────────────────────

/** The slice of an order the per-item helpers read. */
export interface InsightOrderSource {
  _id: IdLike;
  customer_id?: IdLike | null;
  created_at?: Date | null;
  payment_status?: string | null;
  items: Array<{
    _id?: IdLike;
    variant_id?: IdLike | null;
    price?: number | null;
    quantity?: number | null;
    delivery?: {
      shipment_id?: IdLike | null;
      agency_id?: IdLike | null;
      pickup_location?: { source?: string | null; vendor_address_id?: IdLike | null; agency_address_id?: IdLike | null } | null;
    } | null;
  }>;
  location_parts?: StoredOrderPart[] | null;
}

/**
 * The location key of every item of an order: the STORED part that lists the item (WP-6 — the
 * resolved place at checkout), or, for an item no part lists (an order older than parts), the
 * item's own pickup snapshot resolved with the primary-depot fallback. Keyed by item `_id`;
 * items without an id get their position (`#0`, `#1`…).
 */
export function itemLocationKeys(order: InsightOrderSource, resolveDepot: DepotResolver): Map<string, string> {
  const fromParts = new Map<string, string>();
  for (const part of order.location_parts ?? []) {
    const key = locationKey(storedPartLocation(part.location));
    for (const itemId of part.item_ids ?? []) fromParts.set(String(itemId), key);
  }
  const keys = new Map<string, string>();
  order.items.forEach((item, index) => {
    const id = item._id !== undefined && item._id !== null ? String(item._id) : `#${index}`;
    keys.set(id, fromParts.get(id) ?? locationKey(resolveLocation(orderItemLocation(item), resolveDepot)));
  });
  return keys;
}

const itemIdOf = (item: InsightOrderSource['items'][number], index: number): string =>
  item._id !== undefined && item._id !== null ? String(item._id) : `#${index}`;

const lineAmount = (item: InsightOrderSource['items'][number]): number => (item.price ?? 0) * (item.quantity ?? 0);

// ─── The customer list of a location-limited member ─────────────────────────────

export interface CustomerFromOrders {
  customerId: string;
  /** Orders with at least one item at the member's locations, any status. */
  orderCount: number;
  /** Σ price × quantity of the IN-SCOPE items of PAID orders (the owner list's "paid only" rule). */
  totalSpent: number;
  lastOrderAt: Date | null;
}

/**
 * Reduce a vendor's orders to the customers a limited member may see: an order counts when ANY
 * of its items is at one of `keys`, and only those items count towards `totalSpent`. Owners and
 * all-locations sessions never come here — they keep the `vendor_customers` summary.
 */
export function customersFromOrders(
  orders: InsightOrderSource[],
  keys: string[] | null,
  resolveDepot: DepotResolver,
): Map<string, CustomerFromOrders> {
  const out = new Map<string, CustomerFromOrders>();
  for (const order of orders) {
    if (!order.customer_id) continue;
    const located = itemLocationKeys(order, resolveDepot);
    const inScope = order.items.filter((item, i) => keyInScope(keys, located.get(itemIdOf(item, i)) ?? UNLOCATED_LOCATION_KEY));
    if (inScope.length === 0) continue;
    const customerId = String(order.customer_id);
    const row = out.get(customerId) ?? { customerId, orderCount: 0, totalSpent: 0, lastOrderAt: null };
    row.orderCount += 1;
    if (order.payment_status === 'paid') row.totalSpent += inScope.reduce((s, item) => s + lineAmount(item), 0);
    const at = order.created_at ?? null;
    if (at && (!row.lastOrderAt || at.getTime() > row.lastOrderAt.getTime())) row.lastOrderAt = at;
    out.set(customerId, row);
  }
  return out;
}

export type CustomerSortField = 'lastOrderAt' | 'totalSpent' | 'orderCount';

/**
 * The owner list's ordering on the computed figures: a missing date sorts lowest (as Mongo sorts
 * a null), ties by customer id so pages are stable.
 */
export function sortCustomers(rows: CustomerFromOrders[], sortBy: CustomerSortField, sortOrder: 'asc' | 'desc'): CustomerFromOrders[] {
  const dir = sortOrder === 'asc' ? 1 : -1;
  const value = (r: CustomerFromOrders): number =>
    sortBy === 'lastOrderAt' ? (r.lastOrderAt ? r.lastOrderAt.getTime() : -1) : r[sortBy];
  return [...rows].sort((a, b) =>
    (value(a) - value(b)) * dir || (a.customerId < b.customerId ? -1 : a.customerId > b.customerId ? 1 : 0));
}

// ─── The daily rollup keyed by location ─────────────────────────────────────────

/**
 * When each item's money arrived: `byShipment` — the vendor's COD collection allocation of that
 * parcel; `byOrder` — the earliest vendor allocation of the order (its prepaid allocation, or its
 * first COD collection). The rollup's dating rule, owner decision O-2.
 */
export interface MoneyMoments {
  byOrder: Map<string, Date>;
  byShipment: Map<string, Date>;
}

/** The moment an item was sold: its parcel's cash, else the order's first money; `null` = not yet. */
export function itemMoment(order: InsightOrderSource, item: InsightOrderSource['items'][number], moments: MoneyMoments): Date | null {
  const shipmentId = item.delivery?.shipment_id ? String(item.delivery.shipment_id) : null;
  return (shipmentId ? moments.byShipment.get(shipmentId) : undefined) ?? moments.byOrder.get(String(order._id)) ?? null;
}

export interface LocationSalesRow {
  location_key: string;
  day: string;
  orders: string[];
  customers: string[];
  units: number;
  gross_items_amount: number;
}

/**
 * Group every item of these orders whose sale moment falls on one of `days` (local days in
 * `timezone`) by (location, day). An item sold on a day outside `days` is not counted here — it
 * belongs to that other day's row, which is what keeps the sums additive.
 */
export function buildLocationSalesRows(
  orders: InsightOrderSource[],
  moments: MoneyMoments,
  resolveDepot: DepotResolver,
  timezone: string,
  days: ReadonlySet<string>,
): LocationSalesRow[] {
  const rows = new Map<string, { row: LocationSalesRow; orders: Set<string>; customers: Set<string> }>();
  for (const order of orders) {
    const located = itemLocationKeys(order, resolveDepot);
    order.items.forEach((item, index) => {
      const at = itemMoment(order, item, moments);
      if (!at) return;
      const day = localDay(at, timezone);
      if (!days.has(day)) return;
      const key = located.get(itemIdOf(item, index)) ?? UNLOCATED_LOCATION_KEY;
      const id = `${key}|${day}`;
      let entry = rows.get(id);
      if (!entry) {
        entry = {
          row: { location_key: key, day, orders: [], customers: [], units: 0, gross_items_amount: 0 },
          orders: new Set(),
          customers: new Set(),
        };
        rows.set(id, entry);
      }
      entry.orders.add(String(order._id));
      if (order.customer_id) entry.customers.add(String(order.customer_id));
      entry.row.units += item.quantity ?? 0;
      entry.row.gross_items_amount += lineAmount(item);
    });
  }
  return [...rows.values()]
    .map((e) => ({ ...e.row, orders: [...e.orders], customers: [...e.customers] }))
    .sort((a, b) => (a.day === b.day ? (a.location_key < b.location_key ? -1 : 1) : a.day < b.day ? -1 : 1));
}

// ─── Reading the rollup for a limited member ────────────────────────────────────

export interface LocationSalesTotals extends SalesFigures {
  units: number;
  /** Distinct customers across the rows. */
  customers: number;
}

/** Merge rows (already filtered to the member's keys): distinct orders / customers, summed units and gross. */
export function mergeLocationRows(rows: Array<Pick<LocationSalesRow, 'orders' | 'customers' | 'units' | 'gross_items_amount'>>): LocationSalesTotals {
  const orders = new Set<string>();
  const customers = new Set<string>();
  let units = 0;
  let gross = 0;
  for (const r of rows) {
    for (const o of r.orders) orders.add(String(o));
    for (const c of r.customers) customers.add(String(c));
    units += r.units;
    gross += r.gross_items_amount;
  }
  const orderCount = orders.size;
  return { grossSales: gross, orderCount, aov: orderCount > 0 ? Math.round(gross / orderCount) : 0, units, customers: customers.size };
}

/** Per-customer order counts from (orderId → customerId) — the `/customers` analytics' repeat rule. */
export function repeatCustomers(customerOfOrder: Map<string, string>): { total: number; repeat: number; repeatRate: number } {
  const perCustomer = new Map<string, number>();
  for (const customerId of customerOfOrder.values()) {
    if (customerId) perCustomer.set(customerId, (perCustomer.get(customerId) ?? 0) + 1);
  }
  const total = perCustomer.size;
  const repeat = [...perCustomer.values()].filter((n) => n >= 2).length;
  return { total, repeat, repeatRate: total > 0 ? Math.round((repeat / total) * 1000) / 10 : 0 };
}
