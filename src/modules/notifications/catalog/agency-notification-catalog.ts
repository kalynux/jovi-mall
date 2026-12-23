import { AgencyNotificationType } from '../models/agency-notification.model';
import type { ContractTransition, StatusRequestState, TermsProposalState } from '../../agents';
import { renderTemplate, RenderContext } from './message-renderer';
import { Language, DEFAULT_LANGUAGE, SUPPORTED_LANGUAGES } from './notification-i18n';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import {
    ChannelText,
    SituationMessages,
    ButtonDef,
    closureRequestedBase,
    CLOSURE_SUBJECT,
    CLOSURE_BUTTON,
    TEAM_BUTTON,
    TEAM_INVITATION_ACCEPTED_BASE,
    TEAM_INVITATION_DECLINED_BASE
} from './notification-catalog';

/**
 * Agency Notification Message Catalog (localized)
 *
 * Agency-facing counterpart to notification-catalog.ts. Same shape and
 * rendering rules (see that file's doc comment) — copy here is written from
 * the AGENCY's point of view (e.g. "{{vendorName}} wants to connect with
 * you"), which is why it can't just reuse the vendor catalog's entries even
 * though the underlying connection.* / payout.* situations are shared.
 *
 * Translations are maintained for: en, fr, pt, es, ar.
 */

// ─── Shared button label sets ────────────────────────────────────────────────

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

const VIEW_SHIPMENT_LABEL: Record<Language, string> = {
    en: 'View shipment',
    fr: 'Voir l\'expédition',
    pt: 'Ver remessa',
    es: 'Ver envío',
    ar: 'عرض الشحنة'
};

const CONNECTION_BUTTON: ButtonDef = {
    type: 'url',
    label: VIEW_CONNECTION_LABEL,
    urlSuffix: 'vendor-connections/{{connectionId}}'
};

const VIEW_AGENT_REQUEST_LABEL: Record<Language, string> = {
    en: 'View request',
    fr: 'Voir la demande',
    pt: 'Ver pedido',
    es: 'Ver solicitud',
    ar: 'عرض الطلب'
};

/** Points at the agent roster, not at vendor-connections — a different relationship. */
const AGENT_CONTRACT_BUTTON: ButtonDef = {
    type: 'url',
    label: VIEW_AGENT_REQUEST_LABEL,
    urlSuffix: 'agents/{{contractId}}'
};

/**
 * What an agent is proposing to do to their contract with this agency. The
 * agent-catalog twin of this table says the same things in the second person
 * ("end your contract"); here the agent is the subject, so the copy is written
 * about them.
 *
 * Substituted into a localized body, which is why it is a table and not the raw
 * enum — see the equivalent note in agent-notification-catalog.ts. All seven
 * transitions are covered even though only `pause`, `reactivate` and
 * `deactivate` can currently arrive pending; the authority matrix may change and
 * must not leave a missing key behind when it does.
 */
export const AGENT_CONTRACT_TRANSITION_LABEL: Record<
    ContractTransition,
    Record<Language, string>
> = {
    approve: {
        en: 'approve the contract',
        fr: 'approuver le contrat',
        pt: 'aprovar o contrato',
        es: 'aprobar el contrato',
        ar: 'الموافقة على العقد'
    },
    reject: {
        en: 'decline the contract',
        fr: 'refuser le contrat',
        pt: 'recusar o contrato',
        es: 'rechazar el contrato',
        ar: 'رفض العقد'
    },
    withdraw: {
        en: 'withdraw their request',
        fr: 'retirer sa demande',
        pt: 'retirar o seu pedido',
        es: 'retirar su solicitud',
        ar: 'سحب طلبه'
    },
    pause: {
        en: 'pause their contract',
        fr: 'suspendre temporairement son contrat',
        pt: 'pausar o seu contrato',
        es: 'pausar su contrato',
        ar: 'إيقاف عقده مؤقتًا'
    },
    suspend: {
        en: 'suspend their contract',
        fr: 'suspendre son contrat',
        pt: 'suspender o seu contrato',
        es: 'suspender su contrato',
        ar: 'تعليق عقده'
    },
    reactivate: {
        en: 'reactivate their contract',
        fr: 'réactiver son contrat',
        pt: 'reativar o seu contrato',
        es: 'reactivar su contrato',
        ar: 'إعادة تفعيل عقده'
    },
    deactivate: {
        en: 'leave your agency',
        fr: 'quitter votre agence',
        pt: 'sair da sua agência',
        es: 'dejar tu agencia',
        ar: 'مغادرة وكالتك'
    }
};

/**
 * How a pending request ended. `pending` is present only to satisfy the union —
 * a resolution notification is never emitted for it.
 */
export const AGENT_CONTRACT_RESOLUTION_LABEL: Record<
    StatusRequestState,
    Record<Language, string>
> = {
    pending: { en: 'pending', fr: 'en attente', pt: 'pendente', es: 'pendiente', ar: 'قيد الانتظار' },
    approved: { en: 'approved', fr: 'approuvée', pt: 'aprovado', es: 'aprobada', ar: 'تمت الموافقة عليه' },
    rejected: { en: 'declined', fr: 'refusée', pt: 'recusado', es: 'rechazada', ar: 'مرفوض' },
    cancelled: { en: 'cancelled', fr: 'annulée', pt: 'cancelado', es: 'cancelada', ar: 'ملغى' }
};

/**
 * How a terms proposal ended — the twin of the agent catalog's map, and a
 * separate table from the one above because the two state unions differ: a
 * proposal is `accepted` (not `approved`) and can be `superseded`.
 */
export const AGENT_TERMS_PROPOSAL_RESOLUTION_LABEL: Record<
    TermsProposalState,
    Record<Language, string>
> = {
    pending: { en: 'pending', fr: 'en attente', pt: 'pendente', es: 'pendiente', ar: 'قيد الانتظار' },
    accepted: { en: 'accepted', fr: 'acceptée', pt: 'aceite', es: 'aceptada', ar: 'مقبول' },
    rejected: { en: 'declined', fr: 'refusée', pt: 'recusada', es: 'rechazada', ar: 'مرفوض' },
    withdrawn: { en: 'withdrawn', fr: 'retirée', pt: 'retirada', es: 'retirada', ar: 'مسحوب' },
    // Not "cancelled" — the negotiation continued with a counter-offer.
    superseded: {
        en: 'replaced by a counter-offer',
        fr: 'remplacée par une contre-proposition',
        pt: 'substituída por uma contraproposta',
        es: 'reemplazada por una contrapropuesta',
        ar: 'استُبدل بعرض مضاد'
    }
};

const TICKET_BUTTON: ButtonDef = {
    type: 'url',
    label: VIEW_TICKET_LABEL,
    urlSuffix: 'tickets/{{ticketId}}'
};

const SHIPMENT_BUTTON: ButtonDef = {
    type: 'url',
    label: VIEW_SHIPMENT_LABEL,
    urlSuffix: 'shipments/{{shipmentId}}'
};

const REVIEW_DEPOSIT_LABEL: Record<Language, string> = {
    en: 'Review deposit',
    fr: 'Examiner le dépôt',
    pt: 'Rever depósito',
    es: 'Revisar depósito',
    ar: 'مراجعة الإيداع'
};

const DEPOSIT_BUTTON: ButtonDef = {
    type: 'url',
    label: REVIEW_DEPOSIT_LABEL,
    urlSuffix: 'cod/deposits/{{depositId}}'
};

const MANAGE_PLAN_LABEL: Record<Language, string> = {
    en: 'Manage plan',
    fr: 'Gérer le forfait',
    pt: 'Gerir plano',
    es: 'Gestionar plan',
    ar: 'إدارة الباقة'
};

const PLAN_BUTTON: ButtonDef = {
    type: 'url',
    label: MANAGE_PLAN_LABEL,
    urlSuffix: 'plans'
};

const MANAGE_STORAGE_LABEL: Record<Language, string> = {
    en: 'Manage storage',
    fr: 'Gérer le stockage',
    pt: 'Gerir armazenamento',
    es: 'Gestionar almacenamiento',
    ar: 'إدارة التخزين'
};

const STORAGE_BUTTON: ButtonDef = {
    type: 'url',
    label: MANAGE_STORAGE_LABEL,
    urlSuffix: 'settings/storage'
};

const REVIEW_STOCK_CHANGE_LABEL: Record<Language, string> = {
    en: 'Review stock change',
    fr: 'Examiner la modification de stock',
    pt: 'Revisar alteração de stock',
    es: 'Revisar cambio de stock',
    ar: 'مراجعة تغيير المخزون'
};

/**
 * Points at the stock-request inbox, NOT at `settings/storage` — that one is the
 * media-file quota screen. Two unrelated things called "storage" is exactly why the
 * aggregate types are separate too (`stock_request` vs `storage`).
 */
const STOCK_REQUEST_BUTTON: ButtonDef = {
    type: 'url',
    label: REVIEW_STOCK_CHANGE_LABEL,
    urlSuffix: 'stock-requests/{{requestId}}'
};


// ─── COD limits + delivery-fee proposals (2026-10-02) ───────────────────────

const VIEW_COD_LIMIT_LABEL: Record<Language, string> = {
    en: 'View COD limit',
    fr: 'Voir la limite',
    pt: 'Ver limite COD',
    es: 'Ver límite COD',
    ar: 'عرض حدّ الدفع'
};

/**
 * ⭐ NEW deep-link label (2026-10-02): the agency's COD-limit gauge
 * (`GET /api/agency/cod/limit`). No id — an agency has exactly one limit.
 */
const COD_LIMIT_BUTTON: ButtonDef = {
    type: 'url',
    label: VIEW_COD_LIMIT_LABEL,
    urlSuffix: 'cod/limit'
};

/** Which limit a vendor's forced dispatch went past — `{{limitReason}}` on `shipment.cod_limit.forced`. */
export const AGENCY_COD_FORCE_REASON = {
    agency_limit: {
        en: 'your cash-on-delivery limit',
        fr: 'votre limite de paiement à la livraison',
        pt: 'o seu limite de pagamento na entrega',
        es: 'tu límite de contra reembolso',
        ar: 'حدّك للدفع عند الاستلام'
    },
    vendor_terms: {
        en: 'their own limit on cash held by one agency',
        fr: 'son propre plafond d\'argent détenu par une agence',
        pt: 'o limite próprio do vendedor para dinheiro detido por uma agência',
        es: 'el límite propio del vendedor de efectivo en manos de una agencia',
        ar: 'حدّ البائع للنقد الذي تحتفظ به وكالة واحدة'
    }
} as const;

