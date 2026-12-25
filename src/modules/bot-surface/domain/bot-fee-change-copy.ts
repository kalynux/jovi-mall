import { BotCopyLanguage, toBotCopyLanguage } from './bot-error-copy';
import { botChromeCopyGaps } from './bot-chrome-copy';

/**
 * Every word the chat says about a DELIVERY-FEE CHANGE after checkout (ADR-A11 § Fee changes
 * after checkout, W-H) — the question, its two buttons, and the sentence after each answer.
 *
 * ── WHY A TABLE OF ITS OWN ──────────────────────────────────────────────────
 * `bot-chrome-copy.ts` is shared by every stream in one working tree; a dozen keys for one
 * feature are a dozen chances of a lost write in a file other sessions edit. This table is
 * checked by the SAME function (`botChromeCopyGaps` — missing language, over-cap control,
 * dropped / stray placeholder), and refuses the boot the same way (`lifecycle.ts` calls
 * `assertBotFeeChangeCopyFits`).
 *
 * ── ⛔ NO NUMBER IS WRITTEN HERE OR COMPOSED BY THE CALLER ───────────────────
 * Every `{amount}` / `{proposed}` / `{before}` is filled with a string `formatBotPrice` made from
 * a figure the BACKEND read or planned (`planCustomerApprovedIncrease`, the frozen
 * `proposal.topup.amount`). Nothing in the chat — neither this table nor the model — subtracts
 * two fees. That is the whole reason the question is drawn by the server: a money question is
 * a fixed-wording turn with controls (`bot-surface.md` § 14.3, the truncated-confirmation lesson).
 */

type Copy = Record<BotCopyLanguage, string>;

// ── Controls (WhatsApp reply-button titles: 20) ─────────────────────────────

const ACCEPT_BUTTON: Copy = { en: 'Accept', fr: 'Accepter', pt: 'Aceitar', es: 'Aceptar', ar: 'قبول' };
const DECLINE_BUTTON: Copy = { en: 'Decline', fr: 'Refuser', pt: 'Recusar', es: 'Rechazar', ar: 'رفض' };
/** WhatsApp list-open button (20) for the "which change?" choice. */
const LIST_BUTTON: Copy = { en: 'Choose', fr: 'Choisir', pt: 'Escolher', es: 'Elegir', ar: 'اختر' };
/** WhatsApp list section heading (24). */
const SECTION_TITLE: Copy = {
    en: 'Delivery fees',
    fr: 'Frais de livraison',
    pt: 'Taxas de entrega',
    es: 'Tarifas de envío',
    ar: 'رسوم التوصيل',
};

// ── Bodies (uncapped; templates declared in FEE_TEMPLATES) ──────────────────

const QUESTION_HEADER: Copy = {
    en: 'Delivery fee change — order {order}',
    fr: 'Changement des frais de livraison — commande {order}',
    pt: 'Alteração da taxa de entrega — encomenda {order}',
    es: 'Cambio en la tarifa de envío — pedido {order}',
    ar: 'تغيير في رسوم التوصيل — الطلب {order}',
};

const ASKED_BY_COMPANY: Copy = {
    en: 'The delivery company is asking {proposed} instead of {before} to deliver your parcel.',
    fr: 'La société de livraison demande {proposed} au lieu de {before} pour livrer votre colis.',
    pt: 'A empresa de entregas pede {proposed} em vez de {before} para entregar a sua encomenda.',
    es: 'La empresa de envíos pide {proposed} en lugar de {before} para entregar tu paquete.',
    ar: 'تطلب شركة التوصيل {proposed} بدلًا من {before} لتوصيل طردك.',
};

const ASKED_AFTER_MOVE: Copy = {
    en: 'Your parcel was moved to another delivery company, which charges {proposed} instead of {before}.',
    fr: 'Votre colis a été confié à une autre société de livraison, qui facture {proposed} au lieu de {before}.',
    pt: 'A sua encomenda passou para outra empresa de entregas, que cobra {proposed} em vez de {before}.',
    es: 'Tu paquete pasó a otra empresa de envíos, que cobra {proposed} en lugar de {before}.',
    ar: 'نُقل طردك إلى شركة توصيل أخرى تتقاضى {proposed} بدلًا من {before}.',
};

