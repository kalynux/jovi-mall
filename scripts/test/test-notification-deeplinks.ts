/**
 * Test: the notification deep-link VOCABULARY for the vendor, agency and agent apps.
 *
 * Follows the scripts/test convention (plain ts-node, hand-rolled asserts, no framework).
 * DB-free.
 *
 * ── WHY THIS SUITE EXISTS ────────────────────────────────────────────────────
 *
 * On 2026-09-07 the owner chose how notification buttons reach these three apps, out of
 * three options: the backend owning each app's real routes, each app translating a short
 * label into its own route, or dropping the button on external channels. **Each app
 * translates** was chosen, and this suite is the half of that decision that lives here.
 *
 * The choice only works if `action.path` is a CLOSED, STABLE set. Three apps now hold a
 * translation table keyed on these strings — `resolveDeepLink` in the Flutter agent app,
 * `dashboardRoute` in agency-dash, and vendor-dash's own resolver — and none of them is in
 * this repository. A path added, renamed or removed here without telling them is a button
 * that silently goes nowhere, in an app nobody rebuilt.
 *
 * That is not hypothetical, and it is the reason the vocabulary is pinned against a
 * HARDCODED LITERAL rather than derived twice. The customer stack had exactly this shape of
 * bug: all 22 of its buttons pointed at pages that had never existed, in every language on
 * every channel, and four assertions written against the broken values passed for months.
 * A test that re-derives the list from the catalogue would agree with any change ever made.
 *
 * ⚠ **If this suite fails, the fix is usually NOT to edit the literal.** It is to ask
 * whether the three apps can translate the new value, and to update
 * `api-doc/notifications/deep-links.md` in the same change. Editing the literal alone
 * makes the test green and the buttons dead.
 *
 * Run: npm run test:notification-deeplinks
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { NOTIFICATION_CATALOG } from '../../src/modules/notifications/catalog/notification-catalog';
import { AGENCY_NOTIFICATION_CATALOG } from '../../src/modules/notifications/catalog/agency-notification-catalog';
import { AGENT_NOTIFICATION_CATALOG } from '../../src/modules/notifications/catalog/agent-notification-catalog';

let passed = 0;
let failed = 0;

function assert(name: string, fn: () => boolean): void {
    let ok: boolean;
    try {
        ok = fn();
    } catch (err) {
        console.error(`  ❌ THROW: ${name} — ${(err as Error).message}`);
        failed++;
        return;
    }
    if (ok) {
        console.log(`  ✅ ${name}`);
        passed++;
    } else {
        console.error(`  ❌ FAIL: ${name}`);
        failed++;
    }
}

type CatalogEntry = { button?: { urlSuffix: string } };
type Catalog = Record<string, CatalogEntry>;

/** Every distinct `action.path` a catalogue can produce, sorted. */
function vocabularyOf(catalog: Catalog): string[] {
    return [...new Set(
        Object.values(catalog)
            .map((entry) => entry.button?.urlSuffix)
            .filter((s): s is string => typeof s === 'string'),
    )].sort();
}

/**
 * ⚠ **THE CONTRACT. Three apps in three repositories translate these strings.**
 *
 * Copied into `api-doc/notifications/deep-links.md`, which is what the app authors were
 * handed. Changing one is a four-repository change: here, that document, and whichever
 * apps hold a case for it.
 */
const VENDOR_VOCABULARY = [
    /**
     * ⚠ **NEW 2026-10-04 (ADR-A10)** — the owner's account-closure screen, for
     * `account.closure_requested`: an administrator asked to close this role and the owner
     * must confirm or decline while signed in. No placeholder: one open request per role.
     * The same label on all three apps, each mapping it onto its own settings screen.
     */
    'account/closure',
    'agency-connections/{{connectionId}}',
    'bookings/{{bookingId}}',
    /** ⚠ **NEW 2026-11-07** — a PROVIDER's service listing (SERVICE-LISTINGS-PLAN § C-5). */
    'listings/{{listingId}}',
    'orders/{{orderId}}',
    'plans',
    'products/{{productId}}',
    'settings/storage',
    'stock-requests/{{requestId}}',
    // 2026-12-23 — the owner's team screen (team.invitation_accepted / _declined).
    'team',
    'tickets/{{ticketId}}',
];

