import { ERROR_CATEGORIES, ErrorCategory } from '../../../core/error-category';
import { ERROR_CODES, ErrorCode } from '../../../core/error-codes';
import { bilingualText } from './bilingual-copy';

/**
 * What the CUSTOMER is told when a bot call fails — a sentence, in their language.
 *
 * ── WHY THE ERROR ENVELOPE WAS NOT ENOUGH ────────────────────────────────────
 * Phase 16's envelope carries `code`, `category` and a `message`, and that `message` is
 * written for the AUTOMATION LAYER — `DEFAULT_ERROR_MESSAGES`' own bot block says so in as
 * many words, on the grounds that n8n turns an outcome into copy and a second English
 * sentence here would be an un-localised duplicate of one it already owns.
 *
 * **That premise was wrong, and the product owner corrected it on 2026-08-26.** The
 * automation layer has no copy table and no translator: what it can do is relay a string.
 * So an error whose only human-readable half is *"No platform account is bound to this
 * messaging identity"* reaches a customer as either that sentence — which means nothing to
 * them and leaks the shape of our data model — or as nothing at all. The backend is the
 * only place that knows the code, the category AND the customer's language, so it is the
 * only place that can produce the sentence.
 *
 * ── TWO MESSAGES, NOT ONE, AND THEY ARE NOT INTERCHANGEABLE ─────────────────
 *
 *   `error.message`         — for the operator and the automation layer. Unchanged, still
 *                             English, still what `/system/errors` shows and what a
 *                             developer greps for.
 *   `error.customerMessage` — for the person in the chat. Localised, non-technical, never
 *                             names a code, a field, a collection or an internal concept.
 *
 * Replacing the first with the second was the tempting simplification and it would have
 * been a bad trade: an operator reading *"Something went wrong. Please try again."* in an
 * incident has been told nothing, and the code alone does not say which of a code's several
 * call sites fired.
 *
 * ── THE FALLBACK IS THE DESIGN, NOT THE GAP ─────────────────────────────────
 * There are 623 error codes and any of them can surface through a delegated call. Localising
 * all of them in five languages is 2 705 strings that would go stale the week after they
 * were written. So the catalogue below is **specific where being specific changes what the
 * customer does**, and everything else falls back to a sentence keyed on the nine-value
 * CATEGORY — which is always present, is derived rather than annotated, and already means
 * exactly "what kind of thing went wrong".
 *
 * The result: every error reaches the customer as a real sentence in a language they read,
 * a specific one where we have written it, and an honest general one where we have not.
 * There is no path to a raw code reaching a chat window.
 *
 * ⚠ **A missing translation falls back to ENGLISH, never to the code.** The completeness
 * assert below runs at import and refuses to boot on a half-translated entry, which is the
 * same discipline every notification catalog follows — but the runtime lookup is defensive
 * anyway, because a boot-time guarantee is worth nothing to a customer if it is ever
 * loosened.
 */

/** The five languages every notification catalog in this service has copy for. */
export const BOT_COPY_LANGUAGES = Object.freeze(['en', 'fr', 'pt', 'es', 'ar'] as const);
export type BotCopyLanguage = (typeof BOT_COPY_LANGUAGES)[number];

const DEFAULT_LANGUAGE: BotCopyLanguage = 'en';

type Copy = Record<BotCopyLanguage, string>;

/**
 * Resolve any language-ish string onto one we have copy for.
 *
 * Matches the PRIMARY SUBTAG, so Telegram's `pt-BR` and `en-GB` land on `pt` and `en`
 * rather than falling through to English by accident — a Brazilian customer reading English
 * because of a region suffix is a bug nobody would ever report.
 */
export function toBotCopyLanguage(raw: string | null | undefined): BotCopyLanguage {
    const primary = (raw ?? '').trim().toLowerCase().split(/[-_]/)[0];
    return (BOT_COPY_LANGUAGES as readonly string[]).includes(primary)
        ? (primary as BotCopyLanguage)
        : DEFAULT_LANGUAGE;
}

// ─────────────────────────────────────────────────────────────────────────────
// The category fallback — nine sentences, and they cover all 623 codes
// ─────────────────────────────────────────────────────────────────────────────

/**
 * ⚠ **These are written to be TRUE OF EVERY CODE in their category**, which is why they say
 * so little. A category sentence that guessed at specifics would be confidently wrong on
 * most of the codes it has to cover — and a customer acting on a wrong specific is worse
 * off than one told honestly that something did not work.
 *
 * `internal` and `external_service` deliberately do not distinguish themselves to the
 * customer: "our fault" and "our supplier's fault" are the same fact from a chat window,
 * and the boundary already masks both on the operator side for the same reason.
 */
const CATEGORY_COPY: Readonly<Record<ErrorCategory, Copy>> = Object.freeze({
    [ERROR_CATEGORIES.AUTHENTICATION]: {
        en: "I couldn't confirm who you are. Could you try again?",
        fr: "Je n'ai pas pu confirmer votre identité. Vous pouvez réessayer ?",
        pt: 'Não consegui confirmar quem você é. Pode tentar de novo?',
        es: 'No pude confirmar quién eres. ¿Puedes intentarlo de nuevo?',
        ar: 'لم أتمكن من التحقق من هويتك. هل يمكنك المحاولة مرة أخرى؟',
    },
    [ERROR_CATEGORIES.AUTHORIZATION]: {
        en: "Sorry, that's not something you have access to.",
        fr: "Désolé, vous n'avez pas accès à ça.",
        pt: 'Desculpe, você não tem acesso a isso.',
        es: 'Lo siento, no tienes acceso a eso.',
        ar: 'عذرًا، ليس لديك حق الوصول إلى ذلك.',
    },
    [ERROR_CATEGORIES.VALIDATION]: {
        en: "That doesn't look quite right. Could you send it again?",
        fr: 'Ça ne semble pas tout à fait correct. Vous pouvez le renvoyer ?',
        pt: 'Isso não parece estar certo. Pode enviar de novo?',
        es: 'Eso no parece del todo correcto. ¿Puedes enviarlo otra vez?',
        ar: 'لا يبدو ذلك صحيحًا تمامًا. هل يمكنك إرساله مرة أخرى؟',
    },
    [ERROR_CATEGORIES.NOT_FOUND]: {
        en: "I couldn't find that.",
        fr: "Je n'ai pas trouvé ça.",
        pt: 'Não consegui encontrar isso.',
        es: 'No pude encontrar eso.',
        ar: 'لم أتمكن من العثور على ذلك.',
    },
    [ERROR_CATEGORIES.CONFLICT]: {
        en: "That's already changed. Let me check where things stand and try again.",
        fr: 'Ça a déjà changé. Je regarde où on en est et je réessaie.',
        pt: 'Isso já mudou. Vou ver como estão as coisas e tento de novo.',
        es: 'Eso ya ha cambiado. Déjame ver cómo está y lo intento otra vez.',
        ar: 'لقد تغيّر ذلك بالفعل. سأتحقق من الوضع وأحاول مرة أخرى.',
    },
    [ERROR_CATEGORIES.BUSINESS_RULE]: {
        en: "That's not possible right now.",
        fr: "Ce n'est pas possible pour l'instant.",
        pt: 'Isso não é possível neste momento.',
        es: 'Eso no es posible en este momento.',
        ar: 'هذا غير ممكن في الوقت الحالي.',
    },
    [ERROR_CATEGORIES.RATE_LIMIT]: {
        en: "That's a lot at once! Give me a moment, then try again.",
        fr: "Ça fait beaucoup d'un coup ! Laissez-moi un instant, puis réessayez.",
        pt: 'É muita coisa de uma vez! Me dê um momento e tente de novo.',
        es: '¡Eso es mucho de golpe! Dame un momento y vuelve a intentarlo.',
        ar: 'هذا كثير دفعة واحدة! أمهلني لحظة ثم حاول مرة أخرى.',
    },
    [ERROR_CATEGORIES.EXTERNAL_SERVICE]: {
        en: 'Sorry, something went wrong on our side. Try again in a moment.',
        fr: 'Désolé, un souci de notre côté. Réessayez dans un instant.',
        pt: 'Desculpe, algo deu errado do nosso lado. Tente de novo daqui a pouco.',
        es: 'Perdona, algo ha fallado por nuestra parte. Inténtalo de nuevo en un momento.',
        ar: 'عذرًا، حدث خطأ من جانبنا. حاول مرة أخرى بعد قليل.',
    },
    [ERROR_CATEGORIES.INTERNAL]: {
        en: 'Sorry, something went wrong on our side. Try again in a moment.',
        fr: 'Désolé, un souci de notre côté. Réessayez dans un instant.',
        pt: 'Desculpe, algo deu errado do nosso lado. Tente de novo daqui a pouco.',
        es: 'Perdona, algo ha fallado por nuestra parte. Inténtalo de nuevo en un momento.',
        ar: 'عذرًا، حدث خطأ من جانبنا. حاول مرة أخرى بعد قليل.',
    },
});

// ─────────────────────────────────────────────────────────────────────────────
// Per-code copy — only where being specific changes what the customer does
// ─────────────────────────────────────────────────────────────────────────────

/**
 * ⚠ **The test for adding an entry here is "does the customer do something different?"**
 *
 * `BOT_GEO_CANDIDATE_EXPIRED` earns one because the customer must search again rather than
 * wait. `MESSAGING_IDENTITY_ALREADY_LINKED` earns one because the remedy is a different
 * conversation entirely. A code whose only honest customer-facing sentence is "that did not
 * work" does NOT earn one — its category already says exactly that, in five languages, and
 * a near-duplicate entry is one more string to keep in step for no gain.
 *
 * ⚠ **Nothing here may name an internal concept.** No "customer profile", no "identity", no
 * "token", no field name, no collection. A sentence a customer cannot act on is a sentence
 * that should have been left to the category fallback.
 */

/**
 * The maintenance window, in the two shapes a customer can actually be in.
 *
 * ⚠ **`MAINTENANCE_GENERAL` is used TWICE ON PURPOSE** — as the `SYSTEM_MAINTENANCE_ACTIVE`
 * entry in the table below, and as what `maintenanceMessageFor` returns for a full stop. One
 * constant, so the sentence a direct reader of `customerMessage` sees and the sentence the
 * composed reply carries cannot drift apart. It is worded to be **true in every kind of
 * window**, which is what makes it safe as the fallback when the mode cannot be read.
 *
 * `MAINTENANCE_READONLY` is the only refinement, and it is worth having because it is the
 * difference between a customer leaving and a customer browsing: a read-only window blocks
 * writes and leaves every read working, so "the shop is closed" would be simply false.
 *
 * ⚠ **Neither sentence names a duration**, and that is the lesson of
 * `BOT_CONTACT_CODE_RESEND_TOO_SOON` above applied in advance: a window's end is an operator's
 * guess carried in `Retry-After`, and a sentence promising "five minutes" starts lying the
 * moment a migration runs long — in the direction nobody notices, because the customer who
 * came back and found it still closed does not report it.
 */
const MAINTENANCE_GENERAL: Copy = {
    en: "We're doing a bit of maintenance right now. Try again in a few minutes.",
    fr: 'Nous faisons un peu de maintenance en ce moment. Réessayez dans quelques minutes.',
    pt: 'Estamos a fazer uma pequena manutenção neste momento. Tente de novo daqui a alguns minutos.',
    es: 'Estamos haciendo un poco de mantenimiento ahora mismo. Inténtalo de nuevo en unos minutos.',
    ar: 'نجري بعض أعمال الصيانة الآن. حاول مرة أخرى بعد بضع دقائق.',
};

