import mongoose, { Schema, Document } from 'mongoose';
import { COLLECTIONS, MODELS } from '../../../core/database/collections';

/**
 * One FINISHED day of a vendor's SALES at one location (TEAM-ACCOUNTS-PLAN WP-8, owner decision
 * Q-4/Q-4b): what a location-limited team member's analytics read.
 *
 * ── Sales only, never money ─────────────────────────────────────────────────────
 * A row carries the orders, the customers, the units and the GROSS item amount (price × quantity)
 * sold from that place. Commission, fees and net revenue are order- or shipment-level and have no
 * honest split per location, so they are not here — and that is the rule: net money is shown only
 * to the owner and to an all-locations member holding `money.read`, who read `vendor_money_daily`.
 * This collection does not touch that one, nor `NET_FORMULA` (wi-admin's statements read the same
 * formula).
 *
 * ── When an item is sold ───────────────────────────────────────────────────────
 * The same moment as `vendor_money_daily` (owner decision O-2): when its money ARRIVED — the
 * order's vendor allocation for a prepaid order, the cash collection of ITS parcel for COD (the
 * order's earliest money when the parcel cannot be matched). Every item therefore has exactly one
 * day, which never changes once it has passed, so a finished day is safe to store, and `units` /
 * `gross_items_amount` can be plain sums. `orders` and `customers` are LISTS for the same reason
 * `vendor_money_daily.orders` is: distinct counts do not add across days.
 *
 * ── Where ───────────────────────────────────────────────────────────────────────
 * `location_key` is WP-0's `locationKey` of the item's RESOLVED location: the order part it sits
 * in, or — for an order older than parts — the item's own pickup snapshot with the primary-depot
 * fallback applied (`va:<addressId>`, `ad:<agencyId>:<depotId>`, `unlocated`). History never
 * moves: an item sold from A stays at A after the product is moved.
 *
 * `day` is a `YYYY-MM-DD` STRING in `timezone` (the vendor's), like `vendor_money_daily`. The
 * reader only trusts rows of the timezone it is asked for; anything else is computed live.
 *
 * ── Bookings and refunds (owner decisions O-16 / O-17, 2026-11-29) ───────────────
 * Service bookings belong to "online & services": `bookings` / `booking_amount` are only ever
 * set on the `unlocated` row, dated when the booking's money arrived (its vendor allocation, as
 * the owner's dashboard dates bookings). Refunds are SUBTRACTED per location: `refunded_amount`
 * is the goods part of the refunds completed that day, spread over the refunded order's
 * locations by item amount (a refund names no item), dated when the money went back
 * (`completedAt`, as the owner's dashboard dates refunds). A day may therefore carry a refund
 * and no sale. `booking_refunded_amount` is the same for bookings, on `unlocated`.
 *
 * A row with `vendor_id: null` and `location_key: 'covered:v2:<timezone>'` is a COVERAGE MARKER:
 * "the nightly job computed every vendor of that timezone for this day" — so a covered day with
 * no row is a genuine zero. Written only when every vendor of the zone succeeded.
 */

export interface LocationSalesFacts {
    location_key: string;
    day: string;
    orders: mongoose.Types.ObjectId[];
    customers: mongoose.Types.ObjectId[];
    units: number;
    gross_items_amount: number;
    /** O-16: service bookings sold that day — only on the `unlocated` row. */
    bookings: mongoose.Types.ObjectId[];
    booking_amount: number;
    /** O-17: goods refunded that day on this location's items; on `unlocated`, on bookings too. */
    refunded_amount: number;
    booking_refunded_amount: number;
}

export interface IVendorLocationSalesDaily extends Document, LocationSalesFacts {
    vendor_id: mongoose.Types.ObjectId | null;
    timezone: string;
    computed_at: Date;
}

/**
 * The coverage marker's `location_key` for one timezone. VERSIONED: `v2` since bookings and
 * refunds joined the rows (O-16 / O-17, 2026-11-29). A day covered by the first version has no
 * booking or refund figures, so its old marker (`covered:<tz>`) is no longer read — the reader
 * computes such a day live, and the next nightly pass refills the whole year under `v2`.
 * Bump it again whenever the row gains a figure.
 */
export const LOCATION_SALES_ROLLUP_VERSION = 'v2';
export const locationSalesCoverageKey = (timezone: string): string => `covered:${LOCATION_SALES_ROLLUP_VERSION}:${timezone}`;

const schema = new Schema<IVendorLocationSalesDaily>(
    {
        vendor_id: { type: Schema.Types.ObjectId, ref: MODELS.VENDOR, default: null },
        location_key: { type: String, required: true },
        day: { type: String, required: true },
        timezone: { type: String, required: true },
        orders: { type: [Schema.Types.ObjectId], default: [] },
        customers: { type: [Schema.Types.ObjectId], default: [] },
        units: { type: Number, default: 0 },
        gross_items_amount: { type: Number, default: 0 },
        bookings: { type: [Schema.Types.ObjectId], default: [] },
        booking_amount: { type: Number, default: 0 },
        refunded_amount: { type: Number, default: 0 },
        booking_refunded_amount: { type: Number, default: 0 },
        computed_at: { type: Date, required: true },
    },
    { versionKey: false },
);

// One row per (vendor | coverage marker, location, day). The reader's range query is this index
// (vendor, then the member's location keys, then the day range). Built by
// `migrate:team-insights-indexes` under this name.
schema.index(
    { vendor_id: 1, location_key: 1, day: 1 },
    { unique: true, name: 'vendor_location_sales_day_unique' },
);

export const VendorLocationSalesDailyModel = mongoose.model<IVendorLocationSalesDaily>(
    MODELS.VENDOR_LOCATION_SALES_DAILY,
    schema,
    COLLECTIONS.VENDOR_LOCATION_SALES_DAILY,
);
