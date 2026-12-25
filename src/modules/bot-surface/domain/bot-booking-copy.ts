/**
 * What the CHAT says after a booking screen closes — five languages, no platform words.
 *
 * ── WHY THE CHAT SPEAKS AT ALL ──────────────────────────────────────────────
 * A screen that is about to close is the wrong place for a receipt, and the platform's own
 * booking message is not a substitute for one: it goes to a SINGLE secondary channel chosen in
 * the order Telegram → email → WhatsApp, so a WhatsApp customer with a verified email address
 * receives it by email; and it sits under the "booking updates" preference, so a customer who
 * muted those gets nothing at all. A receipt for something the customer just did in this
 * conversation must arrive in this conversation, and must not be silenceable by a setting about
 * updates.
 *
 * ⚠ **Booked and MOVED are different sentences.** Telling somebody their appointment is "booked"
 * when they moved one reads as a second appointment — the same error the reschedule notification
 * avoids by naming both times.
 *
 * ⚠ **Nothing here computes.** The reference and the time are produced by `booking.core.ts` in
 * the shop's timezone and placed as they arrive; a screen and a chat that format a time
 * separately disagree the first time one of them is changed.
 */
import { Language } from '../../notifications/catalog/notification-i18n';

/**
 * What a control can hold, and the rule that goes with it.
 *
 * ⚠ **A row title built from DATA must DISTINGUISH two rows, and the case to check is French or
 * Arabic — never English.** Three live lists were found on 2026-09-20 rendering two identical
 * rows to a French customer where the English read perfectly distinctly, including a downloads
 * picker where the customer then chose paid content at random. A booking row is built from a
 * service name and a time, both data, and Arabic is the longest of the five languages here.
 *
 * So the TIME goes in the row title rather than the description: two appointments for the same
 * service differ by nothing else, and a title truncated before the time makes them identical.
 */
export const BOOKING_TEXT_CAPS = Object.freeze({
    /** WhatsApp list row title. */
    rowTitle: 24,
    /** WhatsApp list row description. */
    rowDescription: 72,
    /** Reply/quick-reply button title. */
    button: 20,
    /** Flow option title. */
    option: 30,
});

/**
 * Cut to fit, keeping the END when the end is what distinguishes it.
 *
 * ⚠ Truncating a booking row from the right removes the time — the only thing telling two
 * appointments apart. So the SERVICE is shortened and the time kept whole.
 */
export function fitBookingRowTitle(service: string, when: string): string {
    const cap = BOOKING_TEXT_CAPS.rowTitle;
    const tail = ` · ${when}`;
    if (tail.length >= cap) return when.slice(0, cap);
    const room = cap - tail.length;
    const head = service.length > room ? `${service.slice(0, Math.max(1, room - 1))}…` : service;
    return `${head}${tail}`;
}

export interface BookingChatReceipt {
    /** `BKG-2026-000123`, or the id when a booking predates the reference. */
    reference: string;
    /** "Tue 22 Sep 14:00", already localised and already in the shop's timezone. */
    when: string;
    /** The service's name as the catalogue holds it. */
    service: string;
}

type Copy = Record<Language, (r: BookingChatReceipt) => string>;

const BOOKED: Copy = {
    en: (r) => `Booked: ${r.service}, ${r.when}. Your reference is ${r.reference}.`,
    fr: (r) => `Réservé : ${r.service}, ${r.when}. Votre référence est ${r.reference}.`,
    pt: (r) => `Reservado: ${r.service}, ${r.when}. A sua referência é ${r.reference}.`,
    es: (r) => `Reservado: ${r.service}, ${r.when}. Tu referencia es ${r.reference}.`,
    ar: (r) => `تم الحجز: ${r.service}، ${r.when}. رقمك المرجعي هو ${r.reference}.`,
};

const MOVED: Copy = {
    en: (r) => `Moved: ${r.service} is now ${r.when}. Your reference is still ${r.reference}.`,
    fr: (r) => `Déplacé : ${r.service} est maintenant le ${r.when}. Votre référence reste ${r.reference}.`,
    pt: (r) => `Alterado: ${r.service} passou para ${r.when}. A sua referência continua ${r.reference}.`,
    es: (r) => `Movido: ${r.service} ahora es el ${r.when}. Tu referencia sigue siendo ${r.reference}.`,
    ar: (r) => `تم النقل: ${r.service} أصبح ${r.when}. رقمك المرجعي لا يزال ${r.reference}.`,
};

