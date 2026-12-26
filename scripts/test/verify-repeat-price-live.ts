/**
 * verify:repeat-price — the returning-customer price end to end against REAL Mongo.
 * **NEEDS Mongo as a REPLICA SET** (checkout runs a transaction).
 *
 * `test:repeat-price` proves the rule, the cart's handling of every verdict and the checkout
 * recheck against stubs. What it structurally cannot see, and the reason this exists:
 *
 *   - the previous purchase is found by a REAL order query (`orders.customer_id` +
 *     `items.variant_id`), on an order this suite's own checkout wrote — so the cart's
 *     `userId` and the order's `customer_id` are proven to be the same id;
 *   - the window is read from the LIVE catalogue, so a vendor raising the floor is a real
 *     write the next read sees;
 *   - **a refused checkout writes no order, and the basket is re-priced AFTER the abort**
 *     (REPEAT-PURCHASE-PRICE D-5). That is a claim about transaction semantics, and only a
 *     transaction can make it.
 *
 * The scenario, on one bargainable lamp (floor 60 000):
 *
 *   1. First purchase at the listed 70 000 — an ordinary line, no marker.
 *   2. The vendor raises the ask to 80 000: the lamp goes back in the basket at 70 000,
 *      `priceSource: 'repeat'`, and checkout writes `repeat_of_order_id`, a floor snapshot
 *      and no negotiated price.
 *   3. The vendor raises the FLOOR above 70 000 while the line sits in the basket: checkout
 *      refuses with 409 REPEAT_PRICE_NO_LONGER_AVAILABLE, writes no order, and the stored
 *      line now carries the listed price and no marker.
 *   4. The window lapses (the clock moved past 14 days): checkout refuses a stored repeat
 *      line, and a cart READ re-prices it.
 *   5. Cancelled and returned orders do not count: a returning customer whose only orders
 *      were cancelled gets the listed price.
 *
 * ⚠ Refuses to run against anything but a local Mongo: it writes orders and leaves them,
 * tagged `e2erp-`, for inspection — point it at a throwaway database.
 *
 * Needs the plans seeded in that database, because checkout prices against the vendor's plan:
 *
 *   MONGO_URI="mongodb://127.0.0.1:27117/verify_repeat?replicaSet=rs0" npm run seed:plans
 *   MONGO_URI="mongodb://127.0.0.1:27117/verify_repeat?replicaSet=rs0" npm run verify:repeat-price
 */
import dotenv from 'dotenv';
dotenv.config();
import mongoose, { Types } from 'mongoose';
import bcrypt from 'bcrypt';

import { UserModel } from '../../src/modules/users/user.model';
import { CustomerModel } from '../../src/modules/customers/customer.model';
import { VendorModel } from '../../src/modules/vendors/vendor.model';
import { StoreModel } from '../../src/modules/store/models/store.model';
import { DeliveryAgencyModel } from '../../src/modules/delivery/delivery-agency.model';
import { ProductModel } from '../../src/modules/catalog/models/product.model';
import { ProductVariantModel } from '../../src/modules/catalog/models/product-variant.model';
import { CartModel } from '../../src/modules/cart/models/cart.model';
import { CartService } from '../../src/modules/cart/services/cart.service';
import { OrderModel } from '../../src/modules/orders/order.model';
import { OrderService } from '../../src/modules/orders/order.service';
import { initializeNegotiationDomain } from '../../src/modules/negotiation/negotiation.bootstrap';
import { MONGO_REPEAT_PRICE } from '../../src/modules/negotiation/services/repeat-price.service';
import { getRepeatPriceSource } from '../../src/modules/cart/domain/ports/repeat-price.port';
import { PricingPlanModel } from '../../src/modules/billing/models/pricing-plan.model';
import { generateSystemPassword } from '../../src/core/auth/system-password';
import { IGeoAddress, GeoAddressInput } from '../../src/core/types/geo-address.types';

