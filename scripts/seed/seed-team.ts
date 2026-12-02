/**
 * Seed: team accounts (TEAM-ACCOUNTS-PLAN § WP-13).
 *
 * Builds three businesses with staff, so every team screen, the workspace picker, location scope
 * and the invitation page have something real to render:
 *
 *   SELLER   "Marché Akwa" (vendor, kind seller) — plan `growth` (10 seats)
 *            locations: address A (Akwa), address B (Bonabéri), and depot 1 of the agency below,
 *            which stores one of its products — plus "online & services"
 *            staff:  Manager     (all locations)
 *                    Clerk       (address A only, preset order_handler)
 *                    Accountant  (all locations, preset accountant + custom role "Money access"
 *                                 = `money.read` granted BY NAME — D-5: never in a preset)
 *            pending invitation: Support
 *   PROVIDER "Studio Sawa" (vendor, kind provider) — plan `provider_plus` (3 seats)
 *            staff:  Listings    ("online & services" only, custom role "Listings" = listings.manage)
 *            pending invitation: Support
 *   AGENCY   "Sawa Express" (agency, two depots) — plan Agency Free (3 seats)
 *            staff:  Dispatcher  (all depots)
 *                    Warehouse   (depot 1 only)
 *            pending invitation: Support
 *
 * Seats used: seller 3 + 1 invited = 4 of 10 · provider 1 + 1 = 2 of 3 · agency 2 + 1 = 3 of 3.
 * The limits are the seeded plans' `max_team_members` — so `npm run seed:plans` must have run
 * first (this script refuses to start otherwise; it never writes a plan).
 *
 * ── Through the API's own code, not raw inserts ─────────────────────────────────
 * The owners, businesses, addresses, depots and three products are model writes (like every
 * other seed). Everything TEAM-shaped goes through the services the API calls:
 * `SubscriberPlanService.assignPlan` (the plan), `TeamManagementService.createRole` / `.invite`
 * (custom roles and invitations: seat check, scope check, one transaction with its
 * `team_member_events` row) and `TeamInvitationService.register` (the staff account: `roles: []`,
 * the Terms acceptance, the `accepted` event, `is_member` set only on the seated row). So the
 * seeded rows pass exactly the invariants the API's rows pass.
 *
 * The one write outside a service: an invitation's token is random and never stored, so the
 * script plants a KNOWN one on the row (its SHA-256, the same way the live suites do — exactly
 * what reading the link out of the e-mail would give). The three pending invitations get a token
 * derived from a fixed string, so their links are the same on every run and can be printed.
 * Printing a SEED invitation's link is deliberate; it gives nothing over a real account.
 *
 * ── Nothing leaves the machine ─────────────────────────────────────────────────
 * `MAIL_PROVIDER` is forced to `console` (the invitation e-mails are printed as one-line stubs,
 * never sent) and WhatsApp invitations are forced off.
 *
 * ── Idempotent: wipe, then build ───────────────────────────────────────────────
 * Cleanup runs first and removes only what is reachable from the fixed `7ea5…` ids and the
 * `teamseed-` e-mail tag, so a second run produces the same world. `--clean` wipes only.
 *
 * ⛔ It REFUSES `NODE_ENV=production` and any MongoDB that is not localhost / 127.0.0.1 — it
 * creates accounts with a published password.
 *
 * PREREQUISITES
 *   • MongoDB running as a replica set (the team writes are transactions)
 *   • `npm run seed:plans`
 *
 * Run:
 *   npm run seed:team            # wipe + reseed
 *   npm run seed:team -- --clean # wipe only
 */
import dotenv from 'dotenv';
dotenv.config();

// Before any import that reads them: invitations print to the console and never send.
process.env.MAIL_PROVIDER = 'console';
process.env.TEAM_WHATSAPP_INVITES_ENABLED = 'false';

import crypto from 'crypto';
import bcrypt from 'bcrypt';
import mongoose, { Types } from 'mongoose';

