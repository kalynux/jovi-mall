import { UserRepository } from '../../users/user.repository';
import { IUser } from '../../users/user.model';
import { VendorRepository } from '../../vendors/vendor.repository';
import { IVendor } from '../../vendors/vendor.model';
import { CustomerRepository } from '../../customers/customer.repository';
import { connectionService } from '../../channel-connections';
import { MissingStep, chooseAlertApp, toBareDigits, toE164FromDigits } from '../domain/vendor-tools.rules';

export type ResolvedAccount =
    | {
        status: 'found';
        user: IUser;
        app: 'vendor' | 'customer';
        /** The vendor profile when the account has one (open or not); the products door reads it. */
        vendor: IVendor | null;
        digits: string;
    }
    | { status: 'no_account' }
    | { status: 'not_verified'; need: MissingStep };

/**
 * Which Wi-Mall account a Vendor Tools vendor is (owner decision: linked BY PHONE NUMBER).
 *
 * The ladder, strongest proof first:
 *   1. A WhatsApp `channel_connections` row for these digits — the person has messaged Wi-Mall
 *      from this number, so they hold it. Same table `/login` trusts (`messaging-login`).
 *   2. `users.login_phone` = `+digits` — the account CLAIMS the number; `chooseAlertApp` then
 *      delivers only to an ACTIVE vendor account (activation required a verified phone).
 *
 * The customer app needs step 1: a customer must have written to the Wi-Mall bot from it.
 *
 * ⚠ Bare digits vs E.164 is the trap `messaging-login/identity-resolver.service.ts` documents
 * at length: Vendor Tools sends `237600123456`, `login_phone` holds `+237600123456`. Both forms
 * are derived here from one parse, so neither lookup can silently match nothing.
 */
export class VendorToolsAccountService {
    constructor(
        private readonly users = new UserRepository(),
        private readonly vendors = new VendorRepository(),
        private readonly customers = new CustomerRepository(),
    ) {}

    async resolve(rawPhone: string): Promise<ResolvedAccount> {
        const digits = toBareDigits(rawPhone);
        if (!digits) return { status: 'no_account' };

        const bound = await connectionService.resolveIdentityOwner('whatsapp', digits);
        const user = bound
            ? await this.users.findById(String(bound.user_id))
            : await this.users.findByPhone(toE164FromDigits(digits));
        if (!user) return { status: 'no_account' };

        const userId = String(user._id);
        const [vendor, customer] = await Promise.all([
            user.roles.includes('vendor') ? this.vendors.findByUserId(userId) : Promise.resolve(null),
            user.roles.includes('customer') ? this.customers.findByUserId(userId) : Promise.resolve(null),
        ]);

        const choice = chooseAlertApp({
            userStatus: user.status,
            roles: user.roles,
            vendor: vendor ? { status: vendor.status } : null,
            customer: customer ? { status: customer.status } : null,
            provedByWhatsApp: bound !== null,
        });
        if (choice.status !== 'found') return choice;

        return { status: 'found', user, app: choice.app, vendor, digits };
    }
}