/**
 * A move that became a REQUEST (owner decision D-8): the shop approves this service's bookings by
 * hand, so the appointment keeps its time until they accept. ⚠ Never "Moved" — the customer would
 * turn up at a time the shop never agreed to.
 */
const MOVE_REQUESTED: Copy = {
    en: (r) => `Requested: ${r.service} at ${r.when}. The shop still has to accept — until then your appointment keeps its current time. Reference ${r.reference}.`,
    fr: (r) => `Demandé : ${r.service} le ${r.when}. La boutique doit encore accepter — d'ici là, votre rendez-vous garde son horaire actuel. Référence ${r.reference}.`,
    pt: (r) => `Pedido: ${r.service} em ${r.when}. A loja ainda tem de aceitar — até lá, a sua marcação mantém a hora atual. Referência ${r.reference}.`,
    es: (r) => `Solicitado: ${r.service} el ${r.when}. La tienda aún debe aceptar; hasta entonces tu cita mantiene su hora actual. Referencia ${r.reference}.`,
    ar: (r) => `تم الطلب: ${r.service} في ${r.when}. لا يزال على المتجر القبول — وحتى ذلك يبقى موعدك في وقته الحالي. المرجع ${r.reference}.`,
};

const MOVE_REQUESTED_ACK: Record<Language, string> = {
    en: "I've asked the shop to move your appointment. It keeps its current time until they accept.",
    fr: 'J\'ai demandé à la boutique de déplacer votre rendez-vous. Il garde son horaire actuel jusqu\'à leur accord.',
    pt: 'Pedi à loja para alterar a sua marcação. Mantém a hora atual até aceitarem.',
    es: 'He pedido a la tienda que mueva tu cita. Mantiene su hora actual hasta que acepten.',
    ar: 'طلبت من المتجر نقل موعدك. يبقى في وقته الحالي حتى يوافقوا.',
};

/**
 * ⚠ **A `pending` booking is NOT confirmed, and saying so is the whole point of this line.**
 * A `manual`-mode service is an appointment the shop has not accepted yet; telling a customer it
 * is booked, and then that it was declined, is worse than telling them it is requested. This is
 * the same distinction `toBotBookingDto` refuses to relay as a payment state.
 */
const AWAITING_SHOP: Record<Language, string> = {
    en: "The shop still has to accept it — I'll let you know as soon as they do.",
    fr: "La boutique doit encore l'accepter — je vous préviens dès que c'est fait.",
    pt: 'A loja ainda tem de aceitar — aviso assim que o fizer.',
    es: 'La tienda todavía debe aceptarla — te aviso en cuanto lo haga.',
    ar: 'لا يزال المتجر بحاجة إلى قبوله — سأخبرك بمجرد أن يفعل.',
};

const pick = <T>(table: Record<Language, T>, language: string | null | undefined): T =>
    table[(language ?? 'en') as Language] ?? table.en;

/**
 * Every word the two booking SCREENS show.
 *
 * ⚠ **Served with the data, not held by the page**, exactly as the support form does it. A page
 * that holds English is a page that must be edited in two places when a word changes, and — the
 * binding reason — the WhatsApp Flow renders the same screens from the same read, so one set of
 * words is what keeps the two channels saying the same thing.
 *
 * ⚠ **`timesAvailable` is a FUNCTION** because a count sits inside the sentence in every language
 * and a page cannot build one. It is a description line under a day, never a plural rule the
 * client has to know.
 */
