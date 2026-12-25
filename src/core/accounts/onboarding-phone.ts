/**
 * The WhatsApp confirmation step of onboarding (owner decision, 2026-12-25).
 *
 * A new vendor, agency or agent confirms their WhatsApp number BEFORE the first onboarding
 * step. Confirming is also what activates the account (`activation.ts`), so many accounts were
 * sitting at `pending_verification` only because nothing had asked.
 *
 * ── What it covers ───────────────────────────────────────────────────────────
 *  - Every onboarding step write (`requireOnboardingPhone` on the routes).
 *  - The step a general profile save recalculates, or `PATCH /profile` would be a way round.
 *  - A PROVIDER vendor's listing submission: they have no onboarding steps (L-2), so that is
 *    the first thing they do that anybody else sees.
 *
 * ⚠ **An account that finished onboarding is never sent back**, verified or not.
 *
 * ⚠ **Off until the apps ask for the code during onboarding.** An installed build without the
 * screen would leave every new account stuck on step 1. The status endpoints report
 * `phoneVerification` either way, so an app can ship the screen first.
 */
export interface OnboardingPhoneSubject {
    phone_verified?: boolean | null;
    onboarding_step?: number | null;
    /** Vendors only. */
    kind?: string | null;
}

export interface OnboardingPhoneStatus {
    /** True: ask for the WhatsApp code now, before anything else. */
    required: boolean;
    verified: boolean;
}

/** Read per call, so the suite can prove both settings in one process. */
export function onboardingPhoneEnforced(): boolean {
    const raw = (process.env.ONBOARDING_PHONE_REQUIRED ?? '').trim().toLowerCase();
    return raw === 'true' || raw === '1';
}

export function onboardingPhoneStatus(
    subject: OnboardingPhoneSubject,
    enforced: boolean = onboardingPhoneEnforced(),
): OnboardingPhoneStatus {
    const verified = subject.phone_verified === true;
    const stillOnboarding = subject.onboarding_step !== 0 || subject.kind === 'provider';
    return { required: enforced && !verified && stillOnboarding, verified };
}