const MONGO_URI = process.env.MONGO_URI ?? '';
const DB_NAME = process.env.CI && !/verify/i.test(MONGO_URI) ? 'verify_repeat_price_ci' : undefined;
const CURRENCY = 'XAF';
const TAG = 'e2erp-';
const FLOOR = 60_000;
const FIRST_ASK = 70_000;
const RAISED_ASK = 80_000;
const RAISED_FLOOR = 72_000;
const DAY_MS = 24 * 60 * 60 * 1000;

let passed = 0;
let failed = 0;
let step = 0;

function assert(name: string, ok: boolean, detail?: unknown): void {
  if (ok) {
    console.log(`  ✅ ${name}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${name}${detail !== undefined ? `\n       ${JSON.stringify(detail)}` : ''}`);
    failed++;
  }
}
function heading(title: string): void {
  step += 1;
  console.log(`\n── Step ${step} · ${title}\n`);
}
async function refusal(fn: () => Promise<unknown>): Promise<{ code?: string; statusCode?: number; details?: any } | null> {
  try {
    await fn();
    return null;
  } catch (error) {
    return error as { code?: string; statusCode?: number; details?: any };
  }
}

const DROP_OFF: IGeoAddress = {
  formatted_address: 'Rue Njo-Njo, Bonapriso, Douala, Littoral, Cameroun',
  coordinates: { type: 'Point', coordinates: [9.7043, 4.0301] },
  provider: 'nominatim',
  provider_place_id: null,
  components: { street: 'Rue Njo-Njo', neighbourhood: 'Bonapriso', city: 'Douala', region: 'Littoral', country: 'Cameroun', country_code: 'cm', postal_code: null },
  raw_input: 'Bonapriso Douala',
  resolved_at: new Date(),
};
const asInput = (geo: IGeoAddress): GeoAddressInput => ({
  formatted_address: geo.formatted_address,
  coordinates: geo.coordinates,
  provider: geo.provider,
  provider_place_id: geo.provider_place_id,
  components: geo.components,
  raw_input: geo.raw_input,
});

const orderService = new OrderService();
const cartService = new CartService();

interface World {
  customerId: string;
  productId: Types.ObjectId;
  variantId: Types.ObjectId;
}

