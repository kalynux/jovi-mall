/**
 * Test: the agency's region and depot filters on shipments (TEAM-ACCOUNTS-PLAN WP-7).
 *
 * Follows the scripts/test convention (plain ts-node, hand-rolled asserts, no framework).
 * DB-free, and it has to be: the three filter fields are written inside the checkout
 * transaction and the change-of-agency transaction, neither of which runs without Mongo —
 * so the ONE function that computes them is pure, and is driven here directly.
 *
 *   1. `addressRegionKey` — the resolver `canonicalizeAddressRegion` pins an address with.
 *   2. `computeShipmentRegionFields` — drop-off, vendor-address pickups, depot pickups
 *      (⚠ a null `agency_address_id` is the PRIMARY depot), unlocated items, de-duplication,
 *      an unknown region.
 *   3. The agency DTO, the list validator and the repository filter (the model is stubbed).
 *   4. Source scans — every shipment creator calls the helper, every item move re-derives
 *      the fields, the indexes are declared AND delivered by a migration, the route and
 *      the docs exist. ⚠ `orders/order.service` is READ AS TEXT, never imported: it hangs
 *      bare ts-node.
 *
 * Run: npm run test:shipment-regions
 */
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative, sep } from 'path';
import mongoose from 'mongoose';
import {
  computeShipmentRegionFields,
  toShipmentRegionFieldsDto,
  ShipmentRegionOrderLike,
} from '../../src/modules/shipments/domain/shipment-regions';
import { addressRegionKey, canonicalizeAddressRegion } from '../../src/core/validation/address-country.helper';
import { listCountryRegions } from '../../src/core/constants/locations.helper';
import {
  AgencyListShipmentsQuerySchema,
  AgentListShipmentsQuerySchema,
  ListShipmentsQuerySchema,
} from '../../src/modules/shipments/shipment.validator';
import { ShipmentModel } from '../../src/modules/shipments/shipment.model';
import { ShipmentRepository } from '../../src/modules/shipments/shipment.repository';
import { IAgencyHeadquartersAddress } from '../../src/modules/magazin/models/magazin.model';
import { GeoAddressInput } from '../../src/core/types/geo-address.types';
import { MIGRATIONS } from '../migrate';
import { PLANNED } from '../migrate-shipment-region-indexes';

let passed = 0;
let failed = 0;

function assert(name: string, fn: () => boolean): void {
  let ok: boolean;
  try {
    ok = fn();
  } catch (err) {
    console.log(`  ❌ ${name} — threw: ${(err as Error).message}`);
    failed++;
    return;
  }
  if (ok) {
    console.log(`  ✅ ${name}`);
    passed++;
  } else {
    console.log(`  ❌ ${name}`);
    failed++;
  }
}

const ROOT = join(__dirname, '..', '..');
const SRC = join(ROOT, 'src');
const read = (...parts: string[]): string => readFileSync(join(SRC, ...parts), 'utf8');
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// ─── Fixtures ────────────────────────────────────────────────────────────────

const DEPOT_PRIMARY = '507f1f77bcf86cd799439011';
const DEPOT_WEST = '507f1f77bcf86cd799439012';
const DEPOT_GONE = '507f1f77bcf86cd799439099';
const ITEM_1 = '60a000000000000000000001';
const ITEM_2 = '60a000000000000000000002';
const ITEM_3 = '60a000000000000000000003';
const ITEM_4 = '60a000000000000000000004';

type Components = { region?: string | null; city?: string | null; neighbourhood?: string | null; country_code?: string | null };
const geo = (components: Components) => ({ components });

const depot = (id: string, components: Components | null, loose: { region?: string | null; city?: string | null } = {}) =>
  ({
    _id: new mongoose.Types.ObjectId(id),
    label: null,
    region: loose.region ?? null,
    city: loose.city ?? null,
    address_description: 'x',
    geo: components ? geo(components) : null,
  }) as unknown as IAgencyHeadquartersAddress;

/** Primary in Littoral, second in West. */
const DEPOTS = [
  depot(DEPOT_PRIMARY, { region: 'Littoral', city: 'Douala', country_code: 'CM' }),
  depot(DEPOT_WEST, { region: 'West Region', city: 'Bafoussam', country_code: 'CM' }),
];