export interface BookingScreenCopy {
    listTitle: string;
    listEmpty: string;
    pickTitle: string;
    pickDay: string;
    pickTime: string;
    confirm: string;
    back: string;
    movingNotice: string;
    changeTime: string;
    timesAvailable: (count: number) => string;
    /** `bp`, the price of the appointment. */
    payTitle: string;
    /** `bp`, what a longer job came to above the quote. A different sentence, not a variant. */
    payBalanceTitle: string;
    /** Above the optional number field: what happens if it is left empty. */
    payNumberHint: string;
    payButton: string;
    /**
     * ⚠ **What the screen says after the charge is STARTED — and it never says "paid".**
     * A mobile-money charge is approved on a handset, minutes later, on a device this screen
     * cannot see. The outcome reaches the customer through the payment path, which speaks only
     * where the gateway actually gave a verdict — so a screen claiming success or failure here
     * would be reaching a verdict the platform deliberately has not.
     */
    paySent: string;
    /**
     * `bk`, once the confirm has been accepted. The receipt itself is the chat's; this line only
     * says where to look. `bk.html` read `copy.sent` for months while this table had no such key,
     * so the line was English in every language.
     */
    sent: string;
    /**
     * `bk`, when somebody else took the time between picking and confirming (a 409).
     *
     * ⚠ **"Ask me again", never "choose another"**: the confirm has already SPENT the handle, so
     * the page cannot go back to the day list — a re-read of a spent handle answers "no longer
     * available". Re-issuing a picker on the spot is an owner decision (plan Q-3), not something
     * this sentence may promise.
     */
    slotTaken: string;
    /**
     * `bp`, when the appointment has nothing left to charge — cancelled, already paid, never
     * needed paying, or a balance already settled. Said at the READ, before any button is drawn,
     * so it costs the customer nothing; said at Pay it would have cost the handle.
     */
    payNothingDue: string;
    /** `bl`, the Pay button on an unpaid row. Reuses the screen's own pay word. */
    payRow: string;
    /**
     * `bl`, when Pay was pressed on a row that changed since the list was drawn (paid meanwhile,
     * cancelled, a payment already on its way). The list redraws under this line.
     */
    listChanged: string;
    /** `bl`, the two answers on a row whose price is waiting on the customer (owner, 2026-11-03). */
    acceptPrice: string;
    declinePrice: string;
    /** `{price}` and `{previous}` are placed here, on the server: the page formats nothing. */
    priceOffer: string;
    /** The same with a new time, because one answer covers both. `{when}` is on the shop's clock. */
    priceMove: string;
    priceDeclineNote: string;
    priceAccepted: string;
    priceDeclined: string;
    /** A payment is in flight, so the price cannot move yet. */
    priceBusy: string;
}

