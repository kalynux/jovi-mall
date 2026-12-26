/**
 * test:phone-verification — the WhatsApp OTP. **No DB, no network, no Redis.**
 *
 * ── What this flow is for ────────────────────────────────────────────────────
 *
 * `/api/me/phone/confirm` proves a number by requiring an existing WhatsApp CONNECTION on it —
 * a message actually arrived from that number, which beats any code the platform sends itself.
 * That is the customer path and it is unchanged.
 *
 * Vendors, agencies, agents and administrators sign up on a dashboard and may never message the
 * platform, so there is no connection to check and `phone_verified` could never become true for
 * them. The OTP is the path for an account the platform has no other way to reach.
 *
 * ── Why the whole policy is PURE, and why that matters here ──────────────────
 *
 * Every decision — expiry, attempt exhaustion, the resend cooldown, the constant-time
 * comparison — is a pure function taking `now` and its limits as arguments. That is what lets
 * the entire table be asserted in milliseconds instead of waiting ten minutes for a TTL, and
 * it is the reason the security-relevant half of this feature is testable at all: the
 * interesting cases are the REFUSALS, and a refusal that needs Redis and a clock to reproduce
 * is a refusal nobody asserts.
 *
 * Run: npm run test:phone-verification
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import {
    OTP_LENGTH,
    digestForKey,
    generateOtp,
    judgeOtp,
    mayResend,
    normalizeOtp,
    otpMatches,
    OtpLimits,
} from '../../src/modules/phone-verification/domain/otp';
import {
    OTP_COPY_LANGUAGES,
    otpMessage,
    OTP_FALLBACK_COPY_LANGUAGES,
    otpFallbackTemplateBody,
    otpFallbackTemplateParams,
    otpExpiryMinutes,
} from '../../src/modules/phone-verification/domain/otp-copy';
import { OTP_LIMITS } from '../../src/modules/phone-verification/config/phone-verification.config';
import { PhoneVerificationService } from '../../src/modules/phone-verification/services/phone-verification.service';
import { WhatsappService } from '../../src/modules/whatsapp/whatsapp.service';
import { WhatsAppPolicyValidator } from '../../src/modules/whatsapp/validation/policy-validator';
import * as redisFactory from '../../src/infra/redis/redis.factory';
import { WhatsAppSendPayload } from '../../src/modules/whatsapp/types/whatsapp-message.types';
import { SUPPORTED_LANGUAGES } from '../../src/core/constants/languages';
import { Request } from 'express';
// Types only: declares `req.auth`, which ts-node sees only through the import graph.
import type {} from '../../src/api/middlewares/auth.middleware';
import { PhoneVerificationCoordinator } from '../../src/modules/phone-verification/services/phone-verification.coordinator';
import { phoneVerificationService } from '../../src/modules/phone-verification/services/phone-verification.service';
import { contactChangeService } from '../../src/modules/users/services/contact-change.service';
import { personalLanguage } from '../../src/modules/team/services/personal-actor';

const originalConsole = { log: console.log.bind(console), error: console.error.bind(console) };

let passed = 0;
let failed = 0;

function assert(name: string, ok: boolean, detail?: string): void {
    if (ok) { originalConsole.log(`  ✅ ${name}`); passed++; }
    else { originalConsole.error(`  ❌ FAIL: ${name}${detail ? `\n       ${detail}` : ''}`); failed++; }
}

function section(title: string): void {
    originalConsole.log(`\n── ${title} ${'─'.repeat(Math.max(0, 68 - title.length))}`);
}

const LIMITS: OtpLimits = { ttlSeconds: 600, maxAttempts: 5, resendCooldownSeconds: 60 };
const NOW = new Date('2026-09-14T12:00:00.000Z');
const rec = (over: Partial<{ code: string; attempts: number; expiresAt: Date }> = {}) => ({
    code: '123456',
    attempts: 0,
    expiresAt: new Date(NOW.getTime() + 600_000),
    ...over,
});

// ─────────────────────────────────────────────────────────────────────────────
section('1. The code itself');
// ─────────────────────────────────────────────────────────────────────────────
{
    const codes = Array.from({ length: 500 }, () => generateOtp());

    assert('every code is exactly 6 digits', codes.every(c => /^[0-9]{6}$/.test(c)));
    assert(`…and ${OTP_LENGTH} is what the module says it is`, OTP_LENGTH === 6);

    /**
     * ⚠ Not a randomness test — 500 samples proves nothing about a CSPRNG. It catches the one
     * failure that actually happens: a constant, or a generator seeded per process, which is
     * what `Math.random()` degrades to and what `randomInt` is used to avoid.
     */
    assert('codes are not constant', new Set(codes).size > 400, `${new Set(codes).size} distinct of 500`);

    // Every digit position must be able to produce a 0 and a 9 — catches an off-by-one range
    // like `randomInt(1, 10)`, which silently makes a sixth of the keyspace unreachable.
    const digitsSeen = new Set(codes.flatMap(c => c.split('')));
    assert('all ten digits occur', digitsSeen.size === 10, [...digitsSeen].sort().join(''));

    assert('a pasted code is normalised', normalizeOtp(' 123-456 ') === '123456');
    assert('normalisation strips letters rather than keeping them', normalizeOtp('12a3456') === '123456');
}

