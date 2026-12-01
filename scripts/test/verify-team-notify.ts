/**
 * verify:team-notify — staff notifications against REAL Mongo (TEAM-ACCOUNTS-PLAN WP-9).
 * `test:team-notify` pins the rules DB-free; this proves the real chain: the event handler →
 * `teamMemberRepository.listActive` → the order's stored parts → the audience → one in-app copy
 * per member → the push to each person's devices through the real `device_tokens` filter.
 *
 * What it proves:
 *   - an order event creates the OWNER's notification plus one copy per matching member, and
 *     none for a member at another location, nor for a SUSPENDED member;
 *   - the owner muting a situation skips the owner's copy only — staff still receive theirs;
 *   - staff and owner inboxes are separate: list, unread count, mark-one and mark-all touch only
 *     the caller's own rows (a staff session can never mark the owner's notification);
 *   - a device token registered with `app: 'agent'` receives no vendor alert, while the same
 *     person's `vendor` token and a legacy (no app) token do;
 *   - `order.part_cannot_fulfil` reaches only members covering ALL of the order's locations,
 *     never the member who marked the part;
 *   - a location-limited staff member's ticket list is the BUSINESS's tickets inside their
 *     locations (not the owner's personal ones).
 *
 * The push is observed by replacing the FCM client's `getFcmMessaging` with a recorder — the
 * real `FcmPushService.sendToUser` and the real repository filter run; nothing leaves the box.
 * Every member has `notification_opt_in: false` and the owner has no secondary channel, so no
 * mail, Telegram or WhatsApp send is attempted.
 *
 * ⛔ It REFUSES any MongoDB other than localhost / 127.0.0.1 and never uses `.env`'s MONGO_URI:
 * pass one on the command line (default `mongodb://127.0.0.1:27119/?replicaSet=rs0`). It works in
 * its own database, `verify_team_notify`, which it drops before and after.
 *
 * Run (throwaway replica set):
 *   mongod --replSet rs0 --port 27119 --dbpath <scratch>   (+ rs.initiate())
 *   MONGO_URI=mongodb://127.0.0.1:27119/?replicaSet=rs0 npm run verify:team-notify
 */
const CLI_MONGO_URI = process.env.MONGO_URI;

import dotenv from 'dotenv';
dotenv.config();

// Nothing below may reach a real provider: no FCM credentials (the recorder stands in), no
// WhatsApp, and Redis pointed at the throwaway port (nothing here should need it).
process.env.REDIS_URL = process.env.REDIS_URL_VERIFY ?? 'redis://127.0.0.1:6399';
delete process.env.WHATSAPP_ACCESS_TOKEN;
delete process.env.WHATSAPP_PHONE_NUMBER_ID;

import mongoose, { Types } from 'mongoose';
import * as fcmClient from '../../src/modules/notifications/providers/fcm.client';
import { COLLECTIONS } from '../../src/core/database/collections';
import { VendorNotificationModel } from '../../src/modules/notifications/models/vendor-notification.model';
import { VendorNotificationPreferenceModel } from '../../src/modules/notifications/models/vendor-notification-preference.model';
import { DeviceTokenRepository } from '../../src/modules/notifications/repositories/device-token.repository';
import { VendorNotificationService } from '../../src/modules/notifications/services/vendor-notification.service';
import { VendorNotificationEventHandler } from '../../src/modules/notifications/services/vendor-notification-event-handler.service';
import { visibleBusinessTicketIds, StaffTicketActor } from '../../src/modules/tickets/services/ticket-team-access.service';
import { TeamContext } from '../../src/modules/team/domain/team-context.types';

const DEFAULT_URI = 'mongodb://127.0.0.1:27119/?replicaSet=rs0';
const DB_NAME = 'verify_team_notify';

let passed = 0;
let failed = 0;