const MAINTENANCE_READONLY: Copy = {
    en: "We're doing a bit of maintenance, so I can't place orders or save changes right now. You can still browse and check your orders.",
    fr: "Nous faisons un peu de maintenance, donc je ne peux ni passer de commande ni enregistrer de modification pour l'instant. Vous pouvez quand même parcourir la boutique et voir vos commandes.",
    pt: 'Estamos a fazer uma pequena manutenção, por isso não consigo registar encomendas nem guardar alterações agora. Pode continuar a ver a loja e as suas encomendas.',
    es: 'Estamos haciendo un poco de mantenimiento, así que ahora no puedo hacer pedidos ni guardar cambios. Puedes seguir viendo la tienda y tus pedidos.',
    ar: 'نجري بعض أعمال الصيانة، لذلك لا يمكنني تسجيل الطلبات أو حفظ التغييرات الآن. لا يزال بإمكانك تصفح المتجر ومراجعة طلباتك.',
};

const MAINTENANCE_COPY: Readonly<Record<'readonly' | 'down', Copy>> = Object.freeze({
    readonly: MAINTENANCE_READONLY,
    down: MAINTENANCE_GENERAL,
});

const CODE_COPY: Partial<Record<ErrorCode, Copy>> = Object.freeze({
    // ── Registration and onboarding (GAP-002) ────────────────────────────────
    [ERROR_CODES.BOT_IDENTITY_UNRESOLVED]: {
        en: "I don't have an account for you yet. Send me a message and I'll set one up.",
        fr: "Je n'ai pas encore de compte à votre nom. Écrivez-moi et je vous en crée un.",
        pt: 'Ainda não tenho uma conta para você. Me mande uma mensagem e eu crio uma.',
        es: 'Todavía no tengo una cuenta para ti. Escríbeme y te creo una.',
        ar: 'ليس لديّ حساب لك بعد. راسلني وسأنشئ لك واحدًا.',
    },
    [ERROR_CODES.BOT_IDENTITY_NEEDS_CONTACT]: {
        en: 'I need your phone number first — tap the button below to share it.',
        fr: "J'ai d'abord besoin de votre numéro de téléphone — appuyez sur le bouton ci-dessous pour le partager.",
        pt: 'Preciso primeiro do seu número de telefone — toque no botão abaixo para compartilhá-lo.',
        es: 'Primero necesito tu número de teléfono: toca el botón de abajo para compartirlo.',
        ar: 'أحتاج أولًا إلى رقم هاتفك — اضغط على الزر أدناه لمشاركته.',
    },
    [ERROR_CODES.MAGIC_CONTACT_UNVERIFIED]: {
        en: "That contact isn't yours. Use the button to share your own number.",
        fr: "Ce contact n'est pas le vôtre. Utilisez le bouton pour partager votre propre numéro.",
        pt: 'Esse contato não é seu. Use o botão para compartilhar o seu próprio número.',
        es: 'Ese contacto no es tuyo. Usa el botón para compartir tu propio número.',
        ar: 'جهة الاتصال هذه ليست لك. استخدم الزر لمشاركة رقمك الخاص.',
    },
    [ERROR_CODES.BOT_REGISTRATION_IDENTITY_TAKEN]: {
        en: "This chat's already connected to a different account. Our support team can help you with that.",
        fr: "Cette conversation est déjà liée à un autre compte. Notre équipe d'assistance peut vous aider.",
        pt: 'Esta conversa já está ligada a outra conta. Nossa equipe de suporte pode ajudar você com isso.',
        es: 'Este chat ya está vinculado a otra cuenta. Nuestro equipo de soporte puede ayudarte con eso.',
        ar: 'هذه المحادثة مرتبطة بالفعل بحساب آخر. يمكن لفريق الدعم مساعدتك في ذلك.',
    },
    [ERROR_CODES.AUTH_ACCOUNT_SUSPENDED]: {
        en: "Your account isn't active at the moment. Our support team can help you with that.",
        fr: "Votre compte n'est pas actif pour le moment. Notre équipe d'assistance peut vous aider.",
        pt: 'Sua conta não está ativa no momento. Nossa equipe de suporte pode ajudar você com isso.',
        es: 'Tu cuenta no está activa en este momento. Nuestro equipo de soporte puede ayudarte con eso.',
        ar: 'حسابك غير نشط حاليًا. يمكن لفريق الدعم مساعدتك في ذلك.',
    },

    // ── The address flow (GAP-005) ───────────────────────────────────────────
    // Earns an entry because the remedy is an ACTION — search again — and the category
    // sentence ("that does not look right") would have the customer re-send the same thing.
    [ERROR_CODES.BOT_GEO_CANDIDATE_EXPIRED]: {
        en: "That address search has timed out. Tell me the address again and I'll look it up.",
        fr: "Cette recherche d'adresse a expiré. Redonnez-moi l'adresse et je la recherche.",
        pt: 'Essa busca de endereço expirou. Me diga o endereço de novo e eu procuro.',
        es: 'Esa búsqueda de dirección ha caducado. Dime la dirección otra vez y la busco.',
        ar: 'انتهت صلاحية البحث عن هذا العنوان. أخبرني بالعنوان مرة أخرى وسأبحث عنه.',
    },
    // The geocoder placed the address in no region of the country and its city is not one
    // we know — so no delivery agency could be matched to it. The remedy is a fuller
    // address, which is what the customer can actually give in a chat.
    [ERROR_CODES.ADDRESS_REGION_INVALID]: {
        en: 'I couldn\'t tell which region that address is in. Send it again with the town or city — for example "Bastos, Yaoundé".',
        fr: "Je n'arrive pas à savoir dans quelle région se trouve cette adresse. Renvoyez-la avec la ville, par exemple « Bastos, Yaoundé ».",
        pt: 'Não consegui perceber em que região fica esse endereço. Envie-o de novo com a cidade, por exemplo "Bastos, Yaoundé".',
        es: 'No pude saber en qué región está esa dirección. Envíala de nuevo con la ciudad, por ejemplo "Bastos, Yaoundé".',
        ar: 'لم أتمكن من معرفة المنطقة التي يقع فيها هذا العنوان. أرسله مرة أخرى مع اسم المدينة، مثل "Bastos, Yaoundé".',
    },

    /**
     * The basket already holds a different KIND of thing.
     *
     * ⚠ **The `conflict` category sentence — "That has already changed. Let me check where
     * things stand and try again." — is wrong in a way that wastes the turn.** Nothing
     * changed and retrying fails identically; what the customer has to do is finish or empty
     * the basket first. Observed live while testing product cards, on a basket holding a
     * physical item and a tap on a digital one.
     */
    [ERROR_CODES.CART_MIXED_PRODUCT_TYPES]: {
        en: "Your basket already has a different kind of item in it. Finish that order first, or empty the basket, and I'll add this one.",
        fr: "Votre panier contient déjà un autre type d'article. Terminez d'abord cette commande ou videz le panier, et j'ajoute celui-ci.",
        pt: 'O seu carrinho já tem um tipo de artigo diferente. Finalize primeiro essa encomenda ou esvazie o carrinho, e eu adiciono este.',
        es: 'Tu cesta ya tiene otro tipo de artículo. Termina primero ese pedido o vacía la cesta, y añado este.',
        ar: 'سلتك تحتوي بالفعل على نوع مختلف من المنتجات. أكمل ذلك الطلب أولًا أو أفرغ السلة، وسأضيف هذا.',
    },

    /**
     * A bookable service cannot go in a basket — it is booked.
     *
     * ⚠ **Earns an entry because the `validation` category sentence is actively wrong here.**
     * *"That does not look right. Could you send it again?"* invites the customer to repeat
     * an action that will fail identically every time; nothing about what they sent was
     * malformed. Observed live on a product card whose "Add to cart" button was offered on a
     * yoga class — the card no longer offers one (`product-card.ts`), and this closes the
     * other door: the model can still reach `cart_add_item` with a service id.
     */
    [ERROR_CODES.CART_SERVICE_PRODUCT_NOT_ALLOWED]: {
        en: "That one's booked rather than bought — tell me when suits you and I'll check what's free.",
        fr: "Celui-ci se réserve plutôt qu'il ne s'achète — dites-moi quand vous arrange et je regarde les disponibilités.",
        pt: 'Esse é reservado, não comprado — diga-me quando lhe dá jeito e vejo as disponibilidades.',
        es: 'Ese se reserva en vez de comprarse — dime cuándo te viene bien y miro la disponibilidad.',
        ar: 'هذا يُحجز ولا يُشترى — أخبرني بالوقت المناسب لك وسأتحقق من المواعيد المتاحة.',
    },

    // ── Product cards ────────────────────────────────────────────────────────
    // Both earn an entry for the reason the address flow does: the remedy is an ACTION, and
    // the category sentences are actively wrong here. `not_found`'s "I could not find that"
    // is false — nothing is missing, a window closed — and a customer tapping a stale button
    // has done nothing they can correct by repeating it.
    [ERROR_CODES.BOT_PRODUCT_LIST_EXPIRED]: {
        en: "That list isn't available any more. Tell me what you're looking for and I'll search again.",
        fr: "Cette liste n'est plus disponible. Dites-moi ce que vous cherchez et je relance la recherche.",
        pt: 'Essa lista já não está disponível. Diga-me o que procura e volto a pesquisar.',
        es: 'Esa lista ya no está disponible. Dime qué buscas y vuelvo a buscar.',
        ar: 'لم تعد هذه القائمة متاحة. أخبرني بما تبحث عنه وسأبحث من جديد.',
    },
    /**
     * ⚠ **This table held NO review copy at all**, so every review refusal reached a customer as
     * the category fallback — and the two that matter most are indistinguishable there. *"You
     * have already reviewed this"* and *"you cannot review this yet"* are different answers to
     * different questions, and a customer was getting neither.
     *
     * ⚠ `REVIEW_NOT_ELIGIBLE` names the CONDITION rather than the rule: the platform waits for
     * the delivery to be confirmed, so the sentence says when the customer may come back rather
     * than that they are not allowed.
     */
    [ERROR_CODES.REVIEW_ALREADY_EXISTS]: {
        en: "You've already reviewed this one.",
        fr: 'Vous avez déjà donné votre avis sur cet article.',
        pt: 'Já deixou a sua opinião sobre este artigo.',
        es: 'Ya has valorado este artículo.',
        ar: 'لقد قيّمت هذا المنتج من قبل.',
    },
    [ERROR_CODES.REVIEW_NOT_ELIGIBLE]: {
        en: "You'll be able to review it once the delivery is confirmed.",
        fr: 'Vous pourrez donner votre avis dès que la livraison sera confirmée.',
        pt: 'Poderá avaliar assim que a entrega for confirmada.',
        es: 'Podrás valorarlo en cuanto se confirme la entrega.',
        ar: 'يمكنك التقييم بمجرد تأكيد التسليم.',
    },
    [ERROR_CODES.REVIEW_SUBJECT_NOT_FOUND]: {
        en: "I couldn't find what that review was for.",
        fr: "Je n'ai pas trouvé l'article concerné par cet avis.",
        pt: 'Não encontrei o artigo a que essa opinião se refere.',
        es: 'No encontré el artículo al que se refiere esa valoración.',
        ar: 'لم أجد المنتج الذي يخصّه هذا التقييم.',
    },
    [ERROR_CODES.REVIEW_SUBJECT_NOT_REVIEWABLE]: {
        en: "That one can't be reviewed.",
        fr: 'Cet article ne peut pas être noté.',
        pt: 'Esse artigo não pode ser avaliado.',
        es: 'Ese artículo no se puede valorar.',
        ar: 'لا يمكن تقييم هذا المنتج.',
    },
    [ERROR_CODES.REVIEW_ROLE_NOT_ALLOWED]: {
        en: 'Only the customer who bought it can review it.',
        fr: "Seul le client qui l'a acheté peut donner un avis.",
        pt: 'Só o cliente que o comprou pode avaliá-lo.',
        es: 'Solo el cliente que lo compró puede valorarlo.',
        ar: 'يمكن فقط للعميل الذي اشتراه أن يقيّمه.',
    },
    /**
     * ⚠ **Four refusals about a file the customer OWNS, which until now read
     * *"You do not have access to that"*** — the `authorization` category fallback, and the
     * one sentence guaranteed to make somebody who paid for a download think they were
     * cheated. All four are 403s the digital service raises by name.
     */
    [ERROR_CODES.DIGITAL_DOWNLOAD_LIMIT_EXCEEDED]: {
        en: "You've used all the downloads for that item.",
        fr: 'Vous avez utilisé tous les téléchargements de cet article.',
        pt: 'Já usou todas as transferências desse artigo.',
        es: 'Has usado todas las descargas de ese artículo.',
        ar: 'لقد استهلكت جميع مرات تنزيل هذا المنتج.',
    },
    [ERROR_CODES.DIGITAL_ENTITLEMENT_EXPIRED]: {
        en: 'Your access to that download has expired.',
        fr: 'Votre accès à ce téléchargement a expiré.',
        pt: 'O seu acesso a essa transferência expirou.',
        es: 'Tu acceso a esa descarga ha caducado.',
        ar: 'انتهت صلاحية وصولك إلى هذا التنزيل.',
    },
    /** ⚠ Invites the customer to say what happened: a revocation is usually somebody's mistake. */
    [ERROR_CODES.DIGITAL_ENTITLEMENT_REVOKED]: {
        en: "That download isn't available any more. Tell me what happened and I'll pass it on.",
        fr: "Ce téléchargement n'est plus disponible. Dites-moi ce qui s'est passé et je transmets.",
        pt: 'Essa transferência já não está disponível. Diga-me o que aconteceu e eu transmito.',
        es: 'Esa descarga ya no está disponible. Cuéntame qué pasó y lo transmito.',
        ar: 'لم يعد هذا التنزيل متاحًا. أخبرني بما حدث وسأنقل ذلك.',
    },
    [ERROR_CODES.DIGITAL_ENTITLEMENT_NOT_FOUND]: {
        en: "I couldn't find that purchase.",
        fr: "Je n'ai pas trouvé cet achat.",
        pt: 'Não encontrei essa compra.',
        es: 'No encontré esa compra.',
        ar: 'لم أجد هذه العملية.',
    },
    /**
     * ⚠ **THE FIRST SENTENCE IN THIS TABLE TO NAME A NUMBER, and it is a deliberate exception
     * with a guard attached.** "About two minutes" hardcodes
     * `CONTACT_RESEND_COOLDOWN_SECONDS = 120`: change that constant alone and all five
     * sentences begin lying in the direction nobody notices — the customer is told two minutes
     * and refused at three. Stream H pins both halves together (the constant IS 120, and each
     * translation still names two minutes), so moving one without the other goes red naming
     * which. The alternative considered and rejected was "wait a little", which removes the
     * coupling and is also exactly what somebody retries immediately.
     *
     * ⚠ It says **"that"**, not "code" and not "link", because what went out is one or the
     * other depending on which contact change is pending. The exact remaining wait still
     * travels mechanically in `details.retryAfterSeconds`.
     */
    [ERROR_CODES.BOT_CONTACT_CODE_RESEND_TOO_SOON]: {
        en: 'I sent that a moment ago. Give it about two minutes before asking again.',
        fr: "Je viens de l'envoyer. Patientez environ deux minutes avant de le redemander.",
        pt: 'Acabei de o enviar. Espere uns dois minutos antes de pedir de novo.',
        es: 'Acabo de enviarlo. Espera unos dos minutos antes de volver a pedirlo.',
        ar: 'أرسلته للتو. انتظر نحو دقيقتين قبل طلبه مرة أخرى.',
    },
    /**
     * ⚠ **Deliberately says nothing about WHICH screen and offers no fresh search.** One
     * sentence serves checkout, orders, stores and the support form, and the honest common
     * remedy for all four is "ask for it again" — the caller's own next turn names the thing.
     */
    [ERROR_CODES.BOT_SCREEN_SESSION_EXPIRED]: {
        en: "That screen's closed now. Ask me again and I'll open a fresh one.",
        fr: 'Cet écran est fermé maintenant. Redemandez-le-moi et je vous en ouvre un nouveau.',
        pt: 'Esse ecrã já fechou. Peça-me outra vez e abro um novo.',
        es: 'Esa pantalla ya se ha cerrado. Pídemelo otra vez y te abro una nueva.',
        ar: 'أُغلقت هذه الشاشة. اطلب مني ذلك مرة أخرى وسأفتح لك واحدة جديدة.',
    },
    [ERROR_CODES.BOT_ACTION_TOKEN_UNKNOWN]: {
        en: "That button doesn't work any more. Tell me what you'd like to do and I'll help.",
        fr: 'Ce bouton ne marche plus. Dites-moi ce que vous voulez faire et je vous aide.',
        pt: 'Esse botão já não funciona. Diga-me o que pretende fazer e eu ajudo.',
        es: 'Ese botón ya no funciona. Dime qué quieres hacer y te ayudo.',
        ar: 'لم يعد هذا الزر يعمل. أخبرني بما تريد فعله وسأساعدك.',
    },
    /**
     * `chat_answer_question` with nothing to answer. ⚠ **It points at the buttons**, because the
     * commonest real case is a question that IS on the screen and cannot be answered in words — an
     * account closure, or a checkout offering several addresses — where a tap is the only answer.
     */
    [ERROR_CODES.BOT_NO_PENDING_QUESTION]: {
        en: "I'm not waiting on an answer from you right now. If a message above has buttons, just tap the one you want — or tell me what you'd like to do.",
        fr: "Je n'attends pas de réponse de votre part pour l'instant. Si un message plus haut a des boutons, appuyez simplement sur celui que vous voulez — ou dites-moi ce que vous voulez faire.",
        pt: 'Não estou à espera de nenhuma resposta sua agora. Se uma mensagem acima tiver botões, toque no que quiser — ou diga-me o que quer fazer.',
        es: 'Ahora mismo no espero ninguna respuesta tuya. Si un mensaje de arriba tiene botones, toca el que quieras, o dime qué quieres hacer.',
        ar: 'لا أنتظر منك أي إجابة الآن. إذا كانت في رسالة أعلاه أزرار، فاضغط على الزر الذي تريده — أو أخبرني بما تريد فعله.',
    },

    // ── Inbound files and ticket attachments (Step 7b) ───────────────────────
    // Both earn an entry, and both for the reason stated above: the remedy is an ACTION
    // the customer takes, and the category sentence would send them nowhere. The
    // `not_found` fallback ("I could not find that") is actively misleading for a stale
    // file handle — nothing is missing, the window closed — and the `conflict` fallback
    // ("try again") is wrong for a full ticket, where trying again fails identically.
    [ERROR_CODES.BOT_INBOUND_FILE_EXPIRED]: {
        en: "I don't have that file any more. Could you send the photo again?",
        fr: "Je n'ai plus ce fichier. Vous pouvez renvoyer la photo ?",
        pt: 'Já não tenho esse ficheiro. Pode enviar a foto de novo?',
        es: 'Ya no tengo ese archivo. ¿Puedes enviar la foto otra vez?',
        ar: 'لم يعد هذا الملف لديّ. هل يمكنك إرسال الصورة مرة أخرى؟',
    },
    [ERROR_CODES.TICKET_ATTACHMENT_LIMIT_EXCEEDED]: {
        en: 'That request already has the maximum of five files. Open a new one if you need to send more.',
        fr: "Cette demande contient déjà le maximum de cinq fichiers. Ouvrez-en une nouvelle si vous devez en envoyer d'autres.",
        pt: 'Esse pedido já tem o máximo de cinco ficheiros. Abra um novo se precisar de enviar mais.',
        es: 'Esa solicitud ya tiene el máximo de cinco archivos. Abre una nueva si necesitas enviar más.',
        ar: 'يحتوي هذا الطلب بالفعل على الحد الأقصى وهو خمسة ملفات. افتح طلبًا جديدًا إذا احتجت إلى إرسال المزيد.',
    },

    // ── Support routing (GAP-004) ────────────────────────────────────────────
    // Both earn an entry because both remedies are ACTIONS the customer takes,
    // and both category sentences ("I could not find that" / "that has already
    // changed") would send them back to repeat the same question.
    [ERROR_CODES.BOT_SUPPORT_NO_CONTEXT]: {
        en: "Tell me which order or item this is about and I'll point you to the right person — or I can pass you to our support team.",
        fr: "Dites-moi de quelle commande ou de quel article il s'agit et je vous orienterai vers la bonne personne — ou je peux vous mettre en relation avec notre support.",
        pt: 'Diga-me a que encomenda ou artigo se refere e eu indico a pessoa certa — ou posso encaminhá-lo para o nosso apoio ao cliente.',
        es: 'Dime a qué pedido o artículo se refiere y te indicaré con quién hablar — o puedo pasarte con nuestro soporte.',
        ar: 'أخبرني بالطلب أو المنتج المقصود وسأرشدك إلى الشخص المناسب، أو يمكنني تحويلك إلى فريق الدعم.',
    },
    [ERROR_CODES.BOT_SUPPORT_SCOPE_UNAVAILABLE]: {
        en: "I don't have those contact details for this one yet. I can share the ones I do have, or pass you to our support team.",
        fr: "Je n'ai pas encore ces coordonnées pour celui-ci. Je peux vous donner celles que j'ai, ou vous mettre en relation avec notre support.",
        pt: 'Ainda não tenho esses contactos para este caso. Posso partilhar os que tenho, ou encaminhá-lo para o nosso apoio ao cliente.',
        es: 'Todavía no tengo esos datos de contacto para este caso. Puedo darte los que sí tengo, o pasarte con nuestro soporte.',
        ar: 'لا تتوفر لديّ بيانات التواصل هذه بعد لهذه الحالة. يمكنني إعطاؤك ما لديّ، أو تحويلك إلى فريق الدعم.',
    },

    // ── Bookings (MCP parity step 4) ─────────────────────────────────────────
    //
    // ⚠ **The `conflict` category fallback is "That has already changed. Let me check
    // where things stand and try again." — and for this family it is WRONG in two
    // different ways.** For a slot that is gone it invites a retry that cannot succeed
    // however many times it runs; for a live charge it invites a SECOND payment prompt on
    // somebody's handset. Both earn an entry by the test above: the customer does
    // something different, and what the fallback tells them to do is the wrong thing.
    [ERROR_CODES.BOOKING_SLOT_UNAVAILABLE]: {
        en: "That time got taken while we were talking. Want me to show you what's still free?",
        fr: "Ce créneau a été pris pendant qu'on discutait. Je vous montre ce qui reste ?",
        pt: 'Esse horário foi ocupado enquanto conversávamos. Quer que eu mostre o que ainda está livre?',
        es: 'Esa hora se ocupó mientras hablábamos. ¿Te enseño lo que queda libre?',
        ar: 'حُجز هذا الموعد أثناء حديثنا. أعرض عليك المواعيد المتاحة؟',
    },
    [ERROR_CODES.BOOKING_SLOT_LOCKED]: {
        en: 'Someone else is booking that time right now. Want me to show you another?',
        fr: "Quelqu'un d'autre est en train de réserver ce créneau. Je vous en montre un autre ?",
        pt: 'Outra pessoa está reservando esse horário agora. Quer que eu mostre outro?',
        es: 'Otra persona está reservando esa hora ahora mismo. ¿Te enseño otra?',
        ar: 'هناك شخص آخر يحجز هذا الموعد الآن. هل أعرض عليك موعدًا آخر؟',
    },
    [ERROR_CODES.BOOKING_SLOT_FULL]: {
        en: 'The last place at that time has just gone. Want me to show you another?',
        fr: 'La dernière place sur ce créneau vient de partir. Je vous en montre un autre ?',
        pt: 'A última vaga nesse horário acabou de sair. Quer que eu mostre outro?',
        es: 'Acaba de irse la última plaza a esa hora. ¿Te enseño otra?',
        ar: 'نفد آخر مكان في هذا الموعد. هل أعرض عليك موعدًا آخر؟',
    },
    [ERROR_CODES.BOOKING_NOT_RESCHEDULABLE]: {
        en: "That appointment can't be moved any more, but I can help you book a new one.",
        fr: 'Ce rendez-vous ne peut plus être déplacé, mais je peux vous aider à en réserver un nouveau.',
        pt: 'Esse agendamento não pode mais ser movido, mas posso ajudar a marcar um novo.',
        es: 'Esa cita ya no se puede mover, pero puedo ayudarte a reservar una nueva.',
        ar: 'لم يعد بالإمكان تغيير موعد هذا الحجز، لكن يمكنني مساعدتك في حجز موعد جديد.',
    },
    [ERROR_CODES.BOOKING_PRICE_PROPOSAL_NOT_FOUND]: {
        en: "That price isn't waiting for an answer any more. Your booking is as shown in your bookings.",
        fr: "Ce prix n'attend plus de réponse. Votre réservation est celle affichée dans vos réservations.",
        pt: 'Esse preço já não aguarda resposta. A sua marcação é a que aparece nas suas reservas.',
        es: 'Ese precio ya no espera respuesta. Tu cita es la que aparece en tus reservas.',
        ar: 'لم يعد هذا السعر بانتظار رد. حجزك هو المعروض في حجوزاتك.',
    },
    // ─── Service listings — the reveal (SERVICE-LISTINGS-PLAN § The reveal) ───
    // ⚠ LISTING_UNREACHABLE is NEUTRAL by decision: the same sentence for "not live", "blocked
    // on this listing" (L-29) and "out of credits". A drainer must learn nothing from it.
    [ERROR_CODES.LISTING_UNREACHABLE]: {
        en: 'This business can’t be reached right now. Try again later.',
        fr: 'Cette entreprise ne peut pas être jointe pour le moment. Réessayez plus tard.',
        pt: 'Esta empresa não pode ser contactada neste momento. Tente mais tarde.',
        es: 'No se puede contactar con este negocio en este momento. Inténtalo más tarde.',
        ar: 'لا يمكن التواصل مع هذا النشاط التجاري حاليًا. حاول مرة أخرى لاحقًا.',
    },
    [ERROR_CODES.LISTING_REVEAL_DAILY_LIMIT]: {
        en: 'You’ve reached today’s limit for this business. Try again tomorrow.',
        fr: 'Vous avez atteint la limite du jour pour cette entreprise. Réessayez demain.',
        pt: 'Atingiu o limite de hoje para esta empresa. Tente amanhã.',
        es: 'Has alcanzado el límite de hoy para este negocio. Inténtalo mañana.',
        ar: 'لقد بلغت الحد المسموح به اليوم لهذا النشاط التجاري. حاول غدًا.',
    },
    [ERROR_CODES.LISTING_FIELD_UNAVAILABLE]: {
        en: 'This business hasn’t given that contact detail.',
        fr: 'Cette entreprise n’a pas indiqué ce moyen de contact.',
        pt: 'Esta empresa não indicou esse contacto.',
        es: 'Este negocio no ha indicado ese dato de contacto.',
        ar: 'لم يقدّم هذا النشاط التجاري وسيلة الاتصال هذه.',
    },
    [ERROR_CODES.LISTING_VIDEO_UNAVAILABLE]: {
        en: 'This video is no longer available. Nothing was charged to the business.',
        fr: 'Cette vidéo n’est plus disponible. Rien n’a été facturé à l’entreprise.',
        pt: 'Este vídeo já não está disponível. Nada foi cobrado à empresa.',
        es: 'Este vídeo ya no está disponible. No se cobró nada al negocio.',
        ar: 'هذا الفيديو لم يعد متاحًا. لم يتم خصم أي شيء من النشاط التجاري.',
    },
    [ERROR_CODES.LISTING_NOT_FOUND]: {
        en: 'This listing is no longer available.',
        fr: 'Cette annonce n’est plus disponible.',
        pt: 'Este anúncio já não está disponível.',
        es: 'Este anuncio ya no está disponible.',
        ar: 'هذا الإعلان لم يعد متاحًا.',
    },
    [ERROR_CODES.BOOKING_REMINDER_ALREADY_SENT]: {
        en: "You've already sent the provider your one reminder for this appointment.",
        fr: "Vous avez déjà envoyé au prestataire votre unique rappel pour ce rendez-vous.",
        pt: 'Já enviou ao prestador o seu único lembrete para este agendamento.',
        es: 'Ya enviaste al proveedor tu único recordatorio para esta cita.',
        ar: 'لقد أرسلت بالفعل إلى مقدم الخدمة تذكيرك الوحيد لهذا الموعد.',
    },
    [ERROR_CODES.BOOKING_REMINDER_NOT_APPLICABLE]: {
        en: "I can only send a reminder for a confirmed appointment that hasn't started yet.",
        fr: "Je ne peux envoyer un rappel que pour un rendez-vous confirmé qui n'a pas encore commencé.",
        pt: 'Só posso enviar um lembrete para um agendamento confirmado que ainda não começou.',
        es: 'Solo puedo enviar un recordatorio para una cita confirmada que aún no ha empezado.',
        ar: 'لا يمكنني إرسال تذكير إلا لموعد مؤكد لم يبدأ بعد.',
    },
    // ⚠ The dangerous one. "Try again" here is a second charge on a real handset.
    [ERROR_CODES.PAYMENT_BOOKING_IN_PROGRESS]: {
        en: 'A payment for that is already going through — check your phone rather than paying again.',
        fr: 'Un paiement est déjà en cours pour ça — vérifiez votre téléphone plutôt que de payer à nouveau.',
        pt: 'Já existe um pagamento em andamento para isso — verifique o seu telefone em vez de pagar de novo.',
        es: 'Ya hay un pago en curso para eso: revisa tu teléfono en lugar de volver a pagar.',
        ar: 'هناك عملية دفع جارية بالفعل لهذا الحجز — تحقق من هاتفك بدلًا من الدفع مرة أخرى.',
    },
    [ERROR_CODES.PAYMENT_BOOKING_ALREADY_PAID]: {
        en: "That appointment's already paid for, so there's nothing left to pay.",
        fr: "Ce rendez-vous est déjà payé, il n'y a plus rien à régler.",
        pt: 'Esse agendamento já está pago, por isso não há mais nada a pagar.',
        es: 'Esa cita ya está pagada, así que no queda nada por pagar.',
        ar: 'تم دفع قيمة هذا الحجز بالفعل، فلا يوجد ما يستوجب الدفع.',
    },
    [ERROR_CODES.BOOKING_NO_BALANCE_DUE]: {
        en: "There's nothing left to pay on that appointment.",
        fr: "Il n'y a rien à régler sur ce rendez-vous.",
        pt: 'Não há nada pendente nesse agendamento.',
        es: 'No hay nada pendiente en esa cita.',
        ar: 'لا يوجد أي مبلغ مستحق على هذا الحجز.',
    },
    // The other three "nothing to pay" refusals (bookings phase 6). A booking's Pay button
    // outlives the state it was drawn for — "Try again" under last week's failure, tapped after
    // the appointment was paid or cancelled — and the category fallbacks ("check what you
    // sent" / "let me check and try again") both invite a retry that cannot succeed.
    [ERROR_CODES.BOOKING_BALANCE_ALREADY_SETTLED]: {
        en: "The balance on that appointment is already paid, so there's nothing left to pay.",
        fr: "Le solde de ce rendez-vous est déjà payé, il n'y a plus rien à régler.",
        pt: 'O saldo desse agendamento já está pago, por isso não há mais nada a pagar.',
        es: 'El saldo de esa cita ya está pagado, así que no queda nada por pagar.',
        ar: 'تم دفع الرصيد المستحق على هذا الحجز بالفعل، فلا يوجد ما يستوجب الدفع.',
    },
    // Owed, but the shop has not accepted the appointment yet — paying now could mean a refund.
    [ERROR_CODES.BOOKING_NOT_PAYABLE_NOW]: {
        en: "The shop hasn't accepted that appointment yet. You can pay once they do — I'll let you know.",
        fr: "La boutique n'a pas encore accepté ce rendez-vous. Vous pourrez payer dès qu'elle l'aura fait — je vous préviendrai.",
        pt: 'A loja ainda não aceitou essa marcação. Poderá pagar assim que aceitar — eu aviso.',
        es: 'La tienda todavía no ha aceptado esa cita. Podrás pagar en cuanto lo haga — te avisaré.',
        ar: 'لم يقبل المتجر هذا الموعد بعد. يمكنك الدفع بمجرد أن يقبله — سأخبرك.',
    },
    [ERROR_CODES.PAYMENT_BOOKING_CANCELLED]: {
        en: "That appointment was cancelled, so there's nothing to pay.",
        fr: "Ce rendez-vous a été annulé, il n'y a donc rien à payer.",
        pt: 'Esse agendamento foi cancelado, por isso não há nada a pagar.',
        es: 'Esa cita se canceló, así que no hay nada que pagar.',
        ar: 'تم إلغاء هذا الحجز، لذلك لا يوجد ما يستوجب الدفع.',
    },
    [ERROR_CODES.PAYMENT_BOOKING_NO_PAYMENT_REQUIRED]: {
        en: "That appointment doesn't need paying in advance, so there's nothing to pay.",
        fr: "Ce rendez-vous n'a pas besoin d'être payé à l'avance, il n'y a donc rien à payer.",
        pt: 'Esse agendamento não precisa de ser pago antecipadamente, por isso não há nada a pagar.',
        es: 'Esa cita no necesita pagarse por adelantado, así que no hay nada que pagar.',
        ar: 'لا يحتاج هذا الحجز إلى الدفع مسبقًا، فلا يوجد ما يستوجب الدفع.',
    },
    // ── Retryable machinery ──────────────────────────────────────────────────
    // The three idempotency refusals are the automation layer's business, not the
    // customer's — but if one does reach a chat window it must not read as a rejection of
    // something they did. "Still working on it" is true of all three.
    [ERROR_CODES.BOT_IDEMPOTENCY_IN_PROGRESS]: {
        en: "I'm still on it — give me a moment.",
        fr: "J'y suis encore, un petit instant.",
        pt: 'Ainda estou tratando disso — só um momento.',
        es: 'Todavía estoy con ello, un momento.',
        ar: 'ما زلت أعمل على ذلك. لحظة من فضلك.',
    },
    [ERROR_CODES.BOT_IDEMPOTENCY_STORE_UNAVAILABLE]: {
        en: "I couldn't finish that just now. Try again in a moment.",
        fr: "Je n'ai pas pu terminer à l'instant. Réessayez dans un petit moment.",
        pt: 'Não consegui terminar isso agora. Tente de novo daqui a pouco.',
        es: 'No he podido terminarlo ahora mismo. Inténtalo de nuevo en un momento.',
        ar: 'لم أتمكن من إتمام ذلك الآن. حاول مرة أخرى بعد قليل.',
    },

    // ── Contact changes (MCP parity step 6) ──────────────────────────────────
    //
    // ⚠ **Three of the six contact-change codes earn an entry and three do not**, by the
    // test at the top of this table. `CONTACT_CHANGE_SAME_IDENTIFIER` and
    // `CONTACT_CHANGE_IDENTIFIER_TAKEN` are `validation`/`conflict` and their fallbacks
    // already say the only true thing ("that does not look right" / "that has already
    // changed"); `CONTACT_CHANGE_TOKEN_INVALID` is raised on a path a chat never touches,
    // because the email confirm is a storefront page. The three below are the ones where
    // the fallback would send a customer to do the WRONG thing.

    /**
     * The `business_rule` fallback is *"that is not something I can do right now"* — which
     * invites waiting, and waiting is exactly what will not help: the number is proved by
     * CONNECTING it, and nothing happens until the customer does.
     */
    [ERROR_CODES.CONTACT_CHANGE_PHONE_UNPROVEN]: {
        en: "I can't confirm that number yet. Message us on WhatsApp from it and connect it first, then ask me again.",
        fr: "Je ne peux pas encore confirmer ce numéro. Écrivez-nous sur WhatsApp depuis ce numéro et connectez-le, puis redemandez-moi.",
        pt: 'Ainda não posso confirmar esse número. Escreva-nos no WhatsApp a partir dele e ligue-o primeiro, depois peça-me de novo.',
        es: 'Todavía no puedo confirmar ese número. Escríbenos por WhatsApp desde él y conéctalo primero, luego pídemelo de nuevo.',
        ar: 'لا أستطيع تأكيد ذلك الرقم بعد. راسلنا على واتساب منه واربطه أولًا، ثم اطلب مني مرة أخرى.',
    },
    /**
     * The `conflict` fallback is *"that has already changed — let me check where things
     * stand and try again"*, and a retry here can never succeed: there is nothing pending,
     * so the remedy is to START one.
     */
    [ERROR_CODES.CONTACT_CHANGE_NOT_PENDING]: {
        en: "There's no change waiting on your account. Tell me the new address or number and I'll start one.",
        fr: "Aucun changement n'est en attente sur votre compte. Donnez-moi la nouvelle adresse ou le nouveau numéro et je le lance.",
        pt: 'Não há nenhuma alteração pendente na sua conta. Diga-me o novo e-mail ou número e eu inicio uma.',
        es: 'No hay ningún cambio pendiente en tu cuenta. Dime el nuevo correo o número y lo empiezo.',
        ar: 'لا يوجد تغيير قيد الانتظار على حسابك. أخبرني بالبريد أو الرقم الجديد وسأبدأ العملية.',
    },
    [ERROR_CODES.CONTACT_CHANGE_EXPIRED]: {
        en: "That change took too long and has lapsed. Tell me the new address or number again and I'll start over.",
        fr: 'Ce changement a pris trop de temps et a expiré. Redonnez-moi la nouvelle adresse ou le nouveau numéro et je recommence.',
        pt: 'Essa alteração demorou demasiado e expirou. Diga-me de novo o e-mail ou número e eu recomeço.',
        es: 'Ese cambio ha tardado demasiado y ha caducado. Dime otra vez el correo o el número y vuelvo a empezar.',
        ar: 'استغرق ذلك التغيير وقتًا طويلًا وانتهت صلاحيته. أخبرني بالبريد أو الرقم الجديد مرة أخرى وسأبدأ من جديد.',
    },

    // ── Connections and account closure (MCP parity step 7) ──────────────────

    /**
     * The one refusal this surface adds over the customer API. It earns an entry because
     * the remedy is a DIFFERENT PLACE — the storefront, where the session does not depend
     * on the connection being removed — and no category sentence can say that.
     */
    [ERROR_CODES.BOT_CONNECTION_ACTIVE_CHANNEL]: {
        en: "I can't disconnect the app we're talking in — I wouldn't be able to reach you any more. You can do it from your account page on the website.",
        fr: "Je ne peux pas déconnecter l'application dans laquelle nous discutons — je ne pourrais plus vous joindre. Vous pouvez le faire depuis votre compte sur le site.",
        pt: 'Não posso desligar a aplicação em que estamos a falar — deixaria de conseguir contactá-lo. Pode fazê-lo na sua conta no site.',
        es: 'No puedo desconectar la aplicación en la que estamos hablando — dejaría de poder contactarte. Puedes hacerlo desde tu cuenta en la web.',
        ar: 'لا يمكنني فصل التطبيق الذي نتحدث فيه — لن أستطيع الوصول إليك بعدها. يمكنك فعل ذلك من صفحة حسابك على الموقع.',
    },
    /**
     * Both closure refusals earn an entry, and for the same reason: a customer who asked to
     * close their account and is told *"that is not something I can do right now"* has been
     * told nothing about a decision that is theirs to make. The details are deliberately
     * NOT interpolated — `details.blockingRoles` and `details.activeOrderCount` ride the
     * envelope for the flow to use, and a sentence with a number in it is a sentence that
     * needs five plural rules.
     */
    [ERROR_CODES.ACCOUNT_CLOSURE_ROLE_NOT_ELIGIBLE]: {
        en: "This account also sells or delivers on the platform, so I can't close it from here. Our support team can help.",
        fr: "Ce compte sert aussi à vendre ou à livrer sur la plateforme, je ne peux donc pas le fermer d'ici. Notre support peut vous aider.",
        pt: 'Esta conta também vende ou entrega na plataforma, por isso não a posso encerrar aqui. A nossa equipa de apoio pode ajudar.',
        es: 'Esta cuenta también vende o entrega en la plataforma, así que no puedo cerrarla desde aquí. Nuestro equipo de soporte puede ayudarte.',
        ar: 'يُستخدم هذا الحساب أيضًا للبيع أو التوصيل على المنصة، لذا لا يمكنني إغلاقه من هنا. يمكن لفريق الدعم مساعدتك.',
    },
    [ERROR_CODES.ACCOUNT_CLOSURE_ORDERS_IN_FLIGHT]: {
        en: "You've still got orders on the way. I can close your account once they've arrived — otherwise we'd have no way to reach you about them.",
        fr: "Vous avez encore des commandes en cours. Je pourrai fermer votre compte une fois qu'elles seront arrivées — sinon nous n'aurions aucun moyen de vous joindre à leur sujet.",
        pt: 'Ainda tem encomendas a caminho. Posso encerrar a sua conta assim que chegarem — de outro modo não teríamos como o contactar sobre elas.',
        es: 'Todavía tienes pedidos en camino. Puedo cerrar tu cuenta cuando hayan llegado — de lo contrario no tendríamos forma de contactarte sobre ellos.',
        ar: 'لا تزال لديك طلبات في الطريق. يمكنني إغلاق حسابك بعد وصولها — وإلا فلن تكون لدينا وسيلة للتواصل معك بشأنها.',
    },

    // ── Administrator-requested closure (ADR-A10) ──────────────────────────────
    // The customer role was closed while the person keeps others; the bot will not reopen it.
    [ERROR_CODES.AUTH_ROLE_CLOSED]: {
        en: "Your Wi-Mall shopping account has been closed, so I can't help with shopping here any more.",
        fr: "Votre compte client Wi-Mall a été fermé, je ne peux donc plus vous aider à faire des achats ici.",
        pt: 'A sua conta de cliente Wi-Mall foi encerrada, por isso já não posso ajudar com compras aqui.',
        es: 'Tu cuenta de cliente de Wi-Mall se ha cerrado, así que ya no puedo ayudarte con compras aquí.',
        ar: 'تم إغلاق حساب التسوّق الخاص بك على Wi-Mall، لذلك لم يعد بإمكاني مساعدتك في التسوّق هنا.',
    },
    [ERROR_CODES.ROLE_CLOSURE_BLOCKED]: {
        en: "You've still got orders or bookings in progress. Your account can be closed once they're finished — otherwise we'd have no way to reach you about them.",
        fr: "Vous avez encore des commandes ou des réservations en cours. Votre compte pourra être fermé une fois qu'elles seront terminées — sinon nous n'aurions aucun moyen de vous joindre à leur sujet.",
        pt: 'Ainda tem encomendas ou reservas em curso. A sua conta pode ser encerrada quando terminarem — de outro modo não teríamos como o contactar sobre elas.',
        es: 'Todavía tienes pedidos o reservas en curso. Tu cuenta podrá cerrarse cuando terminen — de lo contrario no tendríamos forma de contactarte sobre ellos.',
        ar: 'لا تزال لديك طلبات أو حجوزات قيد التنفيذ. يمكن إغلاق حسابك بعد انتهائها — وإلا فلن تكون لدينا وسيلة للتواصل معك بشأنها.',
    },
    [ERROR_CODES.ROLE_CLOSURE_REQUEST_EXPIRED]: {
        en: "That closure request isn't waiting for an answer any more, so nothing's been changed.",
        fr: "Cette demande de fermeture n'attend plus de réponse, donc rien n'a été modifié.",
        pt: 'Esse pedido de encerramento já não aguarda resposta, por isso nada foi alterado.',
        es: 'Esa solicitud de cierre ya no espera respuesta, así que no se ha cambiado nada.',
        ar: 'طلب الإغلاق هذا لم يعد بانتظار رد، لذلك لم يتغيّر شيء.',
    },

    // ── Orders — cancelling and confirming (Stream G, 2026-09-16) ────────────
    // Each of these earned an entry by the file's own criterion: the category sentence was not
    // merely vague but WRONG under a button. `business_rule`'s "not possible right now" says
    // waiting helps, and for a paid or shipped order it never will. `conflict`'s "try again" is
    // what a customer read after a DOUBLE TAP on Yes — the first tap succeeded, and trying again
    // 409s again. ⚠ There is no refund tool on the bot surface, so none of these promises a refund
    // flow; they offer support, which exists.
    [ERROR_CODES.ORDER_CANCEL_REQUIRES_REFUND]: {
        en: "This order's already paid, so I can't cancel it here. Tell me what's wrong and I'll get you help.",
        fr: "Cette commande est déjà payée, je ne peux donc pas l'annuler ici. Dites-moi ce qui ne va pas et je vous trouve de l'aide.",
        pt: 'Esta encomenda já está paga, por isso não a posso cancelar aqui. Diga-me o que se passa e eu arranjo-lhe ajuda.',
        es: 'Este pedido ya está pagado, así que no puedo cancelarlo aquí. Dime qué pasa y te consigo ayuda.',
        ar: 'هذا الطلب مدفوع بالفعل، لذا لا يمكنني إلغاؤه هنا. أخبرني بما حدث وسأوفّر لك المساعدة.',
    },
    [ERROR_CODES.ORDER_NOT_CANCELLABLE]: {
        en: "This order can't be cancelled any more. If something's wrong with it, tell me and I'll get you help.",
        fr: "Cette commande ne peut plus être annulée. Si quelque chose ne va pas, dites-le-moi et je vous trouve de l'aide.",
        pt: 'Esta encomenda já não pode ser cancelada. Se algo estiver errado, diga-me e eu arranjo-lhe ajuda.',
        es: 'Este pedido ya no se puede cancelar. Si algo va mal, dímelo y te consigo ayuda.',
        ar: 'لم يعد من الممكن إلغاء هذا الطلب. إذا كان هناك خطأ ما، أخبرني وسأوفّر لك المساعدة.',
    },
    /** The SELLER's own cancellation policy refused it (`assertCancellationAllowed`). */
    [ERROR_CODES.CANCELLATION_NOT_ALLOWED]: {
        en: "The seller's cancellation policy doesn't allow cancelling this order. Tell me what's wrong and I'll get you help.",
        fr: "La politique d'annulation du vendeur ne permet pas d'annuler cette commande. Dites-moi ce qui ne va pas et je vous trouve de l'aide.",
        pt: 'A política de cancelamento do vendedor não permite cancelar esta encomenda. Diga-me o que está errado e eu arranjo-lhe ajuda.',
        es: 'La política de cancelación del vendedor no permite cancelar este pedido. Dime qué va mal y te consigo ayuda.',
        ar: 'لا تسمح سياسة الإلغاء لدى البائع بإلغاء هذا الطلب. أخبرني بما هو الخطأ وسأوفّر لك المساعدة.',
    },
    /** The likeliest trigger is a double tap on Yes — so this states the outcome, never "try again". */
    [ERROR_CODES.SHIPMENT_ALREADY_CONFIRMED]: {
        en: "You've already confirmed this parcel as received.",
        fr: 'Vous avez déjà confirmé la réception de ce colis.',
        pt: 'Já confirmou a receção desta encomenda.',
        es: 'Ya has confirmado que recibiste este paquete.',
        ar: 'لقد أكّدت بالفعل استلام هذا الطرد.',
    },
    [ERROR_CODES.ORDER_ALREADY_CANCELLED]: {
        en: 'This order is already cancelled.',
        fr: 'Cette commande est déjà annulée.',
        pt: 'Esta encomenda já está cancelada.',
        es: 'Este pedido ya está cancelado.',
        ar: 'هذا الطلب ملغى بالفعل.',
    },

    // ── Payments (Stream D, 2026-09-16) ──────────────────────────────────────
    /**
     * ⚠ Names the field the way the checkout SCREEN does (`inapp-copy.ts` `checkoutPhone`), in all
     * five languages, so a customer told about it in the chat and on the screen hears one word.
     */
    /**
     * A gateway this deployment does not offer — today, cards: no Stripe keys in production, and
     * the owner's rule of 2026-09-22 is mobile money only. The installed app still showed a
     * "Card" option; the answer names what DOES work rather than only refusing.
     */
    [ERROR_CODES.PAYMENT_GATEWAY_NOT_SUPPORTED]: {
        en: "Card payments aren't available right now, but you can pay with mobile money (MTN or Orange) instead.",
        fr: "Le paiement par carte n'est pas disponible pour le moment, mais vous pouvez payer par mobile money (MTN ou Orange).",
        pt: 'Os pagamentos com cartão não estão disponíveis de momento, mas pode pagar com mobile money (MTN ou Orange).',
        es: 'Los pagos con tarjeta no están disponibles por ahora, pero puedes pagar con mobile money (MTN u Orange).',
        ar: 'الدفع بالبطاقة غير متاح حاليًا، لكن يمكنك الدفع عبر المحفظة المحمولة (MTN أو Orange).',
    },
    /**
     * REPEAT-PURCHASE-PRICE D-5. The price this customer paid last time stopped applying between
     * the basket and checkout (the shop raised its minimum, the earlier order was refunded, or the
     * 14 days ran out). Nothing was ordered and the basket line now shows the listed price, which
     * is why the sentence ends on "have a look before you pay" and the recovery button is the
     * basket. It names no reason: the customer is never told the shop's minimum.
     */
    [ERROR_CODES.REPEAT_PRICE_NO_LONGER_AVAILABLE]: {
        en: "Just so you know, the price from last time doesn't apply any more, so it's back to the shop's current price. I've updated your basket. Have a look before you pay.",
        fr: "Petite précision : le prix de la dernière fois ne s'applique plus, c'est donc le prix actuel de la boutique. J'ai mis votre panier à jour, jetez-y un œil avant de payer.",
        pt: 'Só para saber: o preço da última vez já não se aplica, por isso volta ao preço atual da loja. Atualizei o seu cesto. Dê uma vista de olhos antes de pagar.',
        es: 'Para que lo sepas: el precio de la última vez ya no se aplica, así que vuelve al precio actual de la tienda. He actualizado tu carrito. Échale un vistazo antes de pagar.',
        ar: 'للعلم فقط: السعر الذي دفعته في المرة الماضية لم يعد ساريًا، لذا عاد إلى السعر الحالي للمتجر. لقد حدّثت سلتك، ألقِ نظرة عليها قبل الدفع.',
    },
    /**
     * ⚠ **Most often a SECOND tap on Place order**, after the first one placed the order and the
     * basket emptied with it (`confirmCheckoutTap`). Without a sentence of its own it answered
     * "That does not look right. Could you send it again?" — inviting a customer who had just
     * ordered to try again. It does not claim the order went through: the basket can be empty for
     * other reasons, so it points at where the answer is.
     */
    [ERROR_CODES.CART_EMPTY_CHECKOUT]: {
        en: "Your basket's empty now. If you've just placed an order, ask me for your orders to see it.",
        fr: 'Votre panier est vide maintenant. Si vous venez de passer une commande, demandez-moi vos commandes pour la voir.',
        pt: 'O seu cesto está vazio agora. Se acabou de fazer uma encomenda, peça-me as suas encomendas para a ver.',
        es: 'Tu carrito está vacío ahora. Si acabas de hacer un pedido, pídeme tus pedidos para verlo.',
        ar: 'سلتك فارغة الآن. إذا كنت قد قدمت طلبًا للتو، اطلب مني عرض طلباتك لرؤيته.',
    },
    /**
     * ADR-A07. The customer's question is "so what do I do?", and the answer is always the same:
     * add more from THAT shop — a line from another shop becomes a separate order and helps
     * nothing. The amount is not in the sentence (this copy is static per code); it is in
     * `details.shortfall`, and the cart quote reports it per shop before checkout.
     * ⚠ Never says why in money terms — the vendor's fee and commission are not the customer's.
     */
    [ERROR_CODES.ORDER_BELOW_DELIVERY_MINIMUM]: {
        en: "The items from one shop don't reach the minimum amount for delivery yet. Add a little more from the same shop, then check out again.",
        fr: "Les articles d'une boutique n'atteignent pas encore le montant minimum pour la livraison. Ajoutez un peu plus de la même boutique, puis validez à nouveau.",
        pt: 'Os artigos de uma loja ainda não atingem o valor mínimo para entrega. Adicione um pouco mais da mesma loja e finalize novamente.',
        es: 'Los artículos de una tienda aún no alcanzan el importe mínimo para la entrega. Añade un poco más de la misma tienda y vuelve a finalizar la compra.',
        ar: 'منتجات أحد المتاجر لم تبلغ بعد الحد الأدنى للتوصيل. أضف المزيد قليلًا من نفس المتجر، ثم أكمل الطلب مرة أخرى.',
    },
    /**
     * The administrator's COD restriction on this customer (2026-10-10). Normally unseen — the
     * review simply does not draw a Pay-on-delivery button for them — so this is the copy for
     * the one case where the restriction landed between the review and the tap. It says what to
     * DO (pay another way) and where to ask. ⚠ It never says WHY: the reason is an internal
     * note, and a chat is not where a customer should first read an accusation.
     */
    [ERROR_CODES.COD_CUSTOMER_RESTRICTED]: {
        en: "Pay on delivery isn't available on your account right now. You can pay online instead, or ask our support team if you have a question about it.",
        fr: "Le paiement à la livraison n'est pas disponible sur votre compte pour le moment. Vous pouvez payer en ligne, ou contacter notre équipe d'assistance pour toute question.",
        pt: 'O pagamento na entrega não está disponível na sua conta neste momento. Pode pagar online, ou contactar a nossa equipa de apoio se tiver alguma questão.',
        es: 'El pago contra reembolso no está disponible en tu cuenta por ahora. Puedes pagar en línea, o contactar con nuestro equipo de soporte si tienes alguna duda.',
        ar: 'الدفع عند الاستلام غير متاح على حسابك حاليًا. يمكنك الدفع عبر الإنترنت، أو التواصل مع فريق الدعم إذا كان لديك استفسار.',
    },
    [ERROR_CODES.PAYMENT_PAYER_NUMBER_REQUIRED]: {
        en: 'I need a mobile money number to take this payment. Send me the number you want to pay with.',
        fr: "J'ai besoin d'un numéro mobile money pour ce paiement. Envoyez-moi le numéro avec lequel vous voulez payer.",
        pt: 'Preciso de um número de mobile money para este pagamento. Envie-me o número com que quer pagar.',
        es: 'Necesito un número de mobile money para este pago. Envíame el número con el que quieres pagar.',
        ar: 'أحتاج إلى رقم محفظة محمولة لإتمام هذا الدفع. أرسل لي الرقم الذي تريد الدفع به.',
    },
    // ── Delivery-fee changes after checkout (ADR-A11, W-H) — each changes what the customer DOES.
    /** A top-up prompt is live on their handset: approve or let it lapse, do not decline yet. */
    [ERROR_CODES.DELIVERY_FEE_TOPUP_IN_PROGRESS]: {
        en: "There's already a payment request for this delivery waiting on your phone. Approve it, or wait a few minutes for it to lapse before answering again.",
        fr: 'Une demande de paiement pour cette livraison attend déjà sur votre téléphone. Validez-la, ou attendez quelques minutes qu’elle expire avant de répondre à nouveau.',
        pt: 'Já há um pedido de pagamento desta entrega à espera no seu telemóvel. Aprove-o, ou aguarde alguns minutos até expirar antes de responder de novo.',
        es: 'Ya hay una solicitud de pago de este envío esperando en tu teléfono. Apruébala, o espera unos minutos a que caduque antes de responder otra vez.',
        ar: 'هناك طلب دفع لهذا التوصيل ينتظر بالفعل على هاتفك. وافق عليه، أو انتظر بضع دقائق حتى تنتهي صلاحيته قبل الرد مرة أخرى.',
    },
    /** Nothing to pay: never accepted, already paid, or the change was withdrawn. */
    [ERROR_CODES.DELIVERY_FEE_TOPUP_NOT_DUE]: {
        en: "There's nothing to pay for this delivery right now.",
        fr: 'Il n’y a rien à payer pour cette livraison pour le moment.',
        pt: 'Não há nada a pagar por esta entrega neste momento.',
        es: 'No hay nada que pagar por este envío en este momento.',
        ar: 'لا يوجد ما يجب دفعه مقابل هذا التوصيل حاليًا.',
    },
    [ERROR_CODES.COMBINED_DELIVERY_REQUEST_INELIGIBLE]: {
        en: 'A combined delivery price needs at least two of your parcels from the same order, with the same delivery company, not yet picked up and without another fee change waiting.',
        fr: 'Un prix de livraison groupé demande au moins deux de vos colis d’une même commande, avec la même société de livraison, pas encore enlevés et sans autre changement de frais en attente.',
        pt: 'Um preço de entrega conjunto exige pelo menos duas encomendas da mesma compra, com a mesma empresa de entregas, ainda não recolhidas e sem outra alteração de taxa pendente.',
        es: 'Un precio de envío combinado necesita al menos dos de tus paquetes del mismo pedido, con la misma empresa de envíos, aún sin recoger y sin otro cambio de tarifa pendiente.',
        ar: 'يتطلب سعر التوصيل المجمّع طردين على الأقل من الطلب نفسه، مع شركة التوصيل نفسها، لم يُستلما بعد ولا ينتظران تغييرًا آخر في الرسوم.',
    },
    [ERROR_CODES.COMBINED_DELIVERY_REQUEST_ALREADY_OPEN]: {
        en: "You've already asked this delivery company for a combined price on these parcels. You'll hear back here as soon as they answer.",
        fr: 'Vous avez déjà demandé un prix groupé à cette société de livraison pour ces colis. Vous aurez leur réponse ici dès qu’elle arrive.',
        pt: 'Já pediu a esta empresa de entregas um preço conjunto para estas encomendas. Vai saber aqui assim que responderem.',
        es: 'Ya pediste a esta empresa de envíos un precio combinado para estos paquetes. Te avisaremos aquí cuando respondan.',
        ar: 'لقد طلبت بالفعل من شركة التوصيل هذه سعرًا مجمّعًا لهذه الطرود. سنخبرك هنا عند الرد.',
    },
    /**
     * Accept pressed after the parcel left the proposal window (picked up, or the proposing agent
     * left it). The category sentence ("let me check and try again") would invite a retry that
     * can never succeed; the change stays until the delivery company withdraws it.
     */
    [ERROR_CODES.DELIVERY_FEE_PROPOSAL_STALE]: {
        en: "This delivery fee change can't be answered any more — the parcel has already moved on. The delivery company will withdraw it, and your fee stays as it was.",
        fr: 'Ce changement de frais de livraison ne peut plus être accepté — le colis a déjà avancé. La société de livraison va le retirer, et vos frais restent inchangés.',
        pt: 'Esta alteração da taxa de entrega já não pode ser respondida — a encomenda já seguiu. A empresa de entregas vai retirá-la e a sua taxa mantém-se.',
        es: 'Este cambio de tarifa de envío ya no se puede responder: el paquete ya avanzó. La empresa de envíos lo retirará y tu tarifa se mantiene.',
        ar: 'لم يعد بالإمكان الرد على تغيير رسوم التوصيل هذا — فقد تحرّك الطرد بالفعل. ستسحبه شركة التوصيل وتبقى رسومك كما هي.',
    },
    /** The order's online payment is being refunded or disputed: no fee change can move its money. */
    [ERROR_CODES.DELIVERY_FEE_PROPOSAL_ORDER_NOT_PAID]: {
        en: "The payment for this order is being refunded or reviewed, so its delivery fee can't change right now. Our support team can help if you need anything.",
        fr: 'Le paiement de cette commande est en cours de remboursement ou d’examen : ses frais de livraison ne peuvent pas changer pour le moment. Contactez le support si besoin.',
        pt: 'O pagamento desta encomenda está a ser reembolsado ou analisado, por isso a taxa de entrega não pode mudar agora. Contacte o apoio se precisar de ajuda.',
        es: 'El pago de este pedido se está reembolsando o revisando, así que su tarifa de envío no puede cambiar ahora. Contacta con soporte si necesitas ayuda.',
        ar: 'يجري استرداد دفعة هذا الطلب أو مراجعتها، لذا لا يمكن تغيير رسوم التوصيل الآن. تواصل مع الدعم إذا احتجت إلى مساعدة.',
    },
    /**
     * The customer tried to propose a delivery fee on a parcel whose delivery the SHOP pays
     * (owner, 2026-10-25: "inform the customer that it is handled by the vendor"). On the chat a
     * customer is the only caller, so the payer is always the shop here. The generic sentence
     * ("only the one who pays… can propose") left the customer wondering who that was.
     */
    [ERROR_CODES.DELIVERY_FEE_PROPOSAL_NOT_PAYER]: {
        en: "The shop pays the delivery on this parcel, so there's no delivery fee for you to pay — and nothing to propose. The shop and the delivery company settle it between them.",
        fr: 'La boutique paie la livraison de ce colis : vous n’avez donc aucuns frais de livraison à payer dessus — ni rien à proposer. La boutique et la société de livraison s’arrangent entre elles.',
        pt: 'A loja paga a entrega desta encomenda, por isso não tem taxa de entrega a pagar — nem nada a propor. A loja e a empresa de entregas acertam isso entre si.',
        es: 'La tienda paga el envío de este paquete, así que no tienes tarifa de envío que pagar — ni nada que proponer. La tienda y la empresa de envíos lo arreglan entre ellas.',
        ar: 'المتجر يدفع توصيل هذا الطرد، لذا لا توجد عليك رسوم توصيل — ولا شيء لتقترحه. يتفق المتجر وشركة التوصيل على ذلك فيما بينهما.',
    },
    /**
     * "Delivery in cash" (W-F) can no longer be honoured — a delivery company stopped taking the fee
     * in cash since the review, or no shop charges delivery. Before the spend: Pay now still works.
     */
    [ERROR_CODES.DELIVERY_FEE_CASH_NOT_AVAILABLE]: {
        en: "The delivery fee can't be paid in cash for this order any more. You can still pay everything now.",
        fr: 'Les frais de livraison ne peuvent plus être payés en espèces pour cette commande. Vous pouvez toujours tout payer maintenant.',
        pt: 'A taxa de entrega já não pode ser paga em dinheiro nesta encomenda. Ainda pode pagar tudo agora.',
        es: 'La tarifa de envío ya no se puede pagar en efectivo en este pedido. Aún puedes pagarlo todo ahora.',
        ar: 'لم يعد بالإمكان دفع رسوم التوصيل نقدًا لهذا الطلب. لا يزال بإمكانك دفع كل شيء الآن.',
    },
    /** Cancelling a combined-price request the company already answered or that was closed. */
    [ERROR_CODES.COMBINED_DELIVERY_REQUEST_NOT_OPEN]: {
        en: 'That combined delivery price request is already closed — the delivery company answered it, or it was cancelled.',
        fr: 'Cette demande de prix de livraison groupé est déjà close — la société de livraison y a répondu, ou elle a été annulée.',
        pt: 'Esse pedido de preço de entrega conjunto já está fechado — a empresa de entregas respondeu ou foi cancelado.',
        es: 'Esa solicitud de precio de envío combinado ya está cerrada: la empresa de envíos respondió o fue cancelada.',
        ar: 'طلب سعر التوصيل المجمّع هذا مغلق بالفعل — فقد ردّت عليه شركة التوصيل أو أُلغي.',
    },
    /**
     * Raised seven times across the surface, and the category sentence — "I could not find that." —
     * said neither WHAT was missing nor what to do under a payment button. ⚠ Not-found and
     * not-yours answer identically on purpose: confirming that a transaction id exists IS the
     * disclosure, so this copy must never hint which one it was.
     */
    [ERROR_CODES.PAYMENT_TRANSACTION_NOT_FOUND]: {
        en: "I couldn't find that payment on your account. Ask me about your latest order and I'll look it up.",
        fr: "Je n'ai pas trouvé ce paiement sur votre compte. Demandez-moi votre dernière commande et je la retrouverai.",
        pt: 'Não encontrei esse pagamento na sua conta. Pergunte-me pela sua última encomenda e eu procuro-a.',
        es: 'No encontré ese pago en tu cuenta. Pregúntame por tu último pedido y lo busco.',
        ar: 'لم أجد هذا الدفع في حسابك. اسألني عن آخر طلب لك وسأبحث عنه.',
    },
    /**
     * ⚠ **The most likely reason a customer meets this is that the thing sold out between the
     * card being drawn and the button being pressed** — a card lives in a chat history
     * indefinitely, and `executePurchase` re-resolves the rung on every write rather than
     * trusting the button. Without an entry here it fell back to the category sentence, *"That
     * is not possible right now"*, which reads as the shop being broken rather than as one item
     * being gone. It names what to do next, because the customer's question is "so now what?".
     */
    [ERROR_CODES.CATALOG_VARIANT_INSUFFICIENT_STOCK]: {
        en: "That one's sold out just now. Pick another option, or ask me for something similar.",
        fr: "Celui-ci est épuisé pour le moment. Choisissez une autre option ou demandez-moi quelque chose de similaire.",
        pt: 'Esse está esgotado de momento. Escolha outra opção ou peça-me algo parecido.',
        es: 'Ese está agotado ahora mismo. Elige otra opción o pídeme algo parecido.',
        ar: 'هذا غير متوفر حاليًا. اختر خيارًا آخر أو اطلب مني شيئًا مشابهًا.',
    },
    /**
     * ⚠ **Raised on BOTH sides of the checkout spend, so the sentence must be true either way.**
     * It says what to do and never whether anything was placed — a sentence that claimed "no
     * order was created" would be a lie on one of the two paths, and that is the lie a customer
     * acts on by ordering again.
     */
    [ERROR_CODES.PAYMENT_OPERATOR_UNDETERMINED]: {
        en: "I couldn't tell which mobile money network that number is on. Check it, or send me a different number.",
        fr: "Je n'ai pas pu déterminer l'opérateur mobile money de ce numéro. Vérifiez-le ou envoyez-moi un autre numéro.",
        pt: 'Não consegui identificar a operadora de mobile money desse número. Verifique-o ou envie-me outro número.',
        es: 'No pude identificar el operador de mobile money de ese número. Revísalo o envíame otro número.',
        ar: 'لم أتمكن من تحديد شبكة المحفظة المحمولة لهذا الرقم. تحقق منه أو أرسل لي رقمًا آخر.',
    },
    /**
     * ADR-A08, owner decision 7: the customer chose one network and typed a number on the other.
     * Refused before anything is written (`details.spent` false), so the copy invites the fix in
     * the same turn — and names no payment company, because the customer never chose one.
     */
    [ERROR_CODES.PAYMENT_PROVIDER_PHONE_MISMATCH]: {
        en: 'That number is on a different mobile money network from the one you chose. Check the number, or pay with the network it belongs to.',
        fr: "Ce numéro appartient à un autre réseau mobile money que celui que vous avez choisi. Vérifiez le numéro ou payez avec le réseau auquel il appartient.",
        pt: 'Esse número pertence a uma rede de mobile money diferente da que escolheu. Verifique o número ou pague com a rede a que ele pertence.',
        es: 'Ese número pertenece a una red de mobile money distinta de la que elegiste. Revisa el número o paga con la red a la que pertenece.',
        ar: 'هذا الرقم تابع لشبكة محفظة محمولة غير التي اخترتها. تحقق من الرقم أو ادفع بالشبكة التي ينتمي إليها.',
    },
    /**
     * An administrator switched that way of paying off, or nothing can route it right now. Also
     * raised before a screen is spent when NO mobile provider is on offer. Neutral on purpose: it
     * must read correctly for one method or for all of them.
     */
    [ERROR_CODES.PAYMENT_PROVIDER_UNAVAILABLE]: {
        en: "That way of paying isn't available right now. Try another one, or try again a little later.",
        fr: "Ce moyen de paiement n'est pas disponible pour le moment. Essayez-en un autre ou réessayez un peu plus tard.",
        pt: 'Essa forma de pagamento não está disponível de momento. Experimente outra ou tente novamente daqui a pouco.',
        es: 'Ese medio de pago no está disponible ahora mismo. Prueba con otro o vuelve a intentarlo un poco más tarde.',
        ar: 'طريقة الدفع هذه غير متاحة حاليًا. جرّب طريقة أخرى أو أعد المحاولة بعد قليل.',
    },
    /**
     * NovaSend Orange Money (`CODE_FIRST`): a code must be dialled for BEFORE paying. Refused before
     * anything is written, so the sentence asks for the code and the model sends the same request
     * again with `paymentCode`. `{ussd}` is filled from `details.ussd` (see `customerMessageFor`).
     */
    [ERROR_CODES.PAYMENT_CODE_REQUIRED]: {
        en: 'To pay with Orange Money, I first need a payment code. Dial {ussd} on your phone to get it, then send me the code.',
        fr: "Pour payer avec Orange Money, il me faut d'abord un code de paiement. Composez {ussd} sur votre téléphone pour l'obtenir, puis envoyez-moi le code.",
        pt: 'Para pagar com Orange Money, preciso primeiro de um código de pagamento. Marque {ussd} no seu telefone para o obter e envie-me o código.',
        es: 'Para pagar con Orange Money, primero necesito un código de pago. Marca {ussd} en tu teléfono para obtenerlo y envíame el código.',
        ar: 'للدفع عبر Orange Money أحتاج أولًا إلى رمز دفع. اطلب {ussd} على هاتفك للحصول عليه ثم أرسل لي الرمز.',
    },
    /** The operator refused the code. Nothing was charged; a fresh code is the whole remedy. */
    [ERROR_CODES.PAYMENT_CODE_REJECTED]: {
        en: "Orange Money didn't accept that payment code, and nothing was charged. Dial {ussd} for a new code and send it to me.",
        fr: "Orange Money n'a pas accepté ce code de paiement et rien n'a été débité. Composez {ussd} pour obtenir un nouveau code et envoyez-le-moi.",
        pt: 'A Orange Money não aceitou esse código de pagamento e nada foi cobrado. Marque {ussd} para obter um novo código e envie-mo.',
        es: 'Orange Money no aceptó ese código de pago y no se cobró nada. Marca {ussd} para obtener un código nuevo y envíamelo.',
        ar: 'لم تقبل Orange Money رمز الدفع هذا ولم يتم خصم أي مبلغ. اطلب {ussd} للحصول على رمز جديد وأرسله لي.',
    },
    /**
     * The active aggregator cannot take this amount (NovaSend: 200–500,000 XAF). No failover by
     * design (owner decision 2026-10-05), so the remedy is a person. Neutral about which side of
     * the limit, and about whether anything was placed.
     */
    [ERROR_CODES.PAYMENT_AMOUNT_OUT_OF_RANGE]: {
        en: "Mobile money can't take this amount right now. Contact support and we'll help you complete this payment.",
        fr: "Le mobile money ne peut pas accepter ce montant pour le moment. Contactez le support et nous vous aiderons à finaliser ce paiement.",
        pt: 'O mobile money não pode aceitar este valor de momento. Contacte o apoio e ajudamos a concluir este pagamento.',
        es: 'El mobile money no puede aceptar este importe ahora mismo. Contacta con soporte y te ayudaremos a completar este pago.',
        ar: 'لا يمكن للمحفظة المحمولة قبول هذا المبلغ حاليًا. تواصل مع الدعم وسنساعدك على إتمام هذا الدفع.',
    },
    /** Nothing said which network the customer pays with, and the number did not tell either. */
    [ERROR_CODES.PAYMENT_PROVIDER_REQUIRED]: {
        en: 'Tell me how you want to pay: MTN Mobile Money or Orange Money.',
        fr: 'Dites-moi comment vous voulez payer : MTN Mobile Money ou Orange Money.',
        pt: 'Diga-me como quer pagar: MTN Mobile Money ou Orange Money.',
        es: 'Dime cómo quieres pagar: MTN Mobile Money u Orange Money.',
        ar: 'أخبرني كيف تريد الدفع: MTN Mobile Money أو Orange Money.',
    },

    /**
     * A maintenance window.
     *
     * ⚠ **Deliberately the NEUTRAL sentence, and it is the same constant `maintenanceMessageFor`
     * returns for a full stop.** One sentence in one place, so the two cannot drift.
     *
     * The mode-specific refinement happens in `bot-recovery-actions.ts`, which has the
     * `details.mode` this function is not given. A reader of `customerMessage` alone therefore
     * gets a sentence that is **true in every kind of window** rather than one that is precise
     * in one and false in the other — which matters because the automation layer may read that
     * field directly, without the `reply` this surface composes beside it.
     */
    [ERROR_CODES.SYSTEM_MAINTENANCE_ACTIVE]: MAINTENANCE_GENERAL,
});

