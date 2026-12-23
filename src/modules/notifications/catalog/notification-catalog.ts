import { NotificationType } from '../models/vendor-notification.model';
import { renderTemplate, RenderContext } from './message-renderer';
import { Language, DEFAULT_LANGUAGE, SUPPORTED_LANGUAGES } from './notification-i18n';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';

/**
 * Notification Message Catalog (localized)
 *
 * Single source of truth for the preformatted, per-channel, per-language copy of
 * every notification situation. Each situation defines:
 *
 * - `base`     — default title/body per language. Drives in-app and is the
 *                fallback for any channel/language without an override. Holds
 *                `{{placeholders}}` filled from the handler's context.
 * - `email` / `telegram` — optional per-language text overrides.
 * - `whatsapp.text`     — optional free-form text overrides, used only inside
 *                         Meta's 24h window.
 * - `whatsapp.template` — approved Meta template name + ordered body params,
 *                         used outside the window. The same template name is
 *                         approved in all 5 languages; the language code is
 *                         chosen at send time (META_LANGUAGE_CODE).
 * - `button`   — optional shared action: a URL button on the WhatsApp template
 *                AND an appended "label: url" link on the text channels. Label
 *                is localized; the suffix is appended to VENDOR_APP_URL.
 * - `actions`  — optional chat quick replies (phase 10). Tap-back tokens, not
 *                links, and rendered only on the CHAT channels. See
 *                `QuickReplyDef` for why they are not a `button` variant and
 *                why the in-app inbox deliberately does not show them.
 *
 * Translations are maintained for: en, fr, pt, es, ar.
 */

export interface ChannelText {
    /** Title / subject / header line. */
    subject: string;
    /** Body text. */
    body: string;
}

export type ChannelTextOverride = Partial<ChannelText>;

export interface WhatsAppTemplateDef {
    /** Template name as registered/approved in WhatsApp Business Manager. */
    name: string;
    /** Ordered body parameters; each a placeholder-bearing string. */
    bodyParams: string[];
}

export interface ButtonDef {
    type: 'url';
    /** Localized button / link label. */
    label: Record<Language, string>;
    /** Placeholder-bearing path appended to VENDOR_APP_URL, e.g. `orders/{{orderId}}`. */
    urlSuffix: string;
}

/**
 * A chat QUICK REPLY: a button whose tap comes back to the platform as a token,
 * rather than opening a page the way a `ButtonDef` does (phase 10, stage 1).
 *
 * ── Why this is a different type and not a `ButtonDef` variant ───────────────
 *
 * The two are delivered by different mechanisms on every channel that has both,
 * and one of them does not exist on most channels at all:
 *
 * | channel | `ButtonDef` | `QuickReplyDef` |
 * |---|---|---|
 * | in-app / push | `action` deep link | **never** — see below |
 * | email | an appended "label: url" line | **never** — email has no tap-back |
 * | Telegram | inline button with `url` | inline button with `callback_data` |
 * | WhatsApp in-window | `interactive/cta_url` | `interactive/button` reply buttons |
 * | WhatsApp out-of-window | the approved template's URL button | **not yet possible** — stage 2 |
 *
 * ⚠ **Deliberately NOT rendered on the in-app inbox or a push** (stage-1
 * decision, not an omission). A token is meaningless to the mobile app: it is
 * addressed to the bot's tap dispatcher, and tapping one in the app would reach
 * no handler at all. The inbox keeps the URL button, which is the affordance
 * that works there.
 *
 * ⚠ **`token` is placeholder-bearing and must render to ≤ 64 bytes**, because
 * Telegram's `callback_data` is capped there. Asserted at boot.
 *
 * ⚠ **A token whose argument renders EMPTY is a dead button** — `pay:rt:` with
 * no id reaches the dispatcher's unknown-action refusal, which reads to the
 * customer as "this button expired" on a message they just received. The
 * renderer drops any quick reply with an unresolved placeholder rather than
 * shipping one, and the completeness assertion pins that every token's
 * placeholders are supplied by the situation that uses it.
 */
export interface QuickReplyDef {
    /** Placeholder-bearing tap token, e.g. `pay:rt:{{transactionId}}`. */
    token: string;
    /**
     * Localized button title.
     *
     * ⚠ **≤ 20 characters in every language** — WhatsApp's reply-button title cap
     * (`WA_LIMITS.BUTTON_REPLY_TITLE`), which is the tightest of the channels.
     * Over it, the builder truncates and the customer reads a clipped word.
     */
    label: Record<Language, string>;
    /**
     * The token a WhatsApp TEMPLATE sends for this button when `token`'s placeholders cannot
     * be filled. Placeholder-free, and routed like any other token.
     *
     * ⛔ **Out of window a button cannot be dropped.** In a chat message an unfillable quick
     * reply is simply not drawn. A template's buttons are fixed at approval — a send only
     * supplies their payloads — so the button is shown regardless, and a tap on one sent
     * with no payload comes back as its LABEL, which the dispatcher refuses as an unknown
     * button. This is what that tap does instead.
     *
     * Required whenever `token` carries a placeholder (asserted at boot); the send path
     * never guesses one.
     */
    templateFallback?: string;
}

export interface SituationMessages {
    base: Record<Language, ChannelText>;
    email?: Partial<Record<Language, ChannelTextOverride>>;
    telegram?: Partial<Record<Language, ChannelTextOverride>>;
    whatsapp: {
        text?: Partial<Record<Language, ChannelTextOverride>>;
        template: WhatsAppTemplateDef;
    };
    button?: ButtonDef;
    /**
     * Chat quick replies, in render order. At most three — WhatsApp's cap on an
     * interactive reply-button message, and the tightest of the channels.
     *
     * Absent means "this situation's only affordance is the link", which is the
     * case for most customer situations by design: a button that merely repeats
     * the URL costs a Meta re-approval in stage 2 and buys nothing.
     */
    actions?: QuickReplyDef[];
}

// ─── Shared button label sets ────────────────────────────────────────────────

const VIEW_ORDER_LABEL: Record<Language, string> = {
    en: 'View order',
    fr: 'Voir la commande',
    pt: 'Ver pedido',
    es: 'Ver pedido',
    ar: 'عرض الطلب'
};

const VIEW_BOOKING_LABEL: Record<Language, string> = {
    en: 'View booking',
    fr: 'Voir la réservation',
    pt: 'Ver reserva',
    es: 'Ver reserva',
    ar: 'عرض الحجز'
};

const MANAGE_STORAGE_LABEL: Record<Language, string> = {
    en: 'Manage storage',
    fr: 'Gérer le stockage',
    pt: 'Gerir armazenamento',
    es: 'Almacenamiento',
    ar: 'إدارة التخزين'
};

const MANAGE_PLAN_LABEL: Record<Language, string> = {
    en: 'Manage plan',
    fr: 'Gérer le forfait',
    pt: 'Gerir plano',
    es: 'Gestionar plan',
    ar: 'إدارة الباقة'
};

const PLAN_BUTTON: ButtonDef = { type: 'url', label: MANAGE_PLAN_LABEL, urlSuffix: 'plans' };

const VIEW_CONNECTION_LABEL: Record<Language, string> = {
    en: 'View connection',
    fr: 'Voir la connexion',
    pt: 'Ver conexão',
    es: 'Ver conexión',
    ar: 'عرض الاتصال'
};

const VIEW_TICKET_LABEL: Record<Language, string> = {
    en: 'View ticket',
    fr: 'Voir le ticket',
    pt: 'Ver o chamado',
    es: 'Ver el ticket',
    ar: 'عرض التذكرة'
};

const REVIEW_STOCK_CHANGE_LABEL: Record<Language, string> = {
    en: 'Review stock change',
    fr: 'Examiner la modification de stock',
    pt: 'Revisar alteração de stock',
    es: 'Revisar cambio de stock',
    ar: 'مراجعة تغيير المخزون'
};

/**
 * The stock-request inbox — NOT `settings/storage`, which is the media-file quota
 * screen. Two unrelated things called "storage" is why the aggregate types are
 * separate too (`stock_request` / `product` vs `storage`).
 */
const STOCK_REQUEST_BUTTON: ButtonDef = {
    type: 'url',
    label: REVIEW_STOCK_CHANGE_LABEL,
    urlSuffix: 'stock-requests/{{requestId}}'
};

const VIEW_PRODUCT_LABEL: Record<Language, string> = {
    en: 'View product',
    fr: 'Voir le produit',
    pt: 'Ver produto',
    es: 'Ver producto',
    ar: 'عرض المنتج'
};

const PRODUCT_BUTTON: ButtonDef = {
    type: 'url',
    label: VIEW_PRODUCT_LABEL,
    urlSuffix: 'products/{{productId}}'
};

const VIEW_LISTING_LABEL: Record<Language, string> = {
    en: 'View listing',
    fr: 'Voir l\'annonce',
    pt: 'Ver anúncio',
    es: 'Ver anuncio',
    ar: 'عرض الإعلان'
};

/** A provider's listing in the vendor dashboard (SERVICE-LISTINGS-PLAN, vendor-dash route). */
const LISTING_BUTTON: ButtonDef = {
    type: 'url',
    label: VIEW_LISTING_LABEL,
    urlSuffix: 'listings/{{listingId}}'
};


// ─── Role closure (ADR-A10) — shared by all four stacks ────────────────────

/**
 * The `account.closure_requested` copy, for one audience's word for what is being closed.
 *
 * Exported and shared because the four stacks say the SAME sentence about four different
 * things (an account, a shop, an agency account, an agent account), and it is a sentence
 * whose wording is constrained rather than stylistic:
 *
 *   - ⛔ **"close", never "delete".** ADR-A02 D-2 forbids describing a closure as deletion:
 *     the role is anonymised and retained, not removed.
 *   - **"Nothing happens unless you confirm"** is the load-bearing clause — an administrator
 *     can only REQUEST; the owner decides while signed in.
 *   - `{{expiresAt}}` is placed mid-sentence on purpose: Meta refuses a template body that
 *     ends on a variable, and a mid-sentence date needs no generator padding.
 *
 * Both placeholders are always filled by the handlers (`reason` falls back to a neutral
 * phrase), because an empty WhatsApp parameter is a refused send.
 */
export function closureRequestedBase(what: Record<Language, string>): Record<Language, ChannelText> {
    return {
        en: {
            subject: `Confirm closing your ${what.en}`,
            body: `An administrator has asked to close your ${what.en} on Wi-Mall: {{reason}}. Nothing happens unless you confirm. Open your account settings before {{expiresAt}} to confirm or decline.`
        },
        fr: {
            subject: `Confirmez la fermeture de ${what.fr}`,
            body: `Un administrateur a demandé la fermeture de ${what.fr} sur Wi-Mall : {{reason}}. Rien ne se passe sans votre confirmation. Ouvrez les paramètres de votre compte avant {{expiresAt}} pour confirmer ou refuser.`
        },
        pt: {
            subject: `Confirme o encerramento d${what.pt}`,
            body: `Um administrador pediu o encerramento d${what.pt} na Wi-Mall: {{reason}}. Nada acontece sem a sua confirmação. Abra as definições da sua conta antes de {{expiresAt}} para confirmar ou recusar.`
        },
        es: {
            subject: `Confirma el cierre de ${what.es}`,
            body: `Un administrador ha pedido cerrar ${what.es} en Wi-Mall: {{reason}}. No pasará nada a menos que lo confirmes. Abre los ajustes de tu cuenta antes de {{expiresAt}} para confirmar o rechazar.`
        },
        ar: {
            subject: `أكّد إغلاق ${what.ar}`,
            body: `طلب أحد المسؤولين إغلاق ${what.ar} على Wi-Mall: {{reason}}. لن يحدث شيء ما لم تؤكّد. افتح إعدادات حسابك قبل {{expiresAt}} للتأكيد أو الرفض.`
        }
    };
}

/**
 * What each audience is asked to close, in the form `closureRequestedBase` splices in.
 *
 * ⚠ The Portuguese value carries its own contraction vowel (`a sua loja` → "d|a sua loja"),
 * because "do"/"da" agrees with the noun and the sentence frame cannot know it.
 */
