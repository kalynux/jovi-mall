import { z } from 'zod';
import { ACTIVITY_PAGE_LIMIT_MAX, resolveActivityWindow } from '../domain/team-activity';

/**
 * `GET /api/{vendor|agency}/team/activity` query (TEAM-ACCOUNTS-PLAN § WP-10). STRICT: an unknown
 * parameter is a 400, not silently ignored — a misspelt `memberID` would otherwise return the
 * whole business's log and look like the filter worked.
 *
 * The window: `to` defaults to now, `from` to 30 days before `to`; at most 90 days; `from` ≤ `to`.
 * An ISO date (`2026-11-01`) or date-time (`2026-11-01T08:00:00Z`). A date-only `to` means the
 * END of that day (UTC), so `from=2026-11-01&to=2026-11-01` is that whole day.
 *
 * Whether `permission` names a key of THIS business type is decided by the service, against the
 * catalog of the session's business type.
 */
const objectId = z.string().regex(/^[a-f0-9]{24}$/i, 'Must be a 24-character id');
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

const isoInstant = (endOfDay: boolean) => z.string().trim()
  .refine((s) => (DATE_ONLY.test(s) || DATE_TIME.test(s)) && !Number.isNaN(Date.parse(s)), {
    message: 'Must be an ISO date (YYYY-MM-DD) or date-time with a time zone',
  })
  .transform((s) => (DATE_ONLY.test(s) && endOfDay ? new Date(`${s}T23:59:59.999Z`) : new Date(s)));

export const ActivityQuerySchema = z.object({
  memberId: objectId.optional(),
  permission: z.string().trim().min(1).max(60).optional(),
  from: isoInstant(false).optional(),
  to: isoInstant(true).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(ACTIVITY_PAGE_LIMIT_MAX).default(20),
}).strict().transform((value, ctx) => {
  const window = resolveActivityWindow(value.from, value.to, new Date());
  if ('error' in window) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['from'], message: window.error });
    return z.NEVER;
  }
  return { ...value, from: window.from, to: window.to };
});

export type ActivityQueryInput = z.infer<typeof ActivityQuerySchema>;