// ─────────────────────────────────────────────────────────────────────────────
// Resolution
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The sentence to relay to the customer, for any code, in any language. Never empty.
 *
 * Three tiers, first match wins: the per-code entry in the requested language, that entry
 * in English, then the category sentence. There is deliberately no fourth tier and no path
 * that returns the code — a raw `BOT_IDENTITY_UNRESOLVED` in a chat window is the exact
 * failure this function exists to make impossible.
 */
/**
 * ⭐ The refusals that can only reach someone with NO account yet — the Telegram share-your-number
 * step, which comes before the language question (owner, 2026-10-26). Answered in English AND
 * French whatever the guess; see `bilingual-copy.ts`.
 */
const BEFORE_LANGUAGE_CODES: ReadonlySet<string> = new Set<string>([
    ERROR_CODES.BOT_IDENTITY_NEEDS_CONTACT,
    ERROR_CODES.MAGIC_CONTACT_UNVERIFIED,
]);

export function customerMessageFor(
    code: string,
    category: ErrorCategory,
    language: string | null | undefined,
    /**
     * The refusal's client-safe `details`, for the one placeholder an entry may carry: `{ussd}`
     * (the payment-code entries). Optional, so every existing caller is unchanged.
     */
    details?: Record<string, unknown>,
): string {
    const lang = toBotCopyLanguage(language);
    const specific = CODE_COPY[code as ErrorCode];

    // Said before the customer has an account, so before anybody knows their language: both.
    if (specific && BEFORE_LANGUAGE_CODES.has(code)) return bilingualText(specific);

    if (specific) return fillUssd(specific[lang] ?? specific[DEFAULT_LANGUAGE], lang, details);

    const fallback = CATEGORY_COPY[category] ?? CATEGORY_COPY[ERROR_CATEGORIES.INTERNAL];
    return fallback[lang] ?? fallback[DEFAULT_LANGUAGE];
}