/** A vendor's new COD terms in one clause — `{{termsLine}}` on `connection.cod_terms_changed`. */
export const AGENCY_VENDOR_COD_TERMS_LINE = {
    disabled: {
        en: 'it no longer accepts cash on delivery',
        fr: 'il n\'accepte plus le paiement à la livraison',
        pt: 'deixou de aceitar pagamento na entrega',
        es: 'ya no acepta contra reembolso',
        ar: 'لم يعد يقبل الدفع عند الاستلام'
    },
    noCap: {
        en: 'cash on delivery accepted, with no limit on how much one agency may hold',
        fr: 'paiement à la livraison accepté, sans plafond par agence',
        pt: 'pagamento na entrega aceite, sem limite por agência',
        es: 'contra reembolso aceptado, sin límite por agencia',
        ar: 'الدفع عند الاستلام مقبول، دون حدّ لكل وكالة'
    },
    cap: {
        en: 'cash on delivery accepted, at most {{currency}} {{capFormatted}} of its cash held by one agency',
        fr: 'paiement à la livraison accepté, au plus {{currency}} {{capFormatted}} de son argent détenu par une agence',
        pt: 'pagamento na entrega aceite, no máximo {{currency}} {{capFormatted}} do seu dinheiro detido por uma agência',
        es: 'contra reembolso aceptado, como máximo {{currency}} {{capFormatted}} de su dinero en manos de una agencia',
        ar: 'الدفع عند الاستلام مقبول، بحدّ أقصى {{currency}} {{capFormatted}} من أمواله لدى وكالة واحدة'
    }
} as const;

// ─── Catalog ─────────────────────────────────────────────────────────────────

// NOTE: the WhatsApp template names below (agency_*) still need to be created
// and approved in Meta Business Manager before WhatsApp delivery will actually
// succeed for these situations — in-app/email/telegram/push work today
// regardless. Same bootstrapping step every new situation in this catalog needs.
/**
 * The agency stack's entry shape: `SituationMessages` with the template OPTIONAL — but only for a
 * situation listed in `AGENCY_IN_WINDOW_ONLY_SITUATIONS`, which `assertAgencyCatalogComplete`
 * enforces both ways. The vendor stack's rule (`VendorSituationMessages`), brought here on
 * 2026-12-23 for the first agency situation with no Meta template.
 *
 * ⛔ Never name a template that was not submitted just to fill the field: a named template that
 * Meta does not hold is a refused send, recorded as a delivery error, reaching nobody.
 */
export interface AgencySituationMessages extends Omit<SituationMessages, 'whatsapp'> {
    whatsapp: Omit<SituationMessages['whatsapp'], 'template'> & { template?: SituationMessages['whatsapp']['template'] };
}

/**
 * Situations with no WhatsApp template — inside Meta's 24-hour window they go by WhatsApp text;
 * outside it they skip WhatsApp, and in-app, push, email and Telegram still carry them.
 */
export const AGENCY_IN_WINDOW_ONLY_SITUATIONS: ReadonlySet<AgencyNotificationType> = new Set<AgencyNotificationType>([
    // Owner decision 2026-12-23: the invitee answered a team invitation — no Meta template.
    'team.invitation_accepted',
    'team.invitation_declined',
]);

