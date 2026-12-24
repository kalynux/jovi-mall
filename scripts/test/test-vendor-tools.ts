/**
 * test:vendor-tools — the Vendor Tools doors (AI Group Assistance). DB-free.
 *
 *   § 1  phones — bare digits ↔ E.164, garbage refused
 *   § 2  which account, which app — active vendor → Wi-Vendor; bot-proved customer → Wi-Mall
 *   § 3  an answer tap — buttons, the "edit" text, link buttons
 *   § 4  Vendor Tools' reply — every code it can give, and anything else = failed
 *   § 5  products — shelf price only, the range, the name cap
 *   § 6  the token guard — fail CLOSED when unset, 401 on a wrong token, Bearer accepted
 *   § 7  the boot check — placeholders, short secrets and http:// refused in production
 *   § 8  the validators — what Vendor Tools sends is accepted, extras ignored
 *   § 9  ⛔ source scans — the products door reads ONLY the storefront repository; every
 *        alert route is owner-only; the internal router is guarded before any route
 *
 * Run: npm run test:vendor-tools
 */
import { readFileSync } from 'fs';
import path from 'path';
import type { Request, Response, NextFunction } from 'express';

import {
    AccountFacts,
    checkAnswer,
    chooseAlertApp,
    groupThousands,
    readAnswerOutcome,
    toAssistantProduct,
    toAssistantProductDetail,
    toBareDigits,
    toE164FromDigits,
} from '../../src/modules/vendor-tools/domain/vendor-tools.rules';
import { requireVendorToolsToken } from '../../src/modules/vendor-tools/middlewares/vendor-tools-token.middleware';
import { assertVendorToolsConfig, vendorToolsAnswerEnabled } from '../../src/modules/vendor-tools/config/vendor-tools.config';
import {
    AnswerAlertSchema,
    CloseAlertsSchema,
    NotifyAlertSchema,
    ProductDetailsRequestSchema,
    ProductsRequestSchema,
} from '../../src/modules/vendor-tools/validators/vendor-tools.validator';
import { ERROR_CODES } from '../../src/core/error-codes';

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

const ROOT = path.resolve(__dirname, '..', '..');
const code = (rel: string): string => readFileSync(path.join(ROOT, 'src', rel), 'utf8');

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 1 phones');
assert('bare digits stay bare', () => toBareDigits('237600123456') === '237600123456');
assert('+E.164, spaces and dashes become bare digits', () => toBareDigits('+237 600-12 34 56') === '237600123456');
assert('too short, too long, leading 0, empty and non-strings are refused', () =>
    toBareDigits('12345') === null && toBareDigits('1234567890123456') === null
    && toBareDigits('0237600123456') === null && toBareDigits('') === null && toBareDigits(undefined) === null);
assert('E.164 is digits with a +', () => toE164FromDigits('237600123456') === '+237600123456');

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 2 which account, which app');
const role = (status = 'active') => ({ status });
const facts = (over: Partial<AccountFacts>): AccountFacts => ({
    userStatus: 'active', roles: [], vendor: null, customer: null, provedByWhatsApp: false, ...over,
});
const found = (c: ReturnType<typeof chooseAlertApp>, app: string) => c.status === 'found' && c.app === app;
const missing = (c: ReturnType<typeof chooseAlertApp>, need: string) => c.status === 'not_verified' && c.need === need;
assert('an ACTIVE vendor goes to Wi-Vendor (no bot needed)', () =>
    found(chooseAlertApp(facts({ roles: ['vendor', 'customer'], vendor: role(), customer: role() })), 'vendor'));
assert('a customer who wrote to the bot goes to the customer app', () =>
    found(chooseAlertApp(facts({ roles: ['customer'], customer: role(), provedByWhatsApp: true })), 'customer'));
assert('⛔ a customer who never wrote to the bot gets nothing: write_to_bot', () =>
    missing(chooseAlertApp(facts({ roles: ['customer'], customer: role() })), 'write_to_bot'));
assert('⛔ a pending vendor gets nothing: activate_vendor', () =>
    missing(chooseAlertApp(facts({ roles: ['vendor'], vendor: role('pending_verification') })), 'activate_vendor'));