export const CLOSURE_SUBJECT = {
    customer: { en: 'account', fr: 'votre compte', pt: 'a sua conta', es: 'tu cuenta', ar: 'حسابك' },
    vendor: { en: 'shop', fr: 'votre boutique', pt: 'a sua loja', es: 'tu tienda', ar: 'متجرك' },
    agency: { en: 'agency account', fr: 'votre compte d\'agence', pt: 'a sua conta de agência', es: 'tu cuenta de agencia', ar: 'حساب وكالتك' },
    agent: { en: 'agent account', fr: 'votre compte d\'agent', pt: 'a sua conta de agente', es: 'tu cuenta de agente', ar: 'حسابك كوكيل' }
} as const satisfies Record<string, Record<Language, string>>;

/** The dashboard stacks' closure button label. The customer stack has its own. */
export const REVIEW_CLOSURE_LABEL: Record<Language, string> = {
    en: 'Review request',
    fr: 'Examiner la demande',
    pt: 'Rever o pedido',
    es: 'Revisar la solicitud',
    ar: 'مراجعة الطلب'
};

/**
 * ⚠ **`account/closure` is a deep-link LABEL, translated by each app** (owner decision
 * 2026-09-07, `api-doc/notifications/deep-links.md`) — the vendor, agency and agent apps each
 * map it onto their own account-settings closure screen. No placeholder: an owner has at most
 * one open closure request per role.
 */
export const CLOSURE_BUTTON: ButtonDef = {
    type: 'url',
    label: REVIEW_CLOSURE_LABEL,
    urlSuffix: 'account/closure'
};

// ─── Team invitations answered (owner decision 2026-12-23) ───────────────────
//
// Shared by the vendor and agency catalogues: the OWNER is told the person they invited accepted
// or declined. `personName` falls back to the invited address in the handler, so it is never
// empty. In-window only on WhatsApp in both stacks (no Meta template submitted).

const VIEW_TEAM_LABEL: Record<Language, string> = {
    en: 'View team',
    fr: 'Voir l\'équipe',
    pt: 'Ver equipa',
    es: 'Ver equipo',
    ar: 'عرض الفريق'
};

/** The team screen — the deep-link label `team` (api-doc/notifications/deep-links.md). */
export const TEAM_BUTTON: ButtonDef = {
    type: 'url',
    label: VIEW_TEAM_LABEL,
    urlSuffix: 'team'
};

export const TEAM_INVITATION_ACCEPTED_BASE: Record<Language, ChannelText> = {
    en: { subject: 'Invitation accepted', body: '{{personName}} accepted your invitation and joined your team.' },
    fr: { subject: 'Invitation acceptée', body: '{{personName}} a accepté votre invitation et a rejoint votre équipe.' },
    pt: { subject: 'Convite aceite', body: '{{personName}} aceitou o seu convite e juntou-se à sua equipa.' },
    es: { subject: 'Invitación aceptada', body: '{{personName}} aceptó tu invitación y se unió a tu equipo.' },
    ar: { subject: 'تم قبول الدعوة', body: 'قبل {{personName}} دعوتك وانضم إلى فريقك.' }
};

export const TEAM_INVITATION_DECLINED_BASE: Record<Language, ChannelText> = {
    en: { subject: 'Invitation declined', body: 'The invitation you sent to {{invitedAddress}} was declined.' },
    fr: { subject: 'Invitation refusée', body: 'L\'invitation que vous avez envoyée à {{invitedAddress}} a été refusée.' },
    pt: { subject: 'Convite recusado', body: 'O convite que enviou para {{invitedAddress}} foi recusado.' },
    es: { subject: 'Invitación rechazada', body: 'La invitación que enviaste a {{invitedAddress}} fue rechazada.' },
    ar: { subject: 'تم رفض الدعوة', body: 'تم رفض الدعوة التي أرسلتها إلى {{invitedAddress}}.' }
};

// ─── COD limits + delivery-fee proposals (2026-10-02) ───────────────────────

const REVIEW_DELIVERY_FEE_LABEL: Record<Language, string> = {
    en: 'Review delivery fee',
    fr: 'Examiner les frais',
    pt: 'Rever taxa de entrega',
    es: 'Revisar tarifa',
    ar: 'مراجعة رسوم التوصيل'
};

/**
 * Why auto-redirect held a COD shipment back — substituted into
 * `shipment.cod_limit_held`'s `{{limitReason}}` by the handler, in the vendor's language.
 *
 * ⚠ **The agency case names NO figure, deliberately.** The agency's exposure is the sum of
 * every vendor's cash it holds, so quoting it would tell one vendor about the others' volume
 * on a channel (email, WhatsApp) the vendor may forward. The vendor-terms case quotes only the
 * vendor's OWN cap and the vendor's OWN cash at that agency.
 */
export const VENDOR_COD_HOLD_REASON = {
    agency_limit: {
        en: 'the agency has reached its cash-on-delivery limit',
        fr: 'l\'agence a atteint sa limite de paiement à la livraison',
        pt: 'a agência atingiu o seu limite de pagamento na entrega',
        es: 'la agencia alcanzó su límite de contra reembolso',
        ar: 'الوكالة بلغت حدّها للدفع عند الاستلام'
    },
    vendor_terms: {
        en: 'it would exceed your own limit of {{currency}} {{capFormatted}} per agency (it already holds {{currency}} {{heldFormatted}} of your cash)',
        fr: 'cela dépasserait votre propre plafond de {{currency}} {{capFormatted}} par agence (elle détient déjà {{currency}} {{heldFormatted}} de votre argent)',
        pt: 'excederia o seu próprio limite de {{currency}} {{capFormatted}} por agência (ela já detém {{currency}} {{heldFormatted}} do seu dinheiro)',
        es: 'superaría tu propio límite de {{currency}} {{capFormatted}} por agencia (ya tiene {{currency}} {{heldFormatted}} de tu dinero)',
        ar: 'ذلك سيتجاوز حدّك البالغ {{currency}} {{capFormatted}} لكل وكالة (لديها بالفعل {{currency}} {{heldFormatted}} من أموالك)'
    },
    /**
     * The agency is under an administrator's COD restriction (2026-10-10). It says what to
     * DO, because "dispatch anyway" does not work for this one — `force` never waives it.
     * ⚠ It does not say WHY: the reason is the platform's judgement about another business.
     */
    agency_restricted: {
        en: 'the agency cannot take cash-on-delivery orders at the moment — choose another agency for it',
        fr: 'l\'agence ne peut pas prendre de commandes en paiement à la livraison pour le moment — choisissez une autre agence',
        pt: 'a agência não pode aceitar encomendas com pagamento na entrega neste momento — escolha outra agência',
        es: 'la agencia no puede aceptar pedidos contra reembolso por ahora — elige otra agencia',
        ar: 'الوكالة لا تستطيع استلام طلبات الدفع عند الاستلام حاليًا — اختر وكالة أخرى'
    }
} as const;

// ─── Catalog ─────────────────────────────────────────────────────────────────

/**
 * The vendor stack's entry shape: `SituationMessages` with the template OPTIONAL — but only for a
 * situation listed in `VENDOR_IN_WINDOW_ONLY_SITUATIONS`, which `assertCatalogComplete` enforces
 * both ways (the customer stack's rule, `IN_WINDOW_ONLY_SITUATIONS`, applied here).
 *
 * ⛔ Never name a template that was not submitted just to fill the field: a named template that
 * Meta does not hold is a refused send, recorded as a delivery error, reaching nobody.
 */
export interface VendorSituationMessages extends Omit<SituationMessages, 'whatsapp'> {
    whatsapp: Omit<SituationMessages['whatsapp'], 'template'> & { template?: WhatsAppTemplateDef };
}

/**
 * Situations with no WhatsApp template — outside Meta's 24-hour window they skip WhatsApp; every
 * other channel still delivers. EMPTY today: the four appointment-move messages were listed here
 * on 2026-10-26 and left the same day, when their templates were named and submitted. The
 * mechanism stays for the next situation whose template is not approved yet — the boot check
 * refuses a template-less situation that is not listed here.
 */
export const VENDOR_IN_WINDOW_ONLY_SITUATIONS: ReadonlySet<NotificationType> = new Set<NotificationType>([
    // Owner RS-11 (2026-11-08): no Meta template for a review notice. Inside the 24-hour window it
    // goes by WhatsApp text; outside it, in-app, push and email still carry it.
    'listing.review_published',
    // TEAM-ACCOUNTS-PLAN WP-9 (2026-11-28): no Meta template submitted yet. Inside the window it
    // goes by WhatsApp text; outside it, in-app, push, email and Telegram still carry it.
    'order.part_cannot_fulfil',
    // Owner decision 2026-12-23: the invitee answered a team invitation — no Meta template.
    'team.invitation_accepted',
    'team.invitation_declined',
]);

