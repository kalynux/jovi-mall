/**
 * Team accounts configuration (TEAM-ACCOUNTS-PLAN § WP-4).
 *
 * Env vars:
 *   TEAM_WHATSAPP_INVITES_ENABLED — `true` lets an owner invite by WhatsApp. Default OFF, and it
 *     must stay off until Meta has APPROVED the `team_invitation_vendor` / `team_invitation_agency`
 *     templates (plan § 8, an owner action): outside a 24-hour window a template is the only thing
 *     that reaches a number that never wrote to us, which every invitee is. While off, a WhatsApp
 *     invitation answers `422 TEAM_WHATSAPP_INVITE_UNAVAILABLE` and creates NOTHING — it never
 *     pretends to have sent.
 *
 * Read per call rather than captured at import, so a deployment flips it with a restart and an
 * offline suite can drive both values in one process.
 */
export function teamWhatsAppInvitesEnabled(): boolean {
  return (process.env.TEAM_WHATSAPP_INVITES_ENABLED ?? 'false').trim().toLowerCase() === 'true';
}