assert('⛔ a pending vendor who wrote to the bot still does not get Wi-Vendor (no customer profile)', () =>
    missing(chooseAlertApp(facts({ roles: ['vendor'], vendor: role('pending_verification'), provedByWhatsApp: true })), 'activate_vendor'));
assert('a pending vendor with a customer profile who wrote to the bot gets the customer app', () =>
    found(chooseAlertApp(facts({ roles: ['vendor', 'customer'], vendor: role('pending_verification'), customer: role(), provedByWhatsApp: true })), 'customer'));
assert('a closed vendor role is absent; a bot-proved customer profile is used', () =>
    found(chooseAlertApp(facts({ roles: ['vendor', 'customer'], vendor: role('inactive'), customer: role(), provedByWhatsApp: true })), 'customer'));
assert('a closed vendor role and an unproved customer: write_to_bot', () =>
    missing(chooseAlertApp(facts({ roles: ['vendor', 'customer'], vendor: role('inactive'), customer: role() })), 'write_to_bot'));
assert('a suspended or closed account is no account', () =>
    chooseAlertApp(facts({ userStatus: 'suspended', roles: ['vendor'], vendor: role() })).status === 'no_account'
    && chooseAlertApp(facts({ userStatus: 'closed', roles: ['customer'], customer: role(), provedByWhatsApp: true })).status === 'no_account');
assert('a role listed without its profile, or an agent/agency only account, is no account', () =>
    chooseAlertApp(facts({ roles: ['vendor'] })).status === 'no_account'
    && chooseAlertApp(facts({ roles: ['agent', 'agency'], provedByWhatsApp: true })).status === 'no_account');
assert('a profile without the role on the user is ignored', () =>
    chooseAlertApp(facts({ roles: ['customer'], vendor: role(), customer: null })).status === 'no_account');

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 3 an answer tap');
const draftButtons = [{ id: 'send', label: 'Send' }, { id: 'edit', label: 'Edit' }, { id: 'drop', label: "Don't send" }];
assert('a button on the alert is accepted, its text dropped', () => {
    const c = checkAnswer(draftButtons, 'send', 'ignored');
    return c.ok && c.text === null;
});
assert('a button not on the alert is bad_button', () => {
    const c = checkAnswer(draftButtons, 'approve', null);
    return !c.ok && c.code === 'bad_button';
});
assert('"edit" needs 1–700 characters, trimmed', () => {
    const empty = checkAnswer(draftButtons, 'edit', '   ');
    const long = checkAnswer(draftButtons, 'edit', 'x'.repeat(701));
    const good = checkAnswer(draftButtons, 'edit', '  Oui, 15 000 FCFA  ');
    return !empty.ok && empty.code === 'bad_text' && !long.ok && long.code === 'bad_text' && good.ok && good.text === 'Oui, 15 000 FCFA';
});
assert('a link button is opened by the app, never sent back', () => {
    const c = checkAnswer([{ id: 'refill', label: 'Refill', link: 'https://vt.example.com/v' }], 'refill', null);
    return !c.ok && c.code === 'link_button';
});

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n§ 4 Vendor Tools' reply");
assert('{ ok: true } is answered', () => readAnswerOutcome(true, { ok: true, next: 'act' }).kind === 'answered');
assert('already / expired / alert_unknown close the alert', () =>
    (['already', 'expired', 'alert_unknown'] as const).every((code) => {
        const o = readAnswerOutcome(true, { ok: false, code });
        return o.kind === 'closed' && o.reason === code;
    }));
assert('bad_text / bad_button / no_credit are refusals that keep it open', () =>
    (['bad_text', 'bad_button', 'no_credit'] as const).every((code) => {
        const o = readAnswerOutcome(true, { ok: false, code });
        return o.kind === 'refused' && o.code === code;
    }));