import { UserModel } from '../../src/modules/users/user.model';
import { VendorModel } from '../../src/modules/vendors/vendor.model';
import { VendorSettingsModel } from '../../src/modules/vendors/models/vendor-settings.model';
import { StoreModel } from '../../src/modules/store/models/store.model';
import { DeliveryAgencyModel } from '../../src/modules/delivery/delivery-agency.model';
import { AgencyMagazinModel } from '../../src/modules/magazin/models/magazin.model';
import { ProductModel } from '../../src/modules/catalog/models/product.model';
import { ProductVariantModel } from '../../src/modules/catalog/models/product-variant.model';
import { PricingPlanModel } from '../../src/modules/billing/models/pricing-plan.model';
import { SubscriberPlanModel } from '../../src/modules/billing/models/subscriber-plan.model';
import { CreditWalletModel } from '../../src/modules/billing/models/credit-wallet.model';
import { CreditTransactionModel } from '../../src/modules/billing/models/credit-transaction.model';
import { subscriberPlanService } from '../../src/modules/billing/services/subscriber-plan.service';
import { TeamMemberModel } from '../../src/modules/team/models/team-member.model';
import { TeamMemberEventModel } from '../../src/modules/team/models/team-member-event.model';
import { TeamRoleModel } from '../../src/modules/team/models/team-role.model';
import { TeamActivityModel } from '../../src/modules/team/models/team-activity.model';
import { AuthOneTimeCodeModel } from '../../src/modules/auth/models/auth-one-time-code.model';
import { teamManagementService, TeamOwnerContext, InviteInput } from '../../src/modules/team/services/team-management.service';
import { teamInvitationService } from '../../src/modules/team/services/team-invitation.service';
import { hashInviteToken } from '../../src/modules/team/domain/team-invitation';
import { invitationLink } from '../../src/modules/team/domain/team-invitation-copy';
import { categoryResolutionService } from '../../src/modules/categories/services/category-resolution.service';
import { IGeoAddress } from '../../src/core/types/geo-address.types';
import { closeRedisClients } from '../../src/infra/redis/redis.factory';

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/jovi_mall';
const CLEAN_ONLY = process.argv.includes('--clean');

/** The password every account this script creates signs in with (the password check is enforced). */
const SEED_PASSWORD = 'TeamSeed123!';
/** E-mail / slug tag on everything created here — the cleanup handle. */
const TAG = 'teamseed-';
const DOMAIN = '@jovitest.cm';
const emailOf = (who: string) => `${TAG}${who}${DOMAIN}`;

const log = (msg = '') => console.log(msg);
const section = (title: string) => console.log(`\n── ${title} ${'─'.repeat(Math.max(2, 72 - title.length))}`);

// ── Fixed ids: `7ea5…` = "team seed" ─────────────────────────────────────────
const sid = (suffix: string) => new Types.ObjectId(`7ea5${'0'.repeat(20 - suffix.length)}${suffix}`);
const ID = {
  sellerOwner: sid('a1'), seller: sid('b1'), sellerStore: sid('c1'),
  providerOwner: sid('a2'), provider: sid('b2'), providerStore: sid('c2'),
  agencyOwner: sid('a3'), agency: sid('b3'), magazin: sid('c3'),
  addressA: sid('f1'), addressB: sid('f2'), depot1: sid('f3'), depot2: sid('f4'),
  productA: sid('d1'), productB: sid('d2'), productDepot: sid('d3'),
  variantA: sid('e1'), variantB: sid('e2'), variantDepot: sid('e3'),
};
const BUSINESS_IDS = [ID.seller, ID.provider, ID.agency];
const OWNER_IDS = [ID.sellerOwner, ID.providerOwner, ID.agencyOwner];
const PRODUCT_IDS = [ID.productA, ID.productB, ID.productDepot];

/** The plans each business needs so every seat below fits (seed:plans' values). */
const PLAN_NEEDS = [
  { role: 'vendor', code: 'growth', business: 'seller', seatsNeeded: 4 },
  { role: 'vendor', code: 'provider_plus', business: 'provider', seatsNeeded: 2 },
  { role: 'agency', code: 'agency_free', business: 'agency', seatsNeeded: 3 },
] as const;

// ── Guards ───────────────────────────────────────────────────────────────────

/** Local only, twice over: an environment flag alone is one typo from a production run. */
function assertLocal(): void {
  if ((process.env.NODE_ENV ?? 'development') === 'production') {
    throw new Error('refusing to run with NODE_ENV=production — this creates accounts with a published password');
  }
  if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$|\?)/.test(MONGO_URI)) {
    throw new Error(`refusing to run against a non-local database: ${MONGO_URI.replace(/\/\/.*@/, '//<redacted>@')}`);
  }
}