/** One vendor selling one bargainable lamp through one agency. */
async function buildWorld(name: string): Promise<World> {
  const suffix = `${name}${Date.now().toString(36)}`;
  const hash = await bcrypt.hash(generateSystemPassword(), 4);
  const email = (who: string) => `${TAG}${suffix}-${who}@jovitest.cm`;
  const [vendorUser, customerUser, agencyUser] = [new Types.ObjectId(), new Types.ObjectId(), new Types.ObjectId()];
  await UserModel.create([
    { _id: vendorUser, login_email: email('vendor'), password_hash: hash, roles: ['vendor'], status: 'active' },
    { _id: customerUser, login_email: email('customer'), password_hash: hash, roles: ['customer'], status: 'active' },
    { _id: agencyUser, login_email: email('agency'), password_hash: hash, roles: ['agency'], status: 'active' },
  ]);
  const customer = await CustomerModel.create({
    user_id: customerUser, name: 'Amina Repeat', email: email('customer'), email_verified: true,
    phone: '+237699000931', phone_verified: true, timezone: 'Africa/Douala', status: 'active',
  });
  const agency = await DeliveryAgencyModel.create({
    user_id: agencyUser, name: `Repeat ${suffix}`, email: email('agency'), phone: '+237699000932', status: 'active',
    legit_verified: true,
    kyc_details: { legit_verified: true, status: 'verified', verified_at: new Date() },
    policies: {
      pricing: {
        storage_based: { enabled: true, monthly_storage_fee_per_sku: 500, pick_pack_fee_per_order: 300, local_delivery_fee: 1000, out_of_region_delivery_fee: 2500 },
        pickup_based: { enabled: true, base_rate_first_kg: 1500, additional_per_kg: 300, out_of_region_surcharge: 500 },
        additional_fees: { cod_handling_fee: { type: 'percentage', value: 2 }, failed_delivery_fee: 500, rto_fee: 1000, peak_season_surcharge: 0 },
        notes: null,
      },
      returns: { payer: 'vendor', handling_fee: 500, return_window_days: 7, notes: null },
      damage: { claim_deadline_days: 3, max_refund_per_item: 50_000, inspector: 'admin', investigation_fee: 1000, notes: null },
      cod: { enabled: true, max_order_amount: null },
      documents: [],
    },
  });
  const vendor = await VendorModel.create({
    user_id: vendorUser, business_name: `Repeat ${suffix}`, display_name: `Repeat ${suffix}`, business_description: 'verify:repeat-price fixture.',
    country: 'CM', email: email('vendor'), phone: '+237699000933', email_verified: true, phone_verified: true,
    business_addresses: [{ label: 'Boutique', address_line1: 'Boulevard de la Liberté, Akwa', address_line2: null, city: 'Douala', state: 'Littoral', location: DROP_OFF.coordinates, geo: DROP_OFF }],
    kyc_details: { national_id_number: `CNI-${suffix}`, legit_verified: true },
    default_delivery_agency_id: agency._id, status: 'active', onboarding_step: 0,
  });
  await StoreModel.create({ vendor_id: vendor._id, name: `Repeat ${suffix}`, slug: `${TAG}${suffix}`, description: 'fixture' });
  const addressId = (vendor.business_addresses as unknown as Array<{ _id: Types.ObjectId }>)[0]._id;

  // Bargainable: an active product with vectorisation on, and a variant carrying a window.
  // The floor is `price`; the storefront shows the ask (`publicDisplayPrice`).
  const product = await ProductModel.create({
    vendorId: vendor._id, type: 'physical', status: 'active', title: 'Lamp', description: 'fixture', slug: `${TAG}${suffix}`,
    categoryIds: [], tags: [], seo: { title: 'Lamp', description: 'Lamp' }, hasVariants: false, vectorisationEnabled: true,
    delivery: { agency_id: agency._id, pickup_location: { source: 'vendor_address', vendor_address_id: addressId } },
  });
  const variant = await ProductVariantModel.create({
    productId: product._id, sku: `${TAG}${suffix}`.toUpperCase(), name: 'Default', status: 'active', optionSignature: 'default',
    price: FLOOR, bargain: { minPrice: FLOOR, maxPrice: FIRST_ASK }, stock: 100,
  });
  product.defaultVariantId = variant._id;
  await product.save();

  return { customerId: customer._id.toString(), productId: product._id, variantId: variant._id };
}

const setWindow = (world: World, floor: number, ask: number) =>
  ProductVariantModel.updateOne({ _id: world.variantId }, { $set: { price: floor, bargain: { minPrice: floor, maxPrice: ask } } });

const addLamp = (world: World) =>
  cartService.addToCart(world.customerId, world.productId.toString(), world.variantId.toString(), 1, CURRENCY);

const checkout = (world: World) =>
  orderService.createOrdersFromCart(world.customerId, 'online', { address: asInput(DROP_OFF) });

/** The basket holds one lamp line at a time in this suite. */
const lampLine = (cart: { items: any[] }) => cart.items[0];

async function storedLine(world: World) {
  const cart = await CartModel.findOne({ userId: world.customerId }).lean();
  return (cart?.items ?? []).find((i: any) => String(i.variantId) === world.variantId.toString()) as any;
}

const ordersOf = (world: World) => OrderModel.countDocuments({ customer_id: new Types.ObjectId(world.customerId) });

