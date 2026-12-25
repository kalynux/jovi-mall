/**
 * Test: the platform's own customer lines speak in the house voice (D-11 of
 * `../PRODUCTION-READINESS/REPEAT-PURCHASE-PRICE-PLAN.md`, ticket 07).
 *
 * The owner's voice guide (2026-12-24) lists expressions a real sales representative never uses
 * — "Dear valued customer", "Please be advised", "We apologize for any inconvenience caused" and
 * the rest. The agents' prompts carry the guide; the platform's FIXED lines (the chrome table, the
 * error copy, the Mini App page) are rewritten to it. A fixed line repeats verbatim to every
 * customer, so one stiff sentence there is the one place a customer reads a template.
 *
 * What it pins, for the three rewritten tables:
 *   1. none of the guide's "avoid" phrases appears in any line, in English, nor their French
 *      equivalents (case-insensitive);
 *   2. no line names the platform's mechanism (a token, a ref, "the system", "already been used");
 *   3. every placeholder a line carries in English is carried in all five languages, and no
 *      language invents one;
 *   4. a line that names a button names it with that button's own label, in every language.
 *
 * Ticket 09 (§ 7–10) holds the REMAINING customer tables to the same rules: the in-app / Mini App /
 * WhatsApp Flow page copy, onboarding, bookings (screens, receipts, the address step, the place,
 * the vendor's time and price proposals), support requests, the order turns, the delivery-fee
 * change, and the slash-command sentences. Function-valued entries are rendered with marker values,
 * and each marker must survive in all five languages exactly as a `{placeholder}` must. It adds the
 * tone rule for fixed lines (no opening filler, no emoji) and pins the facts each table carries.
 *
 * ⚠ Imports the pure copy modules only — never a controller (a controller import does work at
 * import under bare ts-node and hangs the run with no output).
 *
 * Follows the scripts/test convention (plain ts-node, hand-rolled asserts, no framework). DB-free.
 *
 * Run: npm run test:house-voice
 */
import { __CHROME_TABLE, botChrome } from '../../src/modules/bot-surface/domain/bot-chrome-copy';
import { __BOT_ERROR_COPY, BOT_COPY_LANGUAGES, BotCopyLanguage } from '../../src/modules/bot-surface/domain/bot-error-copy';
import { __MINIAPP_COPY } from '../../src/modules/bot-surface/miniapp/miniapp-copy';
// Ticket 09 — the remaining customer tables.
import { __IN_APP_COPY, assertInAppCopyComplete } from '../../src/modules/bot-surface/miniapp/inapp-copy';
import { __ONBOARDING_COPY } from '../../src/modules/bot-surface/domain/bot-onboarding-copy';
import { __BOOKING_COPY, bookingChatReceipt } from '../../src/modules/bot-surface/domain/bot-booking-copy';
import { bookingAddressStepCopy, bookingPlaceReplyCopy } from '../../src/modules/bot-surface/domain/bot-booking-place-copy';
import { priceAnswerCopy, proposalAnswerCopy } from '../../src/modules/bot-surface/domain/bot-booking-proposal-copy';
import { __TICKET_COPY_TABLE, __TICKET_FORM_COPY_TABLE, __TICKET_STATE_TABLES } from '../../src/modules/bot-surface/domain/bot-ticket-copy';
import { __ORDER_COPY_TABLE } from '../../src/modules/bot-surface/domain/bot-order-status-copy';
import { __FEE_COPY_TABLE, botFeeChangeCopyGaps } from '../../src/modules/bot-surface/domain/bot-fee-change-copy';
import { commandDescription, commandSentence, CommandSentenceKey } from '../../src/modules/bot-commands/domain/command-copy';

let passed = 0;
let failed = 0;

function assert(name: string, fn: () => boolean, detail?: () => string): void {
    let ok: boolean;
    try {
        ok = fn();
    } catch (error) {
        console.error(`  ❌ THROW: ${name} — ${(error as Error).message}`);
        failed++;
        return;
    }
    if (ok) {
        console.log(`  ✅ ${name}`);
        passed++;
    } else {
        console.error(`  ❌ FAIL: ${name}${detail ? `\n       ${detail()}` : ''}`);
        failed++;
    }
}

type Copy = Readonly<Record<BotCopyLanguage, string>>;