const vendorItem = (id: string, components: Components | null, loose: { city?: string; state?: string | null } = {}) => ({
  _id: new mongoose.Types.ObjectId(id),
  delivery: {
    pickup_location: {
      source: 'vendor_address' as const,
      vendor_address_id: new mongoose.Types.ObjectId(),
      agency_address_id: null,
      address_snapshot: {
        label: 'Shop',
        address_line1: 'x',
        city: loose.city ?? 'x',
        state: loose.state ?? null,
        geo: components ? geo(components) : null,
      },
    },
  },
});

const depotItem = (id: string, agencyAddressId: string | null) => ({
  _id: new mongoose.Types.ObjectId(id),
  delivery: {
    pickup_location: {
      source: 'agency_storage' as const,
      vendor_address_id: null,
      agency_address_id: agencyAddressId ? new mongoose.Types.ObjectId(agencyAddressId) : null,
      address_snapshot: null,
    },
  },
});

const unlocatedItem = (id: string) => ({ _id: new mongoose.Types.ObjectId(id), delivery: { pickup_location: null } });

const orderWith = (items: unknown[], dropoff: Components | null = { region: 'Centre', city: 'Yaoundé', country_code: 'CM' }) =>
  ({ delivery_address: dropoff ? geo(dropoff) : null, items }) as ShipmentRegionOrderLike;

const fields = (order: ShipmentRegionOrderLike, ids: string[], depots: IAgencyHeadquartersAddress[] | null = DEPOTS) => {
  const out = computeShipmentRegionFields({ order, orderItemIds: ids, agencyDepots: depots });
  return {
    dropoff: out.dropoff_region,
    regions: out.pickup_regions,
    depots: out.pickup_depot_ids.map((d) => d.toString()),
  };
};

// ─── 1. The resolver ─────────────────────────────────────────────────────────

console.log('\n1. addressRegionKey — the resolver an address is pinned with');

assert('a region is matched leniently to its key', () =>
  addressRegionKey({ region: 'Région du Centre', country_code: 'CM' }) === 'centre'
  && addressRegionKey({ region: 'Extrême-Nord', country_code: 'cm' }) === 'far_north');
assert('no usable region → the city names it, then the neighbourhood', () =>
  addressRegionKey({ region: null, city: 'Yaoundé', country_code: 'CM' }) === 'centre'
  && addressRegionKey({ region: 'Somewhere', city: 'Nowhere', neighbourhood: 'Douala', country_code: 'CM' }) === 'littoral');
assert('nothing recognised → null, and it never throws', () =>
  addressRegionKey({ region: 'Mars', city: 'Nowhere', country_code: 'CM' }) === null
  && addressRegionKey(null) === null
  && addressRegionKey(undefined) === null
  && addressRegionKey({}) === null);
assert('a country the dataset does not know → null', () =>
  addressRegionKey({ region: 'Centre', country_code: 'NG' }) === null);
assert('the fallback country is read only when the address carries none', () =>
  addressRegionKey({ region: 'Littoral' }) === null
  && addressRegionKey({ region: 'Littoral' }, 'CM') === 'littoral'
  && addressRegionKey({ region: 'Centre', country_code: 'NG' }, 'CM') === null);
