import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { VENDOR_TOOLS_SERVICE_TOKEN, vendorToolsApiEnabled } from '../config/vendor-tools.config';

/**
 * Guards `/api/internal/vendor-tools/*` with `VENDOR_TOOLS_SERVICE_TOKEN`.
 *
 * Same shape as `requireServiceToken` (agents) and for the same reasons: fail CLOSED when the
 * secret is unset (503, never "open"), take the token from `x-service-token` or a Bearer
 * header, and compare in constant time over sha256 digests so neither the length nor the
 * first differing byte leaks.
 */
export function requireVendorToolsToken(req: Request, _res: Response, next: NextFunction): void {
    if (!vendorToolsApiEnabled()) {
        next(createAppError(ERROR_CODES.VENDOR_TOOLS_NOT_CONFIGURED, 503));
        return;
    }
    const presented = extractToken(req);
    if (!presented || !sameSecret(presented, VENDOR_TOOLS_SERVICE_TOKEN())) {
        next(createAppError(ERROR_CODES.VENDOR_TOOLS_TOKEN_INVALID, 401));
        return;
    }
    next();
}

export function extractToken(req: Request): string | null {
    const header = req.headers['x-service-token'];
    if (typeof header === 'string' && header.length > 0) return header;
    const auth = req.headers.authorization;
    if (auth?.startsWith('Bearer ')) return auth.slice('Bearer '.length).trim() || null;
    return null;
}

export function sameSecret(a: string, b: string): boolean {
    const ha = crypto.createHash('sha256').update(a).digest();
    const hb = crypto.createHash('sha256').update(b).digest();
    return crypto.timingSafeEqual(ha, hb);
}