const REASON_LINE: Copy = {
    en: 'Reason given: {reason}',
    fr: 'Motif indiqué : {reason}',
    pt: 'Motivo indicado: {reason}',
    es: 'Motivo indicado: {reason}',
    ar: 'السبب المذكور: {reason}',
};

const IF_ACCEPT_COD: Copy = {
    en: "If you accept, you'll pay {amount} more in cash at delivery.",
    fr: 'Si vous acceptez, vous paierez {amount} de plus en espèces à la livraison.',
    pt: 'Se aceitar, pagará mais {amount} em dinheiro na entrega.',
    es: 'Si aceptas, pagarás {amount} más en efectivo al recibirlo.',
    ar: 'إذا وافقت، ستدفع {amount} إضافية نقدًا عند التسليم.',
};

const IF_ACCEPT_ONLINE: Copy = {
    en: "If you accept, you'll pay the difference of {amount} before your parcel is collected.",
    fr: 'Si vous acceptez, vous paierez la différence de {amount} avant l’enlèvement de votre colis.',
    pt: 'Se aceitar, paga a diferença de {amount} antes de a encomenda ser recolhida.',
    es: 'Si aceptas, pagas la diferencia de {amount} antes de que se recoja tu paquete.',
    ar: 'إذا وافقت، تدفع الفرق البالغ {amount} قبل استلام طردك.',
};

const IF_DECLINE_COMPANY: Copy = {
    en: 'If you decline, the delivery company keeps the old price, asks once more, or steps back and the shop picks another one.',
    fr: 'Si vous refusez, la société de livraison garde l’ancien prix, redemande une fois, ou se retire et la boutique en choisit une autre.',
    pt: 'Se recusar, a empresa de entregas mantém o preço anterior, pede mais uma vez, ou desiste e a loja escolhe outra.',
    es: 'Si rechazas, la empresa de envíos mantiene el precio anterior, vuelve a pedir una vez, o se retira y la tienda elige otra.',
    ar: 'إذا رفضت، تحتفظ شركة التوصيل بالسعر القديم، أو تطلب مرة أخرى، أو تنسحب فيختار المتجر شركة أخرى.',
};

const IF_DECLINE_MOVE: Copy = {
    en: 'If you decline, the shop pays the difference — you pay nothing more.',
    fr: 'Si vous refusez, la boutique paie la différence — vous ne payez rien de plus.',
    pt: 'Se recusar, a loja paga a diferença — não paga nada a mais.',
    es: 'Si rechazas, la tienda paga la diferencia — no pagas nada más.',
    ar: 'إذا رفضت، يدفع المتجر الفرق — ولن تدفع أي مبلغ إضافي.',
};

const ACCEPT_QUESTION: Copy = {
    en: 'Your parcel is waiting on your answer. Do you accept the new delivery fee?',
    fr: 'Votre colis attend votre réponse. Vous acceptez les nouveaux frais de livraison ?',
    pt: 'A sua encomenda aguarda a sua resposta. Aceita a nova taxa de entrega?',
    es: 'Tu paquete espera tu respuesta. ¿Aceptas la nueva tarifa de envío?',
    ar: 'طردك ينتظر ردك. هل توافق على رسوم التوصيل الجديدة؟',
};

const PAY_QUESTION: Copy = {
    en: 'You accepted {proposed} for the delivery of order {order}. Pay the difference of {amount} and your parcel can be collected.',
    fr: 'Vous avez accepté {proposed} pour la livraison de la commande {order}. Payez la différence de {amount} et votre colis pourra être enlevé.',
    pt: 'Aceitou {proposed} pela entrega da encomenda {order}. Pague a diferença de {amount} e a encomenda poderá ser recolhida.',
    es: 'Aceptaste {proposed} por el envío del pedido {order}. Paga la diferencia de {amount} y tu paquete podrá recogerse.',
    ar: 'وافقت على {proposed} لتوصيل الطلب {order}. ادفع الفرق البالغ {amount} ليتم استلام طردك.',
};

