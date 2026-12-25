/**
 * Test: the WhatsApp confirmation step of onboarding (owner decision, 2026-12-25).
 *
 * DB-free. The rule is pure; what a behavioural test cannot see is a NEW onboarding route added
 * without the check, or a general profile save that walks past it. Those are source scans.
 *
 * Run: npm run test:onboarding-phone
 */
import fs from 'fs';
import path from 'path';
import { requireOnboardingPhone } from '../../src/api/middlewares/onboarding-phone.middleware';
import { onboardingPhoneEnforced, onboardingPhoneStatus } from '../../src/core/accounts/onboarding-phone';

let passed = 0;
let failed = 0;
function assert(name: string, ok: boolean): void {
    if (ok) { console.log(`  ✅ ${name}`); passed++; } else { console.error(`  ❌ FAIL: ${name}`); failed++; }
}
const read = (file: string) => fs.readFileSync(path.join(__dirname, '../../src', file), 'utf8');
const required = (subject: object, enforced = true) => onboardingPhoneStatus(subject, enforced).required;

console.log('\n▶ The rule');
assert('a new account with an unconfirmed number is asked', required({ phone_verified: false, onboarding_step: 1 }));
assert('mid-onboarding is asked too', required({ phone_verified: false, onboarding_step: 3 }));
assert('a missing flag counts as unconfirmed', required({ onboarding_step: 1 }));
assert('a confirmed number is not asked', !required({ phone_verified: true, onboarding_step: 1 }));
assert('⛔ a finished account is never sent back', !required({ phone_verified: false, onboarding_step: 0 }));
assert('a provider has no steps, so is asked at step 0', required({ phone_verified: false, onboarding_step: 0, kind: 'provider' }));
assert('a confirmed provider is not asked', !required({ phone_verified: true, onboarding_step: 0, kind: 'provider' }));
assert('switched off, nobody is asked but `verified` is still true to the account',
    !required({ phone_verified: false, onboarding_step: 1 }, false)
    && onboardingPhoneStatus({ phone_verified: true, onboarding_step: 1 }, false).verified);

console.log('\n▶ The switch and the route check');
const call = (entity: object): any => {
    let result: any = 'not called';
    requireOnboardingPhone({ auth: { role_entity: entity } } as any, {} as any, ((e?: unknown) => { result = e; }) as any);
    return result;
};
const saved = process.env.ONBOARDING_PHONE_REQUIRED;
delete process.env.ONBOARDING_PHONE_REQUIRED;
assert('⛔ unset means OFF', !onboardingPhoneEnforced() && call({ phone_verified: false, onboarding_step: 1 }) === undefined);
process.env.ONBOARDING_PHONE_REQUIRED = 'yes please';
assert('an unrecognised value means OFF', !onboardingPhoneEnforced());
process.env.ONBOARDING_PHONE_REQUIRED = 'true';
const refusal = call({ phone_verified: false, onboarding_step: 1 });
assert('on: refused 422 ONBOARDING_PHONE_UNVERIFIED', refusal?.code === 'ONBOARDING_PHONE_UNVERIFIED' && refusal?.statusCode === 422);
assert('on: passes once confirmed', call({ phone_verified: true, onboarding_step: 1 }) === undefined);
if (saved === undefined) delete process.env.ONBOARDING_PHONE_REQUIRED; else process.env.ONBOARDING_PHONE_REQUIRED = saved;

console.log('\n▶ Nothing walks round it');
for (const [file, count] of [
    ['modules/vendor/routes.ts', 4], ['modules/delivery/agency.routes.ts', 4], ['modules/agents/routes/agent.routes.ts', 1],
] as const) {
    const writes = read(file).split('\n').filter((l) => /router\.(put|patch|post)\('\/onboarding\//.test(l));
    assert(`${file}: every onboarding write carries the check (${writes.length})`,
        writes.length === count && writes.every((l) => l.includes('requireOnboardingPhone, ')));
}
assert('a provider\'s listing submission carries it',
    /'\/:id\/submit'.*requireOnboardingPhone, /.test(read('modules/listings/routes/vendor-listing.routes.ts')));
for (const file of [
    'modules/vendor/service/vendor-profile.service.ts',
    'modules/delivery/services/agency-profile.service.ts',
    'modules/agents/domain/services/agent-profile.service.ts',
]) {
    const src = read(file);
    assert(`${file}: a profile save cannot advance the step, and the status reports it`,
        /newStep !== updated\.onboarding_step && !onboardingPhoneStatus\(updated\)\.required/.test(src)
        && /phoneVerification: onboardingPhoneStatus\(/.test(src));
}

console.log(`\n${failed === 0 ? '✅' : '❌'} ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