/** What `{ussd}` reads as when a refusal names no code to dial (never a blank in a sentence). */
const USSD_FALLBACK: Copy = {
    en: 'the Orange Money payment code',
    fr: 'le code de paiement Orange Money',
    pt: 'o código de pagamento Orange Money',
    es: 'el código de pago de Orange Money',
    ar: 'رمز الدفع الخاص بـ Orange Money',
};

/**
 * Fill `{ussd}`. Only a value that looks like a USSD string (`*`, `#` and digits) is used: the
 * details are ours, but a sentence relayed verbatim to a customer is no place to trust a shape.
 */
function fillUssd(text: string, lang: BotCopyLanguage, details?: Record<string, unknown>): string {
    if (!text.includes('{ussd}')) return text;
    const ussd = typeof details?.ussd === 'string' && /^[*#0-9]{2,24}$/.test(details.ussd) ? details.ussd : null;
    return text.split('{ussd}').join(ussd ?? USSD_FALLBACK[lang] ?? USSD_FALLBACK[DEFAULT_LANGUAGE]);
}

/**
 * The maintenance sentence for the window the platform is actually in.
 *
 * ⚠ **A separate function rather than a `mode` parameter on `customerMessageFor`**, because
 * the error handler that calls that one has no mode to pass — the mode reaches the bot surface
 * on `error.details`, which only the reply composer reads. Widening the general resolver for a
 * single code would put an always-undefined argument at 623 call sites.
 *
 * ⚠ **This is not a second copy table on the failure path.** It resolves out of the same file,
 * against the same five languages, under the same boot assertion — which is the property that
 * matters, since the failure it prevents is a customer reading two different apologies for one
 * fault.
 */
export function maintenanceMessageFor(
    mode: 'readonly' | 'down',
    language: string | null | undefined,
): string {
    const lang = toBotCopyLanguage(language);
    const copy = MAINTENANCE_COPY[mode] ?? MAINTENANCE_COPY.down;
    return copy[lang] ?? copy[DEFAULT_LANGUAGE];
}

/**
 * Refuse to boot on a half-translated entry.
 *
 * The same startup completeness assert all four notification stacks run, and for the same
 * reason: a missing language is invisible until a customer who reads it hits that exact
 * error, at which point they get English and nobody finds out. Called from `lifecycle.ts`
 * beside the other boot assertions.
 *
 * A bare `Error` — this runs before any request exists and the only correct outcome is that
 * the process does not start.
 */
export function assertBotErrorCopyComplete(): void {
    const gaps: string[] = [];

    const check = (label: string, copy: Copy): void => {
        for (const lang of BOT_COPY_LANGUAGES) {
            if (typeof copy[lang] !== 'string' || copy[lang].trim().length === 0) {
                gaps.push(`${label}:${lang}`);
            }
        }
    };

    for (const [category, copy] of Object.entries(CATEGORY_COPY)) check(`category ${category}`, copy);
    for (const [code, copy] of Object.entries(CODE_COPY)) check(`code ${code}`, copy as Copy);
    /**
     * ⚠ **The maintenance copy is asserted TOO, and it would not be otherwise** — it is reached
     * through `maintenanceMessageFor` rather than through either table, so the two loops above
     * walk straight past it. A sentence outside the boot assert is one a customer discovers is
     * missing on the worst possible day, which for this particular sentence is *during an
     * outage*.
     */
    for (const [mode, copy] of Object.entries(MAINTENANCE_COPY)) check(`maintenance ${mode}`, copy);

    if (gaps.length > 0) {
        // eslint-disable-next-line no-restricted-syntax -- boot assertion, no request in flight
        throw new Error(`[BotSurface] bot error copy is missing translations: ${gaps.join(', ')}`);
    }
}

/** Exported for `test:bot-surface`, which asserts coverage and the no-code-leaks rule. */
export const __BOT_ERROR_COPY = Object.freeze({ CATEGORY_COPY, CODE_COPY, MAINTENANCE_COPY });