/** 2026-10-14 — the CUSTOMER's own proposal, accepted by the company: the difference is due. */
const PAY_QUESTION_OWN: Copy = {
    en: 'The delivery company accepted your {proposed} for the delivery of order {order}. Pay the difference of {amount} and your parcel can be collected.',
    fr: 'La société de livraison a accepté vos {proposed} pour la livraison de la commande {order}. Payez la différence de {amount} et votre colis pourra être enlevé.',
    pt: 'A empresa de entregas aceitou os seus {proposed} pela entrega da encomenda {order}. Pague a diferença de {amount} e a encomenda poderá ser recolhida.',
    es: 'La empresa de envíos aceptó tus {proposed} por el envío del pedido {order}. Paga la diferencia de {amount} y tu paquete podrá recogerse.',
    ar: 'قبلت شركة التوصيل اقتراحك {proposed} لتوصيل الطلب {order}. ادفع الفرق البالغ {amount} ليتم استلام طردك.',
};

const PAY_FROM: Copy = {
    en: "It'll be charged to your mobile money {phone}.",
    fr: 'Le montant sera débité de votre mobile money {phone}.',
    pt: 'O valor será cobrado no seu mobile money {phone}.',
    es: 'Se cobrará en tu mobile money {phone}.',
    ar: 'سيُخصم المبلغ من محفظتك المحمولة {phone}.',
};

const PAY_ON_WEBSITE: Copy = {
    en: "There's no mobile money number on your account, so you can pay it on the order page.",
    fr: 'Il n’y a pas de numéro mobile money sur votre compte, vous pouvez donc payer depuis la page de la commande.',
    pt: 'Não há número de mobile money na sua conta, por isso pague na página da encomenda.',
    es: 'No hay ningún número de mobile money en tu cuenta, así que págalo en la página del pedido.',
    ar: 'لا يوجد رقم محفظة محمولة في حسابك، لذا ادفع من صفحة الطلب.',
};

const ACCEPTED_COD: Copy = {
    en: 'Done — the delivery fee for order {order} is now {proposed}. You\'ll pay {amount} more in cash at delivery.',
    fr: 'C’est fait — les frais de livraison de la commande {order} sont maintenant de {proposed}. Vous paierez {amount} de plus en espèces à la livraison.',
    pt: 'Feito — a taxa de entrega da encomenda {order} é agora {proposed}. Pagará mais {amount} em dinheiro na entrega.',
    es: 'Hecho — la tarifa de envío del pedido {order} ahora es {proposed}. Pagarás {amount} más en efectivo al recibirlo.',
    ar: 'تم — أصبحت رسوم توصيل الطلب {order} الآن {proposed}. ستدفع {amount} إضافية نقدًا عند التسليم.',
};

const ACCEPTED_NOTHING_TO_PAY: Copy = {
    en: 'Done — the delivery fee for order {order} is now {proposed}. You\'ve got nothing more to pay.',
    fr: 'C’est fait — les frais de livraison de la commande {order} sont maintenant de {proposed}. Vous n’avez rien de plus à payer.',
    pt: 'Feito — a taxa de entrega da encomenda {order} é agora {proposed}. Não tem mais nada a pagar.',
    es: 'Hecho — la tarifa de envío del pedido {order} ahora es {proposed}. No tienes nada más que pagar.',
    ar: 'تم — أصبحت رسوم توصيل الطلب {order} الآن {proposed}. لا يوجد عليك أي مبلغ إضافي.',
};

const DECLINED_COMPANY: Copy = {
    en: "Okay, you've declined. The delivery company either keeps the old price, asks once more, or steps back and the shop picks another one — you'll hear about it here.",
    fr: 'D’accord, vous avez refusé. La société de livraison garde l’ancien prix, redemande une fois, ou se retire et la boutique en choisit une autre — vous aurez la suite ici.',
    pt: 'Certo, recusou. A empresa de entregas mantém o preço anterior, pede mais uma vez, ou desiste e a loja escolhe outra — será avisado aqui.',
    es: 'Vale, has rechazado. La empresa de envíos mantiene el precio anterior, vuelve a pedir una vez, o se retira y la tienda elige otra — te avisaremos aquí.',
    ar: 'حسنًا، لقد رفضت. ستحتفظ شركة التوصيل بالسعر القديم، أو تطلب مرة أخرى، أو تنسحب فيختار المتجر شركة أخرى — وسنخبرك هنا.',
};