async function assert(name: string, fn: () => Promise<boolean> | boolean): Promise<void> {
    let ok = false;
    try {
        ok = await fn();
    } catch (error) {
        console.log(`    threw: ${(error as Error).stack ?? error}`);
    }
    if (ok) {
        passed++;
        console.log(`  ✓ ${name}`);
    } else {
        failed++;
        console.log(`  ✗ ${name}`);
    }
}

// ─── The push recorder ───────────────────────────────────────────────────────

const pushedTokens: string[][] = [];
const fakeMessaging = {
    async sendEachForMulticast(message: { tokens: string[] }) {
        pushedTokens.push([...message.tokens]);
        return { responses: message.tokens.map(() => ({ success: true })), successCount: message.tokens.length, failureCount: 0 };
    },
};
(fcmClient as unknown as { getFcmMessaging: () => unknown }).getFcmMessaging = () => fakeMessaging;
const allPushed = (): Set<string> => new Set(pushedTokens.flat());

// ─── Fixtures ────────────────────────────────────────────────────────────────

const id = (): Types.ObjectId => new Types.ObjectId();
const OWNER = id();
const VENDOR = id();
const ADDRESS_A = id();
const ADDRESS_B = id();

const CLERK_A = { user: id(), member: id() };        // order_handler at A
const CLERK_B = { user: id(), member: id() };        // order_handler at B
const MANAGER = { user: id(), member: id() };        // manager, all locations
const CLERK_AB = { user: id(), member: id() };       // order_handler at A and B
const SUSPENDED = { user: id(), member: id() };      // order_handler, all, suspended

const ORDER_A = id();      // one part, at A
const ORDER_AB = id();     // two parts, A and B
const PART_A = id();
const PART_B = id();

const scope = (locations: Types.ObjectId[], all = false) => ({
    all,
    locations: locations.map((l) => ({ kind: 'vendor_address', id: l, agency_id: null })),
    include_unlocated: false,
});

function memberDoc(m: { user: Types.ObjectId; member: Types.ObjectId }, preset: string, s: ReturnType<typeof scope>, status = 'active') {
    return {
        _id: m.member,
        business_type: 'vendor',
        business_id: VENDOR,
        user_id: m.user,
        status,
        is_member: true,
        roles: [{ kind: 'preset', key: preset, role_id: null }],
        extra_topics: [],
        scope: s,
        personal: { notification_opt_in: false, language: null, timezone: null },
        invite: { channel: 'email', address: `${m.user}@example.test`, token_hash: null, expires_at: new Date(), sent_at: new Date(), resend_count: 0, invited_by_user_id: OWNER },
        joined_at: new Date(),
        created_at: new Date(),
        updated_at: new Date(),
    };
}

function orderDoc(_id: Types.ObjectId, number: string, parts: Array<{ id: Types.ObjectId; at: Types.ObjectId }>) {
    const items = parts.map((p) => ({
        _id: id(),
        delivery: { agency_id: null, pickup_location: { source: 'vendor_address', vendor_address_id: p.at, agency_address_id: null } },
    }));
    return {
        _id,
        vendor_id: VENDOR,
        order_number: number,
        fulfillment_status: 'pending',
        items,
        location_parts: parts.map((p, i) => ({
            _id: p.id,
            location: { kind: 'vendor_address', id: p.at, agency_id: null },
            item_ids: [items[i]._id],
            status: 'pending',
            decided_by_user_id: null,
            decided_at: null,
            reason: null,
        })),
        createdAt: new Date(),
    };
}

const event = (eventType: string, payload: Record<string, unknown>) =>
    ({ eventType, aggregateId: String(payload.orderId ?? ''), occurredAt: new Date(), payload });

const copiesOf = async (type: string, aggregateId: Types.ObjectId) =>
    VendorNotificationModel.find({ type, aggregateId }).lean();

const recipientsOf = (rows: Array<{ recipientMemberId?: Types.ObjectId | null }>): Set<string> =>
    new Set(rows.map((r) => (r.recipientMemberId ? String(r.recipientMemberId) : 'owner')));

