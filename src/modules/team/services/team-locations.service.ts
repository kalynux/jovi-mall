import { Types } from 'mongoose';
import { VendorModel } from '../../vendors/vendor.model';
import { AgencyMagazinModel } from '../../magazin/models/magazin.model';
import type { IAgencyHeadquartersAddress } from '../../magazin/models/magazin.model';
import { AgencyStockLevelModel } from '../../inventory/models/agency-stock-level.model';
import { ProductModel } from '../../catalog/models/product.model';
import { TeamBusinessType } from '../domain/team-permission.catalog';
import {
  AgencyDepotSource,
  LocationEntry,
  agencyLocationCatalog,
  vendorLocationCatalog,
} from '../domain/team-location-catalog';

/**
 * Load a business's location catalog (`GET /team/locations`, and the scope check on invite /
 * member PATCH). The rules are pure in `domain/team-location-catalog.ts`; this file only reads.
 *
 * Vendor, at most four queries: the vendor's addresses, its counted stock rows grouped by depot,
 * its agency-stored products grouped by depot, then the Magazins of every agency named.
 */
export class TeamLocationsService {
  async catalogFor(businessType: TeamBusinessType, businessId: string): Promise<LocationEntry[]> {
    return businessType === 'vendor'
      ? await this.vendorCatalog(businessId)
      : await this.agencyCatalog(businessId);
  }

  private async agencyCatalog(agencyId: string): Promise<LocationEntry[]> {
    const magazin = await AgencyMagazinModel.findOne({ agency_id: agencyId })
      .select('name headquarters_addresses')
      .lean<{ name?: string | null; headquarters_addresses?: IAgencyHeadquartersAddress[] }>();
    return agencyLocationCatalog(agencyId, magazin?.name ?? null, magazin?.headquarters_addresses ?? []);
  }

  private async vendorCatalog(vendorId: string): Promise<LocationEntry[]> {
    const vendor = await VendorModel.findById(vendorId)
      .select('business_addresses default_delivery_agency_id')
      .lean<{ business_addresses?: unknown[]; default_delivery_agency_id?: Types.ObjectId | null }>();
    if (!vendor) return vendorLocationCatalog([], []);
    const vendorObjectId = new Types.ObjectId(vendorId);

    const stock = await AgencyStockLevelModel.aggregate<{ _id: { agency: Types.ObjectId; depot: Types.ObjectId } }>([
      { $match: { vendor_id: vendorObjectId, location_id: { $ne: null } } },
      { $group: { _id: { agency: '$agency_id', depot: '$location_id' } } },
    ]);

    const stored = await ProductModel.aggregate<{ _id: { agency: Types.ObjectId | null; depot: Types.ObjectId | null } }>([
      {
        $match: {
          vendorId: vendorObjectId,
          deletedAt: null,
          'delivery.pickup_location.source': 'agency_storage',
        },
      },
      { $group: { _id: { agency: '$delivery.agency_id', depot: '$delivery.pickup_location.agency_address_id' } } },
    ]);

    const byAgency = new Map<string, { stock: string[]; products: Array<string | null> }>();
    const slot = (agencyId: string) => {
      let entry = byAgency.get(agencyId);
      if (!entry) byAgency.set(agencyId, (entry = { stock: [], products: [] }));
      return entry;
    };
    for (const row of stock) {
      if (row._id?.agency && row._id.depot) slot(String(row._id.agency)).stock.push(String(row._id.depot));
    }
    for (const row of stored) {
      // A product with no agency of its own is stored by the vendor's default agency.
      const agency = row._id?.agency ?? vendor.default_delivery_agency_id ?? null;
      if (agency) slot(String(agency)).products.push(row._id?.depot ? String(row._id.depot) : null);
    }

    const agencyIds = [...byAgency.keys()];
    const magazins = agencyIds.length
      ? await AgencyMagazinModel.find({ agency_id: { $in: agencyIds } })
        .select('agency_id name headquarters_addresses')
        .lean<Array<{ agency_id: Types.ObjectId; name?: string | null; headquarters_addresses?: IAgencyHeadquartersAddress[] }>>()
      : [];
    const magazinOf = new Map(magazins.map((m) => [String(m.agency_id), m]));

    const depots: AgencyDepotSource[] = agencyIds.sort().map((agencyId) => ({
      agencyId,
      agencyName: magazinOf.get(agencyId)?.name ?? null,
      addresses: magazinOf.get(agencyId)?.headquarters_addresses ?? [],
      stockLocationIds: byAgency.get(agencyId)!.stock,
      productDepotIds: byAgency.get(agencyId)!.products,
    }));

    return vendorLocationCatalog((vendor.business_addresses ?? []) as never, depots);
  }
}

export const teamLocationsService = new TeamLocationsService();