const DECLINED_MOVE: Copy = {
    en: "Okay, you've declined — the shop pays the difference. You pay nothing more for this delivery.",
    fr: 'D’accord, vous avez refusé — la boutique paie la différence. Vous ne payez rien de plus pour cette livraison.',
    pt: 'Certo, recusou — a loja paga a diferença. Não paga nada a mais por esta entrega.',
    es: 'Vale, has rechazado — la tienda paga la diferencia. No pagas nada más por este envío.',
    ar: 'حسنًا، لقد رفضت — سيدفع المتجر الفرق. لن تدفع أي مبلغ إضافي مقابل هذا التوصيل.',
};

/** 2026-10-14 — the customer took back (or declined to pay) their OWN proposal. */
const DECLINED_OWN: Copy = {
    en: "Done — I've withdrawn your proposal. The delivery fee stays as it was.",
    fr: 'C’est fait, j’ai retiré votre proposition. Les frais de livraison restent inchangés.',
    pt: 'Feito — retirei a sua proposta. A taxa de entrega mantém-se.',
    es: 'Hecho — he retirado tu propuesta. La tarifa de envío no cambia.',
    ar: 'تم — سحبت اقتراحك. تبقى رسوم التوصيل كما كانت.',
};

/** 2026-10-14 — the customer proposed a delivery fee to the delivery company. */
const PROPOSAL_SENT: Copy = {
    en: 'Sent — you proposed {proposed} instead of {before} to {agency} for order {order}. Your parcel\'s waiting for their answer, and you\'ll hear back here.',
    fr: 'Envoyé — vous avez proposé {proposed} au lieu de {before} à {agency} pour la commande {order}. Votre colis attend leur réponse, et vous l’aurez ici.',
    pt: 'Enviado — propôs {proposed} em vez de {before} a {agency} para a encomenda {order}. A encomenda aguarda a resposta deles; será avisado aqui.',
    es: 'Enviado — propusiste {proposed} en lugar de {before} a {agency} para el pedido {order}. Tu paquete espera su respuesta; te avisaremos aquí.',
    ar: 'تم الإرسال — اقترحت {proposed} بدلًا من {before} على {agency} للطلب {order}. طردك ينتظر ردّهم وسنخبرك هنا.',
};

const CHANGED_SINCE: Copy = {
    en: "That delivery fee has changed since — here's the current one:",
    fr: 'Ces frais de livraison ont changé depuis. Voici la demande actuelle :',
    pt: 'Essa taxa de entrega mudou entretanto. Aqui está o pedido atual:',
    es: 'Esa tarifa de envío ha cambiado desde entonces. Esta es la actual:',
    ar: 'تغيّرت رسوم التوصيل هذه منذ ذلك الحين. إليك الطلب الحالي:',
};

const NO_LONGER_WAITING: Copy = {
    en: "This delivery fee change isn't waiting for your answer any more.",
    fr: 'Ce changement de frais de livraison n’attend plus votre réponse.',
    pt: 'Esta alteração da taxa de entrega já não aguarda a sua resposta.',
    es: 'Este cambio de tarifa de envío ya no espera tu respuesta.',
    ar: 'لم يعد تغيير رسوم التوصيل هذا بانتظار ردك.',
};

const NOTHING_PENDING: Copy = {
    en: 'No delivery fee change is waiting for you.',
    fr: 'Aucun changement de frais de livraison n’attend votre réponse.',
    pt: 'Nenhuma alteração da taxa de entrega aguarda a sua resposta.',
    es: 'Ningún cambio de tarifa de envío espera tu respuesta.',
    ar: 'لا يوجد أي تغيير في رسوم التوصيل بانتظارك.',
};