const SCREEN: Record<Language, BookingScreenCopy> = {
    en: {
        listTitle: 'Your appointments',
        listEmpty: "You don't have any appointments yet.",
        pickTitle: 'Pick a time',
        pickDay: 'Choose a day',
        pickTime: 'Choose a time',
        confirm: 'Confirm',
        back: 'Back',
        movingNotice: 'Moving your appointment',
        changeTime: 'Change time',
        timesAvailable: (n) => (n === 1 ? '1 time free' : `${n} times free`),
        payTitle: 'Pay for your appointment',
        payBalanceTitle: 'Pay the balance',
        payNumberHint: 'Leave empty to use the number on your account.',
        payButton: 'Pay now',
        paySent: 'I\'ve sent the request to your phone. Approve it there and I\'ll tell you in the chat.',
        sent: "Done — I've told you in the chat.",
        slotTaken: "Somebody just took that time. Ask me again in the chat and I'll show you what's left.",
        payNothingDue: "There's nothing to pay on this appointment.",
        payRow: 'Pay now',
        listChanged: "That appointment's changed — here's where it stands now.",
        acceptPrice: "Accept price",
        declinePrice: "Decline price",
        priceOffer: "New price proposed: {price}, instead of {previous}.",
        priceMove: "New time proposed: {when}, at {price} instead of {previous}.",
        priceDeclineNote: "If you decline, you can cancel with a full refund.",
        priceAccepted: "Done — your appointment is updated. If anything is owed, you can pay it below.",
        priceDeclined: "Got it — nothing's changed. You can still cancel with a full refund.",
        priceBusy: "A payment's still going through. Give it a moment, then try again.",
    },
    fr: {
        listTitle: 'Vos rendez-vous',
        listEmpty: "Vous n'avez pas encore de rendez-vous.",
        pickTitle: 'Choisissez un horaire',
        pickDay: 'Choisissez un jour',
        pickTime: 'Choisissez une heure',
        confirm: 'Confirmer',
        back: 'Retour',
        movingNotice: 'Déplacement de votre rendez-vous',
        changeTime: "Changer l'horaire",
        timesAvailable: (n) => (n === 1 ? '1 horaire libre' : `${n} horaires libres`),
        payTitle: 'Payer votre rendez-vous',
        payBalanceTitle: 'Payer le solde',
        payNumberHint: 'Laissez vide pour utiliser le numéro de votre compte.',
        payButton: 'Payer maintenant',
        paySent: 'J\'ai envoyé la demande sur votre téléphone. Validez-la et je vous préviens dans la conversation.',
        sent: "C'est fait, je vous l'ai dit dans la conversation.",
        slotTaken: "Quelqu'un vient de prendre cet horaire. Redemandez-moi dans la conversation et je vous montre ce qui reste.",
        payNothingDue: "Il n'y a rien à payer pour ce rendez-vous.",
        payRow: 'Payer maintenant',
        listChanged: "Ce rendez-vous a changé — voici où il en est.",
        acceptPrice: "Accepter le prix",
        declinePrice: "Refuser le prix",
        priceOffer: "Nouveau prix proposé : {price}, au lieu de {previous}.",
        priceMove: "Nouvel horaire proposé : {when}, à {price} au lieu de {previous}.",
        priceDeclineNote: "Si vous refusez, vous pouvez annuler avec un remboursement intégral.",
        priceAccepted: "C'est fait — votre rendez-vous est mis à jour. Si un montant est dû, vous pouvez le payer ci-dessous.",
        priceDeclined: "C'est noté — rien n'a changé. Vous pouvez toujours annuler avec un remboursement intégral.",
        priceBusy: "Un paiement est encore en cours. Patientez un instant, puis réessayez.",
    },
    pt: {
        listTitle: 'As suas marcações',
        listEmpty: 'Ainda não tem marcações.',
        pickTitle: 'Escolha um horário',
        pickDay: 'Escolha um dia',
        pickTime: 'Escolha uma hora',
        confirm: 'Confirmar',
        back: 'Voltar',
        movingNotice: 'A alterar a sua marcação',
        changeTime: 'Alterar horário',
        timesAvailable: (n) => (n === 1 ? '1 horário livre' : `${n} horários livres`),
        payTitle: 'Pagar a sua marcação',
        payBalanceTitle: 'Pagar o saldo',
        payNumberHint: 'Deixe vazio para usar o número da sua conta.',
        payButton: 'Pagar agora',
        paySent: 'Enviei o pedido para o seu telemóvel. Aprove-o e aviso-o na conversa.',
        sent: 'Pronto — já lhe disse na conversa.',
        slotTaken: 'Alguém acabou de reservar essa hora. Pergunte-me de novo na conversa e mostro-lhe o que resta.',
        payNothingDue: 'Não há nada a pagar nesta marcação.',
        payRow: 'Pagar agora',
        listChanged: 'Essa marcação mudou. Eis o ponto em que está agora.',
        acceptPrice: "Aceitar preço",
        declinePrice: "Recusar preço",
        priceOffer: "Novo preço proposto: {price}, em vez de {previous}.",
        priceMove: "Nova hora proposta: {when}, por {price} em vez de {previous}.",
        priceDeclineNote: "Se recusar, pode cancelar com reembolso total.",
        priceAccepted: "Feito — a sua marcação foi atualizada. Se houver algo em dívida, pode pagar abaixo.",
        priceDeclined: "Entendido — nada mudou. Ainda pode cancelar com reembolso total.",
        priceBusy: "Um pagamento ainda está em curso. Aguarde um momento e tente de novo.",
    },
    es: {
        listTitle: 'Tus citas',
        listEmpty: 'Todavía no tienes citas.',
        pickTitle: 'Elige un horario',
        pickDay: 'Elige un día',
        pickTime: 'Elige una hora',
        confirm: 'Confirmar',
        back: 'Atrás',
        movingNotice: 'Moviendo tu cita',
        changeTime: 'Cambiar horario',
        timesAvailable: (n) => (n === 1 ? '1 horario libre' : `${n} horarios libres`),
        payTitle: 'Paga tu cita',
        payBalanceTitle: 'Paga el saldo',
        payNumberHint: 'Déjalo vacío para usar el número de tu cuenta.',
        payButton: 'Pagar ahora',
        paySent: 'He enviado la solicitud a tu teléfono. Apruébala y te aviso en el chat.',
        sent: 'Listo — te lo he dicho en el chat.',
        slotTaken: 'Alguien acaba de reservar esa hora. Pregúntame otra vez en el chat y te muestro lo que queda.',
        payNothingDue: 'No hay nada que pagar en esta cita.',
        payRow: 'Pagar ahora',
        listChanged: 'Esa cita ha cambiado. Así está ahora.',
        acceptPrice: "Aceptar precio",
        declinePrice: "Rechazar precio",
        priceOffer: "Nuevo precio propuesto: {price}, en lugar de {previous}.",
        priceMove: "Nueva hora propuesta: {when}, por {price} en lugar de {previous}.",
        priceDeclineNote: "Si rechazas, puedes cancelar con reembolso completo.",
        priceAccepted: "Listo — tu cita está actualizada. Si queda algo por pagar, puedes hacerlo abajo.",
        priceDeclined: "Entendido — nada ha cambiado. Aún puedes cancelar con reembolso completo.",
        priceBusy: "Un pago sigue en curso. Espera un momento e inténtalo de nuevo.",
    },
    ar: {
        listTitle: 'مواعيدك',
        listEmpty: 'ليس لديك مواعيد بعد.',
        pickTitle: 'اختر وقتًا',
        pickDay: 'اختر يومًا',
        pickTime: 'اختر الساعة',
        confirm: 'تأكيد',
        back: 'رجوع',
        movingNotice: 'جارٍ نقل موعدك',
        changeTime: 'تغيير الموعد',
        timesAvailable: (n) => (n === 1 ? 'وقت واحد متاح' : `${n} أوقات متاحة`),
        payTitle: 'ادفع لموعدك',
        payBalanceTitle: 'ادفع الرصيد',
        payNumberHint: 'اتركه فارغًا لاستخدام الرقم المسجل في حسابك.',
        payButton: 'ادفع الآن',
        paySent: 'أرسلت الطلب إلى هاتفك. وافق عليه وسأخبرك في المحادثة.',
        sent: 'تم — لقد أخبرتك في المحادثة.',
        slotTaken: 'حجز شخص آخر هذا الموعد للتو. اسألني مرة أخرى في المحادثة وسأعرض لك ما تبقّى.',
        payNothingDue: 'لا يوجد ما يُدفع على هذا الموعد.',
        payRow: 'ادفع الآن',
        listChanged: 'تغيّر هذا الموعد. إليك وضعه الحالي.',
        acceptPrice: "قبول السعر",
        declinePrice: "رفض السعر",
        priceOffer: "سعر جديد مقترح: {price} بدلًا من {previous}.",
        priceMove: "موعد جديد مقترح: {when} بسعر {price} بدلًا من {previous}.",
        priceDeclineNote: "إذا رفضت، يمكنك الإلغاء مع استرداد كامل.",
        priceAccepted: "تم — تم تحديث موعدك. إذا كان هناك مبلغ مستحق، يمكنك دفعه أدناه.",
        priceDeclined: "حسنًا — لم يتغير شيء. لا يزال بإمكانك الإلغاء مع استرداد كامل.",
        priceBusy: "لا تزال هناك عملية دفع جارية. انتظر لحظة ثم حاول مرة أخرى.",
    },
};

