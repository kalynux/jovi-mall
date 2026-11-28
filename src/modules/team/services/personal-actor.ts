import { Request } from 'express';
import { VendorModel } from '../../vendors/vendor.model';
import { DeliveryAgencyModel } from '../../delivery/delivery-agency.model';

/**
 * Who a `requirePermission.personal()` route acts on (TEAM-ACCOUNTS-PLAN § WP-4, the personal-route
 * audit WP-1 asked for).
 *
 * ⛔ For a STAFF session `req.auth.role_entity` is the BUSINESS (WP-5: "`role_entity` = the
 * business"), not the person. A personal route — password, contact, phone verification, the
 * referral application — is about the person, so it must never take the business's id as "my
 * profile". This resolves the person's OWN profile of the session's role instead:
 *
 *   - owner / customer / agent session → `role_entity._id`, exactly as before (no query);
 *   - staff session                    → the person's own vendor / agency profile of that role,
 *                                        if they have one; otherwise `null`.
 *
 * `null` is an honest answer, not an error: a staff member created by an invitation holds no
 * profile at all, and every personal route that only touches the `users` row (password, contact,
 * phone) works without one. A route that genuinely needs the person's own profile refuses cleanly
 * on `null` (see {@link isStaffSession}).
 */
export function isStaffSession(req: Request): boolean {
  const team = req.auth?.team;
  return !!team && team.isOwner === false && !!team.memberId;
}

export async function personalRoleEntityId(req: Request): Promise<string | null> {
  const auth = req.auth!;
  if (!isStaffSession(req)) return auth.role_entity?._id ? auth.role_entity._id.toString() : null;
  const userId = auth.user._id;
  const own = auth.role === 'vendor'
    ? await VendorModel.findOne({ user_id: userId }).select('_id').lean<{ _id: unknown }>()
    : auth.role === 'agency'
      ? await DeliveryAgencyModel.findOne({ user_id: userId }).select('_id').lean<{ _id: unknown }>()
      : null;
  return own?._id ? String(own._id) : null;
}