async function assertPlansSeeded(): Promise<Map<string, Types.ObjectId>> {
  const out = new Map<string, Types.ObjectId>();
  for (const need of PLAN_NEEDS) {
    const plan = await PricingPlanModel.findOne({ role: need.role, code: need.code, deletedAt: null })
      .select('_id max_team_members is_active').lean<{ _id: Types.ObjectId; max_team_members?: number; is_active: boolean }>();
    if (!plan) throw new Error(`plan ${need.role}/${need.code} not found — run \`npm run seed:plans\` first`);
    if (!plan.is_active) throw new Error(`plan ${need.role}/${need.code} is inactive — this seed assigns it; switch it on or re-run seed:plans`);
    if ((plan.max_team_members ?? 0) < need.seatsNeeded) {
      throw new Error(`plan ${need.role}/${need.code} allows ${plan.max_team_members ?? 0} staff; the ${need.business} needs ${need.seatsNeeded}. Re-run \`npm run seed:plans -- --team-limits-only\``);
    }
    out.set(need.code, plan._id);
  }
  return out;
}

/**
 * A transaction cannot create a collection while that collection's indexes are still being built
 * ("catalog changes; please retry"), which is exactly the state of a FRESH database. Create every
 * collection the team writes touch, and wait for its indexes (`init()` — never `syncIndexes()`,
 * which would drop indexes this script does not know about), before the first transaction.
 * The unique partial indexes are also what make the seat rules true, so they must exist anyway.
 */
async function ensureCollections(): Promise<void> {
  const models = [
    UserModel, SubscriberPlanModel, CreditWalletModel, CreditTransactionModel,
    TeamMemberModel, TeamMemberEventModel, TeamRoleModel, TeamActivityModel, AuthOneTimeCodeModel,
  ] as unknown as Array<typeof UserModel>;
  for (const model of models) {
    try {
      await model.createCollection();
    } catch {
      /* already there */
    }
    await model.init();
  }
}

// ── Cleanup ──────────────────────────────────────────────────────────────────

async function cleanup(): Promise<void> {
  section('Cleanup');
  const staff = await UserModel.find({ login_email: { $regex: /^teamseed-.*@jovitest\.cm$/ }, _id: { $nin: OWNER_IDS } })
    .select('_id').lean<Array<{ _id: Types.ObjectId }>>();
  const userIds = [...OWNER_IDS, ...staff.map((u) => u._id)];
  const byBusiness = { business_id: { $in: BUSINESS_IDS } };

  const results = await Promise.all([
    TeamMemberModel.deleteMany(byBusiness),
    TeamMemberEventModel.deleteMany(byBusiness),
    TeamRoleModel.deleteMany(byBusiness),
    TeamActivityModel.deleteMany(byBusiness),
    AuthOneTimeCodeModel.deleteMany({ user_id: { $in: userIds } }),
    SubscriberPlanModel.deleteMany({ owner_id: { $in: BUSINESS_IDS } }),
    CreditWalletModel.deleteMany({ owner_id: { $in: BUSINESS_IDS } }),
    CreditTransactionModel.deleteMany({ owner_id: { $in: BUSINESS_IDS } }),
    ProductVariantModel.deleteMany({ productId: { $in: PRODUCT_IDS } }),
    ProductModel.deleteMany({ _id: { $in: PRODUCT_IDS } }),
    StoreModel.deleteMany({ vendor_id: { $in: [ID.seller, ID.provider] } }),
    VendorSettingsModel.deleteMany({ vendor_id: { $in: [ID.seller, ID.provider] } }),
    VendorModel.deleteMany({ _id: { $in: [ID.seller, ID.provider] } }),
    AgencyMagazinModel.deleteMany({ agency_id: ID.agency }),
    DeliveryAgencyModel.deleteMany({ _id: ID.agency }),
    UserModel.deleteMany({ _id: { $in: userIds } }),
  ]);
  const removed = results.reduce((n, r) => n + (r.deletedCount ?? 0), 0);
  log(`   🧹 removed ${removed} document(s) (${staff.length} staff account(s), the three businesses and their team history)`);
}

// ── Places — real Douala addresses, GeoJSON order [lng, lat] ────────────────

const geo = (formatted: string, lng: number, lat: number, neighbourhood: string): IGeoAddress => ({
  formatted_address: formatted,
  coordinates: { type: 'Point', coordinates: [lng, lat] },
  provider: 'nominatim',
  provider_place_id: null,
  components: {
    street: null, neighbourhood, city: 'Douala', region: 'Littoral', postal_code: null, country: 'Cameroun', country_code: 'CM',
  },
  raw_input: formatted,
  resolved_at: new Date(),
}) as unknown as IGeoAddress;