/**
 * The sentence on a row whose price waits on the customer, with its figures placed. Built here for
 * the same reason as every other word on these screens: the page formats nothing.
 */
export function bookingPriceQuestionText(
    language: string | null | undefined,
    facts: { price: string; previous: string; when: string | null },
): string {
    const words = pick(SCREEN, language);
    return (facts.when ? words.priceMove : words.priceOffer)
        .replace('{price}', facts.price)
        .replace('{previous}', facts.previous)
        .replace('{when}', facts.when ?? '');
}

/** The screen's words, with the counts already placed — a page never computes a sentence. */
export function bookingScreenCopy(language: string | null | undefined): Omit<BookingScreenCopy, 'timesAvailable'> {
    const { timesAvailable, ...words } = pick(SCREEN, language);
    void timesAvailable;
    return words;
}

/**
 * The address step of a booking whose vendor comes to the customer (`customer_address`).
 *
 * ⚠ The customer CHOOSES — the screen never pre-books at the default — because sending a
 * provider to the wrong house is not something a "you can change it later" undoes.
 */
export interface BookingPlaceCopy {
    title: string;
    /** No saved address at all: say where to add one, rather than showing an empty list. */
    none: string;
}

const PLACE: Record<Language, BookingPlaceCopy> = {
    en: { title: 'Where should they come?', none: 'Add an address to your profile first — the provider comes to you.' },
    fr: { title: 'Où doit-on venir ?', none: 'Ajoutez d\'abord une adresse à votre profil — le prestataire vient chez vous.' },
    pt: { title: 'Onde devem ir?', none: 'Adicione primeiro um endereço ao seu perfil — o prestador vai até si.' },
    es: { title: '¿Adónde deben ir?', none: 'Primero añade una dirección a tu perfil: el profesional va a tu casa.' },
    ar: { title: 'إلى أين يأتي مقدم الخدمة؟', none: 'أضف عنوانًا إلى ملفك أولًا — مقدم الخدمة يأتي إليك.' },
};