// TEAM-ACCOUNTS-PLAN § 2.4 D-2 (owner, 2026-12-24): the no-credit refusal carries where to top up.
const refill = (body: Record<string, unknown>) => {
    const o = readAnswerOutcome(true, { ok: false, code: 'no_credit', ...body });
    return o.kind === 'refused' && o.code === 'no_credit' ? o.refillUrl : 'not a no_credit refusal';
};
assert('no_credit with an https refill_url relays it (trimmed)', () =>
    refill({ refill_url: ' https://vt.example.com/ ' }) === 'https://vt.example.com/');
assert('no_credit without one (an older Vendor Tools) is still a refusal, refillUrl null', () =>
    refill({}) === null && refill({ refill_url: null }) === null && refill({ refill_url: '' }) === null);
assert('a refill_url that is not https, not a URL, not a string or over 500 characters is dropped (never relayed to an app)', () =>
    [
        'http://vt.example.com', 'javascript:alert(1)', 'vt.example.com', 'https://', 42, { url: 'https://x' },
        `https://vt.example.com/${'a'.repeat(500)}`,
    ].every((v) => refill({ refill_url: v }) === null));
assert('the other refusals carry no refillUrl, even if one is sent', () => {
    const o = readAnswerOutcome(true, { ok: false, code: 'bad_text', refill_url: 'https://vt.example.com' });
    return o.kind === 'refused' && !('refillUrl' in o);
});
const alertSvc = code('modules/vendor-tools/services/assistant-alert.service.ts')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''); // comments cannot satisfy the scan
assert('the app is told as details.refillUrl on 422 ASSISTANT_ALERT_NO_CREDIT', () =>
    /ERROR_CODES\.ASSISTANT_ALERT_NO_CREDIT, 422, undefined, \{ refillUrl: outcome\.refillUrl \}/.test(alertSvc));
assert('a non-2xx, a null body, or an unknown code is failed (retry), never answered', () =>
    readAnswerOutcome(false, { ok: true }).kind === 'failed'
    && readAnswerOutcome(true, null).kind === 'failed'
    && readAnswerOutcome(true, 'ok').kind === 'failed'
    && readAnswerOutcome(true, { ok: false, code: 'whatever' }).kind === 'failed');

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 5 products');
const row = { id: 'p1', slug: 'sac-noir', title: '  Sac noir  ', price: 15000, priceMin: 15000, priceMax: 15000, inStock: true, negotiable: false };
assert('one price: no range in details, the price kept, the name trimmed', () => {
    const p = toAssistantProduct(row, 'https://shop/x');
    return p.ref === 'p1' && p.name === 'Sac noir' && p.price === 15000 && p.details === '' && p.url === 'https://shop/x';
});
assert('options with different prices: the range in details', () =>
    toAssistantProduct({ ...row, priceMin: 12000, priceMax: 18000 }, null).details === '12 000 – 18 000 FCFA');
assert('a zero or broken price is null (Vendor Tools then says "ask the vendor")', () =>
    toAssistantProduct({ ...row, price: 0 }, null).price === null && toAssistantProduct({ ...row, price: NaN }, null).price === null);
assert('names are cut at 120 characters (Vendor Tools\' column)', () =>
    toAssistantProduct({ ...row, title: 'x'.repeat(200) }, null).name.length === 120);
assert('thousands are grouped with a space', () => groupThousands(1234567) === '1 234 567' && groupThousands(950) === '950');
assert('negotiable and stock are passed through', () => {
    const p = toAssistantProduct({ ...row, inStock: false, negotiable: true }, null);
    return p.in_stock === false && p.negotiable === true;
});

console.log('\n§ 5b one product in full');
const img = (mimeType: string, over: Record<string, unknown> = {}) => ({ url: 'https://files.wi-mall.com/p/1', access: 'public', mimeType, ...over });
const variant = (over: Record<string, unknown> = {}) => ({ name: 'Noir / M', price: 15000, compareAtPrice: null, inStock: true, negotiable: false, ...over });
const detail = {
    id: 'p1', title: ' Sac noir ', description: '<p>Cuir <b>véritable</b></p><p>2 poches</p>', type: 'physical',
    categories: [{ name: 'Sacs' }], freeDelivery: true,
    images: [img('image/jpeg'), img('image/webp'), img('image/png', { url: 'https://files.wi-mall.com/p/2' })],
    options: [{ name: 'Couleur', values: [{ value: 'Noir' }, { value: 'Rouge' }] }],
    variants: [variant(), variant({ name: 'Rouge / M', price: 12000, compareAtPrice: 15000, inStock: false })],
};
assert('description: tags removed, one plain paragraph', () =>
    toAssistantProductDetail(detail, null).description === 'Cuir véritable. 2 poches.');