// ─────────────────────────────────────────────────────────────────────────────
section('2. Comparison is constant-time and total');
// ─────────────────────────────────────────────────────────────────────────────
{
    assert('an exact match passes', otpMatches('123456', '123456'));
    assert('a formatted match passes', otpMatches('123 456', '123456'));
    assert('a wrong code fails', !otpMatches('123457', '123456'));
    assert('a SHORTER code fails rather than throwing', !otpMatches('12345', '123456'));
    assert('a LONGER code fails rather than throwing', !otpMatches('1234567', '123456'));
    assert('an empty code fails', !otpMatches('', '123456'));
    assert('a non-numeric code fails', !otpMatches('abcdef', '123456'));
}

// ─────────────────────────────────────────────────────────────────────────────
section('3. The verdict table');
// ─────────────────────────────────────────────────────────────────────────────
{
    assert('the right code is accepted', judgeOtp(rec(), '123456', NOW, LIMITS).outcome === 'ok');

    const wrong = judgeOtp(rec(), '000000', NOW, LIMITS);
    assert('a wrong code is a mismatch', wrong.outcome === 'mismatch');
    assert('…and reports the attempts left', wrong.outcome === 'mismatch' && wrong.attemptsLeft === 4);

    const lastGuess = judgeOtp(rec({ attempts: 4 }), '000000', NOW, LIMITS);
    assert('the last wrong guess reports zero left', lastGuess.outcome === 'mismatch' && lastGuess.attemptsLeft === 0);

    /**
     * ⚠ `exhausted` is a DIFFERENT outcome from `mismatch` with zero left. The first means
     * "stop, request a new code"; the second is the last wrong guess. Collapsing them leaves a
     * client looping on a record that can never succeed.
     */
    assert('one attempt past the limit is EXHAUSTED, not mismatch',
        judgeOtp(rec({ attempts: 5 }), '000000', NOW, LIMITS).outcome === 'exhausted');
    assert('…and exhaustion beats a CORRECT code',
        judgeOtp(rec({ attempts: 5 }), '123456', NOW, LIMITS).outcome === 'exhausted');

    const expired = new Date(NOW.getTime() - 1000);
    assert('an expired code is expired', judgeOtp(rec({ expiresAt: expired }), '123456', NOW, LIMITS).outcome === 'expired');
    assert('⭐ expiry is checked BEFORE the code — an expired right answer must not pass',
        judgeOtp(rec({ expiresAt: expired, attempts: 0 }), '123456', NOW, LIMITS).outcome === 'expired');
    assert('the boundary is inclusive — expiring exactly now is expired',
        judgeOtp(rec({ expiresAt: NOW }), '123456', NOW, LIMITS).outcome === 'expired');
}

// ─────────────────────────────────────────────────────────────────────────────
section('4. The resend cooldown');
// ─────────────────────────────────────────────────────────────────────────────
{
    assert('a first send is always allowed', mayResend(null, NOW, LIMITS).allowed);

    const justSent = new Date(NOW.getTime() - 5_000);
    const refused = mayResend(justSent, NOW, LIMITS);
    assert('a send 5s ago is refused', !refused.allowed);
    assert('…and says how long to wait', !refused.allowed && refused.retryAfterSeconds === 55);

    assert('a send 60s ago is allowed', mayResend(new Date(NOW.getTime() - 60_000), NOW, LIMITS).allowed);
    assert('a send 61s ago is allowed', mayResend(new Date(NOW.getTime() - 61_000), NOW, LIMITS).allowed);
    assert('retryAfter is rounded UP, never to 0',
        (() => {
            const v = mayResend(new Date(NOW.getTime() - 59_500), NOW, LIMITS);
            return !v.allowed && v.retryAfterSeconds === 1;
        })());
}