export const NOTIFICATION_CATALOG: Record<NotificationType, VendorSituationMessages> = {
    'order.created': {
        base: {
            en: { subject: 'New order received', body: 'You received a new order #{{orderNumber}} for {{currency}} {{amountFormatted}}.' },
            fr: { subject: 'Nouvelle commande reçue', body: 'Vous avez reçu une nouvelle commande n°{{orderNumber}} pour {{currency}} {{amountFormatted}}.' },
            pt: { subject: 'Novo pedido recebido', body: 'Você recebeu um novo pedido nº{{orderNumber}} no valor de {{currency}} {{amountFormatted}}.' },
            es: { subject: 'Nuevo pedido recibido', body: 'Has recibido un nuevo pedido n.º{{orderNumber}} por {{currency}} {{amountFormatted}}.' },
            ar: { subject: 'تم استلام طلب جديد', body: 'لقد استلمت طلبًا جديدًا رقم {{orderNumber}} بقيمة {{currency}} {{amountFormatted}}.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_order_created', bodyParams: ['{{orderNumber}}', '{{currency}}', '{{amountFormatted}}'] }
        },
        button: { type: 'url', label: VIEW_ORDER_LABEL, urlSuffix: 'orders/{{orderId}}' }
    },

    // A partial order (2026-11-01): sent instead of `order.created`, once its online part is paid,
    // so a vendor never hears about an order with no money behind it.
    'order.created.partial': {
        base: {
            en: { subject: 'New order, partly paid', body: 'Order #{{orderNumber}}: the customer paid {{paidFormatted}} online out of {{amountFormatted}} {{currency}}. The delivery agent collects the remaining {{balanceFormatted}} in cash at delivery. You can prepare it now.' },
            fr: { subject: 'Nouvelle commande, payée en partie', body: 'Commande n°{{orderNumber}} : le client a payé {{paidFormatted}} en ligne sur {{amountFormatted}} {{currency}}. Le livreur encaisse les {{balanceFormatted}} restants en espèces à la livraison. Vous pouvez la préparer.' },
            pt: { subject: 'Novo pedido, pago em parte', body: 'Pedido nº{{orderNumber}}: o cliente pagou {{paidFormatted}} online de um total de {{amountFormatted}} {{currency}}. O estafeta recebe os restantes {{balanceFormatted}} em dinheiro na entrega. Já pode prepará-lo.' },
            es: { subject: 'Nuevo pedido, pagado en parte', body: 'Pedido n.º{{orderNumber}}: el cliente pagó {{paidFormatted}} en línea de un total de {{amountFormatted}} {{currency}}. El repartidor cobra los {{balanceFormatted}} restantes en efectivo en la entrega. Ya puedes prepararlo.' },
            ar: { subject: 'طلب جديد مدفوع جزئيًا', body: 'الطلب رقم {{orderNumber}}: دفع العميل {{paidFormatted}} عبر الإنترنت من أصل {{amountFormatted}} {{currency}}. يحصّل مندوب التوصيل المبلغ المتبقي {{balanceFormatted}} نقدًا عند التسليم. يمكنك تجهيزه الآن.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_order_created_partial', bodyParams: ['{{orderNumber}}', '{{paidFormatted}}', '{{amountFormatted}}', '{{currency}}', '{{balanceFormatted}}'] }
        },
        button: { type: 'url', label: VIEW_ORDER_LABEL, urlSuffix: 'orders/{{orderId}}' }
    },

    'order.cancelled': {
        base: {
            en: { subject: 'Order cancelled', body: 'Order #{{orderNumber}} has been cancelled.' },
            fr: { subject: 'Commande annulée', body: 'La commande n°{{orderNumber}} a été annulée.' },
            pt: { subject: 'Pedido cancelado', body: 'O pedido nº{{orderNumber}} foi cancelado.' },
            es: { subject: 'Pedido cancelado', body: 'El pedido n.º{{orderNumber}} ha sido cancelado.' },
            ar: { subject: 'تم إلغاء الطلب', body: 'تم إلغاء الطلب رقم {{orderNumber}}.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_order_cancelled', bodyParams: ['{{orderNumber}}'] }
        },
        button: { type: 'url', label: VIEW_ORDER_LABEL, urlSuffix: 'orders/{{orderId}}' }
    },

    // TEAM-ACCOUNTS-PLAN WP-9 (owner decision Q-1b): one location of a mixed order said it
    // cannot supply its part. `locationName` is the address / depot label (or a localized
    // fallback); `reasonSuffix` is the location's own words after a dash — raw text, NOT
    // localized, so it never sits mid-clause. In-window only on WhatsApp (no template yet — see
    // VENDOR_IN_WINDOW_ONLY_SITUATIONS).
    'order.part_cannot_fulfil': {
        base: {
            en: { subject: 'A location cannot fulfil an order', body: '{{locationName}} cannot fulfil its part of order #{{orderNumber}}{{reasonSuffix}}. Open the order to move those items or cancel the order.' },
            fr: { subject: 'Un site ne peut pas honorer une commande', body: '{{locationName}} ne peut pas honorer sa partie de la commande n°{{orderNumber}}{{reasonSuffix}}. Ouvrez la commande pour déplacer ces articles ou annuler la commande.' },
            pt: { subject: 'Um local não pode cumprir um pedido', body: '{{locationName}} não pode cumprir a sua parte do pedido nº{{orderNumber}}{{reasonSuffix}}. Abra o pedido para mover esses artigos ou cancelar o pedido.' },
            es: { subject: 'Un local no puede cumplir un pedido', body: '{{locationName}} no puede cumplir su parte del pedido n.º{{orderNumber}}{{reasonSuffix}}. Abre el pedido para mover esos artículos o cancelar el pedido.' },
            ar: { subject: 'موقع لا يستطيع تنفيذ طلب', body: 'لا يستطيع {{locationName}} تنفيذ جزئه من الطلب رقم {{orderNumber}}{{reasonSuffix}}. افتح الطلب لنقل هذه المنتجات أو إلغاء الطلب.' }
        },
        whatsapp: { text: {} },
        button: { type: 'url', label: VIEW_ORDER_LABEL, urlSuffix: 'orders/{{orderId}}' }
    },

    // Five placeholders, and `bodyParams` lists ALL FIVE — the WhatsApp template
    // therefore says exactly what the in-app, email and Telegram copy says, with
    // no sentence rewritten for the approved version. That is deliberate: five of
    // the customer templates DO diverge from their own copy because a placeholder
    // was left out of `bodyParams`, and each needed a hand-written substitute body
    // and a warning in the doc (see `api-doc/notifications/whatsapp-templates.md`).
    //
    // `{{customerName}}` and `{{actionLine}}` are new, and widening this template
    // from 3 params to 5 is a Meta Business Manager operation — the template must
    // be edited and re-approved in all five languages before out-of-window sends
    // work again. Approved by the project owner; the doc carries the checklist.
    //
    // `{{actionLine}}` is a whole sentence passed as a parameter, composed in the
    // recipient's language by the handler. It carries the one thing a vendor most
    // needs from this message — whether a booking is waiting on them to accept it,
    // which depends on their booking mode and so cannot be static copy.
    'booking.created': {
        base: {
            en: { subject: 'New booking', body: 'New booking #{{bookingNumber}} — {{serviceName}} for {{customerName}} on {{startDate}}. {{actionLine}}' },
            fr: { subject: 'Nouvelle réservation', body: 'Nouvelle réservation n°{{bookingNumber}} — {{serviceName}} pour {{customerName}} le {{startDate}}. {{actionLine}}' },
            pt: { subject: 'Nova reserva', body: 'Nova reserva nº{{bookingNumber}} — {{serviceName}} para {{customerName}} em {{startDate}}. {{actionLine}}' },
            es: { subject: 'Nueva reserva', body: 'Nueva reserva n.º{{bookingNumber}} — {{serviceName}} para {{customerName}} el {{startDate}}. {{actionLine}}' },
            ar: { subject: 'حجز جديد', body: 'حجز جديد رقم {{bookingNumber}} — {{serviceName}} لصالح {{customerName}} في {{startDate}}. {{actionLine}}' }
        },
        whatsapp: {
            text: {},
            template: {
                name: 'vendor_booking_created',
                bodyParams: ['{{bookingNumber}}', '{{serviceName}}', '{{customerName}}', '{{startDate}}', '{{actionLine}}']
            }
        },
        button: { type: 'url', label: VIEW_BOOKING_LABEL, urlSuffix: 'bookings/{{bookingId}}' }
    },

    'booking.cancelled': {
        base: {
            en: { subject: 'Booking cancelled', body: 'Booking #{{bookingNumber}} has been cancelled.' },
            fr: { subject: 'Réservation annulée', body: 'La réservation n°{{bookingNumber}} a été annulée.' },
            pt: { subject: 'Reserva cancelada', body: 'A reserva nº{{bookingNumber}} foi cancelada.' },
            es: { subject: 'Reserva cancelada', body: 'La reserva n.º{{bookingNumber}} ha sido cancelada.' },
            ar: { subject: 'تم إلغاء الحجز', body: 'تم إلغاء الحجز رقم {{bookingNumber}}.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_booking_cancelled', bodyParams: ['{{bookingNumber}}'] }
        },
        button: { type: 'url', label: VIEW_BOOKING_LABEL, urlSuffix: 'bookings/{{bookingId}}' }
    },

    /**
     * A customer moved a confirmed appointment to another open time (D-8): it applied at once, the shop is told.
     */
    'booking.rescheduled': {
        base: {
            en: { subject: "Booking moved by the customer", body: "{{customerName}} moved booking #{{bookingNumber}} ({{serviceName}}) from {{previousStartDate}} to {{startDate}}. It fits your published hours, so nothing to do." },
            fr: { subject: "Réservation déplacée par le client", body: "{{customerName}} a déplacé la réservation n°{{bookingNumber}} ({{serviceName}}) du {{previousStartDate}} au {{startDate}}. Le créneau respecte vos horaires publiés — rien à faire." },
            pt: { subject: "Reserva alterada pelo cliente", body: "{{customerName}} alterou a reserva nº{{bookingNumber}} ({{serviceName}}) de {{previousStartDate}} para {{startDate}}. Está dentro do seu horário publicado — não é preciso fazer nada." },
            es: { subject: "Reserva movida por el cliente", body: "{{customerName}} movió la reserva n.º{{bookingNumber}} ({{serviceName}}) del {{previousStartDate}} al {{startDate}}. Está dentro de tu horario publicado — no hace falta hacer nada." },
            ar: { subject: "نقل العميل الحجز", body: "نقل {{customerName}} الحجز رقم {{bookingNumber}} ({{serviceName}}) من {{previousStartDate}} إلى {{startDate}}. الموعد ضمن ساعات عملك المنشورة — لا حاجة لأي إجراء." }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_booking_rescheduled', bodyParams: ['{{customerName}}', '{{bookingNumber}}', '{{serviceName}}', '{{previousStartDate}}', '{{startDate}}'] }
        },
        button: { type: 'url', label: VIEW_BOOKING_LABEL, urlSuffix: 'bookings/{{bookingId}}' }
    },
    /**
     * A customer asked to move a booking of a service the shop approves by hand (D-8): the shop must answer.
     */
    'booking.reschedule_requested': {
        base: {
            en: { subject: "New time requested", body: "{{customerName}} asks to move booking #{{bookingNumber}} ({{serviceName}}) from {{previousStartDate}} to {{startDate}}. Accept or decline it before {{expiresDate}} — with no answer the original time stands." },
            fr: { subject: "Nouvel horaire demandé", body: "{{customerName}} demande de déplacer la réservation n°{{bookingNumber}} ({{serviceName}}) du {{previousStartDate}} au {{startDate}}. Acceptez ou refusez avant le {{expiresDate}} — sans réponse, l'horaire initial est maintenu." },
            pt: { subject: "Nova hora pedida", body: "{{customerName}} pede para alterar a reserva nº{{bookingNumber}} ({{serviceName}}) de {{previousStartDate}} para {{startDate}}. Aceite ou recuse antes de {{expiresDate}} — sem resposta, mantém-se a hora original." },
            es: { subject: "Nueva hora solicitada", body: "{{customerName}} pide mover la reserva n.º{{bookingNumber}} ({{serviceName}}) del {{previousStartDate}} al {{startDate}}. Acepta o rechaza antes del {{expiresDate}}; sin respuesta, se mantiene la hora original." },
            ar: { subject: "طلب موعد جديد", body: "يطلب {{customerName}} نقل الحجز رقم {{bookingNumber}} ({{serviceName}}) من {{previousStartDate}} إلى {{startDate}}. اقبل أو ارفض قبل {{expiresDate}} — وبدون رد يبقى الموعد الأصلي." }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_booking_reschedule_requested', bodyParams: ['{{customerName}}', '{{bookingNumber}}', '{{serviceName}}', '{{previousStartDate}}', '{{startDate}}', '{{expiresDate}}'] }
        },
        button: { type: 'url', label: VIEW_BOOKING_LABEL, urlSuffix: 'bookings/{{bookingId}}' }
    },
    /**
     * The customer accepted the shop's proposal of a new time (D-9).
     */
    'booking.reschedule_accepted': {
        base: {
            en: { subject: "New time accepted", body: "{{customerName}} accepted your new time for booking #{{bookingNumber}} ({{serviceName}}): it is now {{startDate}}." },
            fr: { subject: "Nouvel horaire accepté", body: "{{customerName}} a accepté votre nouvel horaire pour la réservation n°{{bookingNumber}} ({{serviceName}}) : elle est maintenant le {{startDate}}." },
            pt: { subject: "Nova hora aceite", body: "{{customerName}} aceitou a sua nova hora para a reserva nº{{bookingNumber}} ({{serviceName}}): passa a ser {{startDate}}." },
            es: { subject: "Nueva hora aceptada", body: "{{customerName}} aceptó tu nueva hora para la reserva n.º{{bookingNumber}} ({{serviceName}}): ahora es el {{startDate}}." },
            ar: { subject: "تم قبول الموعد الجديد", body: "قبل {{customerName}} موعدك الجديد للحجز رقم {{bookingNumber}} ({{serviceName}}): أصبح {{startDate}}." }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_booking_reschedule_accepted', bodyParams: ['{{customerName}}', '{{bookingNumber}}', '{{serviceName}}', '{{startDate}}'] }
        },
        button: { type: 'url', label: VIEW_BOOKING_LABEL, urlSuffix: 'bookings/{{bookingId}}' }
    },
    /**
     * The customer declined the shop's proposal of a new time (D-9). The decline waives the cancellation policy.
     */
    'booking.reschedule_declined': {
        base: {
            en: { subject: "New time declined", body: "{{customerName}} declined your new time for booking #{{bookingNumber}} ({{serviceName}}). The original time, {{startDate}}, stands — and they may now cancel with a full refund." },
            fr: { subject: "Nouvel horaire refusé", body: "{{customerName}} a refusé votre nouvel horaire pour la réservation n°{{bookingNumber}} ({{serviceName}}). L'horaire initial, le {{startDate}}, est maintenu — et le client peut désormais annuler avec un remboursement intégral." },
            pt: { subject: "Nova hora recusada", body: "{{customerName}} recusou a sua nova hora para a reserva nº{{bookingNumber}} ({{serviceName}}). Mantém-se a hora original, {{startDate}} — e o cliente pode agora cancelar com reembolso total." },
            es: { subject: "Nueva hora rechazada", body: "{{customerName}} rechazó tu nueva hora para la reserva n.º{{bookingNumber}} ({{serviceName}}). Se mantiene la hora original, el {{startDate}}, y ahora puede cancelar con reembolso completo." },
            ar: { subject: "تم رفض الموعد الجديد", body: "رفض {{customerName}} موعدك الجديد للحجز رقم {{bookingNumber}} ({{serviceName}}). يبقى الموعد الأصلي {{startDate}} — ويمكن للعميل الآن الإلغاء مع استرداد كامل." }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_booking_reschedule_declined', bodyParams: ['{{customerName}}', '{{bookingNumber}}', '{{serviceName}}', '{{startDate}}'] }
        },
        button: { type: 'url', label: VIEW_BOOKING_LABEL, urlSuffix: 'bookings/{{bookingId}}' }
    },
    /**
     * The customer used their one reminder on this appointment. No preference silences it: it is
     * someone else's action, capped at one (BOOKING-PARTY-REMINDER-PLAN D-5).
     */
    'booking.reminder': {
        base: {
            en: { subject: "Appointment reminder", body: "{{customerName}} sent you a reminder about booking #{{bookingNumber}} ({{serviceName}}) on {{startDate}}. Open the booking if anything has changed." },
            fr: { subject: "Rappel de rendez-vous", body: "{{customerName}} vous envoie un rappel pour la réservation n°{{bookingNumber}} ({{serviceName}}) du {{startDate}}. Ouvrez la réservation si quelque chose a changé." },
            pt: { subject: "Lembrete de agendamento", body: "{{customerName}} enviou-lhe um lembrete da reserva nº{{bookingNumber}} ({{serviceName}}) de {{startDate}}. Abra a reserva se algo tiver mudado." },
            es: { subject: "Recordatorio de cita", body: "{{customerName}} te envió un recordatorio de la reserva n.º{{bookingNumber}} ({{serviceName}}) del {{startDate}}. Abre la reserva si algo ha cambiado." },
            ar: { subject: "تذكير بموعد", body: "أرسل إليك {{customerName}} تذكيرًا بالحجز رقم {{bookingNumber}} ({{serviceName}}) في {{startDate}}. افتح الحجز إذا تغير شيء." }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_booking_reminder', bodyParams: ['{{customerName}}', '{{bookingNumber}}', '{{serviceName}}', '{{startDate}}'] }
        },
        button: { type: 'url', label: VIEW_BOOKING_LABEL, urlSuffix: 'bookings/{{bookingId}}' }
    },
    /**
     * The customer accepted the shop's proposed price, with or without a new time. Told on every
     * accept: the appointment is confirmed by it, so there is nothing left for the shop to do.
     */
    'booking.price_accepted': {
        base: {
            en: { subject: "Price accepted", body: "{{customerName}} accepted {{currency}} {{amountFormatted}} for booking #{{bookingNumber}} ({{serviceName}}) on {{startDate}}. The booking is confirmed at that price." },
            fr: { subject: "Prix accepté", body: "{{customerName}} a accepté {{currency}} {{amountFormatted}} pour la réservation n°{{bookingNumber}} ({{serviceName}}) du {{startDate}}. La réservation est confirmée à ce prix." },
            pt: { subject: "Preço aceite", body: "{{customerName}} aceitou {{currency}} {{amountFormatted}} para a reserva nº{{bookingNumber}} ({{serviceName}}) de {{startDate}}. A reserva está confirmada por esse preço." },
            es: { subject: "Precio aceptado", body: "{{customerName}} aceptó {{currency}} {{amountFormatted}} para la reserva n.º{{bookingNumber}} ({{serviceName}}) del {{startDate}}. La reserva está confirmada a ese precio." },
            ar: { subject: "تم قبول السعر", body: "قبل {{customerName}} مبلغ {{currency}} {{amountFormatted}} للحجز رقم {{bookingNumber}} ({{serviceName}}) في {{startDate}}. تم تأكيد الحجز بهذا السعر." }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_booking_price_accepted', bodyParams: ['{{customerName}}', '{{currency}}', '{{amountFormatted}}', '{{bookingNumber}}', '{{serviceName}}', '{{startDate}}'] }
        },
        button: { type: 'url', label: VIEW_BOOKING_LABEL, urlSuffix: 'bookings/{{bookingId}}' }
    },
    /** The customer declined the shop's proposed price. Nothing changed. */
    'booking.price_declined': {
        base: {
            en: { subject: "Price declined", body: "{{customerName}} declined {{currency}} {{amountFormatted}} for booking #{{bookingNumber}} ({{serviceName}}). The current price, {{currency}} {{currentFormatted}}, stands. Open the booking to see what you can do next." },
            fr: { subject: "Prix refusé", body: "{{customerName}} a refusé {{currency}} {{amountFormatted}} pour la réservation n°{{bookingNumber}} ({{serviceName}}). Le prix actuel, {{currency}} {{currentFormatted}}, est maintenu." },
            pt: { subject: "Preço recusado", body: "{{customerName}} recusou {{currency}} {{amountFormatted}} para a reserva nº{{bookingNumber}} ({{serviceName}}). Mantém-se o preço atual, {{currency}} {{currentFormatted}}." },
            es: { subject: "Precio rechazado", body: "{{customerName}} rechazó {{currency}} {{amountFormatted}} para la reserva n.º{{bookingNumber}} ({{serviceName}}). Se mantiene el precio actual, {{currency}} {{currentFormatted}}." },
            ar: { subject: "تم رفض السعر", body: "رفض {{customerName}} مبلغ {{currency}} {{amountFormatted}} للحجز رقم {{bookingNumber}} ({{serviceName}}). يبقى السعر الحالي {{currency}} {{currentFormatted}}." }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_booking_price_declined', bodyParams: ['{{customerName}}', '{{currency}}', '{{amountFormatted}}', '{{bookingNumber}}', '{{serviceName}}', '{{currentFormatted}}'] }
        },
        button: { type: 'url', label: VIEW_BOOKING_LABEL, urlSuffix: 'bookings/{{bookingId}}' }
    },

    'payment.received.partial': {
        base: {
            en: { subject: 'Partial payment received', body: 'You received a partial payment of {{currency}} {{amountFormatted}}.' },
            fr: { subject: 'Paiement partiel reçu', body: 'Vous avez reçu un paiement partiel de {{currency}} {{amountFormatted}}.' },
            pt: { subject: 'Pagamento parcial recebido', body: 'Você recebeu um pagamento parcial de {{currency}} {{amountFormatted}}.' },
            es: { subject: 'Pago parcial recibido', body: 'Has recibido un pago parcial de {{currency}} {{amountFormatted}}.' },
            ar: { subject: 'تم استلام دفعة جزئية', body: 'لقد استلمت دفعة جزئية بقيمة {{currency}} {{amountFormatted}}.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_payment_partial', bodyParams: ['{{currency}}', '{{amountFormatted}}'] }
        },
        button: { type: 'url', label: VIEW_ORDER_LABEL, urlSuffix: 'orders/{{orderId}}' }
    },

    'payment.received.full': {
        base: {
            en: { subject: 'Payment received', body: 'You received a full payment of {{currency}} {{amountFormatted}}.' },
            fr: { subject: 'Paiement reçu', body: 'Vous avez reçu un paiement complet de {{currency}} {{amountFormatted}}.' },
            pt: { subject: 'Pagamento recebido', body: 'Você recebeu o pagamento total de {{currency}} {{amountFormatted}}.' },
            es: { subject: 'Pago recibido', body: 'Has recibido el pago completo de {{currency}} {{amountFormatted}}.' },
            ar: { subject: 'تم استلام الدفعة', body: 'لقد استلمت دفعة كاملة بقيمة {{currency}} {{amountFormatted}}.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_payment_full', bodyParams: ['{{currency}}', '{{amountFormatted}}'] }
        },
        button: { type: 'url', label: VIEW_ORDER_LABEL, urlSuffix: 'orders/{{orderId}}' }
    },

    'storage.alert': {
        base: {
            en: { subject: 'Storage almost full', body: 'Your media storage is at {{percentUsed}}% ({{usageFormatted}} of {{limitFormatted}}). Free up space or upgrade your plan.' },
            fr: { subject: 'Stockage presque plein', body: 'Votre stockage multimédia est à {{percentUsed}}% ({{usageFormatted}} sur {{limitFormatted}}). Libérez de l\'espace ou améliorez votre forfait.' },
            pt: { subject: 'Armazenamento quase cheio', body: 'Seu armazenamento de mídia está em {{percentUsed}}% ({{usageFormatted}} de {{limitFormatted}}). Libere espaço ou atualize seu plano.' },
            es: { subject: 'Almacenamiento casi lleno', body: 'Tu almacenamiento multimedia está al {{percentUsed}}% ({{usageFormatted}} de {{limitFormatted}}). Libera espacio o mejora tu plan.' },
            ar: { subject: 'مساحة التخزين ممتلئة تقريبًا', body: 'مساحة تخزين الوسائط لديك عند {{percentUsed}}% ({{usageFormatted}} من {{limitFormatted}}). حرّر مساحة أو قم بترقية باقتك.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_storage_alert', bodyParams: ['{{percentUsed}}', '{{usageFormatted}}', '{{limitFormatted}}'] }
        },
        button: { type: 'url', label: MANAGE_STORAGE_LABEL, urlSuffix: 'settings/storage' }
    },

    'plan.expiring': {
        base: {
            en: { subject: 'Your plan is expiring soon', body: 'Your {{planCode}} plan expires in {{daysUntilExpiry}} day(s), on {{expiresDate}}. Renew or upgrade to avoid interruption.' },
            fr: { subject: 'Votre forfait expire bientôt', body: 'Votre forfait {{planCode}} expire dans {{daysUntilExpiry}} jour(s), le {{expiresDate}}. Renouvelez ou améliorez-le pour éviter toute interruption.' },
            pt: { subject: 'O seu plano expira em breve', body: 'O seu plano {{planCode}} expira em {{daysUntilExpiry}} dia(s), a {{expiresDate}}. Renove ou faça upgrade para evitar interrupções.' },
            es: { subject: 'Tu plan expira pronto', body: 'Tu plan {{planCode}} expira en {{daysUntilExpiry}} día(s), el {{expiresDate}}. Renuévalo o mejóralo para evitar interrupciones.' },
            ar: { subject: 'باقتك على وشك الانتهاء', body: 'تنتهي باقة {{planCode}} خلال {{daysUntilExpiry}} يوم/أيام، بتاريخ {{expiresDate}}. جدّدها أو قم بترقيتها لتجنب الانقطاع.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_plan_expiring', bodyParams: ['{{planCode}}', '{{daysUntilExpiry}}', '{{expiresDate}}'] }
        },
        button: PLAN_BUTTON
    },

    'plan.expired': {
        base: {
            en: { subject: 'Your plan has expired', body: 'Your {{expiredPlanCode}} plan has expired. You are now on the {{newPlanCode}} plan. Renew or upgrade anytime from your plan settings.' },
            fr: { subject: 'Votre forfait a expiré', body: 'Votre forfait {{expiredPlanCode}} a expiré. Vous êtes maintenant sur le forfait {{newPlanCode}}. Renouvelez ou améliorez à tout moment depuis vos paramètres de forfait.' },
            pt: { subject: 'O seu plano expirou', body: 'O seu plano {{expiredPlanCode}} expirou. Está agora no plano {{newPlanCode}}. Renove ou faça upgrade a qualquer momento nas definições do plano.' },
            es: { subject: 'Tu plan ha expirado', body: 'Tu plan {{expiredPlanCode}} ha expirado. Ahora estás en el plan {{newPlanCode}}. Renueva o mejora en cualquier momento desde la configuración de tu plan.' },
            ar: { subject: 'انتهت صلاحية باقتك', body: 'انتهت صلاحية باقة {{expiredPlanCode}}. أنت الآن على باقة {{newPlanCode}}. يمكنك التجديد أو الترقية في أي وقت من إعدادات باقتك.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_plan_expired', bodyParams: ['{{expiredPlanCode}}', '{{newPlanCode}}'] }
        },
        button: PLAN_BUTTON
    },

    // NOTE: the WhatsApp template names below (vendor_connection_*) still need to be
    // created and approved in Meta Business Manager before WhatsApp delivery will
    // actually succeed for these situations — in-app/email/telegram/push work today
    // regardless. Same bootstrapping step every new situation in this catalog needs.
    'connection.request_received': {
        base: {
            en: { subject: 'New connection request', body: '{{agencyName}} wants to connect with you as a delivery partner.' },
            fr: { subject: 'Nouvelle demande de connexion', body: '{{agencyName}} souhaite se connecter avec vous en tant que partenaire de livraison.' },
            pt: { subject: 'Novo pedido de conexão', body: '{{agencyName}} deseja se conectar com você como parceiro de entrega.' },
            es: { subject: 'Nueva solicitud de conexión', body: '{{agencyName}} quiere conectarse contigo como socio de entrega.' },
            ar: { subject: 'طلب اتصال جديد', body: 'ترغب {{agencyName}} في الاتصال بك كشريك توصيل.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_connection_request_received', bodyParams: ['{{agencyName}}'] }
        },
        button: { type: 'url', label: VIEW_CONNECTION_LABEL, urlSuffix: 'agency-connections/{{connectionId}}' }
    },

    'connection.approved': {
        base: {
            en: { subject: 'Connection approved', body: '{{agencyName}} approved your connection request. You can now select them as a delivery agency.' },
            fr: { subject: 'Connexion approuvée', body: '{{agencyName}} a approuvé votre demande de connexion. Vous pouvez maintenant la sélectionner comme agence de livraison.' },
            pt: { subject: 'Conexão aprovada', body: '{{agencyName}} aprovou seu pedido de conexão. Agora você pode selecioná-la como agência de entrega.' },
            es: { subject: 'Conexión aprobada', body: '{{agencyName}} aprobó tu solicitud de conexión. Ahora puedes seleccionarla como agencia de entrega.' },
            ar: { subject: 'تمت الموافقة على الاتصال', body: 'وافقت {{agencyName}} على طلب الاتصال الخاص بك. يمكنك الآن اختيارها كوكالة توصيل.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_connection_approved', bodyParams: ['{{agencyName}}'] }
        },
        button: { type: 'url', label: VIEW_CONNECTION_LABEL, urlSuffix: 'agency-connections/{{connectionId}}' }
    },

    'connection.rejected': {
        base: {
            en: { subject: 'Connection request rejected', body: '{{agencyName}} declined your connection request.' },
            fr: { subject: 'Demande de connexion refusée', body: '{{agencyName}} a refusé votre demande de connexion.' },
            pt: { subject: 'Pedido de conexão recusado', body: '{{agencyName}} recusou seu pedido de conexão.' },
            es: { subject: 'Solicitud de conexión rechazada', body: '{{agencyName}} rechazó tu solicitud de conexión.' },
            ar: { subject: 'تم رفض طلب الاتصال', body: 'رفضت {{agencyName}} طلب الاتصال الخاص بك.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_connection_rejected', bodyParams: ['{{agencyName}}'] }
        },
        button: { type: 'url', label: VIEW_CONNECTION_LABEL, urlSuffix: 'agency-connections/{{connectionId}}' }
    },

    'connection.reapproval_needed': {
        base: {
            en: { subject: 'Reapproval needed', body: '{{agencyName}} updated their policies. Reapprove your connection to keep your products active.' },
            fr: { subject: 'Réapprobation requise', body: '{{agencyName}} a mis à jour ses politiques. Réapprouvez votre connexion pour garder vos produits actifs.' },
            pt: { subject: 'Reaprovação necessária', body: '{{agencyName}} atualizou suas políticas. Reaprove sua conexão para manter seus produtos ativos.' },
            es: { subject: 'Reaprobación necesaria', body: '{{agencyName}} actualizó sus políticas. Vuelve a aprobar tu conexión para mantener tus productos activos.' },
            ar: { subject: 'الموافقة مطلوبة مرة أخرى', body: 'قامت {{agencyName}} بتحديث سياساتها. أعد الموافقة على اتصالك للحفاظ على نشاط منتجاتك.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_connection_reapproval_needed', bodyParams: ['{{agencyName}}'] }
        },
        button: { type: 'url', label: VIEW_CONNECTION_LABEL, urlSuffix: 'agency-connections/{{connectionId}}' }
    },

    'payout.requested': {
        base: {
            en: { subject: 'Payout request created', body: 'Your request to withdraw {{currency}} {{amountFormatted}} was created. Track its progress under Tickets.' },
            fr: { subject: 'Demande de paiement créée', body: 'Votre demande de retrait de {{currency}} {{amountFormatted}} a été créée. Suivez son avancement dans Tickets.' },
            pt: { subject: 'Pedido de pagamento criado', body: 'Seu pedido de retirada de {{currency}} {{amountFormatted}} foi criado. Acompanhe o progresso em Chamados.' },
            es: { subject: 'Solicitud de pago creada', body: 'Tu solicitud de retiro de {{currency}} {{amountFormatted}} fue creada. Sigue su progreso en Tickets.' },
            ar: { subject: 'تم إنشاء طلب السحب', body: 'تم إنشاء طلبك لسحب {{currency}} {{amountFormatted}}. تابع التقدم ضمن التذاكر.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_payout_requested', bodyParams: ['{{currency}}', '{{amountFormatted}}'] }
        },
        button: { type: 'url', label: VIEW_TICKET_LABEL, urlSuffix: 'tickets/{{ticketId}}' }
    },

    'payout.paid': {
        base: {
            en: { subject: 'Payout paid', body: 'Your payout of {{currency}} {{amountFormatted}} has been paid.' },
            fr: { subject: 'Paiement effectué', body: 'Votre paiement de {{currency}} {{amountFormatted}} a été effectué.' },
            pt: { subject: 'Pagamento efetuado', body: 'Seu pagamento de {{currency}} {{amountFormatted}} foi efetuado.' },
            es: { subject: 'Pago realizado', body: 'Tu pago de {{currency}} {{amountFormatted}} ha sido realizado.' },
            ar: { subject: 'تم الدفع', body: 'تم دفع مبلغ {{currency}} {{amountFormatted}} الخاص بك.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_payout_paid', bodyParams: ['{{currency}}', '{{amountFormatted}}'] }
        },
        button: { type: 'url', label: VIEW_TICKET_LABEL, urlSuffix: 'tickets/{{ticketId}}' }
    },

    'payout.rejected': {
        base: {
            en: { subject: 'Payout request rejected', body: 'Your request to withdraw {{currency}} {{amountFormatted}} was rejected. See Tickets for the reason.' },
            fr: { subject: 'Demande de paiement refusée', body: 'Votre demande de retrait de {{currency}} {{amountFormatted}} a été refusée. Voir Tickets pour le motif.' },
            pt: { subject: 'Pedido de pagamento rejeitado', body: 'Seu pedido de retirada de {{currency}} {{amountFormatted}} foi rejeitado. Veja o motivo em Chamados.' },
            es: { subject: 'Solicitud de pago rechazada', body: 'Tu solicitud de retiro de {{currency}} {{amountFormatted}} fue rechazada. Consulta el motivo en Tickets.' },
            ar: { subject: 'تم رفض طلب السحب', body: 'تم رفض طلبك لسحب {{currency}} {{amountFormatted}}. راجع السبب ضمن التذاكر.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_payout_rejected', bodyParams: ['{{currency}}', '{{amountFormatted}}'] }
        },
        button: { type: 'url', label: VIEW_TICKET_LABEL, urlSuffix: 'tickets/{{ticketId}}' }
    },

    /**
     * ⭐ **The gateway did not complete the transfer.** Published since the payout-execution
     * work and consumed by nothing on any of the three stacks until now.
     *
     * It is the only one of the four payout outcomes where silence freezes money. A
     * *rejected* payout returns the amount to the available balance; this leaves it held in
     * `requested_balance`, so the vendor cannot request again (one open request per owner) and
     * an administrator has to retry the send or reject it.
     *
     * Three rules the copy obeys, each load-bearing:
     *
     *   - ⚠ **Not terminal — must not read as "rejected".** The request is still open and the
     *     same send will be retried. `payout-request.service.ts` states it in its own ticket
     *     note: *"The funds remain held — retry the transfer or reject the request to return
     *     them."*
     *   - ⚠ **Do not invite a second request.** It answers 409, which the vendor reads as the
     *     app breaking on top of their money being stuck.
     *   - ⚠ **The gateway's `reason` is not relayed.** Provider-sourced text that can name the
     *     provider and its codes; it is on the ticket for whoever retries.
     */
    'payout.transfer_failed': {
        base: {
            en: { subject: 'Problem paying out {{currency}} {{amountFormatted}}', body: 'We hit a problem sending your {{currency}} {{amountFormatted}}. The money is safe and still reserved for this payout — our team is on it and will retry. Nothing is needed from you; see Tickets for progress.' },
            fr: { subject: 'Problème de versement de {{currency}} {{amountFormatted}}', body: 'Nous avons rencontré un problème en envoyant vos {{currency}} {{amountFormatted}}. L\'argent est en sécurité et toujours réservé pour ce paiement — notre équipe s\'en occupe et fera une nouvelle tentative. Rien n\'est requis de votre part ; suivez l\'avancement dans Tickets.' },
            pt: { subject: 'Problema ao pagar {{currency}} {{amountFormatted}}', body: 'Tivemos um problema ao enviar os seus {{currency}} {{amountFormatted}}. O dinheiro está seguro e continua reservado para este pagamento — a nossa equipa está a tratar disso e vai tentar de novo. Não precisa de fazer nada; acompanhe em Chamados.' },
            es: { subject: 'Problema al pagar {{currency}} {{amountFormatted}}', body: 'Tuvimos un problema al enviar tus {{currency}} {{amountFormatted}}. El dinero está seguro y sigue reservado para este pago — nuestro equipo se está ocupando y lo reintentará. No necesitas hacer nada; consulta el progreso en Tickets.' },
            ar: { subject: 'مشكلة في تحويل {{currency}} {{amountFormatted}}', body: 'واجهنا مشكلة في إرسال مبلغ {{currency}} {{amountFormatted}}. المال آمن ولا يزال محفوظًا لهذا التحويل — فريقنا يعمل على ذلك وسيعيد المحاولة. لا حاجة لأي إجراء منك؛ تابع التقدم ضمن التذاكر.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_payout_transfer_failed', bodyParams: ['{{currency}}', '{{amountFormatted}}'] }
        },
        button: { type: 'url', label: VIEW_TICKET_LABEL, urlSuffix: 'tickets/{{ticketId}}' }
    },

    // A delivery agency declined a shipment. The specific reason + note live on
    // the order view (like payout.rejected points to Tickets), so this copy just
    // alerts + deep-links — no need to localize the fixed reason codes.
    'shipment.rejected': {
        base: {
            en: { subject: 'Delivery declined', body: '{{agencyName}} declined delivery of order #{{orderNumber}}. Open the order to assign another delivery agency.' },
            fr: { subject: 'Livraison refusée', body: '{{agencyName}} a refusé la livraison de la commande n°{{orderNumber}}. Ouvrez la commande pour choisir une autre agence de livraison.' },
            pt: { subject: 'Entrega recusada', body: '{{agencyName}} recusou a entrega do pedido nº{{orderNumber}}. Abra o pedido para atribuir outra agência de entrega.' },
            es: { subject: 'Entrega rechazada', body: '{{agencyName}} rechazó la entrega del pedido n.º{{orderNumber}}. Abre el pedido para asignar otra agencia de entrega.' },
            ar: { subject: 'تم رفض التوصيل', body: 'رفضت {{agencyName}} توصيل الطلب رقم {{orderNumber}}. افتح الطلب لتعيين وكالة توصيل أخرى.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_shipment_rejected', bodyParams: ['{{agencyName}}', '{{orderNumber}}'] }
        },
        button: { type: 'url', label: VIEW_ORDER_LABEL, urlSuffix: 'orders/{{orderId}}' }
    },

    // ─── Agency-warehoused stock ─────────────────────────────────────────────
    // On a SKU an agency warehouses, `variant.stock` moves only with both
    // signatures. Every body names both the old and the new quantity: the decision
    // is "is 90 right, or is 120?", and copy carrying only the new figure makes the
    // vendor go and look up the old one before it can answer.
    'storage.stock_request.received': {
        base: {
            en: { subject: 'Stock change to approve', body: '{{agencyName}} counted {{requestedQuantity}} of {{productTitle}} ({{sku}}) in their warehouse, against the {{quantityBefore}} on record. Approve or reject the change.' },
            fr: { subject: 'Modification de stock à approuver', body: '{{agencyName}} a compté {{requestedQuantity}} unités de {{productTitle}} ({{sku}}) dans son entrepôt, contre {{quantityBefore}} enregistrées. Approuvez ou refusez la modification.' },
            pt: { subject: 'Alteração de stock para aprovar', body: '{{agencyName}} contou {{requestedQuantity}} de {{productTitle}} ({{sku}}) no armazém, contra as {{quantityBefore}} registadas. Aprove ou recuse a alteração.' },
            es: { subject: 'Cambio de stock para aprobar', body: '{{agencyName}} contó {{requestedQuantity}} de {{productTitle}} ({{sku}}) en su almacén, frente a las {{quantityBefore}} registradas. Aprueba o rechaza el cambio.' },
            ar: { subject: 'تغيير في المخزون بحاجة إلى موافقة', body: 'أحصى {{agencyName}} عدد {{requestedQuantity}} من {{productTitle}} ({{sku}}) في المستودع، مقابل {{quantityBefore}} المسجّلة. وافق على التغيير أو ارفضه.' }
        },
        whatsapp: {
            text: {},
            template: {
                name: 'vendor_storage_stock_request_received',
                bodyParams: ['{{agencyName}}', '{{requestedQuantity}}', '{{productTitle}}', '{{sku}}', '{{quantityBefore}}']
            }
        },
        button: STOCK_REQUEST_BUTTON
    },

    'storage.stock_request.approved': {
        base: {
            en: { subject: 'Stock change approved', body: '{{agencyName}} approved your stock change for {{productTitle}} ({{sku}}). It now reads {{requestedQuantity}}.' },
            fr: { subject: 'Modification de stock approuvée', body: '{{agencyName}} a approuvé votre modification de stock pour {{productTitle}} ({{sku}}). Le stock est maintenant de {{requestedQuantity}}.' },
            pt: { subject: 'Alteração de stock aprovada', body: '{{agencyName}} aprovou a sua alteração de stock para {{productTitle}} ({{sku}}). Passou a ser {{requestedQuantity}}.' },
            es: { subject: 'Cambio de stock aprobado', body: '{{agencyName}} aprobó tu cambio de stock para {{productTitle}} ({{sku}}). Ahora es {{requestedQuantity}}.' },
            ar: { subject: 'تمت الموافقة على تغيير المخزون', body: 'وافق {{agencyName}} على تغيير المخزون الذي طلبته لـ {{productTitle}} ({{sku}}). أصبح الآن {{requestedQuantity}}.' }
        },
        whatsapp: {
            text: {},
            template: {
                name: 'vendor_storage_stock_request_approved',
                bodyParams: ['{{agencyName}}', '{{productTitle}}', '{{sku}}', '{{requestedQuantity}}']
            }
        },
        button: STOCK_REQUEST_BUTTON
    },

    'storage.stock_request.rejected': {
        base: {
            en: { subject: 'Stock change rejected', body: '{{agencyName}} rejected your stock change for {{productTitle}} ({{sku}}). It stays at {{quantityBefore}}.' },
            fr: { subject: 'Modification de stock refusée', body: '{{agencyName}} a refusé votre modification de stock pour {{productTitle}} ({{sku}}). Le stock reste à {{quantityBefore}}.' },
            pt: { subject: 'Alteração de stock recusada', body: '{{agencyName}} recusou a sua alteração de stock para {{productTitle}} ({{sku}}). Mantém-se em {{quantityBefore}}.' },
            es: { subject: 'Cambio de stock rechazado', body: '{{agencyName}} rechazó tu cambio de stock para {{productTitle}} ({{sku}}). Se mantiene en {{quantityBefore}}.' },
            ar: { subject: 'تم رفض تغيير المخزون', body: 'رفض {{agencyName}} تغيير المخزون الذي طلبته لـ {{productTitle}} ({{sku}}). سيبقى عند {{quantityBefore}}.' }
        },
        whatsapp: {
            text: {},
            template: {
                name: 'vendor_storage_stock_request_rejected',
                bodyParams: ['{{agencyName}}', '{{productTitle}}', '{{sku}}', '{{quantityBefore}}']
            }
        },
        button: STOCK_REQUEST_BUTTON
    },

    // The next three are the agency acting alone on a product it warehouses. There
    // is nothing for the vendor to approve — where the goods sit and whether the rent
    // was paid are the agency's own business — but the vendor must not learn about a
    // suspension by noticing the product missing from their storefront.
    'storage.depot_changed': {
        base: {
            en: { subject: 'Pickup location changed', body: '{{agencyName}} moved {{productTitle}} to a different warehouse{{locationSuffix}}. Collection now happens from there.' },
            fr: { subject: 'Lieu de retrait modifié', body: '{{agencyName}} a déplacé {{productTitle}} vers un autre entrepôt{{locationSuffix}}. Le retrait s\'y fait désormais.' },
            pt: { subject: 'Local de recolha alterado', body: '{{agencyName}} moveu {{productTitle}} para outro armazém{{locationSuffix}}. A recolha passa a ser feita aí.' },
            es: { subject: 'Lugar de recogida cambiado', body: '{{agencyName}} movió {{productTitle}} a otro almacén{{locationSuffix}}. La recogida se hace ahora desde allí.' },
            ar: { subject: 'تم تغيير مكان الاستلام', body: 'نقل {{agencyName}} المنتج {{productTitle}} إلى مستودع آخر{{locationSuffix}}. سيتم الاستلام من هناك الآن.' }
        },
        whatsapp: {
            text: {},
            template: {
                name: 'vendor_storage_depot_changed',
                bodyParams: ['{{agencyName}}', '{{productTitle}}', '{{locationSuffix}}']
            }
        },
        button: PRODUCT_BUTTON
    },

    // Says WHY (the agency's note) rather than leaving the vendor to guess, and says
    // plainly that customers can no longer buy it — that is the consequence they will
    // otherwise discover from their sales figures.
    'storage.product_suspended': {
        base: {
            en: { subject: 'Product suspended by your storage agency', body: '{{agencyName}} suspended {{productTitle}}, so customers can no longer buy it.{{noteSuffix}} Contact them to resolve it.' },
            fr: { subject: 'Produit suspendu par votre agence de stockage', body: '{{agencyName}} a suspendu {{productTitle}} ; les clients ne peuvent plus l\'acheter.{{noteSuffix}} Contactez l\'agence pour régler la situation.' },
            pt: { subject: 'Produto suspenso pela sua agência de armazenamento', body: '{{agencyName}} suspendeu {{productTitle}}, pelo que os clientes já não o podem comprar.{{noteSuffix}} Contacte a agência para resolver.' },
            es: { subject: 'Producto suspendido por tu agencia de almacenamiento', body: '{{agencyName}} suspendió {{productTitle}}, por lo que los clientes ya no pueden comprarlo.{{noteSuffix}} Contáctala para resolverlo.' },
            ar: { subject: 'تم تعليق المنتج من قبل وكالة التخزين', body: 'علّق {{agencyName}} المنتج {{productTitle}}، لذا لم يعد بإمكان العملاء شراؤه.{{noteSuffix}} تواصل معهم لحل المسألة.' }
        },
        whatsapp: {
            text: {},
            template: {
                name: 'vendor_storage_product_suspended',
                bodyParams: ['{{agencyName}}', '{{productTitle}}', '{{noteSuffix}}']
            }
        },
        button: PRODUCT_BUTTON
    },

    'storage.product_unsuspended': {
        base: {
            en: { subject: 'Product back on sale', body: '{{agencyName}} lifted the suspension on {{productTitle}}. It is available to customers again.' },
            fr: { subject: 'Produit de nouveau en vente', body: '{{agencyName}} a levé la suspension de {{productTitle}}. Il est de nouveau disponible pour les clients.' },
            pt: { subject: 'Produto de novo à venda', body: '{{agencyName}} levantou a suspensão de {{productTitle}}. Está de novo disponível para os clientes.' },
            es: { subject: 'Producto de nuevo en venta', body: '{{agencyName}} levantó la suspensión de {{productTitle}}. Vuelve a estar disponible para los clientes.' },
            ar: { subject: 'المنتج معروض للبيع مرة أخرى', body: 'رفع {{agencyName}} التعليق عن {{productTitle}}. أصبح متاحًا للعملاء مرة أخرى.' }
        },
        whatsapp: {
            text: {},
            template: {
                name: 'vendor_storage_product_unsuspended',
                bodyParams: ['{{agencyName}}', '{{productTitle}}']
            }
        },
        button: PRODUCT_BUTTON
    },

    // ─── COD limits (2026-10-02) ─────────────────────────────────────────────
    // Auto-redirect held a COD shipment back. The force-push ("dispatch anyway") and the
    // change-agency actions both live on the order detail, hence orders/{{orderId}}.
    'shipment.cod_limit_held': {
        base: {
            en: { subject: 'COD shipment held back', body: 'Order #{{orderNumber}}: a cash-on-delivery shipment of {{currency}} {{amountFormatted}} was not sent to {{agencyName}} because {{limitReason}}. Open the order to dispatch it anyway or choose another agency.' },
            fr: { subject: 'Expédition à paiement à la livraison en attente', body: 'Commande n°{{orderNumber}} : une expédition à paiement à la livraison de {{currency}} {{amountFormatted}} n\'a pas été envoyée à {{agencyName}} car {{limitReason}}. Ouvrez la commande pour l\'expédier quand même ou choisir une autre agence.' },
            pt: { subject: 'Envio com pagamento na entrega retido', body: 'Pedido nº{{orderNumber}}: um envio com pagamento na entrega de {{currency}} {{amountFormatted}} não foi enviado para {{agencyName}} porque {{limitReason}}. Abra o pedido para o despachar mesmo assim ou escolher outra agência.' },
            es: { subject: 'Envío contra reembolso retenido', body: 'Pedido n.º{{orderNumber}}: un envío contra reembolso de {{currency}} {{amountFormatted}} no se envió a {{agencyName}} porque {{limitReason}}. Abre el pedido para despacharlo de todos modos o elegir otra agencia.' },
            ar: { subject: 'تم تعليق شحنة الدفع عند الاستلام', body: 'الطلب رقم {{orderNumber}}: لم تُرسل شحنة دفع عند الاستلام بقيمة {{currency}} {{amountFormatted}} إلى {{agencyName}} لأن {{limitReason}}. افتح الطلب لإرسالها على أي حال أو لاختيار وكالة أخرى.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_shipment_cod_limit_held', bodyParams: ['{{orderNumber}}', '{{currency}}', '{{amountFormatted}}', '{{agencyName}}', '{{limitReason}}'] }
        },
        button: { type: 'url', label: VIEW_ORDER_LABEL, urlSuffix: 'orders/{{orderId}}' }
    },

    // ─── Delivery-fee proposals (2026-10-02) ──────────────────────────────────
    // Named after the AGENCY even when its agent raised it: the vendor contracts with the
    // agency, which is accountable for the fee. Approve / reject live on the order detail.
    'delivery_fee_proposal.received': {
        base: {
            en: { subject: 'Delivery fee change to review', body: '{{agencyName}} proposes a delivery fee of {{currency}} {{proposedFeeFormatted}} instead of {{currency}} {{feeBeforeFormatted}} for order #{{orderNumber}}. Approve or reject it from the order — pickup waits for your answer.' },
            fr: { subject: 'Modification des frais de livraison à examiner', body: '{{agencyName}} propose des frais de livraison de {{currency}} {{proposedFeeFormatted}} au lieu de {{currency}} {{feeBeforeFormatted}} pour la commande n°{{orderNumber}}. Acceptez ou refusez depuis la commande — l\'enlèvement attend votre réponse.' },
            pt: { subject: 'Alteração da taxa de entrega para rever', body: '{{agencyName}} propõe uma taxa de entrega de {{currency}} {{proposedFeeFormatted}} em vez de {{currency}} {{feeBeforeFormatted}} para o pedido nº{{orderNumber}}. Aprove ou recuse a partir do pedido — a recolha aguarda a sua resposta.' },
            es: { subject: 'Cambio de tarifa de envío por revisar', body: '{{agencyName}} propone una tarifa de envío de {{currency}} {{proposedFeeFormatted}} en lugar de {{currency}} {{feeBeforeFormatted}} para el pedido n.º{{orderNumber}}. Apruébala o recházala desde el pedido — la recogida espera tu respuesta.' },
            ar: { subject: 'تعديل رسوم التوصيل بانتظار مراجعتك', body: 'تقترح {{agencyName}} رسوم توصيل قدرها {{currency}} {{proposedFeeFormatted}} بدلًا من {{currency}} {{feeBeforeFormatted}} للطلب رقم {{orderNumber}}. وافق أو ارفض من صفحة الطلب — الاستلام بانتظار ردّك.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_delivery_fee_proposal_received', bodyParams: ['{{agencyName}}', '{{currency}}', '{{proposedFeeFormatted}}', '{{feeBeforeFormatted}}', '{{orderNumber}}'] }
        },
        button: { type: 'url', label: REVIEW_DELIVERY_FEE_LABEL, urlSuffix: 'orders/{{orderId}}' }
    },

    'delivery_fee_proposal.edited': {
        base: {
            en: { subject: 'Proposed delivery fee changed', body: '{{agencyName}} changed its proposed delivery fee for order #{{orderNumber}} to {{currency}} {{proposedFeeFormatted}} (it was {{currency}} {{previousFeeFormatted}}). Review the new amount from the order.' },
            fr: { subject: 'Frais de livraison proposés modifiés', body: '{{agencyName}} a modifié les frais de livraison proposés pour la commande n°{{orderNumber}} : {{currency}} {{proposedFeeFormatted}} (au lieu de {{currency}} {{previousFeeFormatted}}). Examinez le nouveau montant depuis la commande.' },
            pt: { subject: 'Taxa de entrega proposta alterada', body: '{{agencyName}} alterou a taxa de entrega proposta para o pedido nº{{orderNumber}} para {{currency}} {{proposedFeeFormatted}} (era {{currency}} {{previousFeeFormatted}}). Reveja o novo valor a partir do pedido.' },
            es: { subject: 'Tarifa de envío propuesta modificada', body: '{{agencyName}} cambió la tarifa de envío propuesta para el pedido n.º{{orderNumber}} a {{currency}} {{proposedFeeFormatted}} (era {{currency}} {{previousFeeFormatted}}). Revisa el nuevo importe desde el pedido.' },
            ar: { subject: 'تم تعديل رسوم التوصيل المقترحة', body: 'عدّلت {{agencyName}} رسوم التوصيل المقترحة للطلب رقم {{orderNumber}} إلى {{currency}} {{proposedFeeFormatted}} (كانت {{currency}} {{previousFeeFormatted}}). راجع المبلغ الجديد من صفحة الطلب.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_delivery_fee_proposal_edited', bodyParams: ['{{agencyName}}', '{{orderNumber}}', '{{currency}}', '{{proposedFeeFormatted}}', '{{previousFeeFormatted}}'] }
        },
        button: { type: 'url', label: REVIEW_DELIVERY_FEE_LABEL, urlSuffix: 'orders/{{orderId}}' }
    },

    'delivery_fee_proposal.withdrawn': {
        base: {
            en: { subject: 'Delivery fee proposal withdrawn', body: 'The delivery fee change proposed by {{agencyName}} for order #{{orderNumber}} was withdrawn. Nothing for you to answer; the current delivery fee is unchanged.' },
            fr: { subject: 'Proposition de frais de livraison retirée', body: 'La modification des frais de livraison proposée par {{agencyName}} pour la commande n°{{orderNumber}} a été retirée. Vous n\'avez rien à répondre ; les frais de livraison actuels restent inchangés.' },
            pt: { subject: 'Proposta de taxa de entrega retirada', body: 'A alteração da taxa de entrega proposta por {{agencyName}} para o pedido nº{{orderNumber}} foi retirada. Não precisa de responder; a taxa de entrega atual mantém-se.' },
            es: { subject: 'Propuesta de tarifa de envío retirada', body: 'El cambio de tarifa de envío propuesto por {{agencyName}} para el pedido n.º{{orderNumber}} fue retirado. No tienes nada que responder; la tarifa de envío actual no cambia.' },
            ar: { subject: 'تم سحب اقتراح رسوم التوصيل', body: 'تم سحب تعديل رسوم التوصيل الذي اقترحته {{agencyName}} للطلب رقم {{orderNumber}}. لا حاجة لأي ردّ؛ تبقى رسوم التوصيل الحالية دون تغيير.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_delivery_fee_proposal_withdrawn', bodyParams: ['{{agencyName}}', '{{orderNumber}}'] }
        },
        button: { type: 'url', label: VIEW_ORDER_LABEL, urlSuffix: 'orders/{{orderId}}' }
    },

    // ADR-A11 (D-10): the vendor moved a customer-paid parcel to an agency that costs more, and
    // the customer declined to pay the difference — the vendor covers it. Money: deducted from the
    // vendor's net on this order. (A vendor who covered it themselves is not told: they did it.)
    'delivery_fee_proposal.customer_declined': {
        base: {
            en: { subject: 'You cover a delivery difference', body: 'The customer declined to pay the higher delivery fee after you changed the delivery company for order #{{orderNumber}}. The difference of {{currency}} {{differenceFormatted}} is deducted from your earnings on this order.' },
            fr: { subject: 'Vous prenez en charge une différence de livraison', body: 'Le client a refusé de payer les frais de livraison plus élevés après votre changement de société de livraison pour la commande n°{{orderNumber}}. La différence de {{currency}} {{differenceFormatted}} est déduite de vos gains sur cette commande.' },
            pt: { subject: 'Cobre uma diferença de entrega', body: 'O cliente recusou pagar a taxa de entrega mais alta depois de mudar a empresa de entregas do pedido nº{{orderNumber}}. A diferença de {{currency}} {{differenceFormatted}} é deduzida dos seus ganhos neste pedido.' },
            es: { subject: 'Cubres una diferencia de envío', body: 'El cliente rechazó pagar la tarifa de envío más alta tras cambiar la empresa de envíos del pedido n.º{{orderNumber}}. La diferencia de {{currency}} {{differenceFormatted}} se descuenta de tus ganancias en este pedido.' },
            ar: { subject: 'تتحمل فرق رسوم التوصيل', body: 'رفض العميل دفع رسوم التوصيل الأعلى بعد تغييرك لشركة التوصيل للطلب رقم {{orderNumber}}. يُخصم الفرق البالغ {{currency}} {{differenceFormatted}} من أرباحك على هذا الطلب.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_delivery_fee_customer_declined', bodyParams: ['{{orderNumber}}', '{{currency}}', '{{differenceFormatted}}'] }
        },
        button: { type: 'url', label: VIEW_ORDER_LABEL, urlSuffix: 'orders/{{orderId}}' }
    },

    // 2026-10-14 — the VENDOR proposed a delivery fee to the agency (on a vendor-paid parcel), and
    // the agency (or its agent) answered. Approved: the fee already applies to the shipment.
    'delivery_fee_proposal.agency_approved': {
        base: {
            en: { subject: 'Your delivery fee was accepted', body: '{{agencyName}} accepted the delivery fee you proposed, {{currency}} {{proposedFeeFormatted}}, for order #{{orderNumber}}. It now applies to this shipment.' },
            fr: { subject: 'Vos frais de livraison ont été acceptés', body: '{{agencyName}} a accepté les frais de livraison que vous avez proposés, {{currency}} {{proposedFeeFormatted}}, pour la commande n°{{orderNumber}}. Ils s\'appliquent désormais à cette expédition.' },
            pt: { subject: 'A sua taxa de entrega foi aceite', body: '{{agencyName}} aceitou a taxa de entrega que propôs, {{currency}} {{proposedFeeFormatted}}, para o pedido nº{{orderNumber}}. Passa a aplicar-se a esta remessa.' },
            es: { subject: 'Tu tarifa de envío fue aceptada', body: '{{agencyName}} aceptó la tarifa de envío que propusiste, {{currency}} {{proposedFeeFormatted}}, para el pedido n.º{{orderNumber}}. Ya se aplica a este envío.' },
            ar: { subject: 'تم قبول رسوم التوصيل التي اقترحتها', body: 'قبلت {{agencyName}} رسوم التوصيل التي اقترحتها، {{currency}} {{proposedFeeFormatted}}، للطلب رقم {{orderNumber}}. أصبحت تُطبَّق الآن على هذه الشحنة.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_delivery_fee_proposal_agency_approved', bodyParams: ['{{agencyName}}', '{{currency}}', '{{proposedFeeFormatted}}', '{{orderNumber}}'] }
        },
        button: { type: 'url', label: VIEW_ORDER_LABEL, urlSuffix: 'orders/{{orderId}}' }
    },

    'delivery_fee_proposal.agency_rejected': {
        base: {
            en: { subject: 'Your delivery fee was declined', body: '{{agencyName}} declined the delivery fee you proposed, {{currency}} {{proposedFeeFormatted}}, for order #{{orderNumber}}; the fee stays {{currency}} {{feeBeforeFormatted}}. {{noteLine}}' },
            fr: { subject: 'Vos frais de livraison ont été refusés', body: '{{agencyName}} a refusé les frais de livraison que vous avez proposés, {{currency}} {{proposedFeeFormatted}}, pour la commande n°{{orderNumber}} ; les frais restent de {{currency}} {{feeBeforeFormatted}}. {{noteLine}}' },
            pt: { subject: 'A sua taxa de entrega foi recusada', body: '{{agencyName}} recusou a taxa de entrega que propôs, {{currency}} {{proposedFeeFormatted}}, para o pedido nº{{orderNumber}}; a taxa mantém-se em {{currency}} {{feeBeforeFormatted}}. {{noteLine}}' },
            es: { subject: 'Tu tarifa de envío fue rechazada', body: '{{agencyName}} rechazó la tarifa de envío que propusiste, {{currency}} {{proposedFeeFormatted}}, para el pedido n.º{{orderNumber}}; la tarifa sigue siendo {{currency}} {{feeBeforeFormatted}}. {{noteLine}}' },
            ar: { subject: 'تم رفض رسوم التوصيل التي اقترحتها', body: 'رفضت {{agencyName}} رسوم التوصيل التي اقترحتها، {{currency}} {{proposedFeeFormatted}}، للطلب رقم {{orderNumber}}؛ تبقى الرسوم {{currency}} {{feeBeforeFormatted}}. {{noteLine}}' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_delivery_fee_proposal_agency_rejected', bodyParams: ['{{agencyName}}', '{{currency}}', '{{proposedFeeFormatted}}', '{{orderNumber}}', '{{feeBeforeFormatted}}'] }
        },
        button: { type: 'url', label: VIEW_ORDER_LABEL, urlSuffix: 'orders/{{orderId}}' }
    },

    // ─── Role closure (ADR-A10) ──────────────────────────────────────────────

    /** An administrator asked to close this shop. Ungated — see the model's note. */
    'account.closure_requested': {
        base: closureRequestedBase(CLOSURE_SUBJECT.vendor),
        whatsapp: {
            text: {},
            template: { name: 'vendor_account_closure_requested', bodyParams: ['{{reason}}', '{{expiresAt}}'] }
        },
        button: CLOSURE_BUTTON
    },

    /** The connected AGENCY closed its account, so the connection ended. */
    'connection.ended_by_closure': {
        base: {
            en: { subject: 'Connection ended', body: '{{agencyName}} closed their account on Wi-Mall, so your connection with them has ended.' },
            fr: { subject: 'Connexion terminée', body: '{{agencyName}} a fermé son compte sur Wi-Mall : votre connexion avec cette agence a donc pris fin.' },
            pt: { subject: 'Conexão terminada', body: '{{agencyName}} encerrou a sua conta na Wi-Mall, por isso a sua conexão com esta agência terminou.' },
            es: { subject: 'Conexión finalizada', body: '{{agencyName}} cerró su cuenta en Wi-Mall, así que tu conexión con esta agencia ha finalizado.' },
            ar: { subject: 'انتهى الاتصال', body: 'أغلقت {{agencyName}} حسابها على Wi-Mall، لذا انتهى اتصالك بها.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_connection_ended_closure', bodyParams: ['{{agencyName}}'] }
        },
        button: { type: 'url', label: VIEW_CONNECTION_LABEL, urlSuffix: 'agency-connections/{{connectionId}}' }
    },

    // ─── Service listings (SERVICE-LISTINGS-PLAN § C-5, 2026-11-07) ─────────────
    // A PROVIDER's listings. Ungated: each is about whether customers can reach the business at
    // all, which is not a notification a provider should be able to mute and then miss.
    // `{{suspensionReason}}` and `{{rejectionReasons}}` are whole sentences the handler writes in
    // the vendor's language, so each is one template parameter and never empty.

    'listing.approved': {
        base: {
            en: { subject: 'Listing approved', body: 'Your service listing {{listingTitle}} was approved and is now visible to customers.' },
            fr: { subject: 'Annonce approuvée', body: 'Votre annonce de service {{listingTitle}} a été approuvée et est maintenant visible par les clients.' },
            pt: { subject: 'Anúncio aprovado', body: 'O seu anúncio de serviço {{listingTitle}} foi aprovado e já está visível para os clientes.' },
            es: { subject: 'Anuncio aprobado', body: 'Tu anuncio de servicio {{listingTitle}} fue aprobado y ya es visible para los clientes.' },
            ar: { subject: 'تمت الموافقة على الإعلان', body: 'تمت الموافقة على إعلان الخدمة {{listingTitle}} وأصبح الآن مرئيًا للعملاء.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_listing_approved', bodyParams: ['{{listingTitle}}'] }
        },
        button: LISTING_BUTTON
    },

    'listing.rejected': {
        base: {
            en: { subject: 'Listing not approved', body: 'Your service listing {{listingTitle}} was not approved. {{rejectionReasons}} Edit it and submit it again.' },
            fr: { subject: 'Annonce non approuvée', body: 'Votre annonce de service {{listingTitle}} n\'a pas été approuvée. {{rejectionReasons}} Modifiez-la puis soumettez-la à nouveau.' },
            pt: { subject: 'Anúncio não aprovado', body: 'O seu anúncio de serviço {{listingTitle}} não foi aprovado. {{rejectionReasons}} Edite-o e submeta-o de novo.' },
            es: { subject: 'Anuncio no aprobado', body: 'Tu anuncio de servicio {{listingTitle}} no fue aprobado. {{rejectionReasons}} Edítalo y vuelve a enviarlo.' },
            ar: { subject: 'لم تتم الموافقة على الإعلان', body: 'لم تتم الموافقة على إعلان الخدمة {{listingTitle}}. {{rejectionReasons}} عدّله ثم أرسله مرة أخرى.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_listing_rejected', bodyParams: ['{{listingTitle}}', '{{rejectionReasons}}'] }
        },
        button: LISTING_BUTTON
    },

    'listing.suspended': {
        base: {
            en: { subject: 'Listing paused', body: 'New customers can no longer reach your service listing {{listingTitle}}. {{suspensionReason}}' },
            fr: { subject: 'Annonce en pause', body: 'Les nouveaux clients ne peuvent plus joindre votre annonce de service {{listingTitle}}. {{suspensionReason}}' },
            pt: { subject: 'Anúncio em pausa', body: 'Os novos clientes já não conseguem contactar o seu anúncio de serviço {{listingTitle}}. {{suspensionReason}}' },
            es: { subject: 'Anuncio en pausa', body: 'Los nuevos clientes ya no pueden contactar tu anuncio de servicio {{listingTitle}}. {{suspensionReason}}' },
            ar: { subject: 'الإعلان متوقف مؤقتًا', body: 'لم يعد بإمكان العملاء الجدد التواصل عبر إعلان الخدمة {{listingTitle}}. {{suspensionReason}}' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_listing_suspended', bodyParams: ['{{listingTitle}}', '{{suspensionReason}}'] }
        },
        button: LISTING_BUTTON
    },

    'listing.resumed': {
        base: {
            en: { subject: 'Listing live again', body: 'Your service listing {{listingTitle}} is live again. New customers can see it and contact you.' },
            fr: { subject: 'Annonce de nouveau en ligne', body: 'Votre annonce de service {{listingTitle}} est de nouveau en ligne. Les nouveaux clients peuvent la voir et vous contacter.' },
            pt: { subject: 'Anúncio de novo ativo', body: 'O seu anúncio de serviço {{listingTitle}} está de novo ativo. Os novos clientes podem vê-lo e contactá-lo.' },
            es: { subject: 'Anuncio activo de nuevo', body: 'Tu anuncio de servicio {{listingTitle}} vuelve a estar activo. Los nuevos clientes pueden verlo y contactarte.' },
            ar: { subject: 'الإعلان نشط من جديد', body: 'أصبح إعلان الخدمة {{listingTitle}} نشطًا من جديد. يمكن للعملاء الجدد رؤيته والتواصل معك.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_listing_resumed', bodyParams: ['{{listingTitle}}'] }
        },
        button: LISTING_BUTTON
    },

    'listing.video_unavailable': {
        base: {
            en: { subject: 'Location video unavailable', body: 'A customer could not watch the location video of {{listingTitle}}: YouTube says it is private or deleted. You were not charged. Edit the listing to give a new link.' },
            fr: { subject: 'Vidéo d\'accès indisponible', body: 'Un client n\'a pas pu regarder la vidéo d\'accès de {{listingTitle}} : YouTube indique qu\'elle est privée ou supprimée. Vous n\'avez pas été débité. Modifiez l\'annonce pour donner un nouveau lien.' },
            pt: { subject: 'Vídeo de localização indisponível', body: 'Um cliente não conseguiu ver o vídeo de localização de {{listingTitle}}: o YouTube diz que é privado ou foi eliminado. Não lhe foi cobrado nada. Edite o anúncio para dar um novo link.' },
            es: { subject: 'Vídeo de ubicación no disponible', body: 'Un cliente no pudo ver el vídeo de ubicación de {{listingTitle}}: YouTube indica que es privado o se eliminó. No se te cobró. Edita el anuncio para dar un nuevo enlace.' },
            ar: { subject: 'فيديو الموقع غير متاح', body: 'لم يتمكن أحد العملاء من مشاهدة فيديو الموقع الخاص بـ {{listingTitle}}: يشير YouTube إلى أنه خاص أو محذوف. لم يتم خصم أي رصيد منك. عدّل الإعلان لإضافة رابط جديد.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'vendor_listing_video_unavailable', bodyParams: ['{{listingTitle}}'] }
        },
        button: LISTING_BUTTON
    },

    // A customer's review of a provider's listing went public (2026-11-08, owner RS-8 / RS-11).
    // In-window only on WhatsApp — see VENDOR_IN_WINDOW_ONLY_SITUATIONS. The provider reads the
    // review on the listing's page in the dashboard (RS-12); there is no reply (RS-8).
    'listing.review_published': {
        base: {
            en: { subject: 'New review', body: 'A customer rated {{listingTitle}} {{rating}} out of 5. Open the listing to read the review.' },
            fr: { subject: 'Nouvel avis', body: 'Un client a noté {{listingTitle}} {{rating}} sur 5. Ouvrez l\'annonce pour lire son avis.' },
            pt: { subject: 'Nova avaliação', body: 'Um cliente avaliou {{listingTitle}} com {{rating}} de 5. Abra o anúncio para ler a avaliação.' },
            es: { subject: 'Nueva reseña', body: 'Un cliente valoró {{listingTitle}} con {{rating}} de 5. Abre el anuncio para leer la reseña.' },
            ar: { subject: 'تقييم جديد', body: 'قيّم أحد العملاء {{listingTitle}} بـ {{rating}} من 5. افتح الإعلان لقراءة التقييم.' }
        },
        whatsapp: { text: {} },
        button: LISTING_BUTTON
    },

    // Team accounts (owner decision 2026-12-23) — the OWNER's notice; in-window only on WhatsApp.
    'team.invitation_accepted': {
        base: TEAM_INVITATION_ACCEPTED_BASE,
        whatsapp: { text: {} },
        button: TEAM_BUTTON
    },
    'team.invitation_declined': {
        base: TEAM_INVITATION_DECLINED_BASE,
        whatsapp: { text: {} },
        button: TEAM_BUTTON
    }
};

// ─── Rendering helpers ───────────────────────────────────────────────────────

/**
 * Fail fast if any situation is missing a base translation for a supported
 * language. Called at notification consumer startup so a missing translation
 * surfaces immediately rather than at send time.
 */
export function assertCatalogComplete(): void {
    for (const situation of Object.keys(NOTIFICATION_CATALOG) as NotificationType[]) {
        const hasTemplate = NOTIFICATION_CATALOG[situation].whatsapp.template !== undefined;
        if (hasTemplate === VENDOR_IN_WINDOW_ONLY_SITUATIONS.has(situation)) {
            throw createAppError(
                ERROR_CODES.CONFIG_NOTIFICATION_CATALOG_INCOMPLETE,
                500,
                hasTemplate
                    ? `'${situation}' is listed as in-window-only but names a template`
                    : `'${situation}' has no WhatsApp template and is not listed in VENDOR_IN_WINDOW_ONLY_SITUATIONS — out of window it would reach nobody`
            );
        }
        for (const lang of SUPPORTED_LANGUAGES) {
            if (!NOTIFICATION_CATALOG[situation].base[lang]) {
                throw createAppError(
                    ERROR_CODES.CONFIG_NOTIFICATION_CATALOG_INCOMPLETE,
                    500,
                    `Missing '${lang}' base copy for notification situation '${situation}'`
                );
            }
        }
    }
}

/** Pick a language's text, falling back to the default language. */
function pickLang<T>(map: Partial<Record<Language, T>>, lang: Language): T | undefined {
    return map[lang] ?? map[DEFAULT_LANGUAGE];
}

/** Render the in-app (base) title/message for a situation in the given language. */
export function renderInApp(
    situation: NotificationType,
    lang: Language,
    ctx: RenderContext
): { title: string; message: string } {
    const base = pickLang(NOTIFICATION_CATALOG[situation].base, lang)!;
    return {
        title: renderTemplate(base.subject, ctx),
        message: renderTemplate(base.body, ctx)
    };
}

/**
 * Render a secondary-channel's text in the given language, applying the
 * channel + language override over the language's base.
 */
export function renderChannelText(
    situation: NotificationType,
    channel: 'email' | 'telegram' | 'whatsapp',
    lang: Language,
    ctx: RenderContext
): ChannelText {
    const entry = NOTIFICATION_CATALOG[situation];
    const base = pickLang(entry.base, lang)!;

    const overrideMap =
        channel === 'email'
            ? entry.email
            : channel === 'telegram'
                ? entry.telegram
                : entry.whatsapp.text;

    const override = overrideMap ? pickLang(overrideMap, lang) : undefined;

    return {
        subject: renderTemplate(override?.subject ?? base.subject, ctx),
        body: renderTemplate(override?.body ?? base.body, ctx)
    };
}

/** The Meta template name for a situation — `null` for an in-window-only one (see above). */
export function whatsAppTemplateName(situation: NotificationType): string | null {
    return NOTIFICATION_CATALOG[situation].whatsapp.template?.name ?? null;
}

/** Render the ordered WhatsApp template body parameters for a situation. */
export function renderWhatsAppTemplateParams(
    situation: NotificationType,
    lang: Language,
    ctx: RenderContext
): string[] {
    const tpl = NOTIFICATION_CATALOG[situation].whatsapp.template;
    if (!tpl) return [];
    const inApp = renderInApp(situation, lang, ctx);
    const merged: RenderContext = { ...ctx, title: inApp.title, message: inApp.message };
    return tpl.bodyParams.map(param => renderTemplate(param, merged));
}

/**
 * Resolve a situation's action button into a localized label + absolute URL.
 * Returns null when the situation has no button or no base URL is configured.
 */
export function renderButton(
    situation: NotificationType,
    lang: Language,
    ctx: RenderContext,
    baseUrl: string | undefined
): { label: string; url: string; urlSuffix: string } | null {
    const button = NOTIFICATION_CATALOG[situation].button;
    if (!button) return null;

    const urlSuffix = renderTemplate(button.urlSuffix, ctx);
    const label = button.label[lang] ?? button.label[DEFAULT_LANGUAGE];
    const trimmedBase = baseUrl ? baseUrl.replace(/\/+$/, '') : '';
    const url = trimmedBase ? `${trimmedBase}/${urlSuffix}` : urlSuffix;

    return { label, url, urlSuffix };
}