/** Every customer line of the three rewritten tables, labelled `table.key`. */
function allLines(): Array<{ label: string; copy: Copy }> {
    const out: Array<{ label: string; copy: Copy }> = [];
    for (const [key, entry] of Object.entries(__CHROME_TABLE)) out.push({ label: `chrome.${key}`, copy: entry.copy });
    for (const [key, copy] of Object.entries(__BOT_ERROR_COPY.CATEGORY_COPY)) out.push({ label: `category.${key}`, copy });
    for (const [key, copy] of Object.entries(__BOT_ERROR_COPY.CODE_COPY)) out.push({ label: `code.${key}`, copy: copy as Copy });
    for (const [key, copy] of Object.entries(__BOT_ERROR_COPY.MAINTENANCE_COPY)) out.push({ label: `maintenance.${key}`, copy });
    for (const [key, copy] of Object.entries(__MINIAPP_COPY)) out.push({ label: `miniapp.${key}`, copy });
    return out;
}

/** The guide's "avoid" list, verbatim in substance (`REPEAT-PURCHASE-PRICE-PLAN.md` § Further Notes). */
const AVOID_EN: readonly string[] = [
    'dear valued customer',
    'dear customer',
    'we sincerely appreciate',
    'we are delighted to inform you',
    'delighted to inform',
    'more than happy to assist',
    'kindly',
    'please be advised',
    'please note',
    'be informed that',
    'apologize for any inconvenience',
    'apologise for any inconvenience',
    'sorry for any inconvenience',
    'your inquiry has been received',
    'your enquiry has been received',
    'furthermore',
    'moreover',
    'nevertheless',
    'at your earliest convenience',
    'do not hesitate',
    "don't hesitate",
    'i hope this message finds you well',
    'anything else i can assist you with',
];

/** Their French equivalents — the register the French copy had drifted into. */
const AVOID_FR: readonly string[] = [
    'cher client',
    'chère cliente',
    'cher(e) client',
    'veuillez',
    'nous vous prions',
    'nous nous excusons pour la gêne',
    'excusez-nous pour la gêne',
    'désolés pour la gêne',
    'la gêne occasionnée',
    "n'hésitez pas",
    'n’hésitez pas',
    'nous sommes ravis de vous informer',
    'nous avons le plaisir de vous informer',
    'je serais ravi de vous aider',
    'sachez que',
    'veuillez noter',
    'par ailleurs',
    'de plus,',
    'néanmoins',
    'dans les meilleurs délais',
    'votre demande a été reçue',
    'y a-t-il autre chose',
    "j'espère que ce message vous trouve",
];

/**
 * Words that describe the PLATFORM's machinery rather than the customer's shopping (plan D-9:
 * "never describe locks, refs, 'used' prices or any other mechanism"). `lockItInButton` is the
 * owner's own button label and is the one line exempt from the `lock` rule.
 */
const MECHANISM = /\btokens?\b|\bjetons?\b|\bref\b|\bidempoten|\bthe system\b|\ble système\b|already been used|déjà été utilisé|\blocked\b|\bverrouill/i;
const MECHANISM_EXEMPT: ReadonlySet<string> = new Set(['chrome.lockItInButton']);

const PLACEHOLDER = /\{([a-zA-Z]+)\}/g;
const placeholders = (value: string): string[] => [...value.matchAll(PLACEHOLDER)].map((m) => m[1]).sort();

/**
 * ── Ticket 09: the remaining customer tables ────────────────────────────────
 * Several of these tables hold FUNCTIONS (a receipt with its service, time and reference placed),
 * so each is rendered here with marker values. A marker then stands in for the placeholder: it
 * must reach the sentence in all five languages, exactly as a `{name}` must.
 */
const M = { service: 'SVC_X', when: 'WHEN_X', reference: 'REF_X', price: 'PRICE_X', address: 'ADDR_X', text: 'TEXT_X', url: 'URL_X' };
const MARKER = /\b(SVC_X|WHEN_X|REF_X|PRICE_X|ADDR_X|TEXT_X|URL_X)\b/g;
const markers = (value: string): string[] => [...value.matchAll(MARKER)].map((m) => m[1]).sort();