// ─────────────────────────────────────────────────────────────────────────────
section('5. Key hashing — the operations surface lists key NAMES');
// ─────────────────────────────────────────────────────────────────────────────
{
    const id = '507f1f77bcf86cd799439011';
    assert('a key component is hashed', digestForKey(id) !== id);
    assert('…deterministically', digestForKey(id) === digestForKey(id));
    assert('…and differs per input', digestForKey(id) !== digestForKey('507f1f77bcf86cd799439012'));
    assert('the digest is hex and fixed-length', /^[0-9a-f]{32}$/.test(digestForKey(id)));
}

// ─────────────────────────────────────────────────────────────────────────────
section('6. The message copy');
// ─────────────────────────────────────────────────────────────────────────────
{
    assert('copy exists in every supported language',
        SUPPORTED_LANGUAGES.every(l => OTP_COPY_LANGUAGES.includes(l)),
        `missing: ${SUPPORTED_LANGUAGES.filter(l => !OTP_COPY_LANGUAGES.includes(l)).join(', ')}`);

    for (const lang of SUPPORTED_LANGUAGES) {
        const body = otpMessage('123456', lang, 600);
        assert(`[${lang}] contains the code`, body.includes('123456'));
        assert(`[${lang}] names the brand`, body.includes('Wi-Mall'));
        assert(`[${lang}] states the expiry in minutes`, body.includes('10'));
        assert(`[${lang}] renders no undefined`, !body.includes('undefined'));
        /**
         * ⚠ The code is deliberately NOT bolded, unlike every notification template parameter.
         * WhatsApp offers tap-to-copy on a bare line of digits and asterisks defeat it — people
         * then select by hand and catch an asterisk with the code.
         */
        assert(`[${lang}] leaves the code unbolded so it stays tap-to-copy`, !body.includes('*123456*'));
    }

    assert('an unknown language falls back rather than throwing',
        otpMessage('123456', 'zz' as never, 600).includes('123456'));
}

