import { Language, SUPPORTED_LANGUAGES } from '../../../core/constants/languages';
import { TeamBusinessType } from './team-permission.catalog';

/**
 * The words of a team invitation, in the five catalog languages (TEAM-ACCOUNTS-PLAN § WP-4).
 * PURE — the email sender, the WhatsApp sender AND `scripts/generate-whatsapp-templates.ts` read
 * this one file, so the approved template body and what the send fills it with cannot disagree.
 *
 * ── WhatsApp: two templates, not one ────────────────────────────────────────────
 * The plan names one template, `team_invitation`. A Meta URL button bakes its HOST in at approval
 * and only the path after it is a parameter, and the invitation page lives in two apps on two
 * hosts (`VENDOR_APP_URL`, `AGENCY_APP_URL`). One template cannot point at both, so there are two
 * names — `team_invitation_vendor` and `team_invitation_agency` — with the same body. The button
 * parameter is `team-invitation?token=<token>`, everything after the host.
 *
 * Body parameters, in order: {{1}} business name · {{2}} who invited · {{3}} the role labels.
 * The body neither starts nor ends on a parameter (Meta refuses that).
 */

export const TEAM_INVITATION_TEMPLATE_NAMES: Record<TeamBusinessType, string> = Object.freeze({
  vendor: 'team_invitation_vendor',
  agency: 'team_invitation_agency',
});

/** The invitation page — a frontend contract (§ 9.4): `<APP_URL>/team-invitation?token=…`. */
export const TEAM_INVITATION_PATH = 'team-invitation';

export const TEAM_INVITATION_APP_URL_ENV: Record<TeamBusinessType, 'VENDOR_APP_URL' | 'AGENCY_APP_URL'> = Object.freeze({
  vendor: 'VENDOR_APP_URL',
  agency: 'AGENCY_APP_URL',
});

/** The path + query after the app host — also the WhatsApp button's one parameter. */
export function invitationUrlSuffix(token: string): string {
  return `${TEAM_INVITATION_PATH}?token=${encodeURIComponent(token)}`;
}

/** The full link, or null when the app's address is not configured (nothing can be sent then). */
export function invitationLink(baseUrl: string | null | undefined, token: string): string | null {
  const base = (baseUrl ?? '').trim().replace(/\/+$/, '');
  return base ? `${base}/${invitationUrlSuffix(token)}` : null;
}

export interface InvitationCopyContext {
  businessName: string;
  inviterName: string;
  /** Already joined, in the recipient's language. */
  roleLabels: string;
  expiresInDays: number;
}

interface CopyEntry {
  subject: string;
  heading: string;
  body: string;
  expiry: string;
  button: string;
  ignore: string;
  /** WhatsApp template body with {{1}} business · {{2}} inviter · {{3}} roles. */
  whatsapp: string;
  /** The URL button's label (≤ 25 characters, Meta's limit). */
  whatsappButton: string;
}