assert('a long description is cut at 1000 characters with …', () => {
    const d = toAssistantProductDetail({ ...detail, description: 'a'.repeat(3000) }, null).description;
    return d.length === 1000 && d.endsWith('…');
});
assert('sale price: was = the crossed-out price, only when it is above the price', () => {
    const v = toAssistantProductDetail(detail, null).variants;
    const same = toAssistantProductDetail({ ...detail, variants: [variant({ compareAtPrice: 15000 })] }, null).variants[0];
    return v[0].was === null && v[1].was === 15000 && v[1].price === 12000 && same.was === null;
});
assert('price range, stock and negotiable over the variants', () => {
    const p = toAssistantProductDetail(detail, null);
    return p.price_min === 12000 && p.price_max === 15000 && p.in_stock === true && p.negotiable === false && p.free_delivery === true;
});
assert('photos: public https JPEG / PNG only (WebP, private, http and null left out), at most 3', () => {
    const p = toAssistantProductDetail({ ...detail, images: [
        img('image/webp'), img('image/jpeg', { access: 'authorized', url: null }), img('image/jpeg', { url: 'http://x/1' }),
        img('image/jpeg'), img('image/png'), img('image/jpeg'), img('image/jpeg')] }, null).photos;
    return p.length === 3 && p.every((x) => x.url.startsWith('https://') && ['image/jpeg', 'image/png'].includes(x.mime));
});
assert('a service variant quotes "from" with its unit', () => {
    const v = toAssistantProductDetail({ ...detail, variants: [variant({ price: 5000, service: { priceUnit: 'per 60 min', priceFrom: 5000 } })] }, null).variants[0];
    return v.price === 5000 && v.unit === 'per 60 min';
});
assert('options keep their values; the name is trimmed', () => {
    const p = toAssistantProductDetail(detail, 'https://shop/x');
    return p.name === 'Sac noir' && p.options[0].values.join(',') === 'Noir,Rouge' && p.url === 'https://shop/x' && p.category === 'Sacs';
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 6 the token guard');
function guard(headers: Record<string, string>): { code?: string; status?: number; passed: boolean } {
    let result: { code?: string; status?: number; passed: boolean } = { passed: false };
    const next: NextFunction = (err?: unknown) => {
        if (err) {
            const e = err as { code?: string; statusCode?: number };
            result = { code: e.code, status: e.statusCode, passed: false };
        } else {
            result = { passed: true };
        }
    };
    requireVendorToolsToken({ headers } as unknown as Request, {} as Response, next);
    return result;
}
const SECRET = 'a'.repeat(32);
delete process.env.VENDOR_TOOLS_SERVICE_TOKEN;
assert('⛔ unset secret → 503 NOT_CONFIGURED, even for a caller sending nothing', () => {
    const r = guard({});
    return !r.passed && r.status === 503 && r.code === ERROR_CODES.VENDOR_TOOLS_NOT_CONFIGURED;
});
assert('⛔ unset secret + an empty token is still closed', () => !guard({ 'x-service-token': '' }).passed);
process.env.VENDOR_TOOLS_SERVICE_TOKEN = SECRET;
assert('wrong token → 401', () => {
    const r = guard({ 'x-service-token': 'b'.repeat(32) });
    return !r.passed && r.status === 401 && r.code === ERROR_CODES.VENDOR_TOOLS_TOKEN_INVALID;
});
assert('no token → 401', () => guard({}).status === 401);
assert('right token in x-service-token passes', () => guard({ 'x-service-token': SECRET }).passed);
assert('right token as Bearer passes', () => guard({ authorization: `Bearer ${SECRET}` }).passed);
assert('a prefix of the token does not pass', () => !guard({ 'x-service-token': SECRET.slice(0, 31) }).passed);

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 7 the boot check');
const env = process.env as Record<string, string | undefined>;
function bootWith(vars: Record<string, string | undefined>, nodeEnv = 'production'): boolean {
    const saved = { ...env };
    // ⚠ `process.env.X = undefined` stores the STRING "undefined" — delete, never assign it.
    env.NODE_ENV = nodeEnv;
    for (const k of ['VENDOR_TOOLS_SERVICE_TOKEN', 'VENDOR_TOOLS_ANSWER_SECRET', 'VENDOR_TOOLS_ANSWER_URL']) delete env[k];
    for (const [k, v] of Object.entries(vars)) {
        if (v === undefined) delete env[k]; else env[k] = v;
    }
    try {
        assertVendorToolsConfig();
        return true;
    } catch {
        return false;
    } finally {
        for (const k of Object.keys(env)) if (!(k in saved)) delete env[k];
        Object.assign(env, saved);
    }
}
assert('nothing set boots (Vendor Tools is optional)', () => bootWith({}));
assert('good secrets and an https URL boot', () =>
    bootWith({ VENDOR_TOOLS_SERVICE_TOKEN: SECRET, VENDOR_TOOLS_ANSWER_SECRET: 'c'.repeat(32), VENDOR_TOOLS_ANSWER_URL: 'https://n8n.example.com/webhook/x' }));
assert('⛔ a short token refuses the boot in production', () => !bootWith({ VENDOR_TOOLS_SERVICE_TOKEN: 'short' }));
assert('⛔ a placeholder answer secret refuses the boot', () => !bootWith({ VENDOR_TOOLS_ANSWER_SECRET: 'changeme' }));
assert('⛔ an http:// answer URL refuses the boot', () => !bootWith({ VENDOR_TOOLS_ANSWER_URL: 'http://n8n.example.com/webhook/x' }));
assert('development is not checked', () => bootWith({ VENDOR_TOOLS_SERVICE_TOKEN: 'short' }, 'development'));
assert('answering is on only with BOTH the URL and the secret', () => {
    delete env.VENDOR_TOOLS_ANSWER_URL; env.VENDOR_TOOLS_ANSWER_SECRET = 'c'.repeat(32);
    const urlMissing = vendorToolsAnswerEnabled();
    env.VENDOR_TOOLS_ANSWER_URL = 'https://x'; delete env.VENDOR_TOOLS_ANSWER_SECRET;
    const secretMissing = vendorToolsAnswerEnabled();
    env.VENDOR_TOOLS_ANSWER_SECRET = 'c'.repeat(32);
    const both = vendorToolsAnswerEnabled();
    delete env.VENDOR_TOOLS_ANSWER_URL; delete env.VENDOR_TOOLS_ANSWER_SECRET;
    return !urlMissing && !secretMissing && both;
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 8 the validators');
// Exactly what Vendor Tools' assist_alerts_take() returns for one alert (sql/024), plus `draft`.
const fromVendorTools = {
    id: 42, vendor_id: 1, phone: '237699000111', language: 'fr', app: 'vendor', kind: 'draft', urgency: 'urgent',
    title: 'Réponse à valider', body: 'Marie demande le prix du sac noir.', group: 'Clients VIP', shop: 'Chez Awa',
    at: '2026-12-16T08:00:00Z', draft: 'Le sac noir coûte 15 000 FCFA.',
    buttons: [{ id: 'send', label: 'Envoyer' }, { id: 'edit', label: 'Modifier' }, { id: 'drop', label: 'Ne pas envoyer' }],
};
assert('an alert exactly as Vendor Tools sends it is accepted, its extra fields ignored', () => {
    const r = NotifyAlertSchema.safeParse(fromVendorTools);
    return r.success && r.data.buttons.length === 3 && !('vendor_id' in r.data);
});
assert('an unknown kind or urgency is refused', () =>
    !NotifyAlertSchema.safeParse({ ...fromVendorTools, kind: 'spam' }).success
    && !NotifyAlertSchema.safeParse({ ...fromVendorTools, urgency: 'now' }).success);
assert('a button id outside [a-z_] or more than 4 buttons is refused', () =>
    !NotifyAlertSchema.safeParse({ ...fromVendorTools, buttons: [{ id: 'Send!', label: 'x' }] }).success
    && !NotifyAlertSchema.safeParse({ ...fromVendorTools, buttons: Array(5).fill({ id: 'a', label: 'b' }) }).success);
assert('close: 1–200 ids, reason defaults to done', () => {
    const r = CloseAlertsSchema.safeParse({ ids: [1, 2] });
    return r.success && r.data.reason === 'done' && !CloseAlertsSchema.safeParse({ ids: [] }).success;
});
assert('products: a phone is required', () =>
    ProductsRequestSchema.safeParse({ phone: '+237699000111' }).success && !ProductsRequestSchema.safeParse({}).success);
assert('details: a phone and 1–5 product ids (24 hex)', () =>
    ProductDetailsRequestSchema.safeParse({ phone: '237699000111', refs: ['a'.repeat(24)] }).success
    && !ProductDetailsRequestSchema.safeParse({ phone: '237699000111', refs: [] }).success
    && !ProductDetailsRequestSchema.safeParse({ phone: '237699000111', refs: Array(6).fill('a'.repeat(24)) }).success
    && !ProductDetailsRequestSchema.safeParse({ phone: '237699000111', refs: ['{"$ne":1}'] }).success);
assert('answer: a button is required, text optional', () =>
    AnswerAlertSchema.safeParse({ button: 'send' }).success && !AnswerAlertSchema.safeParse({ text: 'x' }).success);

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 9 ⛔ source scans');
const shop = code('modules/vendor-tools/services/vendor-tools-shop.service.ts');
assert('the products door reads ONLY the storefront repository (no vendor-scoped product read, no floor)', () =>
    /publicCatalogRepository\.search\(/.test(shop)
    && !/ProductRepositoryMongo|ProductVariantModel|ProductModel|bargain/.test(shop.replace(/\/\*[\s\S]*?\*\//g, '')));
assert('the details door reads the storefront detail and refuses another vendor\'s product', () =>
    /publicCatalogService\.getProductById\(/.test(shop)
    && /hit\.vendorId !== vendorId/.test(shop)
    && shop.indexOf('hit.vendorId !== vendorId') < shop.indexOf('publicCatalogService.getProductById('));
const vendorRoutes = code('modules/vendor-tools/routes/vendor-assistant.routes.ts');
// Team accounts: the alerts carry the owner's group messages, so no staff member may read or
// answer them — every route is `requirePermission.ownerOnly()`.
assert('every Wi-Vendor alert route is owner-only', () => {
    const routes = vendorRoutes.match(/router\.(get|post|patch|delete)\([^;]+;/g) ?? [];
    return routes.length === 3 && routes.every((r) => /requirePermission\.ownerOnly\(\)/.test(r));
});
assert('the alert push goes to the addressed app only', () =>
    /\{\s*app:\s*account\.app\s*\}/.test(code('modules/vendor-tools/services/assistant-alert.service.ts')));
const internal = code('modules/vendor-tools/routes/internal-vendor-tools.routes.ts');
assert('the internal router is guarded before its first route', () =>
    internal.indexOf('router.use(requireVendorToolsToken)') > -1
    && internal.indexOf('router.use(requireVendorToolsToken)') < internal.indexOf('router.post('));
const service = code('modules/vendor-tools/services/assistant-alert.service.ts');
assert('an answer claims the alert (open → answered) before calling Vendor Tools', () =>
    service.indexOf("{ _id: alert._id, status: 'open' }") > -1
    && service.indexOf("{ _id: alert._id, status: 'open' }") < service.indexOf('sendAnswerToVendorTools('));
assert('every push names its app', () => /\{ app: account\.app \}/.test(service));
const mount = code('api/index.ts');
assert('the app routes are mounted before /vendor and /customer', () =>
    mount.indexOf("router.use('/vendor/assistant'") < mount.indexOf("router.use('/vendor', vendorRoutes)")
    && mount.indexOf("router.use('/customer/assistant'") < mount.indexOf("router.use('/customer', customerRoutes)"));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