/** Pivot a per-language record of objects into one five-language copy per string field. */
function pivot<T extends object>(byLang: (lang: BotCopyLanguage) => T, prefix: string): Array<{ label: string; copy: Copy }> {
    const fields = Object.keys(byLang('en')) as Array<keyof T>;
    const out: Array<{ label: string; copy: Copy }> = [];
    for (const field of fields) {
        const sample = byLang('en')[field];
        if (typeof sample === 'string') {
            out.push({ label: `${prefix}.${String(field)}`, copy: Object.fromEntries(BOT_COPY_LANGUAGES.map((l) => [l, byLang(l)[field] as unknown as string])) as Copy });
        } else if (typeof sample === 'function') {
            const render = (l: BotCopyLanguage): string => (byLang(l)[field] as unknown as (v: string) => string)(
                String(field) === 'saved' || String(field) === 'atYourAddress' ? M.address
                    : String(field) === 'instructions' ? M.text : String(field) === 'link' ? M.url : M.when);
            out.push({ label: `${prefix}.${String(field)}`, copy: Object.fromEntries(BOT_COPY_LANGUAGES.map((l) => [l, render(l)])) as Copy });
        } else if (sample && typeof sample === 'object') {
            for (const sub of Object.keys(sample as object)) {
                const render = (l: BotCopyLanguage): string =>
                    ((byLang(l)[field] as unknown as Record<string, (w: string) => string>)[sub])(M.when);
                out.push({ label: `${prefix}.${String(field)}.${sub}`, copy: Object.fromEntries(BOT_COPY_LANGUAGES.map((l) => [l, render(l)])) as Copy });
            }
        }
    }
    return out;
}

/** Every customer line of the ticket-09 tables, labelled `table.key`. */
function ticket09Lines(): Array<{ label: string; copy: Copy }> {
    const out: Array<{ label: string; copy: Copy }> = [];
    for (const [key, copy] of Object.entries(__IN_APP_COPY)) out.push({ label: `inapp.${key}`, copy });
    for (const [key, copy] of Object.entries(__ONBOARDING_COPY)) out.push({ label: `onboarding.${key}`, copy });

    out.push(...pivot((l) => __BOOKING_COPY.screen[l], 'booking.screen'));
    out.push(...pivot((l) => __BOOKING_COPY.place[l], 'booking.place'));
    for (const key of ['awaitingShop', 'moveRequestedAck', 'bookedAck', 'movedAck'] as const) {
        out.push({ label: `booking.${key}`, copy: __BOOKING_COPY[key] });
    }
    const receipt = { service: M.service, when: M.when, reference: M.reference };
    for (const [label, outcome] of [
        ['booked', { moved: false, awaitingShop: false }],
        ['bookedAwaitingShop', { moved: false, awaitingShop: true }],
        ['moved', { moved: true, awaitingShop: false }],
        ['moveRequested', { moved: true, awaitingShop: false, requested: true }],
    ] as const) {
        out.push({ label: `booking.receipt.${label}`, copy: Object.fromEntries(BOT_COPY_LANGUAGES.map((l) => [l, bookingChatReceipt(outcome, receipt, l)])) as Copy });
    }

    out.push(...pivot((l) => bookingAddressStepCopy(l), 'bookingPlace.addressStep'));
    out.push(...pivot((l) => bookingPlaceReplyCopy(l), 'bookingPlace.reply'));

    const proposal = (l: BotCopyLanguage): Record<string, string> => {
        const p = proposalAnswerCopy(l);
        const q = priceAnswerCopy(l);
        return {
            timeAccepted: p.accepted(M.when), timeDeclined: p.declined(M.when), timeGone: p.gone,
            priceAccepted: q.accepted(M.price), priceDeclined: q.declined(M.price), priceGone: q.gone,
        };
    };
    out.push(...pivot(proposal, 'proposal'));

    for (const [key, entry] of Object.entries(__TICKET_COPY_TABLE)) out.push({ label: `ticket.${key}`, copy: entry.copy });
    for (const [key, copy] of Object.entries(__TICKET_FORM_COPY_TABLE)) out.push({ label: `ticketForm.${key}`, copy: copy as Copy });
    out.push({ label: 'ticket.openedPush', copy: __TICKET_STATE_TABLES.openedPush });

    for (const [key, entry] of Object.entries(__ORDER_COPY_TABLE)) out.push({ label: `order.${key}`, copy: entry.copy });
    for (const [key, entry] of Object.entries(__FEE_COPY_TABLE)) out.push({ label: `fee.${key}`, copy: entry.copy });

    for (const key of ['helpIntro', 'helpOutro', 'didYouMean', 'unknownCommand', 'welcome'] as CommandSentenceKey[]) {
        out.push({ label: `command.${key}`, copy: Object.fromEntries(BOT_COPY_LANGUAGES.map((l) => [l, commandSentence(key, l)])) as Copy });
    }
    for (const name of ['start', 'help', 'login', 'password', 'connect', 'bookings', 'bargain']) {
        out.push({ label: `commandMenu.${name}`, copy: Object.fromEntries(BOT_COPY_LANGUAGES.map((l) => [l, commandDescription(name, l) ?? ''])) as Copy });
    }
    return out;
}