export function bookingPlaceCopy(language: string | null | undefined): BookingPlaceCopy {
    return pick(PLACE, language);
}

/** The description line under one day: how many times are free. */
export function bookingTimesAvailable(count: number, language: string | null | undefined): string {
    return pick(SCREEN, language).timesAvailable(count);
}

/**
 * The description line under one TIME on a class: how many seats are left.
 *
 * ⚠ **Only ever called for a capacity service.** On a one-person appointment `spotsRemaining` is
 * `null`, which means "not a class" and emphatically not "none left" — wording that as a number
 * would tell every customer booking a haircut that no seats remain.
 *
 * ⚠ **A count inside the sentence, like its sibling**, because a form can place a string and
 * cannot build one, and because "1 spot left" is not "1 spots left" in any of the five.
 */
export function bookingSpotsLeft(count: number, language: string | null | undefined): string {
    return pick(SPOTS_LEFT, language)(count);
}

const SPOTS_LEFT: Record<Language, (count: number) => string> = {
    en: (n) => (n === 1 ? '1 spot left' : `${n} spots left`),
    fr: (n) => (n === 1 ? '1 place restante' : `${n} places restantes`),
    pt: (n) => (n === 1 ? '1 lugar restante' : `${n} lugares restantes`),
    es: (n) => (n === 1 ? '1 plaza libre' : `${n} plazas libres`),
    ar: (n) => (n === 1 ? 'مكان واحد متبقٍ' : `${n} أماكن متبقية`),
};

/**
 * The one short word a bookings-list row carries beside its reference.
 *
 * ⚠ **A cancelled appointment must not read as a live one**, which is the whole reason a row
 * carries a word at all: the list shows cancelled appointments (so a customer who cancelled sees
 * that it worked), and without a word they look exactly like the ones they are about to attend.
 *
 * ⚠ **Kept to 20 characters**, because it shares the 72-character row description with the
 * reference (`BKG-2026-000123`, 15) and a separator. `awaitingShop` is the `manual`-mode word —
 * no surface may call an unaccepted appointment "booked". `missed` exists because the platform
 * records a `no-show`, and "finished" would tell the customer something happened that did not.
 */
export type BookingRowStatus = 'priceProposed' | 'awaitingShop' | 'unpaid' | 'balanceDue' | 'cancelled' | 'done' | 'missed';