const COPY: Record<Language, CopyEntry> = Object.freeze({
  en: {
    subject: '{inviter} invited you to join {business} on Wi-Mall',
    heading: 'You are invited to join {business}',
    body: '{inviter} invited you to work in {business} on Wi-Mall as {roles}.',
    expiry: 'The invitation is valid for {days} days and can be used once.',
    button: 'View the invitation',
    ignore: 'If you did not expect this, you can ignore this message.',
    whatsapp:
      '*Team invitation*\n\n{{2}} invited you to work in *{{1}}* on Wi-Mall as *{{3}}*.\n\nTap the button below to accept. The invitation is valid for 7 days.',
    whatsappButton: 'View invitation',
  },
  fr: {
    subject: '{inviter} vous invite à rejoindre {business} sur Wi-Mall',
    heading: 'Vous êtes invité(e) à rejoindre {business}',
    body: '{inviter} vous invite à travailler dans {business} sur Wi-Mall en tant que {roles}.',
    expiry: 'L’invitation est valable {days} jours et ne peut être utilisée qu’une fois.',
    button: 'Voir l’invitation',
    ignore: 'Si vous ne vous y attendiez pas, vous pouvez ignorer ce message.',
    whatsapp:
      '*Invitation d’équipe*\n\n{{2}} vous invite à travailler dans *{{1}}* sur Wi-Mall en tant que *{{3}}*.\n\nTouchez le bouton ci-dessous pour accepter. L’invitation est valable 7 jours.',
    whatsappButton: 'Voir l’invitation',
  },
  pt: {
    subject: '{inviter} convidou-o a juntar-se a {business} no Wi-Mall',
    heading: 'Foi convidado a juntar-se a {business}',
    body: '{inviter} convidou-o a trabalhar em {business} no Wi-Mall como {roles}.',
    expiry: 'O convite é válido durante {days} dias e só pode ser usado uma vez.',
    button: 'Ver o convite',
    ignore: 'Se não estava à espera deste convite, pode ignorar esta mensagem.',
    whatsapp:
      '*Convite de equipa*\n\n{{2}} convidou-o a trabalhar em *{{1}}* no Wi-Mall como *{{3}}*.\n\nToque no botão abaixo para aceitar. O convite é válido durante 7 dias.',
    whatsappButton: 'Ver convite',
  },
  es: {
    subject: '{inviter} te invitó a unirte a {business} en Wi-Mall',
    heading: 'Te invitaron a unirte a {business}',
    body: '{inviter} te invitó a trabajar en {business} en Wi-Mall como {roles}.',
    expiry: 'La invitación es válida durante {days} días y solo se puede usar una vez.',
    button: 'Ver la invitación',
    ignore: 'Si no esperabas esta invitación, puedes ignorar este mensaje.',
    whatsapp:
      '*Invitación de equipo*\n\n{{2}} te invitó a trabajar en *{{1}}* en Wi-Mall como *{{3}}*.\n\nToca el botón de abajo para aceptar. La invitación es válida durante 7 días.',
    whatsappButton: 'Ver invitación',
  },
  ar: {
    subject: 'دعاك {inviter} للانضمام إلى {business} على Wi-Mall',
    heading: 'أنت مدعو للانضمام إلى {business}',
    body: 'دعاك {inviter} للعمل في {business} على Wi-Mall بصفة {roles}.',
    expiry: 'الدعوة صالحة لمدة {days} أيام ويمكن استخدامها مرة واحدة فقط.',
    button: 'عرض الدعوة',
    ignore: 'إذا لم تكن تتوقع هذه الدعوة، يمكنك تجاهل هذه الرسالة.',
    whatsapp:
      '*دعوة إلى فريق*\n\nدعاك {{2}} للعمل في *{{1}}* على Wi-Mall بصفة *{{3}}*.\n\nاضغط على الزر أدناه للقبول. الدعوة صالحة لمدة 7 أيام.',
    whatsappButton: 'عرض الدعوة',
  },
});

const fill = (template: string, ctx: InvitationCopyContext): string =>
  template
    .replace(/\{inviter\}/g, ctx.inviterName)
    .replace(/\{business\}/g, ctx.businessName)
    .replace(/\{roles\}/g, ctx.roleLabels)
    .replace(/\{days\}/g, String(ctx.expiresInDays));

const languageOf = (lang: string | null | undefined): Language =>
  (SUPPORTED_LANGUAGES as readonly string[]).includes(lang ?? '') ? (lang as Language) : 'en';

/** The email, rendered: subject + the variables of `team-invitation.hbs`. */
export function invitationEmailCopy(lang: string | null | undefined, ctx: InvitationCopyContext): {
  subject: string; heading: string; message: string; expiry: string; buttonLabel: string; ignore: string;
} {
  const copy = COPY[languageOf(lang)];
  return {
    subject: fill(copy.subject, ctx),
    heading: fill(copy.heading, ctx),
    message: fill(copy.body, ctx),
    expiry: fill(copy.expiry, ctx),
    buttonLabel: copy.button,
    ignore: copy.ignore,
  };
}

/** The approved WhatsApp body of one language (the generator submits exactly this). */
export function invitationWhatsAppBody(lang: Language): string {
  return COPY[lang].whatsapp;
}

export function invitationWhatsAppButtonLabel(lang: Language): string {
  return COPY[lang].whatsappButton;
}

/** The body parameters, in the template's order: business · inviter · roles. */
export function invitationWhatsAppParams(ctx: InvitationCopyContext): [string, string, string] {
  return [ctx.businessName, ctx.inviterName, ctx.roleLabels];
}

/** Every language has every piece of copy (pinned by `test:team-api`). */
export function invitationCopyLanguages(): readonly Language[] {
  return SUPPORTED_LANGUAGES.filter((lang) => {
    const entry = COPY[lang];
    return !!entry && Object.values(entry).every((value) => typeof value === 'string' && value.trim().length > 0);
  });
}

/** Join role labels the way each language reads a list ("Manager, Support"). */
export function joinRoleLabels(labels: readonly string[]): string {
  return labels.join(', ');
}