function main(): void {
    console.log('\n═══ test:house-voice ═══════════════════════════════════════════════════════');
    const lines = allLines();

    console.log('\n── § 1  the table is the whole table ──');
    assert(`the scan covers the three rewritten tables (${lines.length} lines)`, () =>
        lines.some((l) => l.label.startsWith('chrome.'))
        && lines.some((l) => l.label.startsWith('code.'))
        && lines.some((l) => l.label.startsWith('category.'))
        && lines.some((l) => l.label.startsWith('maintenance.'))
        && lines.some((l) => l.label.startsWith('miniapp.'))
        && lines.length > 250);

    console.log('\n── § 2  none of the guide\'s "avoid" phrases ──');
    const hits = (lang: BotCopyLanguage, list: readonly string[]): string[] =>
        lines.flatMap(({ label, copy }) => list
            .filter((phrase) => copy[lang].toLowerCase().includes(phrase))
            .map((phrase) => `${label}:${lang} says "${phrase}"`));

    const enHits = hits('en', AVOID_EN);
    assert('no English line uses an expression from the guide\'s avoid list', () => enHits.length === 0, () => enHits.join('; '));
    const frHits = hits('fr', AVOID_FR);
    assert('no French line uses the French equivalent of one (Veuillez, N\'hésitez pas, Cher client…)', () =>
        frHits.length === 0, () => frHits.join('; '));

    // The scan bites: a planted phrase in either language is found.
    assert('…and the scan bites: a planted "Please be advised" / "Veuillez noter" is reported', () => {
        const planted = { en: 'Please be advised that it is done.', fr: 'Veuillez noter que c\'est fait.' };
        return AVOID_EN.some((p) => planted.en.toLowerCase().includes(p))
            && AVOID_FR.some((p) => planted.fr.toLowerCase().includes(p));
    });

    console.log('\n── § 3  no mechanism words ──');
    const mech = lines.flatMap(({ label, copy }) => (MECHANISM_EXEMPT.has(label) ? [] : (['en', 'fr'] as const)
        .filter((lang) => MECHANISM.test(copy[lang]))
        .map((lang) => `${label}:${lang} → ${copy[lang]}`)));
    assert('no English or French line names a token, a ref, a lock or "the system"', () => mech.length === 0, () => mech.join('; '));

    console.log('\n── § 4  every placeholder survives in all five languages ──');
    const drift = lines.flatMap(({ label, copy }) => {
        const en = placeholders(copy.en).join(',');
        return BOT_COPY_LANGUAGES
            .filter((lang) => placeholders(copy[lang]).join(',') !== en)
            .map((lang) => `${label}:${lang} carries {${placeholders(copy[lang]).join(',')}} where en carries {${en}}`);
    });
    assert('each line carries exactly the English placeholders in fr, pt, es and ar', () => drift.length === 0, () => drift.join('; '));
    assert('…including the ones that carry money: addedThenBargainPrompt {price}, checkoutPaymentRequestSent {amount,phone}', () =>
        BOT_COPY_LANGUAGES.every((lang) =>
            __CHROME_TABLE.addedThenBargainPrompt.copy[lang].includes('{price}')
            && __CHROME_TABLE.checkoutPaymentRequestSent.copy[lang].includes('{amount}')
            && __CHROME_TABLE.checkoutPaymentRequestSent.copy[lang].includes('{phone}')));

    console.log('\n── § 5  a line that names a button names it by its label ──');
    /**
     * "Say «checkout»" is an instruction to TYPE the word on the Checkout button — so the word must be
     * that button's label in the customer's language, or a French customer is told to say a word
     * that appears nowhere on their screen.
     */
    const checkoutNamed = BOT_COPY_LANGUAGES.filter((lang) =>
        !__CHROME_TABLE.addedToCartCheckout.copy[lang].toLowerCase().includes(botChrome('checkoutButton', lang).toLowerCase()));
    assert('addedToCartCheckout names the Checkout button\'s own label in every language', () =>
        checkoutNamed.length === 0, () => `missing in ${checkoutNamed.join(', ')}`);

    console.log('\n── § 6  the facts the rewrite had to keep ──');
    assert('the download line still says the link lasts 15 minutes in every language, and opens once (en + fr)', () =>
        BOT_COPY_LANGUAGES.every((lang) => /15/.test(__CHROME_TABLE.downloadReadyPrompt.copy[lang]))
        && /opens once/.test(__CHROME_TABLE.downloadReadyPrompt.copy.en)
        && /qu'une seule fois/.test(__CHROME_TABLE.downloadReadyPrompt.copy.fr));
    assert('the cancel and closure prompts still say it cannot be undone (en + fr)', () =>
        /can't be undone/.test(__CHROME_TABLE.cancelOrderPrompt.copy.en)
        && /définitif/.test(__CHROME_TABLE.cancelOrderPrompt.copy.fr)
        && /can't be undone/.test(__CHROME_TABLE.accountClosurePrompt.copy.en)
        && /irréversible/.test(__CHROME_TABLE.accountClosurePrompt.copy.fr));
    assert('the Buy now line still does not claim an order was placed (en + fr)', () =>
        !/order(ed)? (was )?placed|purchased|commande (est )?passée|acheté/i.test(__CHROME_TABLE.addedToCartCheckout.copy.en
            + __CHROME_TABLE.addedToCartCheckout.copy.fr));
    assert('the declined checkout still says nothing was ordered (en + fr)', () =>
        /nothing was ordered/.test(__CHROME_TABLE.checkoutDeclined.copy.en)
        && /rien n'a été commandé/.test(__CHROME_TABLE.checkoutDeclined.copy.fr));
    assert('the two bargain invitations still END ON A QUESTION in every language (the agent wakes on a reply)', () =>
        BOT_COPY_LANGUAGES.every((lang) =>
            /[?؟]\s*$/.test(__CHROME_TABLE.bargainInvitePrompt.copy[lang])
            && /[?؟]\s*$/.test(__CHROME_TABLE.addedThenBargainPrompt.copy[lang])));

    // ═══ REPEAT-PURCHASE-PRICE ticket 03 + O-13 (2026-12-25): the returning-customer lines ════
    const REPEAT_KEYS = ['addedAtRepeatPrice', 'repeatPriceSame', 'repeatPriceCheaperNow', 'repeatPriceWentUp', 'repeatPriceLapsed'] as const;
    assert('the repeat-price lines carry {price} in all five languages', () =>
        REPEAT_KEYS.every((key) => BOT_COPY_LANGUAGES.every((lang) => __CHROME_TABLE[key].copy[lang].includes('{price}'))));
    assert('…and never say HOW: no lock, no "used" price, no minimum or floor (en + fr)', () =>
        REPEAT_KEYS.every((key) => !/lock|verrouill|\bused\b|utilisé|minimum|floor|plancher/i.test(
            __CHROME_TABLE[key].copy.en + __CHROME_TABLE[key].copy.fr)));
    assert('the add at the repeat price asks nothing and invites no offer: the customer already has their price', () =>
        BOT_COPY_LANGUAGES.every((lang) => !/[?؟]\s*$/.test(__CHROME_TABLE.addedAtRepeatPrice.copy[lang]))
        && !/offer|offre/i.test(__CHROME_TABLE.addedAtRepeatPrice.copy.en + __CHROME_TABLE.addedAtRepeatPrice.copy.fr));
    assert('the three questions that offer the add END ON A QUESTION in every language (the Yes is a tap)', () =>
        (['repeatPriceSame', 'repeatPriceCheaperNow', 'repeatPriceLapsed'] as const).every((key) =>
            BOT_COPY_LANGUAGES.every((lang) => /[?؟]\s*$/.test(__CHROME_TABLE[key].copy[lang]))));
    assert('the price that has gone up still opens the door to an offer (en + fr)', () =>
        /offer/.test(__CHROME_TABLE.repeatPriceWentUp.copy.en) && /offre/.test(__CHROME_TABLE.repeatPriceWentUp.copy.fr)
        && /gone up/.test(__CHROME_TABLE.repeatPriceWentUp.copy.en) && /augmenté/.test(__CHROME_TABLE.repeatPriceWentUp.copy.fr));

    // ═══ Ticket 09: the remaining customer tables ═══════════════════════════════════════════
    const more = ticket09Lines();

    console.log('\n── § 7  ticket 09: the scan covers every remaining customer table ──');
    const PREFIXES = ['inapp.', 'onboarding.', 'booking.screen.', 'booking.place.', 'booking.receipt.', 'booking.awaitingShop',
        'bookingPlace.addressStep.', 'bookingPlace.reply.', 'proposal.', 'ticket.', 'ticketForm.', 'order.', 'fee.', 'command.', 'commandMenu.'];
    const missingTables = PREFIXES.filter((p) => !more.some((l) => l.label.startsWith(p)));
    assert(`the scan reaches all ${PREFIXES.length} groups (${more.length} lines)`, () =>
        missingTables.length === 0 && more.length > 200, () => `missing: ${missingTables.join(', ')}`);
    const blanks = more.flatMap(({ label, copy }) => BOT_COPY_LANGUAGES.filter((l) => !copy[l] || !copy[l].trim()).map((l) => `${label}:${l}`));
    assert('…and every one of those lines has text in all five languages', () => blanks.length === 0, () => blanks.join(', '));

    console.log('\n── § 8  ticket 09: none of the guide\'s "avoid" phrases, no mechanism words ──');
    const hits09 = (lang: BotCopyLanguage, list: readonly string[]): string[] =>
        more.flatMap(({ label, copy }) => list
            .filter((phrase) => copy[lang].toLowerCase().includes(phrase))
            .map((phrase) => `${label}:${lang} says "${phrase}"`));
    const en09 = hits09('en', AVOID_EN);
    assert('no English line in the ticket-09 tables uses an expression from the avoid list (Please be advised, Kindly…)', () =>
        en09.length === 0, () => en09.join('; '));
    const fr09 = hits09('fr', AVOID_FR);
    assert('no French line in the ticket-09 tables uses its French equivalent (Veuillez, N\'hésitez pas…)', () =>
        fr09.length === 0, () => fr09.join('; '));
    const mech09 = more.flatMap(({ label, copy }) => (['en', 'fr'] as const)
        .filter((lang) => MECHANISM.test(copy[lang]))
        .map((lang) => `${label}:${lang} → ${copy[lang]}`));
    assert('no English or French line in the ticket-09 tables names a token, a ref, a lock or "the system"', () =>
        mech09.length === 0, () => mech09.join('; '));
    /** The tone rule for fixed lines (ticket 07's precedent): no filler interjection opens one, and no emoji. */
    const FILLER = /^(hmm+|oh!|ah,|okaaay|whoa|wow|yep|yeah)/i;
    const EMOJI = /\p{Extended_Pictographic}/u;
    const tone09 = more.flatMap(({ label, copy }) => BOT_COPY_LANGUAGES
        .filter((lang) => FILLER.test(copy[lang].trim()) || EMOJI.test(copy[lang]))
        .map((lang) => `${label}:${lang}`));
    assert('no fixed line opens on a filler ("Hmm", "Oh!") or carries an emoji — it repeats word for word to everyone', () =>
        tone09.length === 0, () => tone09.join(', '));

    console.log('\n── § 9  ticket 09: every placeholder and every placed value survives in all five languages ──');
    const drift09 = more.flatMap(({ label, copy }) => {
        const en = placeholders(copy.en).join(',');
        const enMarks = markers(copy.en).join(',');
        return BOT_COPY_LANGUAGES
            .filter((lang) => placeholders(copy[lang]).join(',') !== en || markers(copy[lang]).join(',') !== enMarks)
            .map((lang) => `${label}:${lang} carries {${placeholders(copy[lang]).join(',')}} [${markers(copy[lang]).join(',')}] where en carries {${en}} [${enMarks}]`);
    });
    assert('each ticket-09 line carries exactly the English placeholders (and the values a function places) in fr, pt, es and ar', () =>
        drift09.length === 0, () => drift09.join('; '));
    assert('…and the placed-value check bites: a rendered receipt carries its service, time and reference markers', () => {
        const booked = more.find((l) => l.label === 'booking.receipt.booked')!;
        return markers(booked.copy.en).join(',') === 'REF_X,SVC_X,WHEN_X';
    });
    assert('…including the ones that carry money and codes: checkoutDeliveryCash {{toRider}}, checkoutPartialAmount {{minimum}}/{{maximum}}, paymentCodeHint {ussd}', () =>
        BOT_COPY_LANGUAGES.every((l) =>
            __IN_APP_COPY.checkoutDeliveryCash[l].includes('{{toRider}}')
            && __IN_APP_COPY.checkoutPartialAmount[l].includes('{{minimum}}')
            && __IN_APP_COPY.checkoutPartialAmount[l].includes('{{maximum}}')
            && __IN_APP_COPY.paymentCodeHint[l].includes('{ussd}')));
    assert('the delivery-fee table still passes its own boot check (languages, caps, declared placeholders)', () =>
        botFeeChangeCopyGaps().length === 0, () => botFeeChangeCopyGaps().join('; '));
    assert('the in-app table still fits every WhatsApp Flow control cap it lands in', () => {
        assertInAppCopyComplete();
        return true;
    });

    console.log('\n── § 10  ticket 09: the facts the rewrite had to keep ──');
    const inapp = __IN_APP_COPY;
    assert('the pay-on-delivery confirmation still promises a delivery code for each parcel (en + fr), and says "receive", not "I will send"', () =>
        /delivery code for each parcel/.test(inapp.checkoutCodPlaced.en)
        && /code de livraison pour chaque colis/.test(inapp.checkoutCodPlaced.fr)
        && /receive/.test(inapp.checkoutCodPlaced.en) && !/I('ll| will) send/.test(inapp.checkoutCodPlaced.en));
    assert('the no-address screen still sends the customer to the WEBSITE, never to the chat for an address (en + fr)', () =>
        /website/.test(inapp.checkoutNoAddress.en) && /site/.test(inapp.checkoutNoAddress.fr)
        && !/send me your address/i.test(inapp.checkoutNoAddress.en));
    assert('the lapsed-page line still says "ask again" and never names an expiry (en + fr)', () =>
        /Ask me again/.test(inapp.expired.en) && /Redemandez-moi/.test(inapp.expired.fr)
        && !/expire|expiré/i.test(inapp.expired.en + inapp.expired.fr));
    assert('the watch-the-chat line still asks for approval on the phone and promises the answer in the chat (en + fr)', () =>
        /Approve the payment on your phone/.test(inapp.checkoutWatchChat.en) && /in the chat/.test(inapp.checkoutWatchChat.en)
        && /Validez le paiement/.test(inapp.checkoutWatchChat.fr) && /discussion/.test(inapp.checkoutWatchChat.fr));

    const ob = __ONBOARDING_COPY;
    assert('the typed phone prompt still shows the +237 example in every language', () =>
        BOT_COPY_LANGUAGES.every((l) => ob.phoneTyped[l].includes('+237600000000')));
    assert('the skippable email step is still a QUESTION in every language (the Skip button explains the rest)', () =>
        BOT_COPY_LANGUAGES.every((l) => /[?؟]/.test(ob.email[l])));
    assert('the first-contact intro still promises to come back to the customer\'s message (en + fr)', () =>
        /come back to your message/.test(ob.intro.en) && /je reviens à votre message/.test(ob.intro.fr));
    assert('the consent step still links both published documents in every language', () =>
        BOT_COPY_LANGUAGES.every((l) => /terms-of-service-(en|fr)\.html/.test(ob.terms[l]) && /privacy-policy-(en|fr)\.html/.test(ob.terms[l])));

    const screen = (l: BotCopyLanguage) => __BOOKING_COPY.screen[l];
    assert('an unaccepted appointment is still never called booked or confirmed (en + fr)', () =>
        !/booked|confirmed/i.test(__BOOKING_COPY.awaitingShop.en) && !/réservé|confirmé/i.test(__BOOKING_COPY.awaitingShop.fr));
    assert('a move the shop must accept is still never worded "Moved" (en) / "Déplacé" (fr)', () =>
        !/^Moved/.test(bookingChatReceipt({ moved: true, awaitingShop: false, requested: true }, { service: 'S', when: 'W', reference: 'R' }, 'en'))
        && !/^Déplacé/.test(bookingChatReceipt({ moved: true, awaitingShop: false, requested: true }, { service: 'S', when: 'W', reference: 'R' }, 'fr')));
    assert('the started-payment line never says the appointment is paid (en + fr)', () =>
        !/\bpaid\b/i.test(screen('en').paySent) && !/\bpayé/i.test(screen('fr').paySent));
    assert('the taken-slot line still says "ask me again", never "choose another" (en + fr)', () =>
        /Ask me again/.test(screen('en').slotTaken) && /Redemandez-moi/.test(screen('fr').slotTaken)
        && !/choose another/i.test(screen('en').slotTaken));
    assert('a declined price still offers cancelling with a FULL refund (booking screen + chat answers, en + fr)', () =>
        /full refund/.test(screen('en').priceDeclineNote) && /full refund/.test(screen('en').priceDeclined)
        && /remboursement intégral/.test(screen('fr').priceDeclineNote) && /remboursement intégral/.test(screen('fr').priceDeclined)
        && /full refund/.test(proposalAnswerCopy('en').declined('W')) && /full refund/.test(priceAnswerCopy('en').declined('P'))
        && /remboursement intégral/.test(proposalAnswerCopy('fr').declined('W')) && /remboursement intégral/.test(priceAnswerCopy('fr').declined('P')));
    assert('the lapsed booking-address question still names the Book button by its own label in every language', () =>
        BOT_COPY_LANGUAGES.every((l) => bookingAddressStepCopy(l).expired.includes(botChrome('bookButton', l))
            && bookingAddressStepCopy(l).stopped.includes(botChrome('bookButton', l))));

    const ticket = (key: keyof typeof __TICKET_COPY_TABLE, l: BotCopyLanguage): string => __TICKET_COPY_TABLE[key].copy[l];
    assert('closing a request still says support can reopen it and the customer can\'t write in it (en + fr)', () =>
        /Support can reopen it/.test(ticket('closeTicketPrompt', 'en')) && /won't be able to write/.test(ticket('closeTicketPrompt', 'en'))
        && /pourra la rouvrir/.test(ticket('closeTicketPrompt', 'fr')) && /ne pourrez plus/.test(ticket('closeTicketPrompt', 'fr')));
    assert('the file offer still says plainly that ignoring it is fine (en + fr)', () =>
        /ignore this message/.test(ticket('fileRequestOffer', 'en')) && /ignorez/.test(ticket('fileRequestOffer', 'fr')));

    const order = (key: keyof typeof __ORDER_COPY_TABLE, l: BotCopyLanguage): string => __ORDER_COPY_TABLE[key].copy[l];
    assert('the not-received answer still promises no investigation, only that it was NOT marked received (en + fr)', () =>
        /haven't marked it as received/.test(order('deliveryNotReceived', 'en')) && /ne l'ai pas marqué comme reçu/.test(order('deliveryNotReceived', 'fr'))
        && !/investigat|look into/i.test(order('deliveryNotReceived', 'en')));
    assert('the failed-attempt prompt still ends on a question in every language (buttons follow)', () =>
        BOT_COPY_LANGUAGES.every((l) => /[?؟]\s*$/.test(order('deliveryFailedPrompt', l))));
    assert('a refused send to the chat still names the way out that always works (en + fr)', () =>
        /ask me about it/.test(order('orderNotSentToChat', 'en')) && /demandez-la-moi/.test(order('orderNotSentToChat', 'fr')));

    const fee = (key: keyof typeof __FEE_COPY_TABLE, l: BotCopyLanguage): string => __FEE_COPY_TABLE[key].copy[l];
    assert('a declined move still says the SHOP pays the difference and the customer pays nothing more (en + fr)', () =>
        /the shop pays the difference/.test(fee('declinedMove', 'en')) && /pay nothing more/.test(fee('declinedMove', 'en'))
        && /la boutique paie la différence/.test(fee('declinedMove', 'fr')) && /rien de plus/.test(fee('declinedMove', 'fr')));
    assert('a combined-price request still says fees can only go down (en + fr)', () =>
        /can only go down/.test(fee('combinedSent', 'en')) && /ne peuvent que baisser/.test(fee('combinedSent', 'fr')));
    assert('the fee question still ends on a question in every language (Accept / Decline follow)', () =>
        BOT_COPY_LANGUAGES.every((l) => /[?؟]\s*$/.test(fee('acceptQuestion', l))));

    assert('the unknown-command and welcome lines still name /help in every language', () =>
        BOT_COPY_LANGUAGES.every((l) => commandSentence('unknownCommand', l).includes('/help') && commandSentence('welcome', l).includes('/help')));

    console.log(`\n${failed === 0 ? '✅' : '❌'} ${passed} passed, ${failed} failed\n`);
    if (failed > 0) process.exit(1);
}

main();