const CHOOSE_ONE: Copy = {
    en: 'Several delivery fee changes are waiting for you. Which one would you like to see?',
    fr: 'Plusieurs changements de frais de livraison attendent votre réponse. Lequel voulez-vous voir ?',
    pt: 'Há várias alterações da taxa de entrega à sua espera. Qual quer ver?',
    es: 'Hay varios cambios de tarifa de envío esperándote. ¿Cuál quieres ver?',
    ar: 'هناك عدة تغييرات في رسوم التوصيل بانتظارك. أيها تريد أن ترى؟',
};

/** A list row's description (WhatsApp: 72). */
const ROW_TO_ANSWER: Copy = {
    en: '{proposed} instead of {before} · your answer',
    fr: '{proposed} au lieu de {before} · votre réponse',
    pt: '{proposed} em vez de {before} · a sua resposta',
    es: '{proposed} en lugar de {before} · tu respuesta',
    ar: '{proposed} بدلًا من {before} · بانتظار ردك',
};

const ROW_TO_PAY: Copy = {
    en: '{amount} to pay',
    fr: '{amount} à payer',
    pt: '{amount} a pagar',
    es: '{amount} por pagar',
    ar: '{amount} للدفع',
};

/** A list row's label on Telegram (one 64-character button) and its WhatsApp title source. */
const ROW_LABEL: Copy = {
    en: 'Order {order}',
    fr: 'Commande {order}',
    pt: 'Encomenda {order}',
    es: 'Pedido {order}',
    ar: 'الطلب {order}',
};

const COMBINED_SENT: Copy = {
    en: "Done — I've asked {agency} for a combined price on {count} parcels. Fees can only go down, and you'll hear back here as soon as they answer.",
    fr: 'C’est fait, j’ai demandé à {agency} un prix groupé pour {count} colis. Les frais ne peuvent que baisser, et vous aurez leur réponse ici dès qu’elle arrive.',
    pt: 'Feito — pedi a {agency} um preço conjunto para {count} encomendas. As taxas só podem baixar, e será avisado aqui assim que responderem.',
    es: 'Listo, he pedido a {agency} un precio combinado para {count} paquetes. Las tarifas solo pueden bajar, y te avisaremos aquí en cuanto respondan.',
    ar: 'تم، طلبت من {agency} سعرًا مجمّعًا لـ {count} طرود. لا يمكن للرسوم إلا أن تنخفض، وسنخبرك هنا فور الرد.',
};

const COMBINED_CANCELLED: Copy = {
    en: 'Your combined delivery request was cancelled. Your delivery fees stay as they are.',
    fr: 'Votre demande de livraison groupée a été annulée. Vos frais de livraison restent inchangés.',
    pt: 'O seu pedido de entrega conjunta foi cancelado. As taxas de entrega mantêm-se.',
    es: 'Tu solicitud de envío combinado se canceló. Tus tarifas de envío no cambian.',
    ar: 'أُلغي طلب التوصيل المجمّع. تبقى رسوم التوصيل كما هي.',
};