async function main(): Promise<void> {
  if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(MONGO_URI)) {
    console.error('Refusing to run: MONGO_URI must point at a local replica set. This suite writes real orders.');
    process.exit(1);
  }
  await mongoose.connect(MONGO_URI, DB_NAME ? { dbName: DB_NAME } : {});
  initializeNegotiationDomain();
  for (const model of Object.values(mongoose.models)) {
    await model.createCollection().catch(() => undefined);
    await model.init().catch(() => undefined);
  }
  // Checkout prices every vendor order against a pricing plan, and CI seeds the plans into the
  // database this suite moved away from (DB_NAME). Copy them across, as verify:partial-payment does;
  // without them the first checkout throws BILLING_PLAN_NOT_FOUND (CI run 51907094304, 2026-12-26).
  if (DB_NAME) {
    const seeded = mongoose.connection.useDb(new URL(MONGO_URI).pathname.slice(1));
    const plans = await seeded.collection(PricingPlanModel.collection.name).find().toArray();
    for (const plan of plans) await PricingPlanModel.collection.replaceOne({ _id: plan._id }, plan, { upsert: true });
  }
  const realNow = MONGO_REPEAT_PRICE.now;

  // ═══ 0 ═══════════════════════════════════════════════════════════════════════
  heading('The composition root registered the real source');
  assert('the cart asks the repeat-price service, not the unregistered default', getRepeatPriceSource().name === 'repeat-price-service', getRepeatPriceSource().name);

  // ═══ 1 ═══════════════════════════════════════════════════════════════════════
  heading('First purchase at the listed price');
  const world = await buildWorld('main');
  const first = lampLine(await addLamp(world));
  assert('a first-time buyer pays the listed price (the ask)', first?.price === FIRST_ASK && first?.priceSource === 'listed', first);
  const firstCheckout = await checkout(world);
  const firstOrder = firstCheckout.orders[0];
  const firstItem = firstOrder.items[0];
  assert('the first order is an ordinary line: no repeat marker', firstItem.price === FIRST_ASK && (firstItem.repeat_of_order_id ?? null) === null, firstItem);

  // ═══ 2 ═══════════════════════════════════════════════════════════════════════
  heading('The ask goes up; the returning customer keeps last time\'s price');
  await setWindow(world, FLOOR, RAISED_ASK);
  const back = lampLine(await addLamp(world));
  assert('the basket applies 70 000, not the new 80 000', back?.price === FIRST_ASK && back?.priceSource === 'repeat', back);
  assert('…and says which order it came from', back?.repeatOf?.orderNumber === firstOrder.order_number, back?.repeatOf);
  assert('…without exposing the order id', !JSON.stringify(back).includes(String(firstOrder._id)));
  const reread = lampLine(await cartService.getCart(world.customerId));
  assert('a cart READ re-judges the line and keeps it', reread?.price === FIRST_ASK && reread?.priceSource === 'repeat', reread);

  const secondCheckout = await checkout(world);
  const secondItem = secondCheckout.orders[0].items[0];
  assert('checkout charges the repeat price', secondItem.price === FIRST_ASK, secondItem.price);
  assert('…and records the order it repeats', String(secondItem.repeat_of_order_id) === String(firstOrder._id), secondItem.repeat_of_order_id);
  assert('…with no negotiated price (it is not a bargain)', (secondItem.negotiated_unit_price ?? null) === null, secondItem.negotiated_unit_price);
  assert('…and the floor snapshotted as for any bargainable sale (so the bargain fee applies)', secondItem.floor_price_snapshot === FLOOR, secondItem.floor_price_snapshot);
  const persisted = await OrderModel.findById(secondCheckout.orders[0]._id).lean();
  assert('the marker survived the round trip to Mongo', String((persisted as any)?.items?.[0]?.repeat_of_order_id) === String(firstOrder._id));

  // ═══ 3 ═══════════════════════════════════════════════════════════════════════
  heading('The floor rises while the line waits in the basket');
  const third = lampLine(await addLamp(world));
  assert('the line is a repeat again, from the LATEST order', third?.priceSource === 'repeat' && third?.repeatOf?.orderNumber === secondCheckout.orders[0].order_number, third?.repeatOf);
  await setWindow(world, RAISED_FLOOR, RAISED_ASK);
  const ordersBefore = await ordersOf(world);
  const refused = await refusal(() => checkout(world));
  assert('checkout refuses: 409 REPEAT_PRICE_NO_LONGER_AVAILABLE', refused?.code === 'REPEAT_PRICE_NO_LONGER_AVAILABLE' && refused?.statusCode === 409, refused);
  assert('…naming the old and the current price', refused?.details?.previousPrice === FIRST_ASK && refused?.details?.currentPrice === RAISED_ASK
    && refused?.details?.variantId === world.variantId.toString(), refused?.details);
  assert('…and writes no order', (await ordersOf(world)) === ordersBefore);
  const repriced = await storedLine(world);
  assert('the STORED line was re-priced after the abort: listed price, no marker', repriced?.price === RAISED_ASK && (repriced?.repeat_of_order_id ?? null) === null, repriced);
  const afterRefusal = lampLine(await cartService.getCart(world.customerId));
  assert('the next read shows the listed price', afterRefusal?.price === RAISED_ASK && afterRefusal?.priceSource === 'listed', afterRefusal);
  await CartModel.deleteOne({ userId: world.customerId });

  // ═══ 4 ═══════════════════════════════════════════════════════════════════════
  heading('The 14-day window lapses');
  await setWindow(world, FLOOR, RAISED_ASK);
  const fresh = lampLine(await addLamp(world));
  assert('inside the window: a repeat', fresh?.priceSource === 'repeat' && fresh?.price === FIRST_ASK, fresh);
  MONGO_REPEAT_PRICE.now = () => new Date(realNow().getTime() + 15 * DAY_MS);
  try {
    const before = await ordersOf(world);
    const lapsed = await refusal(() => checkout(world));
    assert('checkout refuses a stored line whose window lapsed', lapsed?.code === 'REPEAT_PRICE_NO_LONGER_AVAILABLE' && lapsed?.details?.currentPrice === RAISED_ASK, lapsed);
    assert('…and writes no order', (await ordersOf(world)) === before);
    await CartModel.deleteOne({ userId: world.customerId });
    MONGO_REPEAT_PRICE.now = realNow;
    await addLamp(world);
    MONGO_REPEAT_PRICE.now = () => new Date(realNow().getTime() + 15 * DAY_MS);
    const read = lampLine(await cartService.getCart(world.customerId));
    assert('a cart READ past the window re-prices the line to the listed price', read?.price === RAISED_ASK && read?.priceSource === 'listed', read);
    const stored = await storedLine(world);
    assert('…and the read wrote it back', stored?.price === RAISED_ASK && (stored?.repeat_of_order_id ?? null) === null, stored);
  } finally {
    MONGO_REPEAT_PRICE.now = realNow;
  }
  await CartModel.deleteOne({ userId: world.customerId });

  // ═══ 5 ═══════════════════════════════════════════════════════════════════════
  heading('Cancelled and returned orders do not count');
  await OrderModel.updateMany({ customer_id: new Types.ObjectId(world.customerId) }, { $set: { fulfillment_status: 'cancelled' } });
  const cancelled = lampLine(await addLamp(world));
  assert('only cancelled orders behind it: the listed price', cancelled?.price === RAISED_ASK && cancelled?.priceSource === 'listed', cancelled);
  await CartModel.deleteOne({ userId: world.customerId });
  await OrderModel.updateMany({ customer_id: new Types.ObjectId(world.customerId) }, { $set: { fulfillment_status: 'returned' } });
  const returned = lampLine(await addLamp(world));
  assert('only returned orders behind it: the listed price', returned?.price === RAISED_ASK && returned?.priceSource === 'listed', returned);
  await CartModel.deleteOne({ userId: world.customerId });

  console.log(`\n${passed} passed, ${failed} failed`);
  await mongoose.disconnect();
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