const AKWA = geo('Boulevard de la Liberté, Akwa, Douala, Littoral, Cameroun', 9.7085, 4.0511, 'Akwa');
const BONABERI = geo('Rue Bonassama, Bonabéri, Douala, Littoral, Cameroun', 9.6738, 4.0742, 'Bonabéri');
const NDOKOTTI = geo('Carrefour Ndokotti, Douala, Littoral, Cameroun', 9.7368, 4.0611, 'Ndokotti');
const BONAMOUSSADI = geo('Rue des Écoles, Bonamoussadi, Douala, Littoral, Cameroun', 9.742, 4.0919, 'Bonamoussadi');

// ── The world ────────────────────────────────────────────────────────────────

async function seedBusinesses(passwordHash: string): Promise<void> {
  section('Owners and businesses');

  await UserModel.create([
    { _id: ID.sellerOwner, login_email: emailOf('seller-owner'), login_phone: '+237690007101', password_hash: passwordHash, roles: ['vendor'], status: 'active' },
    { _id: ID.providerOwner, login_email: emailOf('provider-owner'), login_phone: '+237690007102', password_hash: passwordHash, roles: ['vendor'], status: 'active' },
    { _id: ID.agencyOwner, login_email: emailOf('agency-owner'), login_phone: '+237690007103', password_hash: passwordHash, roles: ['agency'], status: 'active' },
  ]);

  await DeliveryAgencyModel.create([{
    _id: ID.agency, user_id: ID.agencyOwner, display_name: 'Sawa Express', phone: '+237690007103',
    email: emailOf('agency-owner'), status: 'active',
  }]);
  await AgencyMagazinModel.create([{
    _id: ID.magazin, agency_id: ID.agency, name: 'Sawa Express',
    headquarters_addresses: [
      { _id: ID.depot1, label: 'Dépôt Ndokotti', region: 'Littoral', city: 'Douala', address_description: 'Carrefour Ndokotti, entrepôt bleu',
        support_contact: { phone: '+237690007103' }, location: NDOKOTTI.coordinates, geo: NDOKOTTI },
      { _id: ID.depot2, label: 'Dépôt Bonamoussadi', region: 'Littoral', city: 'Douala', address_description: 'Rue des Écoles, Bonamoussadi',
        support_contact: { phone: '+237690007103' }, location: BONAMOUSSADI.coordinates, geo: BONAMOUSSADI },
    ],
  }]);
  log(`   ✅ agency   Sawa Express        ${ID.agency}  depots: 1 Ndokotti, 2 Bonamoussadi`);

  await VendorModel.create([
    {
      _id: ID.seller, user_id: ID.sellerOwner, kind: 'seller', business_name: 'Marché Akwa SARL', display_name: 'Marché Akwa',
      country: 'CM', email: emailOf('seller-owner'), phone: '+237690007101', email_verified: true, phone_verified: true,
      business_addresses: [
        { _id: ID.addressA, label: 'Boutique Akwa', address_line1: 'Boulevard de la Liberté', address_line2: null, city: 'Douala', state: 'Littoral', location: AKWA.coordinates, geo: AKWA },
        { _id: ID.addressB, label: 'Boutique Bonabéri', address_line1: 'Rue Bonassama', address_line2: null, city: 'Douala', state: 'Littoral', location: BONABERI.coordinates, geo: BONABERI },
      ],
      default_delivery_agency_id: ID.agency, status: 'active', onboarding_step: 0,
    },
    {
      _id: ID.provider, user_id: ID.providerOwner, kind: 'provider', business_name: 'Studio Sawa', display_name: 'Studio Sawa',
      country: 'CM', email: emailOf('provider-owner'), phone: '+237690007102', email_verified: true, phone_verified: true,
      status: 'active', onboarding_step: 0,
    },
  ]);
  await StoreModel.create([
    { _id: ID.sellerStore, vendor_id: ID.seller, name: 'Marché Akwa', slug: `${TAG}marche-akwa`, description: 'Team seed seller.' },
    { _id: ID.providerStore, vendor_id: ID.provider, name: 'Studio Sawa', slug: `${TAG}studio-sawa`, description: 'Team seed provider.' },
  ]);
  log(`   ✅ seller   Marché Akwa         ${ID.seller}  addresses: A Akwa, B Bonabéri`);
  log(`   ✅ provider Studio Sawa         ${ID.provider}`);

  // One product at each place, so the seller's location list holds A, B AND the agency depot
  // (a depot is a vendor location only while it stores the vendor's stock — § 3.1).
  const category = await categoryResolutionService.resolveUnattended('Maison & Électronique', { source: 'admin', vendorId: null });
  const products = [
    { _id: ID.productA, variant: ID.variantA, title: 'Ventilateur Akwa', price: 18_000,
      pickup: { source: 'vendor_address', vendor_address_id: ID.addressA, agency_address_id: null } },
    { _id: ID.productB, variant: ID.variantB, title: 'Lampe Bonabéri', price: 9_500,
      pickup: { source: 'vendor_address', vendor_address_id: ID.addressB, agency_address_id: null } },
    { _id: ID.productDepot, variant: ID.variantDepot, title: 'Radio stockée Ndokotti', price: 12_000,
      pickup: { source: 'agency_storage', vendor_address_id: null, agency_address_id: ID.depot1 } },
  ];
  for (const p of products) {
    await ProductModel.create([{
      _id: p._id, vendorId: ID.seller, type: 'physical', status: 'active', title: p.title,
      description: `${p.title} — team seed product.`, slug: `${TAG}${String(p._id).slice(-2)}`,
      categoryIds: category ? [category.id] : [], tags: ['team-seed'], seo: { title: p.title, description: p.title },
      hasVariants: false, defaultVariantId: p.variant,
      delivery: { agency_id: ID.agency, pickup_location: p.pickup },
    }]);
    await ProductVariantModel.create([{
      _id: p.variant, productId: p._id, sku: `${TAG}${String(p._id).slice(-2)}-001`.toUpperCase(), name: 'Default',
      status: 'active', optionSignature: 'default', price: p.price, stock: 50,
    }]);
  }
  log('   ✅ 3 products: one at A, one at B, one stored at depot 1 (Ndokotti)');
}

