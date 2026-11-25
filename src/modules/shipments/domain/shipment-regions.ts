import { Types } from 'mongoose';
import { addressRegionKey } from '../../../core/validation/address-country.helper';
import { resolveHqAddress } from '../../magazin/domain/hq-address.resolver';
import type { IAgencyHeadquartersAddress } from '../../magazin/models/magazin.model';

/**
 * Where a shipment is going and where it is collected, as FILTER fields
 * (TEAM-ACCOUNTS-PLAN WP-7 — the agency's region and depot filters).
 *
 * A shipment carries no address of its own: the drop-off is on its order, each
 * pickup is on an order item, and a depot pickup is resolved live from the agency's
 * Magazin. None of that can be filtered on in a paginated list, so the three
 * answers are denormalised onto the shipment when it is created and re-derived
 * when its items change:
 *
 *   dropoff_region    the customer's region — a canonical region KEY, or null
 *   pickup_regions    the region key of every pickup (one per distinct region)
 *   pickup_depot_ids  the agency depots it is collected from (real depot ids)
 *
 * ── This file is the ONLY place they are computed ────────────────────────────
 * Every creator (checkout, the change of agency) calls `computeShipmentRegionFields`;
 * `ShipmentRepository.create` requires its result by type, so a third creator
 * cannot forget. Pure on purpose — no repository, no service — so it is tested
 * without a database (`npm run test:shipment-regions`).
 *
 * ── The rules ────────────────────────────────────────────────────────────────
 * - Region keys come from `addressRegionKey`, THE resolver `canonicalizeAddressRegion`
 *   pins an address with, so a filter value from `GET /api/agency/regions` matches
 *   what an address was stored as.
 * - A `vendor_address` pickup reads the address SNAPSHOT on the order item.
 * - An `agency_storage` pickup names a depot by id, and ⚠ **a null
 *   `agency_address_id` means the agency's PRIMARY depot**. It is resolved with
 *   `resolveHqAddress` against the depots of the agency CARRYING the shipment —
 *   the same call `ShipmentService._resolvePickupEntries` routes the agent with —
 *   so `pickup_depot_ids` always holds a real depot id and a depot filter is a
 *   plain match (no "or null" branch at query time).
 * - An item with no pickup location (a product predating the snapshot) contributes
 *   nothing. A region nothing recognises is omitted, never guessed.
 *
 * ⚠ They are a SNAPSHOT for filtering, not an address. The agent is still routed
 * from the live depot record; if an agency later reorders its depots, a shipment
 * created before keeps the depot id it was created with.
 */
export interface ShipmentRegionFields {
  dropoff_region: string | null;
  pickup_regions: string[];
  pickup_depot_ids: Types.ObjectId[];
}

interface AddressComponentsLike {
  region?: string | null;
  city?: string | null;
  neighbourhood?: string | null;
  country_code?: string | null;
}

interface GeoLike {
  components?: AddressComponentsLike | null;
}

/** The part of an order item's pickup snapshot this reads (`orders/order.model.ts`). */
interface PickupLocationLike {
  source: 'vendor_address' | 'agency_storage';
  agency_address_id?: { toString(): string } | null;
  address_snapshot?: {
    city?: string | null;
    state?: string | null;
    geo?: GeoLike | null;
  } | null;
}

interface OrderItemLike {
  _id?: { toString(): string } | null;
  delivery?: { pickup_location?: PickupLocationLike | null } | null;
}

export interface ShipmentRegionOrderLike {
  delivery_address?: GeoLike | null;
  items?: OrderItemLike[] | null;
}

export interface ShipmentRegionInput {
  /** The order the shipment belongs to: its drop-off and its items' pickup snapshots. */
  order: ShipmentRegionOrderLike;
  /** The order items riding on THIS shipment (`shipment.items[].order_item_id`). */
  orderItemIds: Array<string | { toString(): string }>;
  /**
   * The depots (`headquarters_addresses`) of the agency CARRYING the shipment. Read only
   * for `agency_storage` items; pass null/empty when the agency has none on file.
   */
  agencyDepots: IAgencyHeadquartersAddress[] | null | undefined;
}

export function computeShipmentRegionFields(input: ShipmentRegionInput): ShipmentRegionFields {
  const dropoff = input.order.delivery_address?.components ?? null;
  const dropoffRegion = addressRegionKey(dropoff);
  // A pickup stored without a country code of its own (legacy plain text) is read
  // against the drop-off's country: a delivery does not cross a border.
  const fallbackCountry = dropoff?.country_code ?? null;

  const itemsById = new Map<string, OrderItemLike>();
  for (const item of input.order.items ?? []) {
    if (item?._id) itemsById.set(item._id.toString(), item);
  }

  const regions: string[] = [];
  const depotIds: string[] = [];
  const add = (list: string[], value: string | null | undefined): void => {
    if (value && !list.includes(value)) list.push(value);
  };

  for (const orderItemId of input.orderItemIds) {
    const pickup = itemsById.get(orderItemId.toString())?.delivery?.pickup_location;
    if (!pickup) continue; // unlocated: no pickup snapshot on this item

    if (pickup.source === 'agency_storage') {
      // Null id → the primary depot; a dangling id → the primary too (resolveHqAddress).
      const depot = resolveHqAddress(input.agencyDepots, pickup.agency_address_id);
      if (!depot) continue; // the agency has no depot on file at all
      add(depotIds, depot._id?.toString());
      add(
        regions,
        addressRegionKey(depot.geo?.components, fallbackCountry) ??
          // A legacy depot with no geocode: its loose region / city.
          addressRegionKey(
            { region: depot.region, city: depot.city },
            depot.geo?.components?.country_code ?? fallbackCountry,
          ),
      );
      continue;
    }

    const snapshot = pickup.address_snapshot;
    if (!snapshot) continue;
    add(
      regions,
      addressRegionKey(snapshot.geo?.components, fallbackCountry) ??
        // A vendor address saved before geocoding: its loose state / city.
        addressRegionKey(
          { region: snapshot.state, city: snapshot.city },
          snapshot.geo?.components?.country_code ?? fallbackCountry,
        ),
    );
  }

  return {
    dropoff_region: dropoffRegion,
    pickup_regions: regions,
    pickup_depot_ids: depotIds.map((id) => new Types.ObjectId(id)),
  };
}

/** The three fields as the agency reads them on a shipment (list row and detail). */
export interface ShipmentRegionFieldsDto {
  dropoffRegion: string | null;
  pickupRegions: string[];
  pickupDepotIds: string[];
}

/**
 * A shipment created before these fields existed carries none — it reads as "no region,
 * no pickups", and so matches no region or depot filter. There is no backfill.
 */
export function toShipmentRegionFieldsDto(shipment: {
  dropoff_region?: string | null;
  pickup_regions?: string[] | null;
  pickup_depot_ids?: Array<{ toString(): string }> | null;
}): ShipmentRegionFieldsDto {
  return {
    dropoffRegion: shipment.dropoff_region ?? null,
    pickupRegions: [...(shipment.pickup_regions ?? [])],
    pickupDepotIds: (shipment.pickup_depot_ids ?? []).map((id) => id.toString()),
  };
}