assert('it is the SAME rule canonicalizeAddressRegion pins with (key ↔ stored name agree)', () => {
  const samples: Components[] = [
    { region: 'Centre Region', country_code: 'CM' },
    { region: null, city: 'Douala', country_code: 'CM' },
    { region: 'Far North', country_code: 'CM' },
  ];
  return samples.every((components) => {
    const pinned = canonicalizeAddressRegion(geo(components) as unknown as GeoAddressInput);
    // The stored (pinned) spelling resolves back to the very key the resolver gave.
    return addressRegionKey(pinned.components) === addressRegionKey(components) && addressRegionKey(components) !== null;
  });
});
assert('canonicalizeAddressRegion calls the resolver rather than repeating it', () => {
  const helper = read('core', 'validation', 'address-country.helper.ts');
  return helper.includes('const key = addressRegionKey(components);')
    && (helper.match(/regionKeyForCity\(/g) ?? []).length === 2; // both inside addressRegionKey
});

// ─── 2. The helper ───────────────────────────────────────────────────────────

console.log('\n2. computeShipmentRegionFields — drop-off');

assert('the drop-off region is the canonical KEY, not the stored name', () =>
  fields(orderWith([]), []).dropoff === 'centre');
assert('a drop-off with no region is named by its city', () =>
  fields(orderWith([], { city: 'Douala', country_code: 'CM' }), []).dropoff === 'littoral');
assert('an order with no drop-off snapshot (legacy) → null', () =>
  fields(orderWith([], null), []).dropoff === null);
assert('an unknown drop-off region → null, never the raw text', () =>
  fields(orderWith([], { region: 'Mars', city: 'Nowhere', country_code: 'CM' }), []).dropoff === null);
assert('a shipment with no items has no pickups', () =>
  same(fields(orderWith([]), []), { dropoff: 'centre', regions: [], depots: [] }));

console.log('\n   …vendor-address pickups');

assert('a vendor pickup contributes its SNAPSHOT region and no depot', () =>
  same(
    fields(orderWith([vendorItem(ITEM_1, { region: 'Littoral', country_code: 'CM' })]), [ITEM_1]),
    { dropoff: 'centre', regions: ['littoral'], depots: [] },
  ));
assert('a vendor snapshot is read whatever depots the agency has (even none)', () =>
  same(
    fields(orderWith([vendorItem(ITEM_1, { region: 'West', country_code: 'CM' })]), [ITEM_1], null).regions,
    ['west'],
  ));
assert('a vendor address saved before geocoding: its loose city, against the drop-off country', () =>
  same(fields(orderWith([vendorItem(ITEM_1, null, { city: 'Douala' })]), [ITEM_1]).regions, ['littoral']));
assert('…and with no drop-off country to lean on, it is omitted rather than guessed', () =>
  same(fields(orderWith([vendorItem(ITEM_1, null, { city: 'Douala' })], null), [ITEM_1]).regions, []));

console.log('\n   …agency-depot pickups');

assert('a named depot → its id and its region', () =>
  same(
    fields(orderWith([depotItem(ITEM_1, DEPOT_WEST)]), [ITEM_1]),
    { dropoff: 'centre', regions: ['west'], depots: [DEPOT_WEST] },
  ));
assert('⚠ a NULL agency_address_id is the PRIMARY depot — its real id is stored', () =>
  same(
    fields(orderWith([depotItem(ITEM_1, null)]), [ITEM_1]),
    { dropoff: 'centre', regions: ['littoral'], depots: [DEPOT_PRIMARY] },
  ));
assert('the primary is whichever depot is FIRST now (resolveHqAddress), not a fixed id', () =>
  same(
    fields(orderWith([depotItem(ITEM_1, null)]), [ITEM_1], [DEPOTS[1], DEPOTS[0]]),
    { dropoff: 'centre', regions: ['west'], depots: [DEPOT_WEST] },
  ));
assert('a dangling depot id (deleted depot) falls back to the primary', () =>
  same(fields(orderWith([depotItem(ITEM_1, DEPOT_GONE)]), [ITEM_1]).depots, [DEPOT_PRIMARY]));
assert('an agency with no depot on file → no depot id and no region (null or empty list)', () =>
  same(fields(orderWith([depotItem(ITEM_1, null)]), [ITEM_1], null), { dropoff: 'centre', regions: [], depots: [] })
  && same(fields(orderWith([depotItem(ITEM_1, null)]), [ITEM_1], []), { dropoff: 'centre', regions: [], depots: [] }));
assert('a legacy depot with no geocode: its loose region, against the drop-off country', () =>
  same(
    fields(orderWith([depotItem(ITEM_1, null)]), [ITEM_1], [depot(DEPOT_PRIMARY, null, { region: 'Littoral' })]),
    { dropoff: 'centre', regions: ['littoral'], depots: [DEPOT_PRIMARY] },
  ));
assert('a depot whose region nothing recognises still yields its ID (the depot filter works)', () =>
  same(
    fields(orderWith([depotItem(ITEM_1, null)]), [ITEM_1], [depot(DEPOT_PRIMARY, { region: 'Mars', city: 'Nowhere', country_code: 'CM' })]),
    { dropoff: 'centre', regions: [], depots: [DEPOT_PRIMARY] },
  ));

console.log('\n   …unlocated items, de-duplication, scope');

assert('an item with no pickup location (unlocated / pre-snapshot) contributes nothing', () =>
  same(fields(orderWith([unlocatedItem(ITEM_1)]), [ITEM_1]), { dropoff: 'centre', regions: [], depots: [] }));
assert('an item with no delivery block at all (a digital line) contributes nothing', () =>
  same(
    fields(orderWith([{ _id: new mongoose.Types.ObjectId(ITEM_1) }]), [ITEM_1]),
    { dropoff: 'centre', regions: [], depots: [] },
  ));
assert('an id that is not on the order is ignored, not an error', () =>
  same(fields(orderWith([]), [ITEM_4]), { dropoff: 'centre', regions: [], depots: [] }));
assert('two pickups in one region, two items in one depot → ONE entry each', () =>
  same(
    fields(
      orderWith([
        vendorItem(ITEM_1, { region: 'Littoral', country_code: 'CM' }),
        vendorItem(ITEM_2, { region: 'Région du Littoral', country_code: 'CM' }),
        depotItem(ITEM_3, null),
        depotItem(ITEM_4, DEPOT_PRIMARY),
      ]),
      [ITEM_1, ITEM_2, ITEM_3, ITEM_4],
    ),
    { dropoff: 'centre', regions: ['littoral'], depots: [DEPOT_PRIMARY] },
  ));
assert('a mixed shipment lists EVERY pickup region and depot, in item order', () =>
  same(
    fields(
      orderWith([
        depotItem(ITEM_1, DEPOT_WEST),
        vendorItem(ITEM_2, { region: 'Centre', country_code: 'CM' }),
        depotItem(ITEM_3, null),
      ]),
      [ITEM_1, ITEM_2, ITEM_3],
    ),
    { dropoff: 'centre', regions: ['west', 'centre', 'littoral'], depots: [DEPOT_WEST, DEPOT_PRIMARY] },
  ));
assert('only the items ON this shipment count — the order may carry others', () =>
  same(
    fields(
      orderWith([
        depotItem(ITEM_1, DEPOT_WEST),
        vendorItem(ITEM_2, { region: 'Centre', country_code: 'CM' }),
      ]),
      [ITEM_2],
    ),
    { dropoff: 'centre', regions: ['centre'], depots: [] },
  ));
assert('an unknown pickup region is omitted while the known ones stay', () =>
  same(
    fields(
      orderWith([
        vendorItem(ITEM_1, { region: 'Mars', city: 'Nowhere', country_code: 'CM' }),
        vendorItem(ITEM_2, { region: 'West', country_code: 'CM' }),
      ]),
      [ITEM_1, ITEM_2],
    ).regions,
    ['west'],
  ));
assert('item ids are accepted as strings or ObjectIds, and depot ids come back as ObjectIds', () => {
  const order = orderWith([depotItem(ITEM_1, null)]);
  const out = computeShipmentRegionFields({
    order,
    orderItemIds: [new mongoose.Types.ObjectId(ITEM_1)],
    agencyDepots: DEPOTS,
  });
  return out.pickup_depot_ids.length === 1
    && out.pickup_depot_ids[0] instanceof mongoose.Types.ObjectId
    && out.pickup_depot_ids[0].toString() === DEPOT_PRIMARY;
});
assert('pure: the order and the depot list are not mutated', () => {
  const order = orderWith([depotItem(ITEM_1, null), vendorItem(ITEM_2, { region: 'West', country_code: 'CM' })]);
  const before = JSON.stringify([order, DEPOTS]);
  computeShipmentRegionFields({ order, orderItemIds: [ITEM_1, ITEM_2], agencyDepots: DEPOTS });
  return JSON.stringify([order, DEPOTS]) === before;
});

// ─── 3. DTO, validator, repository filter ────────────────────────────────────

console.log('\n3. What the agency reads, and what it may filter by');

assert('the DTO exposes the three fields in camelCase, ids as strings', () =>
  same(
    toShipmentRegionFieldsDto({
      dropoff_region: 'centre',
      pickup_regions: ['west', 'littoral'],
      pickup_depot_ids: [new mongoose.Types.ObjectId(DEPOT_WEST)],
    }),
    { dropoffRegion: 'centre', pickupRegions: ['west', 'littoral'], pickupDepotIds: [DEPOT_WEST] },
  ));
assert('a shipment predating the fields reads as null / empty (no backfill)', () =>
  same(toShipmentRegionFieldsDto({}), { dropoffRegion: null, pickupRegions: [], pickupDepotIds: [] }));
assert('a new Shipment document defaults to null / empty', () => {
  const doc = new ShipmentModel({ order_id: new mongoose.Types.ObjectId(), agency_id: new mongoose.Types.ObjectId() });
  return doc.dropoff_region === null && same(doc.pickup_regions, []) && same(doc.pickup_depot_ids, []);
});

assert('the agency query accepts the three filters and lowercases a region key', () => {
  const q = AgencyListShipmentsQuerySchema.parse({ dropoffRegion: ' Far_North ', pickupRegion: 'littoral', depot: DEPOT_WEST });
  return q.dropoffRegion === 'far_north' && q.pickupRegion === 'littoral' && q.depot === DEPOT_WEST
    && q.page === 1 && q.limit === 20;
});
assert('all three are optional', () => {
  const q = AgencyListShipmentsQuerySchema.parse({});
  return q.dropoffRegion === undefined && q.pickupRegion === undefined && q.depot === undefined;
});
assert('a region NAME is refused — the filter takes a key', () =>
  !AgencyListShipmentsQuerySchema.safeParse({ dropoffRegion: 'Centre Region' }).success
  && !AgencyListShipmentsQuerySchema.safeParse({ pickupRegion: 'Extrême-Nord' }).success
  && !AgencyListShipmentsQuerySchema.safeParse({ pickupRegion: '' }).success);
assert('a malformed depot id is refused (400, not a CastError)', () =>
  !AgencyListShipmentsQuerySchema.safeParse({ depot: 'primary' }).success);
assert('every region key of the dataset passes the key shape', () =>
  listCountryRegions('CM').length === 10
  && listCountryRegions('CM').every((r) => AgencyListShipmentsQuerySchema.safeParse({ dropoffRegion: r.key }).success));
assert('the AGENT list and the shared schema do not take them', () => {
  const agent = AgentListShipmentsQuerySchema.parse({ dropoffRegion: 'centre', depot: DEPOT_WEST }) as Record<string, unknown>;
  const shared = ListShipmentsQuerySchema.parse({ pickupRegion: 'centre' }) as Record<string, unknown>;
  return !('dropoffRegion' in agent) && !('depot' in agent) && !('pickupRegion' in shared);
});

// ─── The repository filter, against a stubbed model ──────────────────────────

async function repositoryFilterCases(): Promise<void> {
  const model = ShipmentModel as unknown as Record<string, unknown>;
  const original = { countDocuments: model.countDocuments, find: model.find };
  const seen: { filter: Record<string, unknown> | null } = { filter: null };
  let queries = 0;
  const chain = { sort: () => chain, skip: () => chain, limit: () => chain, exec: async () => [] };
  model.countDocuments = (filter: Record<string, unknown>) => {
    seen.filter = filter;
    queries++;
    return { exec: async () => 0 };
  };
  model.find = () => {
    queries++;
    return chain;
  };

  const repo = new ShipmentRepository();
  const AGENCY = '507f1f77bcf86cd7994390aa';
  const run = async (filters: Record<string, string>): Promise<Record<string, unknown> | null> => {
    seen.filter = null;
    await repo.findByAgencyPaginated(AGENCY, filters as never);
    return seen.filter;
  };

  try {
    const none = await run({});
    assert('no filter → the agency scope only (and never `pending`)', () =>
      same(none, { agency_id: AGENCY, status: { $ne: 'pending' } }));

    const dropoff = await run({ dropoffRegion: 'centre' });
    assert('dropoffRegion → an equality on dropoff_region', () => dropoff?.dropoff_region === 'centre');

    const pickup = await run({ pickupRegion: 'west' });
    assert('pickupRegion → a match on the pickup_regions ARRAY (any pickup matches)', () =>
      pickup?.pickup_regions === 'west');

    const byDepot = await run({ depot: DEPOT_WEST });
    assert('depot → a match on the pickup_depot_ids ARRAY, as an ObjectId, with no "or null" branch', () =>
      byDepot?.pickup_depot_ids instanceof mongoose.Types.ObjectId
      && (byDepot.pickup_depot_ids as mongoose.Types.ObjectId).toString() === DEPOT_WEST
      && !('$or' in byDepot));

    const all = await run({ status: 'assigned', dropoffRegion: 'centre', pickupRegion: 'west', depot: DEPOT_WEST });
    assert('the filters compose (AND) with each other and with status', () =>
      all?.status === 'assigned' && all.dropoff_region === 'centre' && all.pickup_regions === 'west'
      && !!all.pickup_depot_ids && all.agency_id === AGENCY);

    const pending = await run({ status: 'pending', dropoffRegion: 'centre' });
    assert('a region filter cannot re-admit `pending` shipments', () =>
      same(pending?.status, { $ne: 'pending' }));

    queries = 0;
    const page = await repo.findByAgencyPaginated(AGENCY, { depot: 'not-an-id' });
    assert('a malformed depot id answers NOTHING, and never widens the list by being dropped', () =>
      page.data.length === 0 && page.meta.total === 0 && queries === 0);
  } finally {
    model.countDocuments = original.countDocuments;
    model.find = original.find;
  }
}

// ─── 4. Source scans ─────────────────────────────────────────────────────────

/** Every .ts file under src/, as [posix-relative path, text]. */
function sourceFiles(): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name.endsWith('.ts')) out.push([relative(SRC, full).split(sep).join('/'), readFileSync(full, 'utf8')]);
    }
  };
  walk(SRC);
  return out;
}