const ROW_STATUS: Record<Language, Record<BookingRowStatus, string>> = {
    en: { priceProposed: 'New price to answer', awaitingShop: 'Awaiting the shop', unpaid: 'Not paid yet', balanceDue: 'Balance to pay', cancelled: 'Cancelled', done: 'Finished', missed: 'Missed' },
    fr: { priceProposed: 'Nouveau prix à valider', awaitingShop: 'À confirmer', unpaid: 'Non payé', balanceDue: 'Solde à payer', cancelled: 'Annulé', done: 'Terminé', missed: 'Manqué' },
    pt: { priceProposed: 'Novo preço por responder', awaitingShop: 'A confirmar', unpaid: 'Não pago', balanceDue: 'Saldo a pagar', cancelled: 'Cancelado', done: 'Concluído', missed: 'Não compareceu' },
    es: { priceProposed: 'Nuevo precio por responder', awaitingShop: 'Por confirmar', unpaid: 'Sin pagar', balanceDue: 'Saldo por pagar', cancelled: 'Cancelado', done: 'Finalizada', missed: 'No asistió' },
    ar: { priceProposed: 'سعر جديد بانتظار ردك', awaitingShop: 'في انتظار التأكيد', unpaid: 'غير مدفوع', balanceDue: 'رصيد مستحق', cancelled: 'ملغى', done: 'منتهٍ', missed: 'لم يحضر' },
};

export function bookingRowStatusLabel(status: BookingRowStatus, language: string | null | undefined): string {
    return pick(ROW_STATUS, language)[status];
}

/**
 * The CONTENT-FREE acknowledgement, for a channel that cannot prove whose booking it is.
 *
 * ⚠ **This is not the same sentence with the details left out — it is its own sentence, and the
 * distinction is load-bearing.** After a WhatsApp form completes, the handle is already spent and
 * the completion arrives as a fresh inbound whose payload is caller-supplied. A reference or a
 * time in that sentence would let a forged completion have the bot state somebody else's
 * appointment details. So nothing about the booking travels: the chat says it has the booking and
 * offers a **My bookings** button, which opens a screen that resolves the sender's OWN session
 * server-side. A tap code is not content.
 *
 * ⚠ **It must be true whether or not the shop has accepted**, which is why it says "got" rather
 * than "confirmed": a `manual`-mode service comes back REQUESTED, and this path cannot tell.
 *
 * ⚠ **Feeding the full receipt empty strings is NOT this**, and that mistake was made once in a
 * message already: it renders "Booked: , . Your reference is ." — a broken sentence rather than a
 * short one.
 */
export function bookingChatAcknowledgement(
    outcome: { moved: boolean; requested?: boolean },
    language: string | null | undefined,
): string {
    if (outcome.moved && outcome.requested) return pick(MOVE_REQUESTED_ACK, language);
    return pick(outcome.moved ? MOVED_ACK : BOOKED_ACK, language);
}

const BOOKED_ACK: Record<Language, string> = {
    en: "I've got your booking.",
    fr: 'J\'ai bien reçu votre réservation.',
    pt: 'Recebi a sua reserva.',
    es: 'He recibido tu reserva.',
    ar: 'استلمت حجزك.',
};

const MOVED_ACK: Record<Language, string> = {
    en: "I've moved your appointment.",
    fr: 'J\'ai déplacé votre rendez-vous.',
    pt: 'Alterei a sua marcação.',
    es: 'He movido tu cita.',
    ar: 'قمت بنقل موعدك.',
};

/**
 * The FULL receipt, for a channel where the server knows whose booking it is.
 *
 * Telegram only today: the push is made by this service from data it holds, with nothing
 * forgeable in the path. See `bookingChatAcknowledgement` for the other half.
 */
export function bookingChatReceipt(
    outcome: { moved: boolean; awaitingShop: boolean; requested?: boolean },
    receipt: BookingChatReceipt,
    language: string | null | undefined,
): string {
    // A move the shop must still accept says so in its own sentence, which already covers the wait.
    if (outcome.moved && outcome.requested) return pick(MOVE_REQUESTED, language)(receipt);
    const headline = pick(outcome.moved ? MOVED : BOOKED, language)(receipt);
    return outcome.awaitingShop ? `${headline} ${pick(AWAITING_SHOP, language)}` : headline;
}

/** ⚠ Exported for `test:house-voice`, which scans the fixed sentences in all five languages. */
export const __BOOKING_COPY = Object.freeze({
    screen: SCREEN,
    place: PLACE,
    awaitingShop: AWAITING_SHOP,
    moveRequestedAck: MOVE_REQUESTED_ACK,
    bookedAck: BOOKED_ACK,
    movedAck: MOVED_ACK,
});