// ─────────────────────────────────────────────────────────────────────────────
section('6b. The UTILITY fallback template copy');
// ─────────────────────────────────────────────────────────────────────────────
{
    assert('fallback copy exists in every supported language',
        SUPPORTED_LANGUAGES.every(l => OTP_FALLBACK_COPY_LANGUAGES.includes(l)),
        `missing: ${SUPPORTED_LANGUAGES.filter(l => !OTP_FALLBACK_COPY_LANGUAGES.includes(l)).join(', ')}`);

    /**
     * ⭐ **The parameter ORDER is the contract, and nothing else can catch it breaking.**
     *
     * Meta substitutes positionally. Swap these two and every out-of-window message says the
     * TTL where the code belongs — an approved template, a successful send, a 200 response and
     * a person holding "10" as their verification code. There is no error anywhere in that
     * path, which is exactly why it is pinned here.
     */
    assert('⭐ the fallback params are [code, minutes] in that order',
        JSON.stringify(otpFallbackTemplateParams('123456', 600)) === JSON.stringify(['123456', '10']));

    assert('…and the minutes are derived from the TTL, not hardcoded',
        otpFallbackTemplateParams('123456', 300)[1] === '5');

    for (const lang of SUPPORTED_LANGUAGES) {
        const body = otpFallbackTemplateBody(lang);
        const placeholders = body.match(/\{\{\d+\}\}/g) ?? [];

        assert(`[${lang}] fallback body has exactly the 2 params the send supplies`,
            placeholders.length === otpFallbackTemplateParams('123456', 600).length,
            `${placeholders.length} placeholder(s): ${placeholders.join(' ')}`);
        assert(`[${lang}] fallback body uses {{1}} then {{2}}`,
            placeholders.join('') === '{{1}}{{2}}', placeholders.join(' '));
        assert(`[${lang}] fallback body renders no undefined`, !body.includes('undefined'));

        /**
         * ⚠ Meta refuses a template whose first or last element is a variable, and counts
         * neither the `*` bold markers nor a trailing full stop as content. 38 of the first 190
         * submissions to this WABA died on exactly that, so it is asserted rather than trusted.
         */
        const bare = body.replace(/\*/g, '').trim();
        assert(`⭐ [${lang}] fallback body does not OPEN on a variable (Meta refuses it)`,
            !/^\{\{\d+\}\}/.test(bare));
        assert(`⭐ [${lang}] fallback body does not CLOSE on a variable, punctuation ignored`,
            !/\{\{\d+\}\}[\s".,;:!?)\]]*$/.test(bare));

        /**
         * ⚠ A UTILITY template gets NONE of what Meta renders for an AUTHENTICATION one — no
         * security line, no expiry notice, no copy-code button — so the body must carry the
         * expiry itself or the message silently stops saying when the code dies.
         */
        assert(`[${lang}] fallback body carries its own expiry, since Meta adds none`,
            body.includes('{{2}}'));
    }
}

// ─────────────────────────────────────────────────────────────────────────────
section('6c. The AUTHENTICATION template — what Meta froze at approval');
// ─────────────────────────────────────────────────────────────────────────────
{
    /**
     * ⭐ **These assert agreement between a LOCAL constant and a value Meta has already frozen.**
     *
     * `wi_mall_phone_verification` was approved on 2026-09-15 (`en` 4426347317613316,
     * `fr` 1393590468966788). Meta compiled it into a body with one placeholder, a footer
     * reading "Expires in 10 minutes." and a copy-code button whose URL embeds
     * `code_expiration_minutes=10`. **None of those three can be overridden at send time** — the
     * send passes only the code — so anything here that drifts away from the submitted payload
     * produces a correct-looking message that lies to the recipient, with no error on any hop.
     *
     * The generated payload file is the artefact that was submitted, so it is what is read.
     */
    const payloadFile = JSON.parse(readFileSync(
        join(__dirname, '..', '..', 'api-doc', 'notifications', 'whatsapp-template-payloads.json'), 'utf8',
    ));
    const authPayloads = payloadFile.payloads.filter(
        (p: any) => p.name === 'wi_mall_phone_verification' && p.category === 'AUTHENTICATION',
    );

    assert('the AUTHENTICATION payload is generated for every submitted language',
        authPayloads.length === payloadFile.languages.length,
        `${authPayloads.length} payload(s) for ${payloadFile.languages.length} language(s)`);

    for (const payload of authPayloads) {
        const label = `[${payload.language}]`;
        const body = payload.components.find((c: any) => c.type === 'BODY');
        const footer = payload.components.find((c: any) => c.type === 'FOOTER');
        const buttons = payload.components.find((c: any) => c.type === 'BUTTONS');

        /**
         * ⚠ A `text` on an AUTHENTICATION body is refused at CREATE time. The script carried one
         * until 2026-09-14 — beneath a comment correctly stating that Meta owns this copy — so
         * the template was never created and the whole out-of-window path stayed dark for the
         * one reason nobody looks for: the fix that was supposed to land never landed.
         */
        assert(`⭐ ${label} the AUTHENTICATION body carries NO text — Meta owns and localises it`,
            body !== undefined && body.text === undefined && body.example === undefined);
        assert(`${label} …and asks Meta for its own "do not share" line`,
            body?.add_security_recommendation === true);

        /**
         * ⭐ **The drift this section exists for.** `code_expiration_minutes` is submitted once
         * and frozen; the TTL is an env-tunable. They agreed only because both defaults were ten
         * minutes, and a lowered TTL would leave the approved footer and the button URL both
         * promising an expiry the code no longer has.
         */
        assert(`⭐ ${label} code_expiration_minutes is DERIVED from the runtime TTL, not a literal`,
            footer?.code_expiration_minutes === otpExpiryMinutes(OTP_LIMITS.ttlSeconds),
            `template says ${footer?.code_expiration_minutes}, TTL is ${otpExpiryMinutes(OTP_LIMITS.ttlSeconds)} minute(s)`);
        assert(`${label} …and stays inside Meta's accepted 1–90 range`,
            footer?.code_expiration_minutes >= 1 && footer?.code_expiration_minutes <= 90);

        /**
         * ⚠ Meta compiles this OTP button down to a plain URL button carrying `code=otp{{1}}`,
         * which is why the send site uses `sub_type: 'url'` rather than `copy_code`. Read off
         * the approved template, not guessed.
         */
        assert(`${label} the button is a COPY_CODE OTP button with a label`,
            buttons?.buttons?.length === 1
            && buttons.buttons[0].type === 'OTP'
            && buttons.buttons[0].otp_type === 'COPY_CODE'
            && typeof buttons.buttons[0].text === 'string'
            && buttons.buttons[0].text.length > 0);
    }

    /**
     * ⭐ The send site must pass the code TWICE — body and button — and must address the button
     * as a URL button at index 0. Sending only the body renders a button that copies nothing.
     */
    const service = readFileSync(
        join(__dirname, '..', '..', 'src', 'modules/phone-verification/services/phone-verification.service.ts'),
        'utf8',
    ).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

    assert('⭐ the primary send passes the code as the BODY parameter',
        /type:\s*'body',\s*parameters:\s*\[\{\s*type:\s*'text',\s*text:\s*code\s*\}\]/.test(service));
    assert('⭐ …and AGAIN as the copy-code button, addressed as sub_type url at index 0',
        /type:\s*'button',\s*sub_type:\s*'url',\s*index:\s*0,\s*parameters:\s*\[\{\s*type:\s*'text',\s*text:\s*code\s*\}\]/
            .test(service));
}

// ─────────────────────────────────────────────────────────────────────────────
section('7. Source scans — what no behavioural test can see');
// ─────────────────────────────────────────────────────────────────────────────
{
    const read = (rel: string) => readFileSync(join(__dirname, '..', '..', 'src', rel), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

    const domain = read('modules/phone-verification/domain/otp.ts');
    assert('⭐ codes come from crypto.randomInt, never Math.random',
        domain.includes('randomInt') && !domain.includes('Math.random'));
    assert('⭐ comparison is timingSafeEqual, never ===',
        domain.includes('timingSafeEqual'));

    const store = read('modules/phone-verification/services/otp.store.ts');
    assert('the store key is hashed', store.includes('digestForKey'));
    assert('⭐ the store is PREFIXED, so it shares LOGIN_CODE_DB without colliding',
        store.includes("'phoneverify:'") && store.includes('LOGIN_CODE_DB'));

    const service = read('modules/phone-verification/services/phone-verification.service.ts');
    assert('⭐ a successful confirm SPENDS the code immediately',
        /case 'ok':[\s\S]{0,200}clearOtp/.test(service));
    assert('⭐ the code is stored only AFTER a successful send',
        service.indexOf('await this.deliver') < service.indexOf('await putOtp'));
    assert('the out-of-window path uses a template, not free text',
        service.includes("type: 'template'") && service.includes('OTP_TEMPLATE_NAME'));

    /**
     * ⭐ The change mechanics must have ONE owner. A second copy is how the compare-and-set,
     * the uniqueness re-check and the role-entity sync end up on one path and forgotten on the
     * other — and the forgetful one is the newer one nobody has watched in production.
     */
    const coordinator = read('modules/phone-verification/services/phone-verification.coordinator.ts');
    assert('⭐ the coordinator delegates the write to ContactChangeService',
        coordinator.includes('applyProvenPhone'));
    assert('⭐ …and no phone-verification file writes a user document itself',
        [domain, store, service, coordinator].every(s => !/UserModel|userRepo\.|applyPhoneChange\(/.test(s)));

    /**
     * ⚠ The intent must come from the stored record, not from the account's live state: a
     * pending change can be cancelled between send and confirm, and re-deriving would stamp the
     * OLD number as verified using a code that proved the NEW one.
     */
    assert('⭐ the confirm reads the intent off the RECORD',
        coordinator.includes("proved.intent === 'complete_change'"));

    const controller = read('modules/phone-verification/phone-verification.controller.ts');
    assert('⭐ the confirm body is .strict() — a caller may not name the number',
        controller.includes('.strict()') && !/phone:\s*z\./.test(controller));
    assert('the identity comes from req.auth, never a body',
        controller.includes('req.auth!.user._id') && !/req\.body\.(userId|phone)/.test(controller));

    const routes = read('modules/users/user.routes.ts');
    assert('the routes are mounted under /phone/verify',
        routes.includes("'/phone/verify/request'") && routes.includes("'/phone/verify/confirm'"));
    assert('the existing connection-proof confirm is UNTOUCHED',
        routes.includes("'/phone/confirm'"));
}

/**
 * ⭐ The person is never sent to the bot to repair a delivery. Driven through the real
 * `deliver()` with a fake window and a fake sender, because the rule is a DECISION about which
 * send to try next, and a source scan cannot tell a fall-through from a throw.
 *
 * Until 2026-09-21 a refused in-window text was a 502 with no second attempt, and the published
 * client advice for that 502 was "message the bot, then resend".
 */
async function deliverySection(): Promise<void> {
    section('8. Delivery — the template covers every case free text cannot');

    const PHONE = '+237600001234';

    function harness(opts: { withinWindow: boolean; accept: Array<'text' | 'template'> }) {
        const sent: Array<{ type: string; name?: string; key?: string }> = [];
        const window = { canSendFreeMessage: async () => opts.withinWindow } as unknown as WhatsappService;
        const policy = new WhatsAppPolicyValidator();
        const messaging = () => ({
            send: async (payload: WhatsAppSendPayload) => {
                const type = payload.type;
                const name = type === 'template' ? (payload.message as { name: string }).name : undefined;
                const key = payload.meta?.idempotencyKey;
                sent.push({ type, name, key });
                /**
                 * ⛔ The REAL messaging service's first refusal, applied here too. This fake used
                 * to accept any template, so the suite stayed green while every out-of-window
                 * send in production died on WHATSAPP_IDEMPOTENCY_REQUIRED before reaching Meta.
                 */
                if (policy.isIdempotencyRequired(type) && !key) {
                    return { success: false, error: { code: 'WHATSAPP_IDEMPOTENCY_REQUIRED', message: 'no key' } };
                }
                const ok = (opts.accept as string[]).includes(type);
                return ok
                    ? { success: true, messageId: 'wamid.test' }
                    : { success: false, error: { code: 'WHATSAPP_PROVIDER_REJECTED', message: 'refused' } };
            },
        });
        const service = new PhoneVerificationService(window, messaging);
        return { sent, deliver: () => service['deliver'](PHONE, '123456', 'en') };
    }

    const outcomeOf = async (run: () => Promise<string>): Promise<string> => {
        try { return await run(); } catch (err) { return (err as { code?: string }).code ?? 'NO_CODE'; }
    };

    {
        const h = harness({ withinWindow: true, accept: ['text', 'template'] });
        const outcome = await outcomeOf(h.deliver);
        assert('inside the window, an accepted text is the whole delivery',
            outcome === 'text' && h.sent.length === 1 && h.sent[0].type === 'text');
    }

    {
        const h = harness({ withinWindow: true, accept: ['template'] });
        const outcome = await outcomeOf(h.deliver);
        assert('⭐ inside the window, a REFUSED text falls through to the template',
            outcome === 'template'
            && h.sent.map(s => s.type).join(',') === 'text,template'
            && h.sent[1].name === 'wi_mall_phone_verification',
            `outcome=${outcome} sent=${JSON.stringify(h.sent)}`);
    }

    {
        const h = harness({ withinWindow: false, accept: ['text', 'template'] });
        const outcome = await outcomeOf(h.deliver);
        assert('outside the window, the template goes and free text is never attempted',
            outcome === 'template' && h.sent.every(s => s.type === 'template'));
    }

    {
        const a = harness({ withinWindow: false, accept: ['template'] });
        const b = harness({ withinWindow: false, accept: ['template'] });
        await outcomeOf(a.deliver);
        await outcomeOf(b.deliver);
        const keyA = a.sent[0]?.key ?? '';
        const keyB = b.sent[0]?.key ?? '';
        assert('⛔ a template send carries an idempotency key (the messaging service refuses one without)',
            keyA.startsWith('phone-verify:'), `key=${keyA}`);
        assert('⚠ two deliveries never share a key, so a resend is not refused as a duplicate',
            keyA !== '' && keyA !== keyB);
        assert('⚠ the key names neither the code nor the number (key names are listed on the ops surface)',
            !keyA.includes('123456') && !keyA.includes(PHONE.replace(/^\+/, '')));
    }

    {
        const h = harness({ withinWindow: true, accept: [] });
        const outcome = await outcomeOf(h.deliver);
        assert('only when every send is refused does it answer PHONE_VERIFICATION_DELIVERY_FAILED',
            outcome === 'PHONE_VERIFICATION_DELIVERY_FAILED' && h.sent[0].type === 'text'
            // At least one template was actually TRIED after the text — an empty tail would
            // pass `every` and hide the old fail-on-first-refusal shape.
            && h.sent.length >= 2
            && h.sent.slice(1).every(s => s.type === 'template'),
            `outcome=${outcome} sent=${JSON.stringify(h.sent)}`);
    }
}

/**
 * ⛔ The defect that made "text the bot first" fail rather than help. The bot stamps the window
 * under the bare digits Meta delivers; `WhatsAppMessagingService` normalises the recipient to
 * E.164 and its policy check asks under `+237…`. Two keys, so a window the customer had just
 * opened read as closed, and every free-form send was refused as "outside the 24-hour window".
 *
 * Driven through the REAL policy validator against a fake Redis, because the bug lives in the
 * hand-off between two files that were each correct on their own.
 */
async function windowKeySection(): Promise<void> {
    section('9. The 24-hour window is ONE key, whichever spelling asks');

    const store = new Map<string, string>();
    const fakeRedis = {
        set: async (key: string, value: string) => { store.set(key, value); return 'OK'; },
        exists: async (key: string) => (store.has(key) ? 1 : 0),
        ttl: async (key: string) => (store.has(key) ? 82800 : -2),
    };
    const factory = redisFactory as unknown as { getRedisClient: unknown };
    const original = factory.getRedisClient;
    factory.getRedisClient = async () => fakeRedis;

    try {
        // Stamped exactly as `BotRegistrationService.recordInboundActivity` does: bare digits.
        await new WhatsappService().recordInbound('237600001234');

        const policy = new WhatsAppPolicyValidator();
        const context = await policy.computeSendContext('+237600001234', 'text');
        assert('⛔ a window stamped in bare digits is OPEN to the send path, which asks in E.164',
            context.isWithin24hWindow === true);

        let textAllowed = true;
        try { policy.validatePolicy('text', context); } catch { textAllowed = false; }
        assert('⛔ …so a free-form text passes the policy check instead of being refused',
            textAllowed);

        assert('the bare-digits spelling still reads it',
            await new WhatsappService().canSendFreeMessage('237600001234'));
        assert('a number that never wrote to us stays closed',
            !(await new WhatsappService().canSendFreeMessage('+237699999999')));
        assert('exactly one key was written, under the bare digits — no stored key moves',
            [...store.keys()].join(',') === 'open_chat_window:237600001234');
    } finally {
        factory.getRedisClient = original;
    }
}

/**
 * ⭐ The code is written in the PERSON's language. Driven from a `req.auth` through the real
 * lookup, coordinator and send service, down to the payload WhatsApp would receive; only the
 * account read, Redis, the window and the sender are fakes.
 */
async function languageSection(): Promise<void> {
    section('10. The language — the person\'s own, never the business\'s');

    const USER_ID = '507f1f77bcf86cd799439011';
    const MEMBER_ID = '507f1f77bcf86cd799439022';

    const ownerReq = (role: string, roleEntity: unknown): Request => ({
        auth: { user: { _id: USER_ID }, role, role_entity: roleEntity, team: { isOwner: true, memberId: null } },
    } as unknown as Request);
    // On a staff session `role_entity` is the BUSINESS — a French one here.
    const staffReq = {
        auth: {
            user: { _id: USER_ID },
            role: 'vendor',
            role_entity: { preferred_language: 'fr' },
            team: { isOwner: false, memberId: MEMBER_ID },
        },
    } as unknown as Request;
    const staffLookups = (seat: unknown, profile: unknown) => ({
        seatLanguage: async (id: string) => (id === MEMBER_ID ? seat : 'WRONG_ID'),
        profileLanguage: async (id: string) => (id === USER_ID ? profile : 'WRONG_ID'),
    });

    const send = phoneVerificationService as unknown as { window: unknown; messaging: unknown };
    const contact = contactChangeService as unknown as { resolveVerificationTarget: unknown };
    const factory = redisFactory as unknown as { getRedisClient: unknown };
    const original = {
        window: send.window, messaging: send.messaging,
        resolve: contact.resolveVerificationTarget, redis: factory.getRedisClient,
    };

    /** What the person receives: the free-form payload, or the template's Meta language code. */
    async function received(language: string | null, withinWindow: boolean): Promise<string> {
        const payloads: WhatsAppSendPayload[] = [];
        send.window = { canSendFreeMessage: async () => withinWindow };
        send.messaging = () => ({
            send: async (payload: WhatsAppSendPayload) => {
                payloads.push(payload);
                return { success: true, messageId: 'wamid.test' };
            },
        });
        const result = await new PhoneVerificationCoordinator()
            .request({ userId: USER_ID, role: 'vendor', roleEntityId: null }, language);
        if (payloads.length !== 1 || result.delivery !== (withinWindow ? 'text' : 'template')) {
            return `UNEXPECTED ${result.delivery}`;
        }
        return withinWindow
            ? JSON.stringify(payloads[0])
            : (payloads[0].message as { language: string }).language;
    }

    const PHRASE = {
        en: 'Your Wi-Mall verification code',
        fr: 'Votre code de vérification Wi-Mall',
        pt: 'O seu código de verificação',
        es: 'Tu código de verificación',
        ar: 'رمز التحقق الخاص بك',
    };

    try {
        contact.resolveVerificationTarget = async () => ({ phone: '+237600001234', completePendingChange: false });
        // Holds nothing, so the resend cooldown never applies between sends.
        factory.getRedisClient = async () => ({ get: async () => null, set: async () => 'OK', del: async () => 0 });

        const french = await personalLanguage(ownerReq('vendor', { preferred_language: 'fr' }));
        assert('⭐ a French vendor gets the free-form code in French',
            (await received(french, true)).includes(PHRASE.fr));
        assert('⭐ …and the French template outside the window', await received(french, false) === 'fr');

        assert('a customer\'s language is read from `preferences.language`',
            await personalLanguage(ownerReq('customer', { preferences: { language: 'fr' } })) === 'fr');

        for (const lang of ['es', 'pt', 'ar'] as const) {
            assert(`[${lang}] free-form text goes out in the person's own language`,
                (await received(lang, true)).includes(PHRASE[lang]));
            assert(`⭐ [${lang}] the template falls back to English, which Meta approved`,
                await received(lang, false) === 'en');
        }

        for (const bad of ['de', 'FR', '', null]) {
            assert(`an unsupported or unknown language (${JSON.stringify(bad)}) falls back to English, text and template`,
                (await received(bad, true)).includes(PHRASE.en) && await received(bad, false) === 'en');
        }
        assert('…and so does a profile storing an unsupported one',
            await personalLanguage(ownerReq('vendor', { preferred_language: 'de' })) === 'en');

        const unknown = await personalLanguage(staffReq, staffLookups(null, null));
        assert('⛔ a team member of a FRENCH business whose own language is unknown gets English',
            unknown === null
            && (await received(unknown, true)).includes(PHRASE.en) && await received(unknown, false) === 'en');
        assert('a team member\'s own seat language wins',
            await personalLanguage(staffReq, staffLookups('es', 'pt')) === 'es');
        assert('…else the language on a profile of their own',
            await personalLanguage(staffReq, staffLookups(null, 'pt')) === 'pt');
        assert('…and unsupported values count as unknown',
            await personalLanguage(staffReq, staffLookups('de', 'xx')) === null);
    } finally {
        send.window = original.window;
        send.messaging = original.messaging;
        contact.resolveVerificationTarget = original.resolve;
        factory.getRedisClient = original.redis;
    }

    const controller = readFileSync(
        join(__dirname, '..', '..', 'src', 'modules/phone-verification/phone-verification.controller.ts'), 'utf8');
    assert('⭐ the request route passes `personalLanguage(req)`',
        /phoneVerificationCoordinator\.request\([\s\S]{0,300}await personalLanguage\(req\)/.test(controller));
}

function summary(): void {
    originalConsole.log(`\n${'═'.repeat(72)}`);
    originalConsole.log(`  ${passed} passed, ${failed} failed`);
    originalConsole.log('═'.repeat(72));
    if (failed > 0) process.exit(1);
}

deliverySection().then(windowKeySection).then(languageSection).then(summary).catch((err) => {
    originalConsole.error('test:phone-verification crashed:', err);
    process.exit(1);
});