/** The text of the call starting at `index` up to its closing `}, session)` / `})`. */
function callBlock(text: string, index: number): string {
  const end = text.indexOf('}, session)', index);
  return text.slice(index, end === -1 ? index + 2000 : end);
}

function sourceScans(): void {
  console.log('\n4. Every creator computes the fields, in one place');

  const files = sourceFiles();
  const REPOSITORY = 'modules/shipments/shipment.repository.ts';
  const CREATORS = ['modules/orders/order.service.ts', 'modules/orders/vendor-order.service.ts'];

  // A shipment is created through the repository (any of the names it is held under)…
  const REPO_CREATE = /\b(?:shipmentRepo|shipmentRepository|shipments)\.create\(/g;
  // …and never by reaching past it.
  const RAW_CREATE = /\bShipmentModel\.(?:create|insertMany)\(|new ShipmentModel\(/;

  assert('nothing outside the repository writes a Shipment document directly', () => {
    const offenders = files.filter(([path, text]) => path !== REPOSITORY && RAW_CREATE.test(text)).map(([path]) => path);
    if (offenders.length > 0) console.log(`     direct creators: ${offenders.join(', ')}`);
    return offenders.length === 0;
  });
  assert('the repository has ONE create and no upsert that could mint a shipment', () => {
    const repo = read('modules', 'shipments', 'shipment.repository.ts');
    return (repo.match(/ShipmentModel\.create\(/g) ?? []).length === 2 // the session and the session-less form
      && (repo.match(/async create\(/g) ?? []).length === 1
      && !/upsert:\s*true/.test(repo);
  });
  assert('ShipmentRepository.create REQUIRES the fields by type — a creator without them does not compile', () =>
    read('modules', 'shipments', 'shipment.repository.ts')
      .includes('async create(data: Partial<IShipment> & ShipmentRegionFields, session?: ClientSession)'));

  const creators = files.filter(([, text]) => (text.match(REPO_CREATE) ?? []).length > 0);
  assert('the shipment creators are exactly checkout and the change of agency', () => {
    const found = creators.map(([path]) => path).sort();
    if (!same(found, [...CREATORS].sort())) console.log(`     found: ${found.join(', ')}`);
    return same(found, [...CREATORS].sort());
  });
  for (const [path, text] of creators) {
    assert(`${path}: every create passes computeShipmentRegionFields(…)`, () => {
      const calls = [...text.matchAll(REPO_CREATE)];
      return calls.length > 0
        && calls.every((call) => callBlock(text, call.index!).includes('...computeShipmentRegionFields({'));
    });
    assert(`${path}: imports the helper from the one place it lives`, () =>
      text.includes("import { computeShipmentRegionFields } from '../shipments/domain/shipment-regions';"));
  }

  assert('the three stored fields are named in three files only: the model, the repository, the helper', () => {
    // A fourth file naming one of them IN CODE is a second writer (or a reader that should
    // go through the DTO) — either way it belongs in this list on purpose, not by accident.
    // Comments are stripped first: a doc comment pointing at the fields is not a writer.
    const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const naming = files
      .filter(([, text]) => /\b(?:dropoff_region|pickup_regions|pickup_depot_ids)\b/.test(code(text)))
      .map(([path]) => path)
      .sort();
    const expected = [
      'modules/shipments/domain/shipment-regions.ts',
      'modules/shipments/shipment.model.ts',
      REPOSITORY,
    ].sort();
    if (!same(naming, expected)) console.log(`     found: ${naming.join(', ')}`);
    return same(naming, expected);
  });
  assert('the helper is pure: no repository or service import, and a model only as a TYPE', () => {
    const helper = read('modules', 'shipments', 'domain', 'shipment-regions.ts');
    const imports = helper.split('\n').filter((line) => line.startsWith('import '));
    return imports.length === 4
      && imports.every((line) => !/repositor|\.service'/.test(line))
      && imports.filter((line) => /\.model'/.test(line)).every((line) => line.startsWith('import type '))
      && helper.includes("import { resolveHqAddress } from '../../magazin/domain/hq-address.resolver';")
      && helper.includes("import { addressRegionKey } from '../../../core/validation/address-country.helper';");
  });
  assert('checkout resolves depot pickups against the agency of EACH shipment, read IN the checkout session', () => {
    const order = read('modules', 'orders', 'order.service.ts');
    return order.includes('agencyDepots: depotsByAgency.get(agencyId),')
      && order.includes('orderItemIds: shipmentItems.map((item) => item.order_item_id),')
      && /depotsByAgency = await this\.magazinRepo\.findHqAddressListsByAgencyIds\([\s\S]{0,400}?\.map\(\(\[agencyId\]\) => agencyId\),\s*session\s*\)/.test(order);
  });

  console.log('\n5. Regrouping — the fields follow the items');

  const ITEM_MOVE = /\b(?:shipmentRepo|shipmentRepository|shipments)\.(?:addItem|removeItem)\(/;
  const movers = files.filter(([, text]) => ITEM_MOVE.test(text));
  assert('the only place a shipment gains or loses an item is the change of agency', () =>
    same(movers.map(([path]) => path), ['modules/orders/vendor-order.service.ts']));
  assert('…and it re-derives the fields for BOTH shipments, in the same transaction', () => {
    const vendor = read('modules', 'orders', 'vendor-order.service.ts');
    const restamps = vendor.match(/await this\.shipmentRepo\.setRegionFields\((?:destinationId|sourceShipmentId), computeShipmentRegionFields\(\{[\s\S]*?\}\), session\);/g) ?? [];
    return restamps.length === 2
      && vendor.includes('orderItemIds: destShipment!.items.map((si) => si.order_item_id),')
      && vendor.includes('orderItemIds: remainingSource.items.map((si) => si.order_item_id),')
      && vendor.includes('agencyDepots: depotsByAgency.get(remainingSource.agency_id.toString()),');
  });
  assert('the depots are those of the two agencies whose shipments change, read IN the session', () =>
    /depotsByAgency = await this\.magazinRepo\.findHqAddressListsByAgencyIds\(\s*\[deliveryAgencyId, \.\.\.\(source \? \[source\.agency_id\.toString\(\)\] : \[\]\)\],\s*session\s*\)/
      .test(read('modules', 'orders', 'vendor-order.service.ts')));
  assert('the administrator\'s move has no second implementation — it rides the same core', () => {
    const admin = read('modules', 'shipments', 'admin-shipment-agency.service.ts');
    return admin.includes('await this.vendorOrders.moveItemsToAgency(') && !ITEM_MOVE.test(admin) && !/\.create\(/.test(admin);
  });
  assert('setRegionFields writes all three, in the caller\'s session', () => {
    const repo = read('modules', 'shipments', 'shipment.repository.ts');
    const body = repo.slice(repo.indexOf('async setRegionFields('), repo.indexOf('async setRegionFields(') + 600);
    return body.includes('dropoff_region: fields.dropoff_region,')
      && body.includes('pickup_regions: fields.pickup_regions,')
      && body.includes('pickup_depot_ids: fields.pickup_depot_ids,')
      && body.includes('{ session: session ?? undefined }');
  });

  console.log('\n6. Indexes — declared on the schema AND delivered by a migration');

  const declared = ShipmentModel.schema.indexes().map(([key]) => JSON.stringify(key));
  assert('the schema declares both region indexes', () =>
    declared.includes(JSON.stringify({ agency_id: 1, dropoff_region: 1, created_at: -1 }))
    && declared.includes(JSON.stringify({ agency_id: 1, pickup_regions: 1, created_at: -1 })));
  assert('the migration builds exactly those two, on `shipments`', () =>
    PLANNED.length === 2
    && PLANNED.every((p) => p.collection === 'shipments' && declared.includes(JSON.stringify(p.key))));
  assert('…under Mongoose\'s default names, so the catch-all finds them present', () =>
    PLANNED.every((p) => p.name === Object.entries(p.key).map(([field, dir]) => `${field}_${dir}`).join('_')));
  assert('neither is unique — an index build that cannot fail on existing data', () =>
    PLANNED.every((p) => !p.options || !('unique' in p.options)));
  assert('there is no backfill: the migration writes no document', () => {
    const script = readFileSync(join(ROOT, 'scripts', 'migrate-shipment-region-indexes.ts'), 'utf8');
    return !/updateMany|updateOne|bulkWrite|insert/.test(script) && script.includes("process.argv.includes('--dry-run')");
  });
  assert('it is registered in MIGRATIONS, among the index builds and before the catch-all', () => {
    const names = MIGRATIONS.map((m) => m.name);
    const at = names.indexOf('migrate:shipment-region-indexes');
    const row = MIGRATIONS[at];
    return at > names.indexOf('migrate:retire-admin-role')
      && at > names.indexOf('migrate:storefront-indexes')
      && at < names.indexOf('migrate:declared-indexes')
      && names.indexOf('migrate:declared-indexes') === names.length - 1
      && row.file === 'scripts/migrate-shipment-region-indexes.ts' && row.dryRun === true;
  });
  assert('…and bound in package.json under the same name', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    return pkg.scripts['migrate:shipment-region-indexes'] === 'ts-node scripts/migrate-shipment-region-indexes.ts'
      && pkg.scripts['test:shipment-regions'] === 'ts-node scripts/test/test-shipment-regions.ts';
  });

  console.log('\n7. The HTTP surface and its docs');

  const routes = read('modules', 'delivery', 'agency.routes.ts');
  const controller = read('modules', 'shipments', 'shipment.controller.ts');
  // Matched by path and handler, with anything between: WP-1 inserts a per-route permission
  // declaration on every agency route, and this pin must not be what breaks when it does.
  const lines = routes.split('\n');
  const at = (path: string, handler: string): number =>
    lines.findIndex((line) =>
      line.startsWith(`router.get('${path}',`) && line.trimEnd().endsWith(`ShipmentController.${handler});`));
  assert('GET /api/agency/regions is mounted beside the shipment list, on the same chain', () => {
    const regions = at('/regions', 'listRegionsForAgency');
    return regions > -1
      && regions > at('/shipments', 'listForAgency') && at('/shipments', 'listForAgency') > -1
      && regions < at('/shipments/:id', 'getDetailForAgency')
      && lines.findIndex((line) => line.startsWith("router.use(requireRole(['agency']));")) < regions;
  });
  assert('the regions come from the agency\'s OWN country, never from the request', () => {
    const body = controller.slice(controller.indexOf('static listRegionsForAgency'), controller.indexOf('static getDetailForAgency'));
    return body.includes('req.auth!.role_entity.country') && body.includes('listCountryRegions(country)')
      && !/req\.(query|params|body)/.test(body);
  });
  assert('the agency list parses its own schema and passes all three filters on', () =>
    controller.includes('AgencyListShipmentsQuerySchema.parse(req.query)')
    && controller.includes('{ status, q, dropoffRegion, pickupRegion, depot }'));
  assert('the three fields are on the agency list row and the agency detail only', () => {
    const service = read('modules', 'shipments', 'shipment.service.ts');
    return (service.match(/toShipmentRegionFieldsDto\(shipment\)/g) ?? []).length === 2
      && service.includes("...(viewer.role === 'agency' ? toShipmentRegionFieldsDto(shipment) : {}),");
  });
  assert('api-doc/agency/shipments.md documents the filters, the fields and the endpoint', () => {
    const doc = readFileSync(join(ROOT, 'api-doc', 'agency', 'shipments.md'), 'utf8');
    return ['dropoffRegion', 'pickupRegion', '`depot`', 'pickupRegions', 'pickupDepotIds', 'GET /api/agency/regions', 'no backfill']
      .every((needle) => doc.toLowerCase().includes(needle.toLowerCase()));
  });
}

// ─── Run ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  await repositoryFilterCases();
  sourceScans();
  console.log(`\n${failed === 0 ? '✅' : '❌'} ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.log(`\n❌ the suite itself threw: ${(err as Error).message}`);
  process.exit(1);
});