export const AGENCY_NOTIFICATION_CATALOG: Record<AgencyNotificationType, AgencySituationMessages> = {
    'connection.request_received': {
        base: {
            en: { subject: 'New connection request', body: '{{vendorName}} wants to connect with you as their delivery partner.' },
            fr: { subject: 'Nouvelle demande de connexion', body: '{{vendorName}} souhaite se connecter avec vous en tant que partenaire de livraison.' },
            pt: { subject: 'Novo pedido de conexão', body: '{{vendorName}} deseja se conectar com você como parceiro de entrega.' },
            es: { subject: 'Nueva solicitud de conexión', body: '{{vendorName}} quiere conectarse contigo como socio de entrega.' },
            ar: { subject: 'طلب اتصال جديد', body: 'ترغب {{vendorName}} في الاتصال بك كشريك توصيل.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_connection_request_received', bodyParams: ['{{vendorName}}'] }
        },
        button: CONNECTION_BUTTON
    },

    'connection.approved': {
        base: {
            en: { subject: 'Connection approved', body: '{{vendorName}} approved your connection request. You can now deliver for them.' },
            fr: { subject: 'Connexion approuvée', body: '{{vendorName}} a approuvé votre demande de connexion. Vous pouvez maintenant livrer pour eux.' },
            pt: { subject: 'Conexão aprovada', body: '{{vendorName}} aprovou seu pedido de conexão. Agora você pode entregar para eles.' },
            es: { subject: 'Conexión aprobada', body: '{{vendorName}} aprobó tu solicitud de conexión. Ahora puedes entregar para ellos.' },
            ar: { subject: 'تمت الموافقة على الاتصال', body: 'وافقت {{vendorName}} على طلب الاتصال الخاص بك. يمكنك الآن التوصيل لهم.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_connection_approved', bodyParams: ['{{vendorName}}'] }
        },
        button: CONNECTION_BUTTON
    },

    'connection.rejected': {
        base: {
            en: { subject: 'Connection request declined', body: '{{vendorName}} declined your connection request.' },
            fr: { subject: 'Demande de connexion refusée', body: '{{vendorName}} a refusé votre demande de connexion.' },
            pt: { subject: 'Pedido de conexão recusado', body: '{{vendorName}} recusou seu pedido de conexão.' },
            es: { subject: 'Solicitud de conexión rechazada', body: '{{vendorName}} rechazó tu solicitud de conexión.' },
            ar: { subject: 'تم رفض طلب الاتصال', body: 'رفضت {{vendorName}} طلب الاتصال الخاص بك.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_connection_rejected', bodyParams: ['{{vendorName}}'] }
        },
        button: CONNECTION_BUTTON
    },

    'connection.reapproval_needed': {
        base: {
            en: { subject: 'Reapproval needed', body: '{{vendorName}} updated their policies. Reapprove your connection to keep delivering for them.' },
            fr: { subject: 'Réapprobation requise', body: '{{vendorName}} a mis à jour ses politiques. Réapprouvez votre connexion pour continuer à livrer pour eux.' },
            pt: { subject: 'Reaprovação necessária', body: '{{vendorName}} atualizou suas políticas. Reaprove sua conexão para continuar entregando para eles.' },
            es: { subject: 'Reaprobación necesaria', body: '{{vendorName}} actualizó sus políticas. Vuelve a aprobar tu conexión para seguir entregando para ellos.' },
            ar: { subject: 'الموافقة مطلوبة مرة أخرى', body: 'قامت {{vendorName}} بتحديث سياساتها. أعد الموافقة على اتصالك لمواصلة التوصيل لهم.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_connection_reapproval_needed', bodyParams: ['{{vendorName}}'] }
        },
        button: CONNECTION_BUTTON
    },

    'agent_contract.request_received': {
        base: {
            en: { subject: 'New agent application', body: '{{agentName}} applied to deliver for you. Review the application to approve or decline it.' },
            fr: { subject: 'Nouvelle candidature d\'agent', body: '{{agentName}} a postulé pour livrer pour vous. Consultez la candidature pour l\'approuver ou la refuser.' },
            pt: { subject: 'Nova candidatura de agente', body: '{{agentName}} candidatou-se para fazer entregas para si. Veja a candidatura para a aprovar ou recusar.' },
            es: { subject: 'Nueva solicitud de agente', body: '{{agentName}} se postuló para hacer entregas para ti. Revisa la solicitud para aprobarla o rechazarla.' },
            ar: { subject: 'طلب انضمام جديد من وكيل', body: 'تقدّم {{agentName}} للتوصيل لصالحك. راجع الطلب للموافقة عليه أو رفضه.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_agent_contract_request_received', bodyParams: ['{{agentName}}'] }
        },
        button: AGENT_CONTRACT_BUTTON
    },

    'agent_contract.approved': {
        base: {
            en: { subject: 'Agent accepted', body: '{{agentName}} accepted your request. They can now receive delivery offers from you.' },
            fr: { subject: 'Agent accepté', body: '{{agentName}} a accepté votre demande. Vous pouvez désormais lui envoyer des offres de livraison.' },
            pt: { subject: 'Agente aceitou', body: '{{agentName}} aceitou o seu pedido. Já pode receber as suas ofertas de entrega.' },
            es: { subject: 'Agente aceptó', body: '{{agentName}} aceptó tu solicitud. Ya puede recibir tus ofertas de entrega.' },
            ar: { subject: 'قبل الوكيل الطلب', body: 'قبلت {{agentName}} طلبك. يمكنها الآن تلقي عروض التوصيل منك.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_agent_contract_approved', bodyParams: ['{{agentName}}'] }
        },
        button: AGENT_CONTRACT_BUTTON
    },

    'agent_contract.rejected': {
        base: {
            en: { subject: 'Agent declined', body: '{{agentName}} declined your request.' },
            fr: { subject: 'Agent a refusé', body: '{{agentName}} a refusé votre demande.' },
            pt: { subject: 'Agente recusou', body: '{{agentName}} recusou o seu pedido.' },
            es: { subject: 'Agente rechazó', body: '{{agentName}} rechazó tu solicitud.' },
            ar: { subject: 'رفض الوكيل الطلب', body: 'رفضت {{agentName}} طلبك.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_agent_contract_rejected', bodyParams: ['{{agentName}}'] }
        },
        button: AGENT_CONTRACT_BUTTON
    },

    'agent_contract.status_request_raised': {
        base: {
            en: { subject: 'Contract change needs your answer', body: '{{agentName}} wants to {{transitionLabel}}. It does not take effect until you answer — open the request to approve or decline it.' },
            fr: { subject: 'Un changement de contrat attend votre réponse', body: '{{agentName}} souhaite {{transitionLabel}}. Cela ne prend pas effet tant que vous n\'avez pas répondu — ouvrez la demande pour l\'approuver ou la refuser.' },
            pt: { subject: 'Uma alteração ao contrato aguarda a sua resposta', body: '{{agentName}} pretende {{transitionLabel}}. Só produz efeito depois de responder — abra o pedido para o aprovar ou recusar.' },
            es: { subject: 'Un cambio de contrato espera tu respuesta', body: '{{agentName}} quiere {{transitionLabel}}. No surte efecto hasta que respondas — abre la solicitud para aprobarla o rechazarla.' },
            ar: { subject: 'تغيير في العقد بانتظار ردّك', body: 'يرغب {{agentName}} في {{transitionLabel}}. لن يسري ذلك حتى تردّ — افتح الطلب للموافقة عليه أو رفضه.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_agent_contract_status_request_raised', bodyParams: ['{{agentName}}', '{{transitionLabel}}'] }
        },
        button: AGENT_CONTRACT_BUTTON
    },

    /**
     * Deliberately NEUTRAL about whose request it was — see the twin note in
     * agent-notification-catalog.ts. This one situation covers both the agent
     * answering a request this agency raised and the agent withdrawing one this
     * agency was waiting on, and only the second makes "your request" false.
     */
    'agent_contract.status_request_resolved': {
        base: {
            en: { subject: 'Contract request {{resolutionLabel}}', body: 'The request for {{agentName}} to {{transitionLabel}} was {{resolutionLabel}}.' },
            fr: { subject: 'Demande de contrat {{resolutionLabel}}', body: 'La demande pour que {{agentName}} puisse {{transitionLabel}} a été {{resolutionLabel}}.' },
            pt: { subject: 'Pedido de contrato {{resolutionLabel}}', body: 'O pedido para que {{agentName}} possa {{transitionLabel}} foi {{resolutionLabel}}.' },
            es: { subject: 'Solicitud de contrato {{resolutionLabel}}', body: 'La solicitud para que {{agentName}} pueda {{transitionLabel}} fue {{resolutionLabel}}.' },
            ar: { subject: 'طلب العقد: {{resolutionLabel}}', body: 'الطلب بأن يقوم {{agentName}} بـ{{transitionLabel}} {{resolutionLabel}}.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_agent_contract_status_request_resolved', bodyParams: ['{{agentName}}', '{{transitionLabel}}', '{{resolutionLabel}}'] }
        },
        button: AGENT_CONTRACT_BUTTON
    },

    /**
     * The agent countered the terms on a PENDING contract. The right to accept
     * is now the agency's — an agency that believes its own offer is still on
     * the table will not go and look.
     */
    'agent_contract.terms_countered': {
        base: {
            en: { subject: '{{agentName}} proposed different terms', body: '{{agentName}} has countered the terms of your pending contract. Review what they are asking, then accept it, decline it, or counter again.' },
            fr: { subject: '{{agentName}} a proposé d\'autres conditions', body: '{{agentName}} a fait une contre-proposition sur les conditions de votre contrat en attente. Examinez sa demande, puis acceptez-la, refusez-la ou faites une nouvelle contre-proposition.' },
            pt: { subject: '{{agentName}} propôs condições diferentes', body: '{{agentName}} contrapôs as condições do seu contrato pendente. Reveja o que está a pedir e depois aceite, recuse ou volte a contrapropor.' },
            es: { subject: '{{agentName}} propuso otras condiciones', body: '{{agentName}} ha contrapropuesto las condiciones de tu contrato pendiente. Revisa lo que pide y luego acéptalo, recházalo o haz otra contrapropuesta.' },
            ar: { subject: 'اقترح {{agentName}} شروطًا مختلفة', body: 'قدّم {{agentName}} عرضًا مضادًا لشروط عقدك المعلّق. راجع ما يطلبه، ثم اقبله أو ارفضه أو قدّم عرضًا مضادًا من جديد.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_agent_contract_terms_countered', bodyParams: ['{{agentName}}'] }
        },
        button: AGENT_CONTRACT_BUTTON
    },

    /**
     * A change proposed to a LIVE contract. The "stay in force until you answer"
     * clause is the load-bearing part — see the twin note in the agent catalog.
     */
    'agent_contract.terms_proposed': {
        base: {
            en: { subject: '{{agentName}} wants to change the contract terms', body: '{{agentName}} has proposed a change to their contract. **The current terms stay in force until you answer** — nothing changes unless you accept. Open it to review, accept, decline or counter.' },
            fr: { subject: '{{agentName}} souhaite modifier les conditions du contrat', body: '{{agentName}} a proposé une modification de son contrat. **Les conditions actuelles restent en vigueur jusqu\'à votre réponse** — rien ne change sans votre accord. Ouvrez la proposition pour l\'examiner, l\'accepter, la refuser ou faire une contre-proposition.' },
            pt: { subject: '{{agentName}} quer alterar as condições do contrato', body: '{{agentName}} propôs uma alteração ao seu contrato. **As condições atuais mantêm-se em vigor até responder** — nada muda sem a sua aceitação. Abra a proposta para rever, aceitar, recusar ou contrapropor.' },
            es: { subject: '{{agentName}} quiere cambiar las condiciones del contrato', body: '{{agentName}} ha propuesto un cambio en su contrato. **Las condiciones actuales siguen vigentes hasta que respondas** — nada cambia sin tu aceptación. Ábrela para revisarla, aceptarla, rechazarla o contraproponer.' },
            ar: { subject: 'يريد {{agentName}} تعديل شروط العقد', body: 'اقترح {{agentName}} تعديلًا على عقده. **تبقى الشروط الحالية سارية إلى أن تردّ** — لن يتغيّر شيء دون موافقتك. افتح الاقتراح لمراجعته أو قبوله أو رفضه أو تقديم عرض مضاد.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_agent_contract_terms_proposed', bodyParams: ['{{agentName}}'] }
        },
        button: AGENT_CONTRACT_BUTTON
    },

    /** Neutral about ownership, for the same reason as the request twin above. */
    'agent_contract.terms_resolved': {
        base: {
            en: { subject: 'Contract terms proposal {{resolutionLabel}}', body: 'The proposed change to the contract with {{agentName}} was {{resolutionLabel}}. Open the contract to see the terms now in force.' },
            fr: { subject: 'Proposition de conditions {{resolutionLabel}}', body: 'La modification proposée au contrat avec {{agentName}} a été {{resolutionLabel}}. Ouvrez le contrat pour voir les conditions actuellement en vigueur.' },
            pt: { subject: 'Proposta de condições {{resolutionLabel}}', body: 'A alteração proposta ao contrato com {{agentName}} foi {{resolutionLabel}}. Abra o contrato para ver as condições agora em vigor.' },
            es: { subject: 'Propuesta de condiciones {{resolutionLabel}}', body: 'El cambio propuesto al contrato con {{agentName}} fue {{resolutionLabel}}. Abre el contrato para ver las condiciones vigentes ahora.' },
            ar: { subject: 'اقتراح شروط العقد: {{resolutionLabel}}', body: 'التعديل المقترح على العقد مع {{agentName}} {{resolutionLabel}}. افتح العقد للاطلاع على الشروط السارية الآن.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_agent_contract_terms_resolved', bodyParams: ['{{agentName}}', '{{resolutionLabel}}'] }
        },
        button: AGENT_CONTRACT_BUTTON
    },

    'shipment.assigned': {
        base: {
            en: { subject: 'New shipment assigned', body: 'Order #{{orderNumber}} was dispatched to you — {{itemCount}} item(s) to fulfill.' },
            fr: { subject: 'Nouvelle expédition assignée', body: 'La commande n°{{orderNumber}} vous a été confiée — {{itemCount}} article(s) à traiter.' },
            pt: { subject: 'Nova remessa atribuída', body: 'O pedido nº{{orderNumber}} foi despachado para você — {{itemCount}} item(ns) para cumprir.' },
            es: { subject: 'Nuevo envío asignado', body: 'El pedido n.º{{orderNumber}} fue despachado a ti — {{itemCount}} artículo(s) por cumplir.' },
            ar: { subject: 'تم تعيين شحنة جديدة', body: 'تم إرسال الطلب رقم {{orderNumber}} إليك — {{itemCount}} عنصر (عناصر) للتنفيذ.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_shipment_assigned', bodyParams: ['{{orderNumber}}', '{{itemCount}}'] }
        },
        button: SHIPMENT_BUTTON
    },

    'shipment.offer.accepted': {
        base: {
            en: { subject: 'Agent accepted the delivery', body: '{{agentName}} accepted the delivery for order #{{orderNumber}}. They are on the way.' },
            fr: { subject: 'Le livreur a accepté la livraison', body: '{{agentName}} a accepté la livraison de la commande n°{{orderNumber}}. Il est en route.' },
            pt: { subject: 'O agente aceitou a entrega', body: '{{agentName}} aceitou a entrega do pedido nº{{orderNumber}}. Está a caminho.' },
            es: { subject: 'El agente aceptó la entrega', body: '{{agentName}} aceptó la entrega del pedido n.º{{orderNumber}}. Va en camino.' },
            ar: { subject: 'قبل المندوب التوصيل', body: 'قبل {{agentName}} توصيل الطلب رقم {{orderNumber}}. إنه في الطريق.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_shipment_offer_accepted', bodyParams: ['{{agentName}}', '{{orderNumber}}'] }
        },
        button: SHIPMENT_BUTTON
    },

    'shipment.assignment.unfilled': {
        base: {
            en: { subject: 'No agent accepted — assign manually', body: 'No agent took the delivery for order #{{orderNumber}}. Assign an agent manually to keep it moving.' },
            fr: { subject: 'Aucun livreur — à assigner manuellement', body: 'Aucun livreur n\'a pris la livraison de la commande n°{{orderNumber}}. Assignez un livreur manuellement pour la faire avancer.' },
            pt: { subject: 'Nenhum agente aceitou — atribua manualmente', body: 'Nenhum agente aceitou a entrega do pedido nº{{orderNumber}}. Atribua um agente manualmente para continuar.' },
            es: { subject: 'Ningún agente aceptó — asigna manualmente', body: 'Ningún agente aceptó la entrega del pedido n.º{{orderNumber}}. Asigna un agente manualmente para continuar.' },
            ar: { subject: 'لم يقبل أي مندوب — عيّن يدويًا', body: 'لم يقبل أي مندوب توصيل الطلب رقم {{orderNumber}}. عيّن مندوبًا يدويًا لمواصلة العملية.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_shipment_assignment_unfilled', bodyParams: ['{{orderNumber}}'] }
        },
        button: SHIPMENT_BUTTON
    },

    // ─── Agent-driven shipment progress (POST /api/agent/shipments/:id/status) ──
    // `{{reasonSuffix}}` is the agent's own words, pre-formatted by the handler
    // as ' — <note or reason>' or ''. It is raw agent text and is deliberately
    // NOT localized, which is why it is appended after a dash rather than woven
    // into the sentence; the structured record is on the shipment's
    // `deliveryFailures`, reachable through the button.

    'shipment.agent.picked_up': {
        base: {
            en: { subject: 'Parcel picked up', body: '{{agentName}} picked up order #{{orderNumber}}. It is on its way.' },
            fr: { subject: 'Colis récupéré', body: '{{agentName}} a récupéré la commande n°{{orderNumber}}. Elle est en route.' },
            pt: { subject: 'Encomenda recolhida', body: '{{agentName}} recolheu o pedido nº{{orderNumber}}. Está a caminho.' },
            es: { subject: 'Paquete recogido', body: '{{agentName}} recogió el pedido n.º{{orderNumber}}. Va en camino.' },
            ar: { subject: 'تم استلام الطرد', body: 'استلم {{agentName}} الطلب رقم {{orderNumber}}. إنه في الطريق.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_shipment_agent_picked_up', bodyParams: ['{{agentName}}', '{{orderNumber}}'] }
        },
        button: SHIPMENT_BUTTON
    },

    'shipment.agent.delivered': {
        base: {
            en: { subject: 'Agent marked the delivery complete', body: '{{agentName}} delivered order #{{orderNumber}}. Waiting on the customer\'s confirmation.' },
            fr: { subject: 'Le livreur a marqué la livraison comme faite', body: '{{agentName}} a livré la commande n°{{orderNumber}}. En attente de la confirmation du client.' },
            pt: { subject: 'O agente marcou a entrega como concluída', body: '{{agentName}} entregou o pedido nº{{orderNumber}}. A aguardar a confirmação do cliente.' },
            es: { subject: 'El agente marcó la entrega como completada', body: '{{agentName}} entregó el pedido n.º{{orderNumber}}. Esperando la confirmación del cliente.' },
            ar: { subject: 'سجّل المندوب إتمام التوصيل', body: 'قام {{agentName}} بتوصيل الطلب رقم {{orderNumber}}. في انتظار تأكيد العميل.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_shipment_agent_delivered', bodyParams: ['{{agentName}}', '{{orderNumber}}'] }
        },
        button: SHIPMENT_BUTTON
    },

    'shipment.agent.failed': {
        base: {
            en: { subject: 'Delivery attempt failed', body: '{{agentName}} could not deliver order #{{orderNumber}}{{reasonSuffix}}. The parcel is still with them — they can retry or return it.' },
            fr: { subject: 'Échec de la tentative de livraison', body: '{{agentName}} n\'a pas pu livrer la commande n°{{orderNumber}}{{reasonSuffix}}. Le colis est toujours avec lui — il peut réessayer ou le retourner.' },
            pt: { subject: 'Tentativa de entrega falhou', body: '{{agentName}} não conseguiu entregar o pedido nº{{orderNumber}}{{reasonSuffix}}. A encomenda ainda está com ele — pode tentar de novo ou devolvê-la.' },
            es: { subject: 'Intento de entrega fallido', body: '{{agentName}} no pudo entregar el pedido n.º{{orderNumber}}{{reasonSuffix}}. El paquete sigue con él — puede reintentar o devolverlo.' },
            ar: { subject: 'فشلت محاولة التوصيل', body: 'لم يتمكن {{agentName}} من توصيل الطلب رقم {{orderNumber}}{{reasonSuffix}}. الطرد ما زال معه — يمكنه إعادة المحاولة أو إرجاعه.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_shipment_agent_failed', bodyParams: ['{{agentName}}', '{{orderNumber}}'] }
        },
        button: SHIPMENT_BUTTON
    },

    'shipment.agent.returned': {
        base: {
            en: { subject: 'Parcel returned', body: '{{agentName}} returned order #{{orderNumber}}{{reasonSuffix}}. The delivery run is over.' },
            fr: { subject: 'Colis retourné', body: '{{agentName}} a retourné la commande n°{{orderNumber}}{{reasonSuffix}}. La tournée est terminée.' },
            pt: { subject: 'Encomenda devolvida', body: '{{agentName}} devolveu o pedido nº{{orderNumber}}{{reasonSuffix}}. A entrega terminou.' },
            es: { subject: 'Paquete devuelto', body: '{{agentName}} devolvió el pedido n.º{{orderNumber}}{{reasonSuffix}}. El reparto ha terminado.' },
            ar: { subject: 'تم إرجاع الطرد', body: 'أرجع {{agentName}} الطلب رقم {{orderNumber}}{{reasonSuffix}}. انتهت رحلة التوصيل.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_shipment_agent_returned', bodyParams: ['{{agentName}}', '{{orderNumber}}'] }
        },
        button: SHIPMENT_BUTTON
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
            template: { name: 'agency_payout_requested', bodyParams: ['{{currency}}', '{{amountFormatted}}'] }
        },
        button: TICKET_BUTTON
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
            template: { name: 'agency_payout_paid', bodyParams: ['{{currency}}', '{{amountFormatted}}'] }
        },
        button: TICKET_BUTTON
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
            template: { name: 'agency_payout_rejected', bodyParams: ['{{currency}}', '{{amountFormatted}}'] }
        },
        button: TICKET_BUTTON
    },

    /**
     * ⭐ **The payout outcome nobody was told about — on ANY of the three stacks.**
     *
     * `payout.transfer_failed` is published by `payout-request.service.ts:580` and had no
     * subscriber at all. It is the worst of the four outcomes to miss, because it is the only
     * one where silence freezes money: a *rejected* payout returns the amount to the
     * available balance, while a *failed transfer* leaves it in `requested_balance`. The
     * agency cannot request again (`409`, one open request per owner), the payout is not
     * coming, and nothing tells them.
     *
     * Three rules the copy obeys, each load-bearing:
     *
     *   - ⚠ **Not terminal — must not read as "rejected".** An administrator retries the same
     *     send or rejects it to release the funds. The service's own ticket note says
     *     "retry the transfer or reject the request to return them".
     *   - ⚠ **Do not invite a second request.** It answers 409, which the owner reads as the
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
            template: { name: 'agency_payout_transfer_failed', bodyParams: ['{{currency}}', '{{amountFormatted}}'] }
        },
        button: TICKET_BUTTON
    },

    // An agent claims they handed cash over. The deadline is in the copy on
    // purpose: ignoring this freezes the agency's reserve releases, and an
    // agency that does not know that will not act.
    'cod.deposit.declared': {
        base: {
            en: {
                subject: 'Deposit awaiting your confirmation',
                body: '{{agentName}} declared a cash deposit of {{currency}} {{amountFormatted}}. Confirm or reject it within {{deadlineDays}} days — unanswered declarations freeze your reserve releases.'
            },
            fr: {
                subject: 'Dépôt en attente de votre confirmation',
                body: '{{agentName}} a déclaré un dépôt en espèces de {{currency}} {{amountFormatted}}. Confirmez-le ou refusez-le sous {{deadlineDays}} jours — les déclarations sans réponse gèlent vos libérations de réserve.'
            },
            pt: {
                subject: 'Depósito a aguardar a sua confirmação',
                body: '{{agentName}} declarou um depósito em dinheiro de {{currency}} {{amountFormatted}}. Confirme ou rejeite dentro de {{deadlineDays}} dias — declarações sem resposta congelam as libertações da sua reserva.'
            },
            es: {
                subject: 'Depósito pendiente de tu confirmación',
                body: '{{agentName}} declaró un depósito en efectivo de {{currency}} {{amountFormatted}}. Confírmalo o recházalo en {{deadlineDays}} días — las declaraciones sin responder congelan la liberación de tu reserva.'
            },
            ar: {
                subject: 'إيداع في انتظار تأكيدك',
                body: 'أعلن {{agentName}} عن إيداع نقدي بقيمة {{currency}} {{amountFormatted}}. قم بتأكيده أو رفضه خلال {{deadlineDays}} أيام — الإعلانات التي لا يتم الرد عليها تجمد إفراجات الاحتياطي الخاص بك.'
            }
        },
        whatsapp: {
            text: {},
            template: {
                name: 'agency_cod_deposit_declared',
                bodyParams: ['{{agentName}}', '{{currency}}', '{{amountFormatted}}', '{{deadlineDays}}']
            }
        },
        button: DEPOSIT_BUTTON
    },

    // The agent bypassed the agency and paid the platform. Nothing for them to
    // do — but their liability just moved without them touching it, so silence
    // would look like a bookkeeping error on their side.
    'cod.deposit.direct_to_platform': {
        base: {
            en: {
                subject: 'Agent paid the platform directly',
                body: '{{agentName}} paid {{currency}} {{amountFormatted}} of collected cash straight to the platform. Your liability has been reduced by the same amount and the collections it covers are settled — nothing is owed to you for it.'
            },
            fr: {
                subject: 'Un agent a payé directement la plateforme',
                body: '{{agentName}} a versé {{currency}} {{amountFormatted}} d\'espèces collectées directement à la plateforme. Votre passif a été réduit d\'autant et les collectes couvertes sont réglées — rien ne vous est dû à ce titre.'
            },
            pt: {
                subject: 'Agente pagou diretamente à plataforma',
                body: '{{agentName}} pagou {{currency}} {{amountFormatted}} de dinheiro cobrado diretamente à plataforma. A sua responsabilidade foi reduzida no mesmo valor e as cobranças que cobre estão liquidadas — nada lhe é devido por isso.'
            },
            es: {
                subject: 'Un agente pagó directamente a la plataforma',
                body: '{{agentName}} pagó {{currency}} {{amountFormatted}} del efectivo cobrado directamente a la plataforma. Tu pasivo se ha reducido en la misma cantidad y las cobranzas que cubre están liquidadas — no se te debe nada por ello.'
            },
            ar: {
                subject: 'دفع وكيل للمنصة مباشرة',
                body: 'دفع {{agentName}} مبلغ {{currency}} {{amountFormatted}} من النقد المحصل مباشرة إلى المنصة. تم تخفيض التزامك بنفس المبلغ وتمت تسوية التحصيلات التي يغطيها — لا شيء مستحق لك مقابل ذلك.'
            }
        },
        whatsapp: {
            text: {},
            template: {
                name: 'agency_cod_deposit_direct_to_platform',
                bodyParams: ['{{agentName}}', '{{currency}}', '{{amountFormatted}}']
            }
        },
        button: DEPOSIT_BUTTON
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
            template: { name: 'agency_plan_expiring', bodyParams: ['{{planCode}}', '{{daysUntilExpiry}}', '{{expiresDate}}'] }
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
            template: { name: 'agency_plan_expired', bodyParams: ['{{expiredPlanCode}}', '{{newPlanCode}}'] }
        },
        button: PLAN_BUTTON
    },

    // Soft cap: deliveries are NOT blocked, so the copy reassures while nudging an
    // upgrade — never implies work stopped.
    'shipment.cap.exceeded': {
        base: {
            en: { subject: 'Shipment limit reached', body: 'You have {{current}} active shipments, at or above your {{planCode}} plan limit of {{cap}}. Deliveries keep flowing — upgrade for more headroom.' },
            fr: { subject: 'Limite d\'expéditions atteinte', body: 'Vous avez {{current}} expéditions actives, au niveau ou au-dessus de la limite de {{cap}} de votre forfait {{planCode}}. Les livraisons continuent — améliorez votre forfait pour plus de marge.' },
            pt: { subject: 'Limite de remessas atingido', body: 'Tem {{current}} remessas ativas, no limite ou acima do limite de {{cap}} do seu plano {{planCode}}. As entregas continuam — faça upgrade para mais margem.' },
            es: { subject: 'Límite de envíos alcanzado', body: 'Tienes {{current}} envíos activos, en o por encima del límite de {{cap}} de tu plan {{planCode}}. Las entregas continúan — mejora tu plan para más margen.' },
            ar: { subject: 'تم بلوغ حد الشحنات', body: 'لديك {{current}} شحنة نشطة، عند حد باقة {{planCode}} البالغ {{cap}} أو أعلى منه. تستمر عمليات التوصيل — قم بالترقية لمزيد من السعة.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_shipment_cap_exceeded', bodyParams: ['{{current}}', '{{planCode}}', '{{cap}}'] }
        },
        button: PLAN_BUTTON
    },

    // Media storage crossed a usage threshold (80/90/100%). Uploads are only
    // blocked at 100% — below that this is a heads-up to free space or upgrade.
    'storage.alert': {
        base: {
            en: { subject: 'Storage almost full', body: 'Your media storage is at {{percentUsed}}% ({{usageFormatted}} of {{limitFormatted}}). Free up space or upgrade your plan.' },
            fr: { subject: 'Stockage presque plein', body: 'Votre stockage multimédia est à {{percentUsed}}% ({{usageFormatted}} sur {{limitFormatted}}). Libérez de l\'espace ou améliorez votre forfait.' },
            pt: { subject: 'Armazenamento quase cheio', body: 'O seu armazenamento de mídia está em {{percentUsed}}% ({{usageFormatted}} de {{limitFormatted}}). Libere espaço ou faça upgrade do seu plano.' },
            es: { subject: 'Almacenamiento casi lleno', body: 'Tu almacenamiento multimedia está al {{percentUsed}}% ({{usageFormatted}} de {{limitFormatted}}). Libera espacio o mejora tu plan.' },
            ar: { subject: 'مساحة التخزين ممتلئة تقريبًا', body: 'مساحة تخزين الوسائط لديك عند {{percentUsed}}% ({{usageFormatted}} من {{limitFormatted}}). حرّر مساحة أو قم بترقية باقتك.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_storage_alert', bodyParams: ['{{percentUsed}}', '{{usageFormatted}}', '{{limitFormatted}}'] }
        },
        button: STORAGE_BUTTON
    },

    // ─── Stock adjustment on a warehoused SKU ────────────────────────────────
    // The vendor proposed; it is this agency's to answer. The copy names both
    // numbers, because the decision is "is 90 right, or is 120?" and a body that
    // only carries the new figure makes the agency go and look up the old one.
    'storage.stock_request.received': {
        base: {
            en: {
                subject: 'Stock change to approve',
                body: '{{vendorName}} wants to change the stock you hold for {{productTitle}} ({{sku}}) from {{quantityBefore}} to {{requestedQuantity}}. It only takes effect once you approve it.'
            },
            fr: {
                subject: 'Modification de stock à approuver',
                body: '{{vendorName}} souhaite modifier le stock que vous détenez pour {{productTitle}} ({{sku}}) de {{quantityBefore}} à {{requestedQuantity}}. La modification ne prend effet qu\'après votre approbation.'
            },
            pt: {
                subject: 'Alteração de stock para aprovar',
                body: '{{vendorName}} quer alterar o stock que guarda de {{productTitle}} ({{sku}}) de {{quantityBefore}} para {{requestedQuantity}}. Só entra em vigor depois de aprovar.'
            },
            es: {
                subject: 'Cambio de stock para aprobar',
                body: '{{vendorName}} quiere cambiar el stock que almacenas de {{productTitle}} ({{sku}}) de {{quantityBefore}} a {{requestedQuantity}}. Solo se aplica cuando lo apruebes.'
            },
            ar: {
                subject: 'تغيير في المخزون بحاجة إلى موافقة',
                body: 'يريد {{vendorName}} تغيير المخزون الذي تحتفظ به من {{productTitle}} ({{sku}}) من {{quantityBefore}} إلى {{requestedQuantity}}. لن يسري التغيير إلا بعد موافقتك.'
            }
        },
        whatsapp: {
            text: {},
            template: {
                name: 'agency_storage_stock_request_received',
                bodyParams: ['{{vendorName}}', '{{productTitle}}', '{{sku}}', '{{quantityBefore}}', '{{requestedQuantity}}']
            }
        },
        button: STOCK_REQUEST_BUTTON
    },

    'storage.stock_request.approved': {
        base: {
            en: {
                subject: 'Stock change approved',
                body: '{{vendorName}} approved your stock change for {{productTitle}} ({{sku}}). It now reads {{requestedQuantity}}.'
            },
            fr: {
                subject: 'Modification de stock approuvée',
                body: '{{vendorName}} a approuvé votre modification de stock pour {{productTitle}} ({{sku}}). Le stock est maintenant de {{requestedQuantity}}.'
            },
            pt: {
                subject: 'Alteração de stock aprovada',
                body: '{{vendorName}} aprovou a sua alteração de stock para {{productTitle}} ({{sku}}). Passou a ser {{requestedQuantity}}.'
            },
            es: {
                subject: 'Cambio de stock aprobado',
                body: '{{vendorName}} aprobó tu cambio de stock para {{productTitle}} ({{sku}}). Ahora es {{requestedQuantity}}.'
            },
            ar: {
                subject: 'تمت الموافقة على تغيير المخزون',
                body: 'وافق {{vendorName}} على تغيير المخزون الذي طلبته لـ {{productTitle}} ({{sku}}). أصبح الآن {{requestedQuantity}}.'
            }
        },
        whatsapp: {
            text: {},
            template: {
                name: 'agency_storage_stock_request_approved',
                bodyParams: ['{{vendorName}}', '{{productTitle}}', '{{sku}}', '{{requestedQuantity}}']
            }
        },
        button: STOCK_REQUEST_BUTTON
    },

    'storage.stock_request.rejected': {
        base: {
            en: {
                subject: 'Stock change rejected',
                body: '{{vendorName}} rejected your stock change for {{productTitle}} ({{sku}}). It stays at {{quantityBefore}}.'
            },
            fr: {
                subject: 'Modification de stock refusée',
                body: '{{vendorName}} a refusé votre modification de stock pour {{productTitle}} ({{sku}}). Le stock reste à {{quantityBefore}}.'
            },
            pt: {
                subject: 'Alteração de stock recusada',
                body: '{{vendorName}} recusou a sua alteração de stock para {{productTitle}} ({{sku}}). Mantém-se em {{quantityBefore}}.'
            },
            es: {
                subject: 'Cambio de stock rechazado',
                body: '{{vendorName}} rechazó tu cambio de stock para {{productTitle}} ({{sku}}). Se mantiene en {{quantityBefore}}.'
            },
            ar: {
                subject: 'تم رفض تغيير المخزون',
                body: 'رفض {{vendorName}} تغيير المخزون الذي طلبته لـ {{productTitle}} ({{sku}}). سيبقى عند {{quantityBefore}}.'
            }
        },
        whatsapp: {
            text: {},
            template: {
                name: 'agency_storage_stock_request_rejected',
                bodyParams: ['{{vendorName}}', '{{productTitle}}', '{{sku}}', '{{quantityBefore}}']
            }
        },
        button: STOCK_REQUEST_BUTTON
    },

    // ─── Delivery-fee proposals (2026-10-02) ──────────────────────────────────
    // approved / rejected: the vendor's answer, whoever proposed. agent_proposed /
    // agent_edited: this agency's AGENT acted on a fee the agency is accountable for.
    'delivery_fee_proposal.approved': {
        base: {
            en: { subject: 'Delivery fee approved', body: '{{vendorName}} approved the delivery fee of {{currency}} {{proposedFeeFormatted}} for order #{{orderNumber}}. The shipment can now be picked up.' },
            fr: { subject: 'Frais de livraison acceptés', body: '{{vendorName}} a accepté les frais de livraison de {{currency}} {{proposedFeeFormatted}} pour la commande n°{{orderNumber}}. L\'expédition peut maintenant être enlevée.' },
            pt: { subject: 'Taxa de entrega aprovada', body: '{{vendorName}} aprovou a taxa de entrega de {{currency}} {{proposedFeeFormatted}} para o pedido nº{{orderNumber}}. A remessa já pode ser recolhida.' },
            es: { subject: 'Tarifa de envío aprobada', body: '{{vendorName}} aprobó la tarifa de envío de {{currency}} {{proposedFeeFormatted}} para el pedido n.º{{orderNumber}}. El envío ya puede recogerse.' },
            ar: { subject: 'تمت الموافقة على رسوم التوصيل', body: 'وافق {{vendorName}} على رسوم توصيل قدرها {{currency}} {{proposedFeeFormatted}} للطلب رقم {{orderNumber}}. يمكن الآن استلام الشحنة.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_delivery_fee_proposal_approved', bodyParams: ['{{vendorName}}', '{{currency}}', '{{proposedFeeFormatted}}', '{{orderNumber}}'] }
        },
        button: SHIPMENT_BUTTON
    },

    'delivery_fee_proposal.rejected': {
        base: {
            en: { subject: 'Delivery fee rejected', body: '{{vendorName}} rejected the proposed delivery fee of {{currency}} {{proposedFeeFormatted}} for order #{{orderNumber}}; the fee stays {{currency}} {{feeBeforeFormatted}}. Open the shipment to deliver at that fee, propose again, or decline it.' },
            fr: { subject: 'Frais de livraison refusés', body: '{{vendorName}} a refusé les frais de livraison proposés de {{currency}} {{proposedFeeFormatted}} pour la commande n°{{orderNumber}} ; les frais restent de {{currency}} {{feeBeforeFormatted}}. Ouvrez l\'expédition pour livrer à ce tarif, faire une nouvelle proposition ou la refuser.' },
            pt: { subject: 'Taxa de entrega recusada', body: '{{vendorName}} recusou a taxa de entrega proposta de {{currency}} {{proposedFeeFormatted}} para o pedido nº{{orderNumber}}; a taxa mantém-se em {{currency}} {{feeBeforeFormatted}}. Abra a remessa para entregar por essa taxa, propor de novo ou recusá-la.' },
            es: { subject: 'Tarifa de envío rechazada', body: '{{vendorName}} rechazó la tarifa de envío propuesta de {{currency}} {{proposedFeeFormatted}} para el pedido n.º{{orderNumber}}; la tarifa sigue siendo {{currency}} {{feeBeforeFormatted}}. Abre el envío para entregarlo con esa tarifa, proponer otra o rechazarlo.' },
            ar: { subject: 'تم رفض رسوم التوصيل', body: 'رفض {{vendorName}} رسوم التوصيل المقترحة البالغة {{currency}} {{proposedFeeFormatted}} للطلب رقم {{orderNumber}}؛ تبقى الرسوم {{currency}} {{feeBeforeFormatted}}. افتح الشحنة للتوصيل بهذه الرسوم أو تقديم اقتراح جديد أو رفضها.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_delivery_fee_proposal_rejected', bodyParams: ['{{vendorName}}', '{{currency}}', '{{proposedFeeFormatted}}', '{{orderNumber}}', '{{feeBeforeFormatted}}'] }
        },
        button: SHIPMENT_BUTTON
    },

    'delivery_fee_proposal.agent_proposed': {
        base: {
            en: { subject: '{{agentName}} proposed a delivery fee', body: '{{agentName}} proposed a delivery fee of {{currency}} {{proposedFeeFormatted}} instead of {{currency}} {{feeBeforeFormatted}} for order #{{orderNumber}}. It is waiting for the vendor; you can edit or withdraw it from the shipment.' },
            fr: { subject: '{{agentName}} a proposé des frais de livraison', body: '{{agentName}} a proposé des frais de livraison de {{currency}} {{proposedFeeFormatted}} au lieu de {{currency}} {{feeBeforeFormatted}} pour la commande n°{{orderNumber}}. La proposition attend le vendeur ; vous pouvez la modifier ou la retirer depuis l\'expédition.' },
            pt: { subject: '{{agentName}} propôs uma taxa de entrega', body: '{{agentName}} propôs uma taxa de entrega de {{currency}} {{proposedFeeFormatted}} em vez de {{currency}} {{feeBeforeFormatted}} para o pedido nº{{orderNumber}}. Aguarda o vendedor; pode editá-la ou retirá-la a partir da remessa.' },
            es: { subject: '{{agentName}} propuso una tarifa de envío', body: '{{agentName}} propuso una tarifa de envío de {{currency}} {{proposedFeeFormatted}} en lugar de {{currency}} {{feeBeforeFormatted}} para el pedido n.º{{orderNumber}}. Está a la espera del vendedor; puedes editarla o retirarla desde el envío.' },
            ar: { subject: 'اقترح {{agentName}} رسوم توصيل', body: 'اقترح {{agentName}} رسوم توصيل قدرها {{currency}} {{proposedFeeFormatted}} بدلًا من {{currency}} {{feeBeforeFormatted}} للطلب رقم {{orderNumber}}. الاقتراح بانتظار البائع؛ يمكنك تعديله أو سحبه من صفحة الشحنة.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_delivery_fee_proposal_agent_proposed', bodyParams: ['{{agentName}}', '{{currency}}', '{{proposedFeeFormatted}}', '{{feeBeforeFormatted}}', '{{orderNumber}}'] }
        },
        button: SHIPMENT_BUTTON
    },

    'delivery_fee_proposal.agent_edited': {
        base: {
            en: { subject: '{{agentName}} changed a proposed fee', body: '{{agentName}} changed their proposed delivery fee for order #{{orderNumber}} to {{currency}} {{proposedFeeFormatted}} (it was {{currency}} {{previousFeeFormatted}}). It is still waiting for the vendor.' },
            fr: { subject: '{{agentName}} a modifié des frais proposés', body: '{{agentName}} a modifié ses frais de livraison proposés pour la commande n°{{orderNumber}} : {{currency}} {{proposedFeeFormatted}} (au lieu de {{currency}} {{previousFeeFormatted}}). La proposition attend toujours le vendeur.' },
            pt: { subject: '{{agentName}} alterou uma taxa proposta', body: '{{agentName}} alterou a taxa de entrega proposta para o pedido nº{{orderNumber}} para {{currency}} {{proposedFeeFormatted}} (era {{currency}} {{previousFeeFormatted}}). Continua a aguardar o vendedor.' },
            es: { subject: '{{agentName}} cambió una tarifa propuesta', body: '{{agentName}} cambió su tarifa de envío propuesta para el pedido n.º{{orderNumber}} a {{currency}} {{proposedFeeFormatted}} (era {{currency}} {{previousFeeFormatted}}). Sigue a la espera del vendedor.' },
            ar: { subject: 'عدّل {{agentName}} رسومًا مقترحة', body: 'عدّل {{agentName}} رسوم التوصيل التي اقترحها للطلب رقم {{orderNumber}} إلى {{currency}} {{proposedFeeFormatted}} (كانت {{currency}} {{previousFeeFormatted}}). لا يزال الاقتراح بانتظار البائع.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_delivery_fee_proposal_agent_edited', bodyParams: ['{{agentName}}', '{{orderNumber}}', '{{currency}}', '{{proposedFeeFormatted}}', '{{previousFeeFormatted}}'] }
        },
        button: SHIPMENT_BUTTON
    },

    // 2026-10-14 — the one who PAYS the delivery (the vendor, or the customer) proposes a fee to
    // this agency, which answers: accept or decline. Pickup waits for the answer.
    'delivery_fee_proposal.payer_proposed': {
        base: {
            en: { subject: '{{payerName}} proposes a delivery fee', body: '{{payerName}} proposes a delivery fee of {{currency}} {{proposedFeeFormatted}} instead of {{currency}} {{feeBeforeFormatted}} for order #{{orderNumber}}. Accept or decline it from the shipment — pickup waits for your answer.' },
            fr: { subject: '{{payerName}} propose des frais de livraison', body: '{{payerName}} propose des frais de livraison de {{currency}} {{proposedFeeFormatted}} au lieu de {{currency}} {{feeBeforeFormatted}} pour la commande n°{{orderNumber}}. Acceptez ou refusez depuis l\'expédition — l\'enlèvement attend votre réponse.' },
            pt: { subject: '{{payerName}} propõe uma taxa de entrega', body: '{{payerName}} propõe uma taxa de entrega de {{currency}} {{proposedFeeFormatted}} em vez de {{currency}} {{feeBeforeFormatted}} para o pedido nº{{orderNumber}}. Aceite ou recuse a partir da remessa — a recolha aguarda a sua resposta.' },
            es: { subject: '{{payerName}} propone una tarifa de envío', body: '{{payerName}} propone una tarifa de envío de {{currency}} {{proposedFeeFormatted}} en lugar de {{currency}} {{feeBeforeFormatted}} para el pedido n.º{{orderNumber}}. Acéptala o recházala desde el envío — la recogida espera tu respuesta.' },
            ar: { subject: '{{payerName}} يقترح رسوم توصيل', body: 'يقترح {{payerName}} رسوم توصيل قدرها {{currency}} {{proposedFeeFormatted}} بدلًا من {{currency}} {{feeBeforeFormatted}} للطلب رقم {{orderNumber}}. اقبلها أو ارفضها من صفحة الشحنة — الاستلام بانتظار ردّك.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_delivery_fee_proposal_payer_proposed', bodyParams: ['{{payerName}}', '{{currency}}', '{{proposedFeeFormatted}}', '{{feeBeforeFormatted}}', '{{orderNumber}}'] }
        },
        button: SHIPMENT_BUTTON
    },

    'delivery_fee_proposal.payer_edited': {
        base: {
            en: { subject: '{{payerName}} changed a proposed fee', body: '{{payerName}} changed the delivery fee they propose for order #{{orderNumber}} to {{currency}} {{proposedFeeFormatted}} (it was {{currency}} {{previousFeeFormatted}}). Accept or decline the new amount from the shipment.' },
            fr: { subject: '{{payerName}} a modifié des frais proposés', body: '{{payerName}} a modifié les frais de livraison proposés pour la commande n°{{orderNumber}} : {{currency}} {{proposedFeeFormatted}} (au lieu de {{currency}} {{previousFeeFormatted}}). Acceptez ou refusez le nouveau montant depuis l\'expédition.' },
            pt: { subject: '{{payerName}} alterou uma taxa proposta', body: '{{payerName}} alterou a taxa de entrega proposta para o pedido nº{{orderNumber}} para {{currency}} {{proposedFeeFormatted}} (era {{currency}} {{previousFeeFormatted}}). Aceite ou recuse o novo valor a partir da remessa.' },
            es: { subject: '{{payerName}} cambió una tarifa propuesta', body: '{{payerName}} cambió la tarifa de envío propuesta para el pedido n.º{{orderNumber}} a {{currency}} {{proposedFeeFormatted}} (era {{currency}} {{previousFeeFormatted}}). Acepta o rechaza el nuevo importe desde el envío.' },
            ar: { subject: 'عدّل {{payerName}} رسومًا مقترحة', body: 'عدّل {{payerName}} رسوم التوصيل المقترحة للطلب رقم {{orderNumber}} إلى {{currency}} {{proposedFeeFormatted}} (كانت {{currency}} {{previousFeeFormatted}}). اقبل المبلغ الجديد أو ارفضه من صفحة الشحنة.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_delivery_fee_proposal_payer_edited', bodyParams: ['{{payerName}}', '{{orderNumber}}', '{{currency}}', '{{proposedFeeFormatted}}', '{{previousFeeFormatted}}'] }
        },
        button: SHIPMENT_BUTTON
    },

    'delivery_fee_proposal.payer_withdrawn': {
        base: {
            en: { subject: 'Proposed delivery fee withdrawn', body: '{{payerName}} withdrew the delivery fee they proposed for order #{{orderNumber}}. The fee is unchanged and the shipment can be picked up.' },
            fr: { subject: 'Frais de livraison proposés retirés', body: '{{payerName}} a retiré les frais de livraison proposés pour la commande n°{{orderNumber}}. Les frais restent inchangés et l\'expédition peut être enlevée.' },
            pt: { subject: 'Taxa de entrega proposta retirada', body: '{{payerName}} retirou a taxa de entrega proposta para o pedido nº{{orderNumber}}. A taxa mantém-se e a remessa pode ser recolhida.' },
            es: { subject: 'Tarifa de envío propuesta retirada', body: '{{payerName}} retiró la tarifa de envío propuesta para el pedido n.º{{orderNumber}}. La tarifa no cambia y el envío puede recogerse.' },
            ar: { subject: 'تم سحب رسوم التوصيل المقترحة', body: 'سحب {{payerName}} رسوم التوصيل التي اقترحها للطلب رقم {{orderNumber}}. تبقى الرسوم دون تغيير ويمكن استلام الشحنة.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_delivery_fee_proposal_payer_withdrawn', bodyParams: ['{{payerName}}', '{{orderNumber}}'] }
        },
        button: SHIPMENT_BUTTON
    },

    'delivery_fee_proposal.payer_paid': {
        base: {
            en: { subject: 'Delivery fee paid — ready for pickup', body: 'The customer paid the delivery fee of {{currency}} {{proposedFeeFormatted}} you accepted for order #{{orderNumber}}. The shipment can now be picked up.' },
            fr: { subject: 'Frais de livraison payés — prêt à enlever', body: 'Le client a payé les frais de livraison de {{currency}} {{proposedFeeFormatted}} que vous avez acceptés pour la commande n°{{orderNumber}}. L\'expédition peut maintenant être enlevée.' },
            pt: { subject: 'Taxa de entrega paga — pronta a recolher', body: 'O cliente pagou a taxa de entrega de {{currency}} {{proposedFeeFormatted}} que aceitou para o pedido nº{{orderNumber}}. A remessa já pode ser recolhida.' },
            es: { subject: 'Tarifa de envío pagada — lista para recoger', body: 'El cliente pagó la tarifa de envío de {{currency}} {{proposedFeeFormatted}} que aceptaste para el pedido n.º{{orderNumber}}. El envío ya puede recogerse.' },
            ar: { subject: 'تم دفع رسوم التوصيل — جاهزة للاستلام', body: 'دفع العميل رسوم التوصيل البالغة {{currency}} {{proposedFeeFormatted}} التي قبلتها للطلب رقم {{orderNumber}}. يمكن الآن استلام الشحنة.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_delivery_fee_proposal_payer_paid', bodyParams: ['{{currency}}', '{{proposedFeeFormatted}}', '{{orderNumber}}'] }
        },
        button: SHIPMENT_BUTTON
    },

    // ADR-A11 (D-8): a customer asks for ONE price on several of their parcels this agency
    // carries. The agency answers by LOWERING fees (applied at once) or declining. Links to the
    // first parcel — the request lives beside it on the shipments screen.
    'combined_delivery_request.received': {
        base: {
            en: { subject: 'Combined delivery price requested', body: 'A customer asks for a combined price on {{parcelCount}} parcels you carry from one checkout (currently {{currency}} {{totalFeeFormatted}} in delivery fees). Lower the fees or decline from your combined requests.' },
            fr: { subject: 'Prix de livraison groupé demandé', body: 'Un client demande un prix groupé pour {{parcelCount}} colis que vous transportez d\'une même commande (actuellement {{currency}} {{totalFeeFormatted}} de frais de livraison). Baissez les frais ou refusez depuis vos demandes groupées.' },
            pt: { subject: 'Preço de entrega conjunto pedido', body: 'Um cliente pede um preço conjunto para {{parcelCount}} encomendas que transporta de uma mesma compra (atualmente {{currency}} {{totalFeeFormatted}} em taxas de entrega). Baixe as taxas ou recuse nos pedidos conjuntos.' },
            es: { subject: 'Precio de envío combinado solicitado', body: 'Un cliente pide un precio combinado para {{parcelCount}} paquetes que llevas de una misma compra (ahora {{currency}} {{totalFeeFormatted}} en tarifas de envío). Baja las tarifas o rechaza desde tus solicitudes combinadas.' },
            ar: { subject: 'طلب سعر توصيل مجمّع', body: 'يطلب عميل سعرًا مجمّعًا لـ {{parcelCount}} طرود تنقلها من عملية شراء واحدة (حاليًا {{currency}} {{totalFeeFormatted}} رسوم توصيل). اخفض الرسوم أو ارفض من طلباتك المجمّعة.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_combined_delivery_request_received', bodyParams: ['{{parcelCount}}', '{{currency}}', '{{totalFeeFormatted}}'] }
        },
        button: SHIPMENT_BUTTON
    },

    // ─── COD limits (2026-10-02) ─────────────────────────────────────────────
    // A vendor's force: true dispatch. Sent INSTEAD of shipment.assigned for that shipment
    // (one notification per hand-off, never two).
    'shipment.cod_limit.forced': {
        base: {
            en: { subject: 'COD shipment sent past a limit', body: '{{vendorName}} dispatched order #{{orderNumber}} to you — {{currency}} {{amountFormatted}} cash on delivery — even though it exceeds {{limitReason}}. Remit collected cash to the platform to free up room.' },
            fr: { subject: 'Expédition à paiement à la livraison envoyée au-delà d\'une limite', body: '{{vendorName}} vous a confié la commande n°{{orderNumber}} — {{currency}} {{amountFormatted}} à encaisser à la livraison — bien qu\'elle dépasse {{limitReason}}. Reversez l\'argent encaissé à la plateforme pour libérer de la marge.' },
            pt: { subject: 'Envio com pagamento na entrega acima de um limite', body: '{{vendorName}} despachou o pedido nº{{orderNumber}} para si — {{currency}} {{amountFormatted}} a cobrar na entrega — apesar de exceder {{limitReason}}. Entregue à plataforma o dinheiro cobrado para libertar margem.' },
            es: { subject: 'Envío contra reembolso por encima de un límite', body: '{{vendorName}} te despachó el pedido n.º{{orderNumber}} — {{currency}} {{amountFormatted}} a cobrar en la entrega — aunque supera {{limitReason}}. Entrega a la plataforma el efectivo cobrado para liberar margen.' },
            ar: { subject: 'شحنة دفع عند الاستلام تتجاوز حدًّا', body: 'أرسل إليك {{vendorName}} الطلب رقم {{orderNumber}} — {{currency}} {{amountFormatted}} تُحصَّل عند الاستلام — رغم أنه يتجاوز {{limitReason}}. سلّم النقد المحصَّل إلى المنصة لتحرير هامش.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_shipment_cod_limit_forced', bodyParams: ['{{vendorName}}', '{{orderNumber}}', '{{currency}}', '{{amountFormatted}}', '{{limitReason}}'] }
        },
        button: SHIPMENT_BUTTON
    },

    'shipment.assignment.cod_limit_blocked': {
        base: {
            en: { subject: 'No agent can carry this COD amount', body: 'Auto-assign could not place order #{{orderNumber}} ({{currency}} {{amountFormatted}} cash on delivery): every available agent is at their cash-on-delivery limit. Open the shipment to assign an agent anyway, or wait for agents to hand in cash.' },
            fr: { subject: 'Aucun livreur ne peut porter ce montant', body: 'L\'attribution automatique n\'a pas pu placer la commande n°{{orderNumber}} ({{currency}} {{amountFormatted}} à encaisser) : tous les livreurs disponibles ont atteint leur limite de paiement à la livraison. Ouvrez l\'expédition pour assigner un livreur quand même, ou attendez qu\'ils reversent leurs encaissements.' },
            pt: { subject: 'Nenhum agente pode levar este valor', body: 'A atribuição automática não conseguiu colocar o pedido nº{{orderNumber}} ({{currency}} {{amountFormatted}} a cobrar na entrega): todos os agentes disponíveis atingiram o seu limite de pagamento na entrega. Abra a remessa para atribuir um agente mesmo assim, ou aguarde que os agentes entreguem o dinheiro.' },
            es: { subject: 'Ningún agente puede llevar este importe', body: 'La asignación automática no pudo colocar el pedido n.º{{orderNumber}} ({{currency}} {{amountFormatted}} contra reembolso): todos los agentes disponibles alcanzaron su límite de contra reembolso. Abre el envío para asignar un agente de todos modos, o espera a que los agentes entreguen el efectivo.' },
            ar: { subject: 'لا يوجد مندوب يمكنه حمل هذا المبلغ', body: 'تعذّر على التعيين التلقائي إسناد الطلب رقم {{orderNumber}} ({{currency}} {{amountFormatted}} تُحصَّل عند الاستلام): جميع المندوبين المتاحين بلغوا حدّهم للدفع عند الاستلام. افتح الشحنة لتعيين مندوب على أي حال، أو انتظر حتى يسلّم المندوبون النقد.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_shipment_cod_limit_unfilled', bodyParams: ['{{orderNumber}}', '{{currency}}', '{{amountFormatted}}'] }
        },
        button: SHIPMENT_BUTTON
    },

    'connection.cod_terms_changed': {
        base: {
            en: { subject: '{{vendorName}} updated its COD terms', body: '{{vendorName}} changed its cash-on-delivery terms: {{termsLine}}. They apply to the next shipment it dispatches to you.' },
            fr: { subject: '{{vendorName}} a mis à jour ses conditions de paiement à la livraison', body: '{{vendorName}} a modifié ses conditions de paiement à la livraison : {{termsLine}}. Elles s\'appliquent à sa prochaine expédition vers vous.' },
            pt: { subject: '{{vendorName}} atualizou as condições de pagamento na entrega', body: '{{vendorName}} alterou as suas condições de pagamento na entrega: {{termsLine}}. Aplicam-se ao próximo envio que lhe despachar.' },
            es: { subject: '{{vendorName}} actualizó sus condiciones de contra reembolso', body: '{{vendorName}} cambió sus condiciones de contra reembolso: {{termsLine}}. Se aplican al próximo envío que te despache.' },
            ar: { subject: 'حدّث {{vendorName}} شروط الدفع عند الاستلام', body: 'غيّر {{vendorName}} شروط الدفع عند الاستلام: {{termsLine}}. تُطبَّق على الشحنة التالية التي يرسلها إليك.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_connection_cod_terms_changed', bodyParams: ['{{vendorName}}', '{{termsLine}}'] }
        },
        button: CONNECTION_BUTTON
    },

    // An administrator pinned / released this agency's COD limit. The pin's reason and
    // author are admin-only and deliberately absent from the copy.
    'cod.limit.pinned': {
        base: {
            en: { subject: 'Your COD limit was changed', body: 'An administrator set your cash-on-delivery limit to {{currency}} {{limitFormatted}} (the default is {{currency}} {{defaultFormatted}}). It applies to every COD shipment dispatched to you from now on.' },
            fr: { subject: 'Votre limite de paiement à la livraison a changé', body: 'Un administrateur a fixé votre limite de paiement à la livraison à {{currency}} {{limitFormatted}} (par défaut : {{currency}} {{defaultFormatted}}). Elle s\'applique à toute expédition à paiement à la livraison qui vous est confiée désormais.' },
            pt: { subject: 'O seu limite de pagamento na entrega mudou', body: 'Um administrador definiu o seu limite de pagamento na entrega em {{currency}} {{limitFormatted}} (o padrão é {{currency}} {{defaultFormatted}}). Aplica-se a todos os envios com pagamento na entrega despachados para si a partir de agora.' },
            es: { subject: 'Tu límite de contra reembolso cambió', body: 'Un administrador fijó tu límite de contra reembolso en {{currency}} {{limitFormatted}} (el predeterminado es {{currency}} {{defaultFormatted}}). Se aplica a todos los envíos contra reembolso que te despachen a partir de ahora.' },
            ar: { subject: 'تم تغيير حدّك للدفع عند الاستلام', body: 'حدّد أحد المسؤولين حدّك للدفع عند الاستلام عند {{currency}} {{limitFormatted}} (الحدّ الافتراضي {{currency}} {{defaultFormatted}}). يُطبَّق على كل شحنة دفع عند الاستلام تُرسل إليك من الآن فصاعدًا.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_cod_limit_pinned', bodyParams: ['{{currency}}', '{{limitFormatted}}', '{{defaultFormatted}}'] }
        },
        button: COD_LIMIT_BUTTON
    },

    'cod.limit.released': {
        base: {
            en: { subject: 'Your COD limit is back to the default', body: 'An administrator released the custom cash-on-delivery limit on your agency. Your limit is the platform default of {{currency}} {{limitFormatted}} again.' },
            fr: { subject: 'Votre limite de paiement à la livraison revient à la valeur par défaut', body: 'Un administrateur a levé la limite de paiement à la livraison personnalisée de votre agence. Votre limite est de nouveau la valeur par défaut de la plateforme : {{currency}} {{limitFormatted}}.' },
            pt: { subject: 'O seu limite de pagamento na entrega voltou ao padrão', body: 'Um administrador removeu o limite personalizado de pagamento na entrega da sua agência. O seu limite volta a ser o padrão da plataforma: {{currency}} {{limitFormatted}}.' },
            es: { subject: 'Tu límite de contra reembolso vuelve al predeterminado', body: 'Un administrador retiró el límite personalizado de contra reembolso de tu agencia. Tu límite vuelve a ser el predeterminado de la plataforma: {{currency}} {{limitFormatted}}.' },
            ar: { subject: 'عاد حدّك للدفع عند الاستلام إلى القيمة الافتراضية', body: 'ألغى أحد المسؤولين الحدّ المخصّص للدفع عند الاستلام لوكالتك. أصبح حدّك مجددًا الحدّ الافتراضي للمنصة: {{currency}} {{limitFormatted}}.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_cod_limit_released', bodyParams: ['{{currency}}', '{{limitFormatted}}'] }
        },
        button: COD_LIMIT_BUTTON
    },

    // ─── Role closure (ADR-A10) ──────────────────────────────────────────────

    /** An administrator asked to close this agency account. Ungated — see the model's note. */
    'account.closure_requested': {
        base: closureRequestedBase(CLOSURE_SUBJECT.agency),
        whatsapp: {
            text: {},
            template: { name: 'agency_account_closure_requested', bodyParams: ['{{reason}}', '{{expiresAt}}'] }
        },
        button: CLOSURE_BUTTON
    },

    /** A connected VENDOR closed its account, so the connection ended. */
    'connection.ended_by_closure': {
        base: {
            en: { subject: 'Connection ended', body: '{{vendorName}} closed their account on Wi-Mall, so your connection with them has ended.' },
            fr: { subject: 'Connexion terminée', body: '{{vendorName}} a fermé son compte sur Wi-Mall : votre connexion avec ce vendeur a donc pris fin.' },
            pt: { subject: 'Conexão terminada', body: '{{vendorName}} encerrou a sua conta na Wi-Mall, por isso a sua conexão com este vendedor terminou.' },
            es: { subject: 'Conexión finalizada', body: '{{vendorName}} cerró su cuenta en Wi-Mall, así que tu conexión con este vendedor ha finalizado.' },
            ar: { subject: 'انتهى الاتصال', body: 'أغلق {{vendorName}} حسابه على Wi-Mall، لذا انتهى اتصالك به.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_connection_ended_closure', bodyParams: ['{{vendorName}}'] }
        },
        button: CONNECTION_BUTTON
    },

    /**
     * A contracted AGENT closed their account, so the contract ended. Same `agents/{{contractId}}`
     * path as every `agent_contract.*`, under its own label — "View request" would be false here.
     */
    'agent_contract.ended_by_closure': {
        base: {
            en: { subject: 'Agent contract ended', body: '{{agentName}} closed their account on Wi-Mall, so your contract with them has ended.' },
            fr: { subject: 'Contrat d\'agent terminé', body: '{{agentName}} a fermé son compte sur Wi-Mall : votre contrat avec cet agent a donc pris fin.' },
            pt: { subject: 'Contrato de agente terminado', body: '{{agentName}} encerrou a sua conta na Wi-Mall, por isso o seu contrato com este agente terminou.' },
            es: { subject: 'Contrato de agente finalizado', body: '{{agentName}} cerró su cuenta en Wi-Mall, así que tu contrato con este agente ha finalizado.' },
            ar: { subject: 'انتهى عقد الوكيل', body: 'أغلق {{agentName}} حسابه على Wi-Mall، لذا انتهى عقدك معه.' }
        },
        whatsapp: {
            text: {},
            template: { name: 'agency_agent_contract_ended_closure', bodyParams: ['{{agentName}}'] }
        },
        button: {
            type: 'url',
            label: { en: 'View agent', fr: 'Voir l\'agent', pt: 'Ver agente', es: 'Ver agente', ar: 'عرض الوكيل' },
            urlSuffix: 'agents/{{contractId}}'
        }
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
 * language. Called at notification consumer startup.
 */
export function assertAgencyCatalogComplete(): void {
    for (const situation of Object.keys(AGENCY_NOTIFICATION_CATALOG) as AgencyNotificationType[]) {
        const hasTemplate = AGENCY_NOTIFICATION_CATALOG[situation].whatsapp.template !== undefined;
        if (hasTemplate === AGENCY_IN_WINDOW_ONLY_SITUATIONS.has(situation)) {
            throw createAppError(
                ERROR_CODES.CONFIG_NOTIFICATION_CATALOG_INCOMPLETE,
                500,
                hasTemplate
                    ? `'${situation}' is listed as in-window-only but names a template`
                    : `'${situation}' has no WhatsApp template and is not listed in AGENCY_IN_WINDOW_ONLY_SITUATIONS — out of window it would reach nobody`
            );
        }
        for (const lang of SUPPORTED_LANGUAGES) {
            if (!AGENCY_NOTIFICATION_CATALOG[situation].base[lang]) {
                throw createAppError(
                    ERROR_CODES.CONFIG_NOTIFICATION_CATALOG_INCOMPLETE,
                    500,
                    `Missing '${lang}' base copy for agency notification situation '${situation}'`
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
export function renderAgencyInApp(
    situation: AgencyNotificationType,
    lang: Language,
    ctx: RenderContext
): { title: string; message: string } {
    const base = pickLang(AGENCY_NOTIFICATION_CATALOG[situation].base, lang)!;
    return {
        title: renderTemplate(base.subject, ctx),
        message: renderTemplate(base.body, ctx)
    };
}

/**
 * Render a secondary-channel's text in the given language, applying the
 * channel + language override over the language's base.
 */
export function renderAgencyChannelText(
    situation: AgencyNotificationType,
    channel: 'email' | 'telegram' | 'whatsapp',
    lang: Language,
    ctx: RenderContext
): ChannelText {
    const entry = AGENCY_NOTIFICATION_CATALOG[situation];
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

/** The Meta template name for a situation — null for an in-window-only one. */
export function agencyWhatsAppTemplateName(situation: AgencyNotificationType): string | null {
    return AGENCY_NOTIFICATION_CATALOG[situation].whatsapp.template?.name ?? null;
}

/** Render the ordered WhatsApp template body parameters for a situation. */
export function renderAgencyWhatsAppTemplateParams(
    situation: AgencyNotificationType,
    lang: Language,
    ctx: RenderContext
): string[] {
    const tpl = AGENCY_NOTIFICATION_CATALOG[situation].whatsapp.template;
    if (!tpl) return [];
    const inApp = renderAgencyInApp(situation, lang, ctx);
    const merged: RenderContext = { ...ctx, title: inApp.title, message: inApp.message };
    return tpl.bodyParams.map(param => renderTemplate(param, merged));
}

/**
 * Resolve a situation's action button into a localized label + absolute URL.
 * Returns null when the situation has no button or no base URL is configured.
 */
export function renderAgencyButton(
    situation: AgencyNotificationType,
    lang: Language,
    ctx: RenderContext,
    baseUrl: string | undefined
): { label: string; url: string; urlSuffix: string } | null {
    const button = AGENCY_NOTIFICATION_CATALOG[situation].button;
    if (!button) return null;

    const urlSuffix = renderTemplate(button.urlSuffix, ctx);
    const label = button.label[lang] ?? button.label[DEFAULT_LANGUAGE];
    const trimmedBase = baseUrl ? baseUrl.replace(/\/+$/, '') : '';
    const url = trimmedBase ? `${trimmedBase}/${urlSuffix}` : urlSuffix;

    return { label, url, urlSuffix };
}