async function assignPlans(planIds: Map<string, Types.ObjectId>): Promise<void> {
  section('Plans (seat limits)');
  const assignments: Array<['vendor' | 'agency', Types.ObjectId, string]> = [
    ['vendor', ID.seller, 'growth'],
    ['vendor', ID.provider, 'provider_plus'],
    ['agency', ID.agency, 'agency_free'],
  ];
  for (const [ownerType, ownerId, code] of assignments) {
    // `assignPlan` activates over the lazily-created free tier; Agency Free IS the free tier, so
    // reading it is enough. Either way the row is the one the API would hold.
    if (code === 'agency_free') await subscriberPlanService.getActivePlan(ownerType, String(ownerId));
    else await subscriberPlanService.assignPlan(ownerType, String(ownerId), String(planIds.get(code)));
    const seats = await teamManagementService.seats(await ownerCtx(ownerType, ownerId));
    log(`   ✅ ${ownerType.padEnd(6)} ${String(ownerId)}  plan ${code.padEnd(14)} limit ${seats.limit}`);
  }
}

async function ownerCtx(businessType: 'vendor' | 'agency', businessId: Types.ObjectId): Promise<TeamOwnerContext> {
  const business = businessType === 'vendor'
    ? await VendorModel.findById(businessId).select('user_id kind').lean<{ user_id: Types.ObjectId; kind?: string }>()
    : await DeliveryAgencyModel.findById(businessId).select('user_id').lean<{ user_id: Types.ObjectId }>();
  if (!business) throw new Error(`business ${businessId} vanished`);
  const owner = await UserModel.findById(business.user_id).select('login_email login_phone').lean<{ login_email?: string; login_phone?: string }>();
  return {
    businessType,
    businessId: String(businessId),
    ownerUserId: String(business.user_id),
    ownerLogin: { login_email: owner?.login_email ?? null, login_phone: owner?.login_phone ?? null },
    vendorKind: businessType === 'vendor' ? (((business as { kind?: string }).kind === 'provider' ? 'provider' : 'seller')) : null,
  };
}

/** A token derived from a fixed string: 32 bytes → 43 base64url characters, the live format. */
const fixedToken = (name: string): string => crypto.createHash('sha256').update(`seed-team:${name}`).digest().toString('base64url');

