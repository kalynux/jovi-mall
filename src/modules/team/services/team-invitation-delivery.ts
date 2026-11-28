import { Language } from '../../../core/constants/languages';
import { MailService } from '../../mail/mail.service';
import { getWhatsAppMessagingService } from '../../whatsapp/services/whatsapp-messaging.service';
import { templateLanguage } from '../../notifications/catalog/notification-i18n';
import { TeamBusinessType } from '../domain/team-permission.catalog';
import { INVITE_TTL_DAYS, InviteChannel } from '../domain/team-invitation';
import {
  TEAM_INVITATION_APP_URL_ENV,
  TEAM_INVITATION_TEMPLATE_NAMES,
  invitationEmailCopy,
  invitationLink,
  invitationUrlSuffix,
  invitationWhatsAppParams,
  joinRoleLabels,
} from '../domain/team-invitation-copy';
import { teamWhatsAppInvitesEnabled } from '../config/team.config';

/**
 * Send one invitation (TEAM-ACCOUNTS-PLAN § WP-4). Called AFTER the row commits.
 *
 * ⛔ **It never throws.** A refused send must not lose an invitation the owner can still resend,
 * and must not turn a committed write into a 5xx. The answer is the delivery verdict the
 * response reports (`'sent' | 'failed'`); the reason is logged, never returned (it can carry a
 * provider's prose).
 *
 * The token travels only here and in the link — it is never stored and never echoed to the
 * owner.
 */
export interface InvitationDelivery {
  businessType: TeamBusinessType;
  businessName: string;
  inviterName: string;
  roleLabels: readonly string[];
  channel: InviteChannel;
  address: string;
  token: string;
  language: Language;
  /** Unique per send (the row id + its resend count), so a retried send is refused, not doubled. */
  deliveryKey: string;
}

let mail: MailService | null = null;

export async function deliverInvitation(input: InvitationDelivery): Promise<'sent' | 'failed'> {
  const baseUrl = process.env[TEAM_INVITATION_APP_URL_ENV[input.businessType]];
  const link = invitationLink(baseUrl, input.token);
  if (!link) {
    console.error(`[TeamInvitation] ${TEAM_INVITATION_APP_URL_ENV[input.businessType]} is not set — the invitation link cannot be built`);
    return 'failed';
  }
  const ctx = {
    businessName: input.businessName.trim() || 'Wi-Mall',
    inviterName: input.inviterName.trim() || input.businessName.trim() || 'Wi-Mall',
    roleLabels: joinRoleLabels(input.roleLabels) || '—',
    expiresInDays: INVITE_TTL_DAYS,
  };

  try {
    if (input.channel === 'email') {
      const copy = invitationEmailCopy(input.language, ctx);
      mail ??= new MailService();
      await mail.send({
        to: input.address,
        type: 'AUTH',
        subject: copy.subject,
        template: 'team-invitation',
        variables: {
          heading: copy.heading,
          message: copy.message,
          expiry: copy.expiry,
          ignore: copy.ignore,
          link,
          buttonLabel: copy.buttonLabel,
        },
      });
      return 'sent';
    }

    // WhatsApp. The gate is checked before the row is ever written; checked again here so a
    // flag flipped off between the two can never produce a send.
    if (!teamWhatsAppInvitesEnabled()) return 'failed';
    if (!process.env.WHATSAPP_ACCESS_TOKEN || !process.env.WHATSAPP_PHONE_NUMBER_ID) {
      console.error('[TeamInvitation] WhatsApp is not configured — the invitation was not sent');
      return 'failed';
    }
    // A new invitee has never written to the platform: there is no 24-hour window, so the
    // approved template is the only form that can reach them.
    const result = await getWhatsAppMessagingService().send({
      to: input.address,
      type: 'template',
      message: {
        type: 'template',
        name: TEAM_INVITATION_TEMPLATE_NAMES[input.businessType],
        // ⛔ `templateLanguage`, never the raw code: an unapproved language is refused by Meta.
        language: templateLanguage(input.language),
        components: [
          { type: 'body', parameters: invitationWhatsAppParams(ctx).map((text) => ({ type: 'text' as const, text })) },
          { type: 'button', sub_type: 'url', index: 0, parameters: [{ type: 'text', text: invitationUrlSuffix(input.token) }] },
        ],
      },
      meta: { idempotencyKey: `team-invite:${input.deliveryKey}:whatsapp` },
    });
    return result.success ? 'sent' : 'failed';
  } catch (error) {
    console.error(`[TeamInvitation] ${input.channel} delivery failed:`, (error as Error)?.message ?? error);
    return 'failed';
  }
}
