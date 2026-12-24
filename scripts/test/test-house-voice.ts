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

    console.log(`\n${failed === 0 ? '✅' : '❌'} ${passed} passed, ${failed} failed\n`);
    if (failed > 0) process.exit(1);
}

main();