interface Person {
  key: string;
  name: string;
  email: string;
  business: string;
  businessType: 'vendor' | 'agency';
  roleText: string;
  scopeText: string;
  memberId: string;
}
interface Pending { business: string; businessType: 'vendor' | 'agency'; email: string; roleText: string; token: string }

/**
 * The console mail provider prints a stub per invitation e-mail. Nothing is sent either way;
 * muting `console.log` (never `console.error`) for the duration of a service call keeps the
 * summary readable.
 */
async function quietly<T>(fn: () => Promise<T>): Promise<T> {
  const original = console.log;
  console.log = () => undefined;
  try {
    return await fn();
  } finally {
    console.log = original;
  }
}

/** Invite (the service), plant the known token, then register through the invitation (the service). */
async function hire(
  ctx: TeamOwnerContext,
  business: string,
  key: string,
  name: string,
  input: Omit<InviteInput, 'channel' | 'address'>,
  roleText: string,
  scopeText: string,
): Promise<Person> {
  const email = emailOf(key);
  const { member } = await quietly(() => teamManagementService.invite(ctx, { channel: 'email', address: email, ...input }));
  const token = fixedToken(key);
  await TeamMemberModel.updateOne({ _id: member.id, status: 'invited' }, { $set: { 'invite.token_hash': hashInviteToken(token) } });
  await teamInvitationService.register(token, { password: SEED_PASSWORD, displayName: name, terms_accepted: true });
  log(`   ✅ ${business.padEnd(13)} ${name.padEnd(15)} ${roleText} · ${scopeText}`);
  return { key, name, email, business, businessType: ctx.businessType, roleText, scopeText, memberId: member.id };
}

async function inviteOnly(ctx: TeamOwnerContext, business: string, key: string, roleText: string): Promise<Pending> {
  const email = emailOf(key);
  const { member } = await quietly(() => teamManagementService.invite(ctx, {
    channel: 'email', address: email, roles: [{ kind: 'preset', key: 'support' }], scope: { all: true },
  }));
  const token = fixedToken(key);
  await TeamMemberModel.updateOne({ _id: member.id, status: 'invited' }, { $set: { 'invite.token_hash': hashInviteToken(token) } });
  log(`   ✉️  ${business.padEnd(13)} invited ${email} (${roleText}) — pending`);
  return { business, businessType: ctx.businessType, email, roleText, token };
}

async function seedTeams(): Promise<{ people: Person[]; pending: Pending[] }> {
  section('Teams');
  const seller = await ownerCtx('vendor', ID.seller);
  const provider = await ownerCtx('vendor', ID.provider);
  const agency = await ownerCtx('agency', ID.agency);
  const people: Person[] = [];
  const pending: Pending[] = [];

  // Custom roles — D-5: money is granted BY NAME, never through a preset.
  const money = await teamManagementService.createRole(seller, {
    name: 'Money access', description: 'Sees earnings, transactions, statements and net figures.', permissions: ['money.read'],
  });
  const listings = await teamManagementService.createRole(provider, {
    name: 'Listings', description: 'Publishes and edits the service listings.', permissions: ['listings.manage'],
  });

  people.push(await hire(seller, 'Marché Akwa', 'seller-manager', 'Grace Mbarga',
    { roles: [{ kind: 'preset', key: 'manager' }], scope: { all: true } }, 'Manager', 'all locations'));
  people.push(await hire(seller, 'Marché Akwa', 'seller-clerk', 'Paul Etoa',
    { roles: [{ kind: 'preset', key: 'order_handler' }], scope: { all: false, locations: [{ kind: 'vendor_address', id: String(ID.addressA) }], includeUnlocated: false } },
    'Order handler', 'address A (Boutique Akwa) only'));
  people.push(await hire(seller, 'Marché Akwa', 'seller-accountant', 'Clarisse Nkolo',
    { roles: [{ kind: 'preset', key: 'accountant' }, { kind: 'custom', roleId: String(money.id) }], scope: { all: true } },
    'Accountant + money.read', 'all locations'));
  pending.push(await inviteOnly(seller, 'Marché Akwa', 'seller-invitee', 'Support'));

  people.push(await hire(provider, 'Studio Sawa', 'provider-listings', 'Yannick Fouda',
    { roles: [{ kind: 'custom', roleId: String(listings.id) }], scope: { all: false, locations: [], includeUnlocated: true } },
    'Listings (listings.manage)', '"online & services" only'));
  pending.push(await inviteOnly(provider, 'Studio Sawa', 'provider-invitee', 'Support'));

  people.push(await hire(agency, 'Sawa Express', 'agency-dispatcher', 'Serge Ndongo',
    { roles: [{ kind: 'preset', key: 'dispatcher' }], scope: { all: true } }, 'Dispatcher', 'all depots'));
  people.push(await hire(agency, 'Sawa Express', 'agency-warehouse', 'Aline Ekane',
    { roles: [{ kind: 'preset', key: 'warehouse' }], scope: { all: false, locations: [{ kind: 'agency_depot', id: String(ID.depot1), agencyId: String(ID.agency) }] } },
    'Warehouse', 'depot 1 (Ndokotti) only'));
  pending.push(await inviteOnly(agency, 'Sawa Express', 'agency-invitee', 'Support'));

  log('   (invitation e-mails went to the console mail provider, muted here: nothing was sent)');
  for (const [label, ctx] of [['seller', seller], ['provider', provider], ['agency', agency]] as const) {
    const s = await teamManagementService.seats(ctx);
    log(`   ✅ ${label.padEnd(8)} seats ${s.used} of ${s.limit} (${s.members} staff + ${s.pendingInvites} invited)`);
  }
  return { people, pending };
}