const FEE_COPY = Object.freeze({
    acceptButton: { copy: ACCEPT_BUTTON, cap: 20 },
    declineButton: { copy: DECLINE_BUTTON, cap: 20 },
    listButton: { copy: LIST_BUTTON, cap: 20 },
    sectionTitle: { copy: SECTION_TITLE, cap: 24 },
    questionHeader: { copy: QUESTION_HEADER, cap: null },
    askedByCompany: { copy: ASKED_BY_COMPANY, cap: null },
    askedAfterMove: { copy: ASKED_AFTER_MOVE, cap: null },
    reasonLine: { copy: REASON_LINE, cap: null },
    ifAcceptCod: { copy: IF_ACCEPT_COD, cap: null },
    ifAcceptOnline: { copy: IF_ACCEPT_ONLINE, cap: null },
    ifDeclineCompany: { copy: IF_DECLINE_COMPANY, cap: null },
    ifDeclineMove: { copy: IF_DECLINE_MOVE, cap: null },
    acceptQuestion: { copy: ACCEPT_QUESTION, cap: null },
    payQuestion: { copy: PAY_QUESTION, cap: null },
    payFrom: { copy: PAY_FROM, cap: null },
    payOnWebsite: { copy: PAY_ON_WEBSITE, cap: null },
    acceptedCod: { copy: ACCEPTED_COD, cap: null },
    acceptedNothingToPay: { copy: ACCEPTED_NOTHING_TO_PAY, cap: null },
    declinedCompany: { copy: DECLINED_COMPANY, cap: null },
    declinedMove: { copy: DECLINED_MOVE, cap: null },
    declinedOwn: { copy: DECLINED_OWN, cap: null },
    payQuestionOwn: { copy: PAY_QUESTION_OWN, cap: null },
    proposalSent: { copy: PROPOSAL_SENT, cap: null },
    changedSince: { copy: CHANGED_SINCE, cap: null },
    noLongerWaiting: { copy: NO_LONGER_WAITING, cap: null },
    nothingPending: { copy: NOTHING_PENDING, cap: null },
    chooseOne: { copy: CHOOSE_ONE, cap: null },
    // ⚠ 72 — a WhatsApp list row DESCRIPTION. Measured with the values filled by the caller too.
    rowToAnswer: { copy: ROW_TO_ANSWER, cap: null },
    rowToPay: { copy: ROW_TO_PAY, cap: null },
    rowLabel: { copy: ROW_LABEL, cap: null },
    combinedSent: { copy: COMBINED_SENT, cap: null },
    combinedCancelled: { copy: COMBINED_CANCELLED, cap: null },
} as const);

export type BotFeeCopyKey = keyof typeof FEE_COPY;

const FEE_TEMPLATES: Readonly<Partial<Record<BotFeeCopyKey, readonly string[]>>> = Object.freeze({
    questionHeader: ['order'],
    askedByCompany: ['proposed', 'before'],
    askedAfterMove: ['proposed', 'before'],
    reasonLine: ['reason'],
    ifAcceptCod: ['amount'],
    ifAcceptOnline: ['amount'],
    payQuestion: ['proposed', 'order', 'amount'],
    payQuestionOwn: ['proposed', 'order', 'amount'],
    proposalSent: ['proposed', 'before', 'agency', 'order'],
    payFrom: ['phone'],
    acceptedCod: ['order', 'proposed', 'amount'],
    acceptedNothingToPay: ['order', 'proposed'],
    rowToAnswer: ['proposed', 'before'],
    rowToPay: ['amount'],
    rowLabel: ['order'],
    combinedSent: ['agency', 'count'],
});

const PLACEHOLDER = /\{([a-zA-Z]+)\}/g;

/** One string, in the customer's language — English, never the key, when a language is missing. */
export function botFeeCopy(key: BotFeeCopyKey, language: string | null | undefined): string {
    const { copy } = FEE_COPY[key];
    return copy[toBotCopyLanguage(language)] ?? copy.en;
}

/**
 * A template, filled. Never throws: an unfilled placeholder is left as written (the boot assert
 * guarantees every language carries exactly the declared ones).
 */
export function botFeeCopyFill(
    key: BotFeeCopyKey,
    language: string | null | undefined,
    values: Readonly<Record<string, string>>,
): string {
    return botFeeCopy(key, language).replace(PLACEHOLDER, (whole: string, name: string) =>
        (Object.prototype.hasOwnProperty.call(values, name) ? values[name] : whole));
}

/** Every way this table is unusable — the same checks the chrome table gets. Exported for the suite. */
export function botFeeChangeCopyGaps(): string[] {
    return botChromeCopyGaps(FEE_COPY, FEE_TEMPLATES);
}

/** Refuse to boot on a missing translation, an over-cap control or a broken placeholder. */
export function assertBotFeeChangeCopyFits(): void {
    const gaps = botFeeChangeCopyGaps();
    if (gaps.length > 0) {
        // eslint-disable-next-line no-restricted-syntax -- boot assertion, no request in flight
        throw new Error(`[BotSurface] delivery-fee copy is unusable: ${gaps.join('; ')}`);
    }
}

/** ⚠ Exported for `test:bot-fee-changes`. */
export const __FEE_COPY_TABLE = FEE_COPY;
export const __FEE_COPY_TEMPLATES = FEE_TEMPLATES;