async function main(): Promise<void> {
    const uri = CLI_MONGO_URI ?? DEFAULT_URI;
    const host = new URL(uri.replace(/^mongodb(\+srv)?:\/\//, 'http://')).hostname;
    if (host !== '127.0.0.1' && host !== 'localhost') {
        console.error(`✗ refusing to run against ${host} — verify:team-notify only runs on a local throwaway mongod`);
        process.exit(2);
    }

    await mongoose.connect(uri, { dbName: DB_NAME, serverSelectionTimeoutMS: 5000 });
    await mongoose.connection.dropDatabase();
    await VendorNotificationModel.init(); // the unique idempotencyKey index is the dedup

    const db = mongoose.connection;
    await db.collection(COLLECTIONS.USER).insertMany(
        [OWNER, CLERK_A.user, CLERK_B.user, MANAGER.user, CLERK_AB.user, SUSPENDED.user].map((u) => ({
            _id: u, login_email: `${u}@example.test`, roles: u === OWNER ? ['vendor'] : [], status: 'active',
        })),
    );
    await db.collection(COLLECTIONS.VENDOR).insertOne({
        _id: VENDOR, user_id: OWNER, kind: 'seller', status: 'active', email: null, email_verified: false,
        preferred_language: 'en', timezone: 'Africa/Douala',
        business_addresses: [{ _id: ADDRESS_A, label: 'Shop A' }, { _id: ADDRESS_B, label: 'Shop B' }],
    });
    await db.collection(COLLECTIONS.TEAM_MEMBER).insertMany([
        memberDoc(CLERK_A, 'order_handler', scope([ADDRESS_A])),
        memberDoc(CLERK_B, 'order_handler', scope([ADDRESS_B])),
        memberDoc(MANAGER, 'manager', scope([], true)),
        memberDoc(CLERK_AB, 'order_handler', scope([ADDRESS_A, ADDRESS_B])),
        memberDoc(SUSPENDED, 'order_handler', scope([], true), 'suspended'),
    ]);
    await db.collection(COLLECTIONS.ORDER).insertMany([
        orderDoc(ORDER_A, 'VT-0001', [{ id: id(), at: ADDRESS_A }]),
        orderDoc(ORDER_AB, 'VT-0002', [{ id: PART_A, at: ADDRESS_A }, { id: PART_B, at: ADDRESS_B }]),
    ]);

    const devices = new DeviceTokenRepository();
    await devices.upsertToken(OWNER, 'tok-owner-vendor', 'android', { app: 'vendor' });
    await devices.upsertToken(CLERK_A.user, 'tok-a-vendor', 'android', { app: 'vendor' });
    await devices.upsertToken(CLERK_A.user, 'tok-a-agent', 'android', { app: 'agent' });
    await devices.upsertToken(CLERK_A.user, 'tok-a-legacy', 'web');
    await devices.upsertToken(CLERK_B.user, 'tok-b-vendor', 'android', { app: 'vendor' });
    await devices.upsertToken(SUSPENDED.user, 'tok-suspended', 'android', { app: 'vendor' });

    const handler = new VendorNotificationEventHandler();
    const inbox = new VendorNotificationService();

    // ─── 1. an order at A ───────────────────────────────────────────────────
    console.log('\n1. An order at address A');
    await handler.handleOrderCreated(event('order.created', {
        orderId: String(ORDER_A), vendorId: String(VENDOR), orderNumber: 'VT-0001', totalAmount: 5000, currency: 'XAF',
    }) as never);
    const created = await copiesOf('order.created', ORDER_A);
    const who = recipientsOf(created);

    await assert('the owner gets their notification (recipientMemberId null)', () => who.has('owner'));
    await assert('the clerk at A, the all-locations manager and the A+B clerk each get ONE copy', () =>
        who.has(String(CLERK_A.member)) && who.has(String(MANAGER.member)) && who.has(String(CLERK_AB.member))
        && created.length === 4);
    await assert('the clerk at B (another location) gets none', () => !who.has(String(CLERK_B.member)));
    await assert('the SUSPENDED member gets none — no copy, no push', () =>
        !who.has(String(SUSPENDED.member)) && !allPushed().has('tok-suspended'));
    await assert('each copy is rendered from the same catalog entry (same title as the owner\'s)', () =>
        new Set(created.map((c) => c.title)).size === 1);

    await assert('push: the clerk\'s vendor-app and legacy devices ring; their AGENT-app device does not', () => {
        const pushed = allPushed();
        return pushed.has('tok-a-vendor') && pushed.has('tok-a-legacy') && !pushed.has('tok-a-agent') && pushed.has('tok-owner-vendor');
    });
    await assert('push: the clerk at B\'s device does not ring for an order at A', () => !allPushed().has('tok-b-vendor'));
    await assert('the repository filter itself: an agent token is not a vendor device', async () => {
        const vendorDevices = await devices.findActiveByUser(CLERK_A.user, 'vendor');
        const tokens = vendorDevices.map((d) => d.token).sort();
        return tokens.join(',') === 'tok-a-legacy,tok-a-vendor';
    });
    await assert('replaying the event creates no second copy (per-member idempotency key)', async () => {
        await handler.handleOrderCreated(event('order.created', {
            orderId: String(ORDER_A), vendorId: String(VENDOR), orderNumber: 'VT-0001', totalAmount: 5000, currency: 'XAF',
        }) as never);
        return (await copiesOf('order.created', ORDER_A)).length === 4;
    });

    // ─── 2. inboxes are separate ────────────────────────────────────────────
    console.log('\n2. Staff and owner inboxes are separate');
    const ownerRow = created.find((c) => !c.recipientMemberId)!;
    const clerkRow = created.find((c) => String(c.recipientMemberId) === String(CLERK_A.member))!;

    await assert('the owner\'s list holds only the owner\'s row', async () => {
        const list = await inbox.listNotifications(VENDOR, {}, { page: 1, limit: 50 }, null);
        return list.notifications.length === 1 && String(list.notifications[0]._id) === String(ownerRow._id) && list.unreadCount === 1;
    });
    await assert('the clerk\'s list holds only the clerk\'s copy', async () => {
        const list = await inbox.listNotifications(VENDOR, {}, { page: 1, limit: 50 }, String(CLERK_A.member));
        return list.notifications.length === 1 && String(list.notifications[0]._id) === String(clerkRow._id);
    });
    await assert('a staff session CANNOT mark the owner\'s notification read (404)', async () => {
        try {
            await inbox.markAsRead(String(ownerRow._id), VENDOR, String(CLERK_A.member));
            return false;
        } catch (error) {
            return (error as { statusCode?: number }).statusCode === 404;
        }
    });
    await assert('…nor another member\'s copy', async () => {
        const managerRow = created.find((c) => String(c.recipientMemberId) === String(MANAGER.member))!;
        try {
            await inbox.markAsRead(String(managerRow._id), VENDOR, String(CLERK_A.member));
            return false;
        } catch (error) {
            return (error as { statusCode?: number }).statusCode === 404;
        }
    });
    await assert('staff "mark all read" marks only their own copies — the owner\'s stays unread', async () => {
        const count = await inbox.markAllAsRead(VENDOR, String(CLERK_A.member));
        const owner = await VendorNotificationModel.findById(ownerRow._id).lean();
        const manager = await VendorNotificationModel.findOne({ type: 'order.created', recipientMemberId: MANAGER.member }).lean();
        return count === 1 && owner?.isRead === false && manager?.isRead === false;
    });
    await assert('the owner marks their own row; staff copies are untouched', async () => {
        await inbox.markAsRead(String(ownerRow._id), VENDOR, null);
        const ab = await VendorNotificationModel.findOne({ type: 'order.created', recipientMemberId: CLERK_AB.member }).lean();
        return (await inbox.getUnreadCount(VENDOR, null)) === 0 && ab?.isRead === false;
    });
    await assert('a legacy owner row with NO recipientMemberId field still reads as the owner\'s', async () => {
        await db.collection(COLLECTIONS.VENDOR_NOTIFICATION).insertOne({
            vendorId: VENDOR, type: 'order.cancelled', title: 'Legacy', message: 'Legacy row', aggregateType: 'order',
            aggregateId: ORDER_A, deliveredVia: ['in-app'], isRead: false, readAt: null, idempotencyKey: `legacy:${id()}`, createdAt: new Date(),
        });
        return (await inbox.getUnreadCount(VENDOR, null)) === 1 && (await inbox.getUnreadCount(VENDOR, String(CLERK_A.member))) === 0;
    });

    // ─── 3. the owner's mute is the owner's ─────────────────────────────────
    console.log('\n3. The owner muting a situation');
    await VendorNotificationPreferenceModel.updateOne({ vendorId: VENDOR }, { $set: { 'preferences.orderCancelled': false } });
    await handler.handleOrderCancelled(event('order.cancelled', { orderId: String(ORDER_A), vendorId: String(VENDOR), orderNumber: 'VT-0001' }) as never);
    const cancelled = recipientsOf(await copiesOf('order.cancelled', ORDER_A).then((rows) => rows.filter((r) => r.title !== 'Legacy')));
    await assert('the owner gets no copy, staff whose roles cover the topic still do (D-3)', () =>
        !cancelled.has('owner') && cancelled.has(String(CLERK_A.member)) && cancelled.has(String(MANAGER.member)));

    // ─── 4. cannot fulfil ───────────────────────────────────────────────────
    console.log('\n4. A location cannot fulfil its part (order at A and B)');
    pushedTokens.length = 0;
    await handler.handleOrderPartCannotFulfil(event('order.part_cannot_fulfil', {
        orderId: String(ORDER_AB), vendorId: String(VENDOR), partId: String(PART_B), location: null,
        reason: 'Out of stock', decidedByUserId: String(CLERK_AB.user),
    }) as never);
    const cf = await copiesOf('order.part_cannot_fulfil', ORDER_AB);
    const cfWho = recipientsOf(cf);
    await assert('the owner is told', () => cfWho.has('owner'));
    await assert('the all-locations manager is told (orders.manage, covers A and B)', () => cfWho.has(String(MANAGER.member)));
    await assert('the clerk at A only and the clerk at B only are NOT told (they do not cover ALL locations)', () =>
        !cfWho.has(String(CLERK_A.member)) && !cfWho.has(String(CLERK_B.member)));
    await assert('the member who marked the part is not told about their own answer', () => !cfWho.has(String(CLERK_AB.member)));
    await assert('the copy names the order and the location label', () => {
        const owner = cf.find((c) => !c.recipientMemberId);
        return !!owner && owner.message.includes('VT-0002') && owner.message.includes('Shop B') && owner.message.includes('Out of stock');
    });

    // ─── 4b. a provider's listing news (owner decision O-19) ─────────────────
    console.log('\n4b. A provider\'s listing was approved (O-19)');
    const P_OWNER = id();
    const PROVIDER = id();
    const LISTING = id();
    const LISTER = { user: id(), member: id() };     // manager, "online & services"
    const SHOPKEEPER = { user: id(), member: id() }; // manager, no "online & services"
    await db.collection(COLLECTIONS.USER).insertMany([P_OWNER, LISTER.user, SHOPKEEPER.user].map((u) => ({
        _id: u, login_email: `${u}@example.test`, roles: u === P_OWNER ? ['vendor'] : [], status: 'active',
    })));
    await db.collection(COLLECTIONS.VENDOR).insertOne({
        _id: PROVIDER, user_id: P_OWNER, kind: 'provider', status: 'active', email: null, email_verified: false,
        preferred_language: 'en', timezone: 'Africa/Douala', business_addresses: [{ _id: ADDRESS_A, label: 'Studio' }],
    });
    await db.collection(COLLECTIONS.TEAM_MEMBER).insertMany([
        { ...memberDoc(LISTER, 'manager', { all: false, locations: [], include_unlocated: true }), business_id: PROVIDER },
        { ...memberDoc(SHOPKEEPER, 'manager', scope([ADDRESS_A])), business_id: PROVIDER },
    ]);
    await db.collection(COLLECTIONS.LISTING).insertOne({ _id: LISTING, vendor_id: PROVIDER, published: { title: 'Yoga class' } });
    // The owner muted their own listing news — staff copies must still be written (D-3).
    await VendorNotificationPreferenceModel.create({ vendorId: PROVIDER, preferences: { listingUpdates: false } });

    await handler.handleListingEvent({
        eventType: 'listing.approved', aggregateId: String(LISTING), occurredAt: new Date(),
        payload: { listingId: String(LISTING), vendorId: String(PROVIDER) },
    } as never);
    const listed = await VendorNotificationModel.find({ type: 'listing.approved', aggregateId: LISTING }).lean();
    const listedWho = recipientsOf(listed);
    await assert('a member holding listings.manage with "online & services" gets the listing news', () =>
        listedWho.has(String(LISTER.member)));
    await assert('…a member without "online & services" does not', () => !listedWho.has(String(SHOPKEEPER.member)));
    await assert('the owner muted listingUpdates → no owner copy, the staff copy still written', () =>
        !listedWho.has('owner') && listed.length === 1 && listed[0].message.includes('Yoga class'));

    // ─── 5. staff tickets ───────────────────────────────────────────────────
    console.log('\n5. A location-limited member\'s ticket list');
    const T_A = id();
    const T_B = id();
    const T_PERSONAL = id();
    const T_GENERAL = id();
    await db.collection(COLLECTIONS.TICKET).insertMany([
        { _id: T_A, subject: 'A', entity_type: 'ORDER', entity_id: String(ORDER_A), deletedAt: null, createdAt: new Date() },
        { _id: T_B, subject: 'AB', entity_type: 'ORDER', entity_id: String(ORDER_AB), deletedAt: null, createdAt: new Date() },
        { _id: T_PERSONAL, subject: 'mine', entity_type: 'OTHER', entity_id: String(OWNER), deletedAt: null, createdAt: new Date() },
        { _id: T_GENERAL, subject: 'general', entity_type: 'OTHER', entity_id: String(VENDOR), deletedAt: null, createdAt: new Date() },
    ]);
    const follow = (ticket: Types.ObjectId, role: string) =>
        ({ ticket_id: ticket, user_id: OWNER, role, is_admin: false, source: 'order_party', added_by_user_id: OWNER, added_at: new Date() });
    await db.collection(COLLECTIONS.TICKET_FOLLOWER).insertMany([
        follow(T_A, 'vendor'), follow(T_B, 'vendor'), follow(T_GENERAL, 'vendor'), follow(T_PERSONAL, 'customer'),
    ]);
    const clerkBTeam: TeamContext = {
        isOwner: false,
        memberId: String(CLERK_B.member),
        permissions: new Set(['tickets.manage', 'orders.read']),
        scope: { all: false, locations: [{ kind: 'vendor_address', id: String(ADDRESS_B) }], include_unlocated: false },
        topics: new Set(),
    };
    const actor: StaffTicketActor = {
        team: clerkBTeam, businessType: 'vendor', businessId: String(VENDOR), ownerUserId: String(OWNER), userId: String(CLERK_B.user),
    };
    const visible = new Set((await visibleBusinessTicketIds(actor)).map(String));
    await assert('the clerk at B sees the mixed order\'s ticket and the general one', () => visible.has(String(T_B)) && visible.has(String(T_GENERAL)));
    await assert('…not the ticket about an order only at A', () => !visible.has(String(T_A)));
    await assert('…and never a ticket the owner follows as a CUSTOMER (not the business\'s)', () => !visible.has(String(T_PERSONAL)));

    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed > 0 ? 1 : 0);
}

main().catch(async (error) => {
    console.error('verify:team-notify crashed:', error);
    try {
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
    } catch { /* already gone */ }
    console.log(`\n${passed} passed, ${failed + 1} failed`);
    process.exit(1);
});