// ── The summary ──────────────────────────────────────────────────────────────

function summary(people: Person[], pending: Pending[]): void {
  section('Sign in');
  log(`   Password for EVERY account below: ${SEED_PASSWORD}`);
  log('   POST /api/auth/login { identifier, password }  (or /auth/mobile/login; add app: vendor|agency|website for O-4)\n');
  const row = (a: string, b: string, c: string) => log(`   ${a.padEnd(40)} ${b.padEnd(42)} ${c}`);
  row('Identifier', 'Who', 'Lands in');
  row('─'.repeat(40), '─'.repeat(42), '─'.repeat(40));
  row(emailOf('seller-owner'), 'Owner — Marché Akwa (seller)', 'own:vendor · vendor app');
  row(emailOf('provider-owner'), 'Owner — Studio Sawa (provider)', 'own:vendor · vendor app');
  row(emailOf('agency-owner'), 'Owner — Sawa Express (agency)', 'own:agency · agency app');
  for (const p of people) {
    row(p.email, `${p.name} — ${p.roleText}`, `team:${p.memberId} · ${p.businessType} app`);
    row('', `   ${p.business}, ${p.scopeText}`, '');
  }
  log('\n   Staff accounts hold roles: [] — one seat each, so sign-in goes straight into it (no picker).');
  log('   The owners also sign in by phone: +237690007101 / +237690007102 / +237690007103.');

  section('Pending invitations (one per business)');
  for (const inv of pending) {
    const base = process.env[inv.businessType === 'vendor' ? 'VENDOR_APP_URL' : 'AGENCY_APP_URL'];
    const link = invitationLink(base, inv.token) ?? `<${inv.businessType === 'vendor' ? 'VENDOR' : 'AGENCY'}_APP_URL>/team-invitation?token=${inv.token}`;
    log(`   ${inv.business.padEnd(14)} ${inv.roleText.padEnd(8)} → ${inv.email}`);
    log(`      page:    ${link}`);
    log(`      preview: GET /api/team-invitations/${inv.token}`);
  }
  log('\n   No account holds those addresses, so the page offers "create account"');
  log(`   (POST /api/team-invitations/<token>/register { password, displayName, terms_accepted: true }).`);
  log('   Registering spends the link; re-run the seed to get it back.');
}

async function main(): Promise<void> {
  assertLocal();
  await mongoose.connect(MONGO_URI);
  try {
    if (CLEAN_ONLY) {
      await cleanup();
      log('\n✅ --clean: team seed removed.');
      return;
    }
    // Before the wipe: a missing plan must not cost the developer the seed they already have.
    const planIds = await assertPlansSeeded();
    await cleanup();
    await ensureCollections();
    await seedBusinesses(await bcrypt.hash(SEED_PASSWORD, 10));
    await assignPlans(planIds);
    const { people, pending } = await seedTeams();
    summary(people, pending);
    log('\n✅ seed:team done.');
  } finally {
    await mongoose.disconnect();
    await closeRedisClients();
  }
}

main().catch((err) => {
  console.error('\n❌ seed:team failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