const AGENCY_VOCABULARY = [
    /**
     * ⚠ **NEW 2026-10-04 (ADR-A10)** — the owner's account-closure screen, for
     * `account.closure_requested`: an administrator asked to close this role and the owner
     * must confirm or decline while signed in. No placeholder: one open request per role.
     * The same label on all three apps, each mapping it onto its own settings screen.
     */
    'account/closure',
    'agents/{{contractId}}',
    'cod/deposits/{{depositId}}',
    /**
     * ⚠ **NEW 2026-10-02** — the agency's COD-limit gauge (`GET /api/agency/cod/limit`), for
     * `cod.limit.pinned` / `cod.limit.released`. No placeholder: an agency has one limit.
     * agency-dash has no such route; its translator maps it onto the cash screen
     * (`FRONTEND-CHANGELOG-cod-fee-notifications.md`).
     */
    'cod/limit',
    'plans',
    'settings/storage',
    'shipments/{{shipmentId}}',
    'stock-requests/{{requestId}}',
    // 2026-12-23 — the owner's team screen (team.invitation_accepted / _declined).
    'team',
    'tickets/{{ticketId}}',
    'vendor-connections/{{connectionId}}',
];

const AGENT_VOCABULARY = [
    /**
     * ⚠ **NEW 2026-10-04 (ADR-A10)** — the owner's account-closure screen, for
     * `account.closure_requested`: an administrator asked to close this role and the owner
     * must confirm or decline while signed in. No placeholder: one open request per role.
     * The same label on all three apps, each mapping it onto its own settings screen.
     */
    'account/closure',
    /**
     * ⚠ **NEW 2026-10-02** — the agent's COD screen, for `cod.pool.pinned` / `.released`.
     * No placeholder: an agent has one pool. Maps onto the app's `/cod` branch.
     */
    'cod',
    'cod/deposits/{{depositId}}',
    /**
     * ⚠ **NEW, and it is a contract change the agent app must act on.** Added with the four
     * `payout.*` situations the agent catalogue never had — an agent used to hear nothing at
     * all when their payout was paid, rejected or failed.
     *
     * It takes no placeholder on purpose: an agent has at most one open payout request (one
     * per owner, enforced by `409 EARNINGS_PAYOUT_ALREADY_PENDING`), so the earnings summary
     * is unambiguous and an id could only ever go stale. `FRONTEND-SYNC/BRIEF-payout-agent-app.md`
     * § 2 already names that summary as where payout state belongs.
     *
     * ⚠ Deliberately NOT `tickets/{{ticketId}}`, which is what the vendor and agency stacks
     * use for the same situations — the agent app has no tickets screen, so that token would
     * be a button it cannot translate, which is a dead control rather than a wrong one.
     */
    'earnings',
    'memberships/{{contractId}}',
    /**
     * ⚠ **NEW 2026-10-03** — the offers LIST, for `shipment.offer.batch_received` (a bulk
     * offer). No placeholder: a batch is several offers. The agent app must map it onto its
     * offers screen.
     */
    'offers',
    'offers/{{offerId}}',
    'plans',
    'settings/storage',
    /**
     * ⚠ **NEW 2026-10-02** — an ACCEPTED shipment (the app's `/shipments/:id`), for the
     * delivery-fee proposal outcomes on a proposal the agent raised. Never sent once the
     * shipment has left the agent: the auto-withdrawn situation carries no button, for the
     * same reason `shipment.reassigned_away` does not.
     */
    'shipments/{{shipmentId}}',
];

