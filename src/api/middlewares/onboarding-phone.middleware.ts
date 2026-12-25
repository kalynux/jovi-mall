import { NextFunction, Request, Response } from 'express';
import { OnboardingPhoneSubject, onboardingPhoneStatus } from '../../core/accounts/onboarding-phone';
import { ERROR_CODES } from '../../core/error-codes';
import { createAppError } from '../../core/errors';

/**
 * Refuses an onboarding write until the account's WhatsApp number is confirmed.
 * Mount AFTER `requireAuth`, which reads `role_entity` fresh on every request, so the refusal
 * ends the moment the code is accepted. The rule is `core/accounts/onboarding-phone.ts`.
 */
export function requireOnboardingPhone(req: Request, _res: Response, next: NextFunction): void {
    // Cast like `requireVendorKind`: the `req.auth` typing is not loaded in a DB-free suite.
    const auth = (req as Request & { auth?: { role_entity?: OnboardingPhoneSubject } }).auth;
    if (onboardingPhoneStatus(auth?.role_entity ?? {}).required) {
        return next(createAppError(ERROR_CODES.ONBOARDING_PHONE_UNVERIFIED, 422));
    }
    next();
}
