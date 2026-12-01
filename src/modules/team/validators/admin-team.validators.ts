import { z } from 'zod';
import { ADMIN_TEAM_REASON_MAX, ADMIN_TEAM_REASON_MIN } from '../domain/team-admin';

/**
 * Bodies of `POST /api/internal/admin/team-members/:id/{suspend,reinstate,remove}` (WP-12).
 *
 * The reason is REQUIRED on all three, unlike the owner's optional one: an administrator acting
 * inside somebody else's business must say why, and the reason is written to the member's
 * history (`team_member_events.after.note`) where the owner reads it.
 */
export const AdminTeamReasonSchema = z.object({
  reason: z.string().trim()
    .min(ADMIN_TEAM_REASON_MIN, `A reason is required (at least ${ADMIN_TEAM_REASON_MIN} characters)`)
    .max(ADMIN_TEAM_REASON_MAX),
}).strict();

export type AdminTeamReasonInput = z.infer<typeof AdminTeamReasonSchema>;