function main(): void {
    console.log('\n── The vocabulary each app translates (the contract) ──');

    assert('the VENDOR app is offered exactly the 11 documented paths', () =>
        JSON.stringify(vocabularyOf(NOTIFICATION_CATALOG as unknown as Catalog))
        === JSON.stringify(VENDOR_VOCABULARY));

    assert('the AGENCY app is offered exactly the 11 documented paths', () =>
        JSON.stringify(vocabularyOf(AGENCY_NOTIFICATION_CATALOG as unknown as Catalog))
        === JSON.stringify(AGENCY_VOCABULARY));

    assert('the AGENT app is offered exactly the 9 documented paths', () =>
        JSON.stringify(vocabularyOf(AGENT_NOTIFICATION_CATALOG as unknown as Catalog))
        === JSON.stringify(AGENT_VOCABULARY));

    console.log('\n── The shape rules a translator depends on ──');

    const allPaths = [...VENDOR_VOCABULARY, ...AGENCY_VOCABULARY, ...AGENT_VOCABULARY];

    /**
     * ⚠ A leading slash is not cosmetic here. Every consumer joins this onto a base —
     * `${APP_URL}/${path}` on the wire, `/dashboard/${path}` in agency-dash — so one
     * produces `//shop` or `/dashboard//orders`, both of which resolve to something else.
     */
    assert('no path carries a leading slash', () =>
        allPaths.every((p) => !p.startsWith('/')));

    assert('no path carries a trailing slash', () =>
        allPaths.every((p) => !p.endsWith('/')));

    /**
     * The customer stack's paths gained a `shop/account/` prefix and a locale, because the
     * storefront's routes really are addressed that way. These three are the opposite case:
     * they are LABELS, translated on arrival, so a route prefix here would be a fact about
     * one app baked into a string the other two also read.
     */
    assert('no path carries an app route prefix — these are labels, not routes', () =>
        allPaths.every((p) => !p.startsWith('dashboard/') && !p.startsWith('shop/')));

    assert('no path carries a locale segment', () =>
        allPaths.every((p) => !/^(en|fr|pt|es|ar)\//.test(p)));

    /**
     * A translator switches on the literal segments and reads the id out of the placeholder
     * slot. A path mixing two placeholders, or placing one anywhere but last, would need a
     * parser rather than a table.
     */
    assert('every path has at most one placeholder, and it is always LAST', () =>
        allPaths.every((p) => {
            const matches = p.match(/\{\{[a-zA-Z]+\}\}/g) ?? [];
            if (matches.length !== 1) return matches.length === 0;
            const [only] = matches;
            return only !== undefined && p.endsWith(only);
        }));

    assert('every placeholder names an id the notification actually carries', () => {
        const known = new Set([
            'connectionId', 'bookingId', 'orderId', 'productId', 'requestId', 'ticketId',
            'contractId', 'depositId', 'shipmentId', 'offerId',
            // A provider's listing (2026-11-07): `handleListingEvent` puts it in the context.
            'listingId',
        ]);
        return allPaths.every((p) => {
            const m = p.match(/\{\{([a-zA-Z]+)\}\}/);
            return !m || known.has(m[1]);
        });
    });

    console.log('\n── Deliberate absences, so nobody "fixes" them ──');

    /**
     * The Flutter app's `resolveDeepLink` returns null for an absent path and falls back to
     * the inbox, and its comment names this situation. Giving it a button would send an
     * agent to a shipment that is no longer theirs — every scoped read 404s once `agent_id`
     * is cleared.
     */
    assert('⚠ shipment.reassigned_away deliberately has NO button', () =>
        (AGENT_NOTIFICATION_CATALOG as unknown as Catalog)['shipment.reassigned_away']?.button === undefined);

    /**
     * Same reason, 2026-10-02: a SYSTEM-withdrawn fee proposal means the shipment left this
     * agent (declined, or they were detached), so a `shipments/{{shipmentId}}` button would
     * land on a 404.
     */
    assert('⚠ delivery_fee_proposal.withdrawn (agent) deliberately has NO button', () =>
        (AGENT_NOTIFICATION_CATALOG as unknown as Catalog)['delivery_fee_proposal.withdrawn']?.button === undefined);

    /**
     * The agency calls it a contract everywhere else — `AgentAgencyContract`, `contractId`,
     * `agent_contract.*`. The agent app's path says `memberships`, the pre-refactor word.
     * It is kept BECAUSE the app already translates it: renaming would break a shipped
     * client to tidy a string nobody sees. The Flutter resolver's own comment says as much.
     */
    assert('⚠ the agent path keeps the legacy word `memberships` for a `contractId`', () =>
        AGENT_VOCABULARY.includes('memberships/{{contractId}}'));

    /**
     * The same situation family reaches the agency as `agents/{id}` and the agent as
     * `memberships/{id}`, carrying the same contract id. Two audiences, two apps, two
     * screens — the path is per-audience and must not be unified.
     */
    assert('the same contract event uses a DIFFERENT path per audience', () =>
        AGENCY_VOCABULARY.includes('agents/{{contractId}}')
        && AGENT_VOCABULARY.includes('memberships/{{contractId}}'));

    console.log('\n── The document that was handed to the app authors ──');

    /**
     * ⚠ A vocabulary nobody was told about is not a contract. The three apps translate from
     * that file, so it is as load-bearing as the literal above — and a path added here with
     * no row there is a button its author believes works.
     */
    assert('every path appears in api-doc/notifications/deep-links.md', () => {
        const doc = readFileSync(join(__dirname, '../../api-doc/notifications/deep-links.md'), 'utf8');
        return [...new Set(allPaths)].every((p) => doc.includes(p));
    });

    console.log(
        failed === 0
            ? `\n✅ ${passed} passed, 0 failed`
            : `\n❌ ${passed} passed, ${failed} failed`,
    );
    process.exit(failed === 0 ? 0 : 1);
}

main();
