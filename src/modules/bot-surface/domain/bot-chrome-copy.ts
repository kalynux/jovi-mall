import { BOT_COPY_LANGUAGES, BotCopyLanguage, toBotCopyLanguage } from './bot-error-copy';

/**
 * The words that are BUTTONS rather than sentences — a keyboard label, a list header, the
 * text on a call-to-action.
 *
 * ── WHY THIS IS A THIRD COPY TABLE AND NOT A GROWTH OF THE OTHER TWO ────────
 * `bot-error-copy.ts` words a failure and `bot-onboarding-copy.ts` words a question. Both
 * produce a SENTENCE the customer reads in the message body. What is here is chrome: text
 * that is rendered by the messaging client as a control, is subject to that client's own
 * length caps (WhatsApp truncates a reply-button title at 20 characters and a list row at
 * 24 — `WA_LIMITS`), and has no meaning at all outside the widget it labels.
 *
 * Keeping it separate is what makes those caps checkable. A sentence has no cap and a
 * button does; mixing them means either a boot assert that cannot be written or a caption
 * that arrives cut in half on one channel and intact on the other.
 *
 * ── IT EXISTS BECAUSE THE WALKTHROUGH ADMITTED THE GAP IN WRITING ───────────
 * `api-doc/n8n/TELEGRAM-ONBOARDING-WALKTHROUGH.md` used to tell the automation layer:
 * *"The button's own label is the one string you must supply, because it is Telegram chrome
 * rather than a message. Key it off `identity.language` from a four-entry table in the
 * workflow."*
 *
 * That is the same premise `bot-error-copy.ts` was written to correct, arriving by a third
 * door: **the automation layer has no copy table.** One four-entry table in an n8n
 * expression is one table nobody translates, nobody reviews and nobody notices has gone
 * stale — and it sits on the single most important turn in the whole product, the one where
 * a stranger decides whether to hand over their phone number.
 *
 * The rule is now complete rather than nearly complete: **every character the customer
 * sees is written here, body and chrome alike.**
 */

type Copy = Record<BotCopyLanguage, string>;

/**
 * The Telegram `request_contact` button.
 *
 * The emoji is part of the label rather than prepended by the renderer: a button that
 * carries one on Telegram and not on WhatsApp would be two designs, and the renderer's job
 * is to place text, never to decorate it.
 */
const CONTACT_BUTTON: Copy = {
    en: '📱 Share my number',
    fr: '📱 Partager mon numéro',
    pt: '📱 Partilhar o meu número',
    es: '📱 Compartir mi número',
    ar: '📱 مشاركة رقمي',
};

/**
 * The question above a list of address candidates.
 *
 * ⚠ **Deliberately says nothing about addresses.** It labels a CHOICE, and the address
 * picker is simply the first thing that needed one. A payment-method picker and a
 * "which order did you mean" picker are the same widget with different rows, and a
 * sentence naming addresses would have to be replaced rather than reused on the day one of
 * those lands.
 */
const CHOOSE_PROMPT: Copy = {
    en: 'Which one is right?',
    fr: 'Laquelle est la bonne ?',
    pt: 'Qual é a correta?',
    es: '¿Cuál es la correcta?',
    ar: 'أيٌّ منها الصحيح؟',
};

/** WhatsApp's list-open button. `WA_LIMITS.LIST_BUTTON` is 20 characters. */
const CHOOSE_LIST_BUTTON: Copy = {
    en: 'Choose',
    fr: 'Choisir',
    pt: 'Escolher',
    es: 'Elegir',
    ar: 'اختر',
};

/** WhatsApp's list section heading. `WA_LIMITS.LIST_SECTION_TITLE` is 24 characters. */
const CHOOSE_SECTION_TITLE: Copy = {
    en: 'Options',
    fr: 'Options',
    pt: 'Opções',
    es: 'Opciones',
    ar: 'الخيارات',
};

/**
 * Decline an optional step.
 *
 * ⚠ **This label replaced a WORD THE CUSTOMER HAD TO TYPE.** The prompts used to end with
 * *"just say \"skip\" if you would rather not"*, which meant a French customer typed
 * *« passer »* and something downstream had to know that five spellings are one intent —
 * in the layer with no copy table. The label is translated; the id it carries
 * (`skipActionId`) is not. `WA_LIMITS.BUTTON_REPLY_TITLE` is 20 characters.
 */
const SKIP_BUTTON: Copy = {
    en: 'Skip',
    fr: 'Passer',
    pt: 'Saltar',
    es: 'Omitir',
    ar: 'تخطٍّ',
};

/**
 * The one button under the onboarding `terms` question (`yes:tos`). Agreeing is the only
 * answer on offer: a customer who does not agree simply does not tap.
 */
const ACCEPT_TERMS_BUTTON: Copy = {
    en: '✅ I accept',
    fr: "✅ J'accepte",
    pt: '✅ Aceito',
    es: '✅ Acepto',
    ar: '✅ أوافق',
};

/**
 * The answer to an Accept tapped a second time — an old button still in the chat history.
 * The consent is already on record, so this only says so.
 */
const TERMS_ALREADY_ACCEPTED: Copy = {
    en: "You've already accepted the Terms of Service and Privacy Policy, so you're all set. Thanks!",
    fr: "Vous avez déjà accepté les Conditions d'utilisation et la Politique de confidentialité, donc tout est bon. Merci !",
    pt: 'Já aceitou os Termos de Serviço e a Política de Privacidade, por isso está tudo certo. Obrigado!',
    es: 'Ya aceptaste los Términos de Servicio y la Política de Privacidad, así que todo listo. ¡Gracias!',
    ar: 'لقد وافقت بالفعل على شروط الخدمة وسياسة الخصوصية، فكل شيء جاهز. شكرًا!',
};

/** The body above a payment link. */
const PAY_PROMPT: Copy = {
    en: 'Tap below to pay securely.',
    fr: 'Appuyez ci-dessous pour payer en toute sécurité.',
    pt: 'Toque abaixo para pagar em segurança.',
    es: 'Toca abajo para pagar de forma segura.',
    ar: 'اضغط أدناه للدفع بأمان.',
};

/** The payment button. `WA_LIMITS.CTA_DISPLAY_TEXT` is 20 characters. */
const PAY_BUTTON: Copy = {
    en: 'Pay now',
    fr: 'Payer maintenant',
    pt: 'Pagar agora',
    es: 'Pagar ahora',
    ar: 'ادفع الآن',
};

/**
 * What to say when the ASSISTANT cannot answer — the model errored, timed out, or came back
 * with nothing.
 *
 * ⚠ **This is a sentence, not a control**, like `choosePrompt` and `payPrompt` beside it. It
 * is here rather than in `bot-error-copy.ts` because that table is keyed on an error CODE
 * this service raised, and this failure happens in the automation layer — there is no code,
 * no request and no response to attach it to. It reaches the caller on the sync payload
 * (`BotSyncDto.fallback`) precisely so the one layer that cannot translate does not have to.
 *
 * ⚠ **It is NOT the "onboarding finished" turn.** That one deliberately says nothing at all
 * — see `setOnboardingReply`, which explains why a cheerful "all done!" would talk over the
 * model. This is the opposite situation: the model is what failed, so something must be said
 * in its place.
 */
const ASSISTANT_UNAVAILABLE: Copy = {
    en: "Sorry, I couldn't answer that just now. Could you try again in a moment?",
    fr: "Désolé, je n'ai pas pu vous répondre à l'instant. Vous pouvez réessayer dans un petit moment ?",
    pt: 'Desculpe, não consegui responder agora. Pode tentar de novo daqui a um momento?',
    es: 'Perdona, no he podido responder ahora mismo. ¿Lo intentas otra vez en un momento?',
    ar: 'عذرًا، لم أستطع الرد الآن. هل يمكنك المحاولة مرة أخرى بعد قليل؟',
};

/**
 * The Telegram `request_location` button.
 *
 * ⚠ **Telegram only.** WhatsApp's `location_request_message` draws its own button and takes
 * no label at all, so this string is never sent there — the same asymmetry `contactButton`
 * has, one control further on.
 */
const LOCATION_BUTTON: Copy = {
    en: '📍 Send my location',
    fr: '📍 Envoyer ma position',
    pt: '📍 Enviar localização',
    es: '📍 Enviar mi ubicación',
    ar: '📍 إرسال موقعي',
};

/**
 * What to say when an address search matched NOTHING.
 *
 * ⚠ **This closes a real silence.** `pickerFor` returns `null` on zero candidates, so the
 * turn carried no `reply` at all and the customer — who had just been asked where to deliver
 * — was answered with nothing. Observed live on 2026-09-06: a customer typed *"My address"*,
 * got five unrelated districts, said so, and the conversation stopped dead.
 *
 * It names what to do differently rather than apologising, because the customer usually typed
 * something a geocoder cannot use ("my address", "home") and the remedy is specificity.
 */
const ADDRESS_NOT_FOUND: Copy = {
    en: "I couldn't find that one. Try a street and city, or a landmark nearby.",
    fr: "Je ne l'ai pas trouvée. Essayez avec une rue et une ville, ou un repère juste à côté.",
    pt: 'Não encontrei. Tente uma rua e uma cidade, ou um ponto de referência ali perto.',
    es: 'No lo encuentro. Prueba con una calle y una ciudad, o algún sitio conocido cerca.',
    ar: 'لم أعثر على ذلك. جرّب اسم شارع ومدينة، أو معلمًا قريبًا.',
};

/**
 * The question above what a customer's LOCATION PIN resolved to.
 *
 * ⚠ **A separate string from `choosePrompt`, and the difference is not cosmetic.** That one
 * labels a choice between things the customer described; this one labels a single row the
 * platform derived from coordinates they sent. *"Which one is right?"* asks somebody to pick
 * between alternatives that are not there — `reverse` returns exactly one candidate or none
 * (`IGeocodingProvider.reverse` is `Promise<GeoCandidate | null>`) — and a customer who
 * cannot tell whether a street name they have never written down is "right" simply stops.
 *
 * So it states what the row IS (the closest match to their pin) and tells an unsure customer
 * what to do. It stays true if reverse ever returns several: the top row is the nearest.
 */
const CONFIRM_PIN_PROMPT: Copy = {
    en: 'This is the closest address to your pin. Not sure? Just pick the first one.',
    fr: "Voici l'adresse la plus proche de votre position. Vous hésitez ? Prenez simplement la première.",
    pt: 'Esta é a morada mais próxima do seu ponto. Na dúvida, escolha simplesmente a primeira.',
    es: 'Esta es la dirección más cercana a tu ubicación. ¿No estás seguro? Elige la primera, sin más.',
    ar: 'هذا أقرب عنوان إلى موقعك. إن لم تكن متأكدًا، اختر الأول ببساطة.',
};

/**
 * What to say after `contact_change_email` has opened a change.
 *
 * ⚠ **Names no address, on purpose.** The customer typed it a moment ago, so repeating it
 * buys nothing — and a sentence with a value in it needs interpolation, which this table
 * deliberately does not do: a placeholder is one more thing to get wrong in five languages,
 * and a half-filled one reaches the customer as `{{email}}`.
 *
 * ⚠ **The second half is the load-bearing one.** `login_email` does NOT move until the link
 * is opened, and a customer who is not told that will believe they have already changed how
 * they sign in — and then find the old address still works, which reads as a broken change.
 */
const CONTACT_EMAIL_CHANGE_STARTED: Copy = {
    en: "I've sent a confirmation link to that address. Open it to finish the change — until then, you still sign in with your current email.",
    fr: 'Je vous ai envoyé un lien de confirmation à cette adresse. Ouvrez-le pour terminer le changement — en attendant, vous vous connectez toujours avec votre adresse actuelle.',
    pt: 'Enviei um link de confirmação para esse endereço. Abra-o para concluir a alteração — até lá, continua a entrar com o seu e-mail atual.',
    es: 'Te he enviado un enlace de confirmación a esa dirección. Ábrelo para terminar el cambio — mientras tanto, sigues entrando con tu correo actual.',
    ar: 'أرسلت رابط تأكيد إلى ذلك العنوان. افتحه لإتمام التغيير — وحتى ذلك الحين تسجّل الدخول ببريدك الحالي.',
};

/**
 * What to say after `contact_change_phone` has opened a change.
 *
 * ⚠ **This is the sentence the whole step turns on, and it states a CONSEQUENCE rather than
 * a next step.** The platform proves a new number by requiring a WhatsApp connection whose
 * identity IS that number — there is no SMS provider here, and a template message to a
 * number that has not written to us needs a credit wallet a customer does not have. So
 * "connect that number on WhatsApp" is not a nicety: it is the only path, and a customer who
 * is not told it is holding a pending change they cannot complete.
 *
 * The second half is the same guarantee the email copy makes, for the same reason:
 * `login_phone` does not move until it is proved.
 */
const CONTACT_PHONE_CHANGE_STARTED: Copy = {
    en: 'Next, message us on WhatsApp from that number and connect it, then confirm the change here. Until you do, you still sign in with your current number.',
    fr: 'Ensuite, écrivez-nous sur WhatsApp depuis ce numéro et connectez-le, puis confirmez le changement ici. En attendant, vous vous connectez toujours avec votre numéro actuel.',
    pt: 'A seguir, escreva-nos no WhatsApp a partir desse número e ligue-o, depois confirme a alteração aqui. Até lá, continua a entrar com o seu número atual.',
    es: 'Ahora escríbenos por WhatsApp desde ese número y conéctalo, y luego confirma el cambio aquí. Mientras tanto, sigues entrando con tu número actual.',
    ar: 'راسلنا الآن على واتساب من ذلك الرقم واربطه، ثم أكّد التغيير هنا. وحتى ذلك الحين تسجّل الدخول برقمك الحالي.',
};

/** What to say once `login_phone` has actually moved. */
const CONTACT_PHONE_CHANGED: Copy = {
    en: "Done — your number's changed. Use it to sign in from now on.",
    fr: "C'est fait, votre numéro est changé. Utilisez-le pour vous connecter désormais.",
    pt: 'Feito — o seu número foi alterado. Use-o para entrar a partir de agora.',
    es: 'Listo, tu número ya está cambiado. Úsalo para entrar a partir de ahora.',
    ar: 'تم، تغيّر رقمك. استخدمه لتسجيل الدخول من الآن فصاعدًا.',
};

/**
 * One sentence for BOTH cancels, and that is deliberate rather than lazy.
 *
 * The customer knows which one they just abandoned; naming it would need either
 * interpolation or two near-identical strings in five languages, and two strings that must
 * stay in step is how one of them goes stale.
 */
const CONTACT_CHANGE_CANCELLED: Copy = {
    en: "Okay, I've cancelled that change. How you sign in stays exactly the same.",
    fr: "D'accord, j'ai annulé ce changement. Votre façon de vous connecter reste la même.",
    pt: 'Certo, cancelei essa alteração. A forma como entra na sua conta fica igual.',
    es: 'Vale, he cancelado ese cambio. Sigues entrando a tu cuenta igual que antes.',
    ar: 'حسنًا، ألغيت ذلك التغيير. تبقى طريقة تسجيل دخولك كما هي تمامًا.',
};

/** What to say once a messaging app has been unbound from the account. */
const CONNECTION_DISCONNECTED: Copy = {
    en: "Done — that app isn't connected to your account any more.",
    fr: "C'est fait, cette application n'est plus connectée à votre compte.",
    pt: 'Feito — essa aplicação já não está ligada à sua conta.',
    es: 'Listo, esa aplicación ya no está conectada a tu cuenta.',
    ar: 'تم، لم يعد ذلك التطبيق مرتبطًا بحسابك.',
};

/**
 * ⭐ **The sentence a customer must read BEFORE an account is closed** — the second half of
 * ADR-A02 D-2, and the reason `account_close_preview` exists as a route at all.
 *
 * ⚠ **It says "closed" and "removed", never "deleted".** ADR-A02 D-2 is explicit that no
 * erasure obligation has been established in this market and that nothing may be described
 * to a customer as satisfying one. It also refuses to let the retention go unsaid: a person
 * who believes their orders vanish and later finds a delivery record has been misled by
 * omission, which is the failure this string exists to make impossible.
 *
 * ⚠ **Written here rather than left to the flow.** This is the single most consequential
 * sentence in the product, and the automation layer has no copy table and no translator —
 * the same argument that put `error.customerMessage` and the whole `reply` body on this
 * side of the wire, arriving for the fifth time on the one turn that cannot be taken back.
 */
const ACCOUNT_CLOSURE_PROMPT: Copy = {
    en: "Closing your account removes your name, phone number, email address and saved addresses. Your past orders are kept as business records, without your details. This can't be undone.",
    fr: "La fermeture de votre compte supprime votre nom, votre numéro de téléphone, votre adresse e-mail et vos adresses enregistrées. Vos commandes passées sont conservées comme documents commerciaux, sans vos coordonnées. C'est irréversible.",
    pt: 'Encerrar a sua conta remove o seu nome, número de telefone, e-mail e moradas guardadas. As suas encomendas anteriores são mantidas como registos comerciais, sem os seus dados. Isto não pode ser desfeito.',
    es: 'Cerrar tu cuenta elimina tu nombre, número de teléfono, correo electrónico y direcciones guardadas. Tus pedidos anteriores se conservan como registros comerciales, sin tus datos. Esto no se puede deshacer.',
    ar: 'إغلاق حسابك يحذف اسمك ورقم هاتفك وبريدك الإلكتروني وعناوينك المحفوظة. تُحفظ طلباتك السابقة كسجلات تجارية دون بياناتك. لا يمكن التراجع عن هذا.',
};

/** The same promise in the past tense, once the closure has committed. */
const ACCOUNT_CLOSED: Copy = {
    en: 'Your account is closed and your personal details have been removed. Your past orders are kept as business records, without your name or contact details.',
    fr: 'Votre compte est fermé et vos données personnelles ont été supprimées. Vos commandes passées sont conservées comme documents commerciaux, sans votre nom ni vos coordonnées.',
    pt: 'A sua conta está encerrada e os seus dados pessoais foram removidos. As suas encomendas anteriores são mantidas como registos comerciais, sem o seu nome nem os seus contactos.',
    es: 'Tu cuenta está cerrada y tus datos personales se han eliminado. Tus pedidos anteriores se conservan como registros comerciales, sin tu nombre ni tus datos de contacto.',
    ar: 'أُغلق حسابك وحُذفت بياناتك الشخصية. تُحفظ طلباتك السابقة كسجلات تجارية دون اسمك أو بيانات تواصلك.',
};

// ─────────────────────────────────────────────────────────────────────────────
// Product cards — the buttons under a picture, and the two sentences around them
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The button that opens the Telegram Mini App.
 *
 * ⚠ **Capped at 20 even though Telegram allows 64**, because the same label is the only
 * candidate if this ever becomes a WhatsApp `cta_url`, where `WA_LIMITS.CTA_DISPLAY_TEXT` is
 * 20. Sizing it to the tighter of the two costs nothing and stops a channel-specific second
 * string being written later.
 *
 * It says what the customer will SEE, not what will happen technically. "Open Mini App" names
 * a Telegram feature; "Browse the products" names the thing they asked for.
 */
const BROWSE_PRODUCTS_BUTTON: Copy = {
    en: 'Browse the products',
    fr: 'Voir les produits',
    pt: 'Ver os produtos',
    es: 'Ver los productos',
    ar: 'تصفح المنتجات',
};

/**
 * The message the Mini App button sits under.
 *
 * ⚠ **This is the sentence the whole Telegram path turns on**, and it is written to be read
 * *after* the model's own answer: the model has just said what it found, and this says how to
 * look at it. It names what the customer gets (pictures and prices) rather than what the
 * button is, because "open the Mini App" describes Telegram's feature and not their shopping.
 *
 * It also stands alone. A "See more" page has no model sentence above it at all, and this has
 * to make sense as the only thing in the message.
 */
const BROWSE_PRODUCTS_PROMPT: Copy = {
    en: 'Tap below to see them with pictures and prices.',
    fr: 'Appuyez ci-dessous pour les voir avec photos et prix.',
    pt: 'Toque abaixo para vê-los com fotos e preços.',
    es: 'Toca abajo para verlos con fotos y precios.',
    ar: 'اضغط أدناه لرؤيتها بالصور والأسعار.',
};

/** `WA_LIMITS.BUTTON_REPLY_TITLE` is 20 characters, and Arabic is the tight one here. */
const BUY_NOW_BUTTON: Copy = {
    en: 'Buy now',
    fr: 'Acheter',
    pt: 'Comprar',
    es: 'Comprar',
    ar: 'اشترِ الآن',
};

/**
 * ⚠ **French is 17 characters and is the reason this label is not "Add to basket".**
 * *« Ajouter au panier »* is the only natural rendering, and a longer English original would
 * have pushed it past 20 and been silently truncated by Meta into *« Ajouter au pani… »*.
 */
const ADD_TO_CART_BUTTON: Copy = {
    en: 'Add to cart',
    fr: 'Ajouter au panier',
    pt: 'Adicionar',
    es: 'Añadir',
    ar: 'أضف إلى السلة',
};

/** Next page of the same list. On WhatsApp it is a reply button; on Telegram an inline one. */
const SEE_MORE_BUTTON: Copy = {
    en: 'See more',
    fr: 'Voir plus',
    pt: 'Ver mais',
    es: 'Ver más',
    ar: 'المزيد',
};

/** Opens the product's own storefront page. A URL button on both channels. */
const DETAILS_BUTTON: Copy = {
    en: 'Details',
    fr: 'Détails',
    pt: 'Detalhes',
    es: 'Detalles',
    ar: 'التفاصيل',
};

/**
 * The line above a page of cards the PLATFORM produced rather than the model.
 *
 * ⚠ **Only ever used for a "See more" page.** The first page's intro is the model's own
 * sentence, written in the conversation it is having — this table has no idea what the
 * customer asked for and a generic "here are some products" over the top of a real answer is
 * exactly the talking-over that `setOnboardingReply` refuses to do. A later page has no such
 * sentence, because nobody asked the model anything; it is a button press.
 */
const MORE_PRODUCTS_PROMPT: Copy = {
    en: 'Here are a few more.',
    fr: 'En voici quelques autres.',
    pt: 'Aqui estão mais alguns.',
    es: 'Aquí tienes algunos más.',
    ar: 'إليك المزيد.',
};

/** Confirmation after an `add:` tap. Names no product — see `contactChangeCancelled`. */
const ADDED_TO_CART: Copy = {
    en: "Done — it's in your basket.",
    fr: "Voilà, c'est dans votre panier.",
    pt: 'Pronto, já está no seu carrinho.',
    es: 'Listo, ya está en tu cesta.',
    ar: 'تم، أصبح في سلتك.',
};

/**
 * The same thing after a **Buy now** tap.
 *
 * ⚠ **It does not claim an order was placed, because none was.** Checkout on this platform
 * needs a delivery address and a payment method, and a bot-registered customer routinely has
 * neither — so the button adds the item and this sentence hands them back to the assistant
 * with the next step named. Saying "purchased" here would be a lie the customer discovers at
 * the worst possible moment.
 */
const ADDED_TO_CART_CHECKOUT: Copy = {
    en: 'It\'s in your basket. Say "checkout" whenever you\'re ready and I\'ll take you through it.',
    fr: "C'est dans votre panier. Dites « commander » quand vous êtes prêt, et je m'occupe du reste.",
    pt: 'Já está no seu carrinho. Diga "finalizar" quando estiver pronto e eu trato do resto.',
    es: 'Ya está en tu cesta. Di "pagar" cuando estés listo y te ayudo con el resto.',
    ar: 'أصبح في سلتك. قل «إتمام الطلب» متى كنت مستعدًا وسأتولى الباقي.',
};

// ─────────────────────────────────────────────────────────────────────────────
//  The rich-UI vocabulary
//
//  ⚠ **Declared in ONE pass, deliberately, including strings nothing renders yet.**
//  Several workstreams build on this table at once, in one working tree, and two sessions
//  writing one file is a lost write rather than a merge conflict. More pressingly:
//  `assertBotChromeCopyFits` runs at BOOT, so a session adding a key mid-flight and getting a
//  cap or a translation wrong stops the server for everyone. Adding them together, once, is
//  what makes the rest of the work parallel-safe.
//
//  Every string below is capped at 20 — WhatsApp's reply-button title — except where noted.
// ─────────────────────────────────────────────────────────────────────────────

/** Rung 1 of the purchase ladder. See `purchase-affordance.ts`. */
const BARGAIN_BUTTON: Copy = {
    en: 'Bargain',
    fr: 'Négocier',
    pt: 'Negociar',
    es: 'Negociar',
    ar: 'فاوض',
};

/** Rung 4 — a service. Never "Buy": the cart refuses services outright. */
const BOOK_BUTTON: Copy = {
    en: 'Book',
    fr: 'Réserver',
    pt: 'Reservar',
    es: 'Reservar',
    ar: 'احجز',
};

/**
 * What the customer is asked after tapping **Bargain**.
 *
 * ⚠ **A QUESTION, not an opening offer, and the reason is structural rather than stylistic.**
 * The bargaining agent lives in n8n; jovi-mall's negotiation surface is n8n calling *in*, and
 * there is no outbound path from here that makes the agent take a turn. So a message this
 * service pushes reaches the **customer** and does not wake the **agent** — what wakes it is
 * the customer's reply, arriving through the ordinary inbound webhook. A sentence that did not
 * invite a reply would leave the haggle waiting for a turn that never comes.
 *
 * ⚠ **No placeholder.** The product's title is composed as data above this sentence, so the
 * string stays plainly translatable and no translator has to move a token through a clause.
 */
const BARGAIN_INVITE_PROMPT: Copy = {
    en: 'Go on, make me an offer. How much would you pay for it?',
    fr: 'Allez, faites-moi une offre. Vous le prendriez à combien ?',
    pt: 'Vá, faça-me uma proposta. Quanto daria por ele?',
    es: 'Venga, hazme una oferta. ¿Cuánto pagarías por él?',
    ar: 'تفضّل، اعرض عليّ سعرًا. بكم تأخذه؟',
};

/**
 * **Add to cart** pressed on a product whose price can be bargained (owner, 2026-10-25): the item is
 * ALREADY in the basket at `{price}` (its listed price), and the customer is invited to haggle it
 * down. Same reasoning as {@link BARGAIN_INVITE_PROMPT} for ending on a question: nothing here can
 * start the bargain, only the customer's reply can. If a price is agreed, the basket line is
 * replaced with it — never a second line.
 */
const ADDED_THEN_BARGAIN_PROMPT: Copy = {
    en: "It's in your basket at {price}. Want it for less? Make me an offer — how much would you pay?",
    fr: "C'est dans votre panier à {price}. Vous le voulez moins cher ? Faites-moi une offre — vous le prendriez à combien ?",
    pt: 'Já está no seu carrinho por {price}. Quer mais barato? Faça-me uma proposta — quanto daria?',
    es: 'Ya está en tu cesta por {price}. ¿Lo quieres más barato? Hazme una oferta: ¿cuánto pagarías?',
    ar: 'أصبح في سلتك بسعر {price}. تريده بأقل؟ اعرض عليّ سعرًا — بكم تأخذه؟',
};

/**
 * **Add to cart** on a bargainable item this customer bought within the last 14 days, still at or
 * above the shop's current price limits (REPEAT-PURCHASE-PRICE-PLAN D-3, ticket 03): the cart put
 * it in at the price they paid last time, so there is nothing to haggle and the sentence does NOT
 * invite an offer. `{price}` is that unit price.
 *
 * ⛔ Says what the customer gets, never how: no "lock", no "already used", no minimum (plan D-9).
 */
const ADDED_AT_REPEAT_PRICE: Copy = {
    en: "Same price as last time, {price}. It's in your basket.",
    fr: "Même prix que la dernière fois, {price}. C'est dans votre panier.",
    pt: 'O mesmo preço da última vez, {price}. Já está no seu carrinho.',
    es: 'El mismo precio que la última vez, {price}. Ya está en tu cesta.',
    ar: 'نفس سعر المرة الماضية، {price}. أصبح في سلتك.',
};

/**
 * ── `catalog_repeat_price`'s question (REPEAT-PURCHASE-PRICE-PLAN O-13, owner 2026-12-25) ──────
 *
 * The read DRAWS "shall I add it?" with two buttons, because the main agent cannot draw a button
 * and the owner wants the bot to ASK before adding (O-3). One sentence per verdict; `none` draws
 * nothing (`repeat-price-reply.ts`). `{price}` is the price a Yes would add at: the previous price
 * on a repeat, today's listed price on the other three.
 *
 * ⛔ Says what the customer gets, never how: no "lock", no "already used", no minimum (plan D-9).
 * ⚠ The three that offer the add END ON A QUESTION; the one that has gone up ends on the
 * invitation to make an offer, since bargaining is open again by typing.
 */
const REPEAT_PRICE_SAME: Copy = {
    en: 'Same price as last time, {price}. Want me to add it to your basket?',
    fr: "Même prix que la dernière fois, {price}. Je l'ajoute à votre panier ?",
    pt: 'O mesmo preço da última vez, {price}. Quer que o adicione ao carrinho?',
    es: 'El mismo precio que la última vez, {price}. ¿Te lo añado a la cesta?',
    ar: 'نفس سعر المرة الماضية، {price}. أضيفه إلى سلتك؟',
};

const REPEAT_PRICE_CHEAPER_NOW: Copy = {
    en: "Good news, it's even cheaper now: {price}. Want me to add it to your basket?",
    fr: "Bonne nouvelle, c'est encore moins cher maintenant : {price}. Je l'ajoute à votre panier ?",
    pt: 'Boa notícia, agora está ainda mais barato: {price}. Quer que o adicione ao carrinho?',
    es: 'Buenas noticias, ahora está aún más barato: {price}. ¿Te lo añado a la cesta?',
    ar: 'خبر جيد، صار أرخص الآن: {price}. أضيفه إلى سلتك؟',
};

const REPEAT_PRICE_WENT_UP: Copy = {
    en: "The price has gone up since last time, it's {price} now. Want me to add it? You can also make me an offer.",
    fr: "Le prix a augmenté depuis la dernière fois, c'est {price} maintenant. Je l'ajoute ? Vous pouvez aussi me faire une offre.",
    pt: 'O preço subiu desde a última vez, agora é {price}. Quer que o adicione? Também me pode fazer uma proposta.',
    es: 'El precio ha subido desde la última vez, ahora es {price}. ¿Te lo añado? También puedes hacerme una oferta.',
    ar: 'ارتفع السعر منذ المرة الماضية، صار {price} الآن. أضيفه؟ ويمكنك أيضًا أن تعرض عليّ سعرًا.',
};

const REPEAT_PRICE_LAPSED: Copy = {
    en: "It's been a while since you last bought this, so it's today's price: {price}. Want me to add it to your basket?",
    fr: "Votre dernier achat remonte à un moment, donc c'est le prix du jour : {price}. Je l'ajoute à votre panier ?",
    pt: 'Já passou algum tempo desde a sua última compra, por isso é o preço de hoje: {price}. Quer que o adicione ao carrinho?',
    es: 'Ha pasado un tiempo desde tu última compra, así que es el precio de hoy: {price}. ¿Te lo añado a la cesta?',
    ar: 'مرّ وقت على آخر شراء لك، لذلك السعر هو سعر اليوم: {price}. أضيفه إلى سلتك؟',
};

/** The Yes under that question — the product card's own `add:` tap (≤ 20, a WhatsApp button). */
const REPEAT_PRICE_YES_BUTTON: Copy = {
    en: 'Yes, add it',
    fr: 'Oui, ajoutez-le',
    pt: 'Sim, adicione',
    es: 'Sí, añádelo',
    ar: 'نعم، أضفه',
};

/** The No under it — `open:pl`, the "keep shopping" tap, so a decline leads somewhere (≤ 20). */
const REPEAT_PRICE_NO_BUTTON: Copy = {
    en: 'No thanks',
    fr: 'Non merci',
    pt: 'Não, obrigado',
    es: 'No, gracias',
    ar: 'لا، شكرًا',
};

/**
 * ⭐ **A Bargain pressed on the WEBSITE, by somebody the bot has not finished setting up.** The
 * price question cannot be asked yet — the next few messages belong to the setup checklist, and
 * an offer typed now would be read as a name. So this leads the setup question and says the
 * haggle is kept; the price question follows on the turn that completes the checklist
 * (`bargain-entry.service.ts`). Same no-placeholder rule: the title is composed above it.
 */
const BARGAIN_AFTER_SETUP_PROMPT: Copy = {
    en: "Happy to talk price on this. First, a quick question so I can set you up — then we'll haggle.",
    fr: "Avec plaisir, parlons du prix. D'abord une petite question pour vous inscrire — ensuite on négocie.",
    pt: 'Com todo o gosto falamos do preço. Primeiro, uma pergunta rápida para o registar — depois negociamos.',
    es: 'Encantado de hablar del precio. Primero, una pregunta rápida para registrarte — luego negociamos.',
    ar: 'يسعدني أن نتفاوض على السعر. أولًا سؤال سريع لإعداد حسابك — ثم نتفاوض.',
};

/**
 * ⭐ **The Bargain link named a product whose price is no longer negotiable** — the vendor closed
 * the window after the page was drawn, or the page was stale. Owner decision (2026-09-27): say
 * so and OFFER the basket, never add to it. A chat `bargain:` tap re-resolves to `add` and writes
 * the cart; a link opened from a website is a different promise, and a basket line the customer
 * never asked for is the one outcome they would read as the shop acting behind their back.
 */
const BARGAIN_FIXED_PRICE_PROMPT: Copy = {
    en: "This one's price is fixed now, so there's nothing to haggle on. Do you still want it?",
    fr: 'Le prix de cet article est fixe maintenant, donc pas de négociation possible. Vous le voulez quand même ?',
    pt: 'O preço deste artigo agora é fixo, por isso não há negociação. Quer ficar com ele na mesma?',
    es: 'El precio de este artículo ahora es fijo, así que no hay nada que negociar. ¿Lo quieres igualmente?',
    ar: 'سعر هذا المنتج أصبح ثابتًا، فلا مجال للتفاوض. هل ما زلت تريده؟',
};

/** Same case for a SERVICE: nothing to haggle, and it is booked rather than bought. */
const BARGAIN_BOOK_INSTEAD_PROMPT: Copy = {
    en: "This is a service with a set price, so there's nothing to haggle on. Want to book it?",
    fr: "C'est un service à prix fixe, donc pas de négociation. Vous voulez le réserver ?",
    pt: 'É um serviço com preço fixo, por isso não há negociação. Quer reservá-lo?',
    es: 'Es un servicio con precio fijo, así que no hay nada que negociar. ¿Quieres reservarlo?',
    ar: 'هذه خدمة بسعر ثابت، فلا مجال للتفاوض. تريد حجزها؟',
};

/** What the customer is asked after tapping **Book**. Same no-placeholder rule. */
const BOOK_INVITE_PROMPT: Copy = {
    en: 'When suits you? Give me a day and a time.',
    fr: 'Quand est-ce que ça vous arrange ? Donnez-moi un jour et une heure.',
    pt: 'Quando lhe dá jeito? Diga-me um dia e uma hora.',
    es: '¿Cuándo te viene bien? Dime un día y una hora.',
    ar: 'متى يناسبك؟ أخبرني باليوم والوقت.',
};

// ── Orders and fulfilment ────────────────────────────────────────────────────

/** The order detail's second action. Destructive, so it opens a confirm rather than acting. */
const CANCEL_ORDER_BUTTON: Copy = {
    en: 'Cancel order',
    fr: 'Annuler',
    pt: 'Cancelar',
    es: 'Cancelar',
    ar: 'إلغاء الطلب',
};

/**
 * ⚠ **A two-answer question that is collected as FREE TEXT today**, in five languages, which
 * is why it earns a pair of buttons more than almost anything else on this surface.
 */
const CONFIRM_DELIVERY_PROMPT: Copy = {
    en: 'Did your parcel arrive?',
    fr: 'Avez-vous bien reçu votre colis ?',
    pt: 'A sua encomenda chegou?',
    es: '¿Te llegó tu paquete?',
    ar: 'هل وصلك طردك؟',
};

/** The confirm in front of a cancellation. Never cancels on the first tap. */
const CANCEL_ORDER_PROMPT: Copy = {
    en: "Cancel this order? This can't be undone.",
    fr: 'Annuler cette commande ? Ce sera définitif.',
    pt: 'Cancelar esta encomenda? Não é possível desfazer.',
    es: '¿Cancelar este pedido? No se puede deshacer.',
    ar: 'إلغاء هذا الطلب؟ لا يمكن التراجع عن ذلك.',
};

/**
 * ⚠ **The reason is TYPED, never picked from a list.** Owner's decision: a canned reason tells
 * the vendor less than a sentence does, and the list would have to guess at the cases.
 */
// ─────────────────────────────────────────────────────────────────────────────
//  Discovery and bargaining (Stream B)
// ─────────────────────────────────────────────────────────────────────────────

const SIMILAR_ITEMS_BUTTON: Copy = {
    en: 'Similar items',
    fr: 'Articles similaires',
    pt: 'Artigos semelhantes',
    es: 'Artículos similares',
    ar: 'منتجات مشابهة',
};

/** ⛔ Owner's decision: this REPLACES "Notify me". Nothing here can announce a restock. */
const SAVE_FOR_LATER_BUTTON: Copy = {
    en: 'Save for later',
    fr: 'Mettre de côté',
    pt: 'Guardar para depois',
    es: 'Guardar para luego',
    ar: 'احفظه لوقت لاحق',
};

const READ_ALL_REVIEWS_BUTTON: Copy = {
    en: 'Read all reviews',
    fr: 'Lire tous les avis',
    pt: 'Ler as opiniões',
    es: 'Leer las opiniones',
    ar: 'اقرأ كل التقييمات',
};

const BARGAIN_AGAIN_BUTTON: Copy = {
    en: 'Bargain again',
    fr: 'Renégocier',
    pt: 'Negociar de novo',
    es: 'Negociar de nuevo',
    ar: 'فاوض مجددًا',
};

/**
 * ⚠ **`cap: null`, and that is measured rather than lax.** It is never a whole control title:
 * Telegram draws `"<label> · <price>"`, which has no 20-character limit, and WhatsApp draws the
 * option's `shortLabel` (`"✓ <price>"`). So the price is on the button the customer presses on
 * both channels, and capping the label would cut the label rather than the price.
 */
const LOCK_IT_IN_BUTTON: Copy = {
    en: 'Lock it in',
    fr: 'Je valide',
    pt: 'Fechar negócio',
    es: 'Cerrar trato',
    ar: 'ثبّت السعر',
};

/**
 * The button under the bargain question — buy at the LISTED price, no haggle (owner, 2026-10-17).
 *
 * A TEMPLATE, `cap: null`, for `lockItInButton`'s reason: the price is the part that must survive.
 * Telegram draws it whole; on WhatsApp `listPriceOption` falls back to `✓ <price>` — the shape the
 * counter-offer's button already uses — whenever this would pass the 20-character title cap.
 */
const BUY_AT_PRICE_BUTTON: Copy = {
    en: 'Buy at {price}',
    fr: 'Acheter à {price}',
    pt: 'Comprar por {price}',
    es: 'Comprar por {price}',
    ar: 'اشترِ بسعر {price}',
};

/**
 * A listed-price button pressed after the vendor changed that price. The fresh button follows, so
 * the next press is on a figure that stands — the `deal:` superseded rule, for a shelf price.
 */
const LIST_PRICE_CHANGED_PROMPT: Copy = {
    en: "The price has changed since that message — here's the current one.",
    fr: 'Le prix a changé depuis ce message — voici le prix actuel.',
    pt: 'O preço mudou desde essa mensagem — aqui está o atual.',
    es: 'El precio ha cambiado desde ese mensaje: este es el actual.',
    ar: 'تغيّر السعر منذ تلك الرسالة. إليك السعر الحالي.',
};

/**
 * On a product card whose product comes in several variants — opens the product screen, where the
 * variants, their prices and their pictures can be seen and chosen (owner, 2026-10-17).
 */
const SEE_OPTIONS_BUTTON: Copy = {
    en: 'See options',
    fr: 'Voir les options',
    pt: 'Ver opções',
    es: 'Ver opciones',
    ar: 'عرض الخيارات',
};

/**
 * The three labelled lines of a product card's text (owner, 2026-12-15):
 *
 *   Iphone 12 Pro - 256G
 *   Prix : *200 000 XAF*
 *   Variantes : 3              ← only when the product has several
 *   _Boutique : Ulrich Shop_
 *
 * Each is the PREFIX only; the renderer appends the value and the channel's own bold / italic
 * (`*…*` / `_…_` on WhatsApp, `<b>` / `<i>` on Telegram). French keeps its space before the colon.
 */
const CARD_PRICE_LABEL: Copy = {
    en: 'Price:',
    fr: 'Prix :',
    pt: 'Preço:',
    es: 'Precio:',
    ar: 'السعر:',
};

const CARD_VARIANTS_LABEL: Copy = {
    en: 'Variants:',
    fr: 'Variantes :',
    pt: 'Variantes:',
    es: 'Variantes:',
    ar: 'الخيارات:',
};

const CARD_SHOP_LABEL: Copy = {
    en: 'Shop:',
    fr: 'Boutique :',
    pt: 'Loja:',
    es: 'Tienda:',
    ar: 'المتجر:',
};

const BROWSE_CATEGORIES_PROMPT: Copy = {
    en: 'What kind of thing are you looking for?',
    fr: "Vous cherchez quel genre d'article ?",
    pt: 'Que tipo de artigo procura?',
    es: '¿Qué tipo de artículo buscas?',
    ar: 'ما نوع المنتج الذي تبحث عنه؟',
};

const NO_CATEGORIES_PROMPT: Copy = {
    en: "There's nothing listed yet. Tell me what you're after and I'll look.",
    fr: "Rien n'est encore en vente. Dites-moi ce que vous cherchez et je regarde.",
    pt: 'Ainda não há nada à venda. Diga-me o que procura e eu procuro.',
    es: 'Todavía no hay nada a la venta. Dime qué buscas y lo miro.',
    ar: 'لا توجد منتجات معروضة بعد. أخبرني بما تبحث عنه وسأبحث لك.',
};

/** A tapped category that has since emptied. The grid of everything follows. */
const CATEGORY_GONE_PROMPT: Copy = {
    en: "That category's empty now — here's everything instead.",
    fr: 'Cette catégorie est vide maintenant — voici tout le reste à la place.',
    pt: 'Essa categoria agora está vazia — aqui está tudo o resto.',
    es: 'Esa categoría ahora está vacía; aquí tienes todo lo demás.',
    ar: 'هذه الفئة فارغة الآن — إليك كل المنتجات بدلًا من ذلك.',
};

/**
 * ⚠ **Not `moreProductsPrompt`.** "Here are some more" is true after a See-more tap and wrong
 * after a Similar-items tap: the customer asked for things LIKE the one they were looking at,
 * not for more of a list they were paging.
 */
const SIMILAR_ITEMS_PROMPT: Copy = {
    en: 'Here are a few similar ones.',
    fr: 'Voici quelques articles similaires.',
    pt: 'Aqui estão alguns parecidos.',
    es: 'Aquí tienes algunos parecidos.',
    ar: 'إليك بعض المنتجات المشابهة.',
};

const NO_SIMILAR_ITEMS_PROMPT: Copy = {
    en: "I couldn't find anything similar right now.",
    fr: "Je n'ai rien trouvé de similaire pour le moment.",
    pt: 'Não encontrei nada semelhante de momento.',
    es: 'No he encontrado nada similar por ahora.',
    ar: 'لم أجد شيئًا مشابهًا في الوقت الحالي.',
};

/** ⛔ Must not imply a restock message will ever arrive (owner's decision). */
const SAVED_FOR_LATER_PROMPT: Copy = {
    en: "Saved! You'll find it in your saved items.",
    fr: "C'est noté ! Vous le retrouverez dans vos articles enregistrés.",
    pt: 'Guardado! Vai encontrá-lo nos seus artigos guardados.',
    es: '¡Guardado! Lo encontrarás en tus artículos guardados.',
    ar: 'تم الحفظ! ستجده ضمن المنتجات المحفوظة لديك.',
};

const NO_REVIEWS_YET_PROMPT: Copy = {
    en: "Nobody's reviewed this one yet.",
    fr: "Personne n'a encore donné son avis sur cet article.",
    pt: 'Ainda ninguém deu a sua opinião sobre este artigo.',
    es: 'Nadie ha opinado sobre este artículo todavía.',
    ar: 'لم يقيّم أحد هذا المنتج بعد.',
};

/** Followed by `addedToCartActions` — a won bargain lands exactly like an ordinary add. */
const DEAL_LOCKED_PROMPT: Copy = {
    en: "Deal! It's in your basket at that price.",
    fr: "Marché conclu ! C'est dans votre panier à ce prix.",
    pt: 'Negócio fechado! Está no seu cesto a esse preço.',
    es: '¡Trato hecho! Ya está en tu cesta a ese precio.',
    ar: 'اتفقنا! أصبح في سلتك بهذا السعر.',
};

/** The pressed offer was replaced; the latest offer's button follows. */
const DEAL_SUPERSEDED_PROMPT: Copy = {
    en: "That offer's changed since — here's the latest.",
    fr: 'Cette offre a changé depuis — voici la dernière.',
    pt: 'Essa oferta mudou entretanto — aqui está a mais recente.',
    es: 'Esa oferta ha cambiado; aquí tienes la última.',
    ar: 'تغيّر هذا العرض منذ ذلك الحين. إليك أحدث عرض.',
};

const DEAL_ALREADY_ORDERED_PROMPT: Copy = {
    en: "You've already ordered this one at the price we agreed.",
    fr: "Vous avez déjà commandé cet article au prix qu'on avait convenu.",
    pt: 'Já encomendou este artigo ao preço que combinámos.',
    es: 'Ya pediste este artículo al precio que acordamos.',
    ar: 'لقد طلبت هذا المنتج بالفعل بالسعر الذي اتفقنا عليه.',
};

/** Bargain again follows. */
const DEAL_UNAVAILABLE_PROMPT: Copy = {
    en: "I can't find that offer any more. Want to talk price again?",
    fr: 'Je ne retrouve plus cette offre. On reparle du prix ?',
    pt: 'Já não encontro essa oferta. Voltamos a falar do preço?',
    es: 'Ya no encuentro esa oferta. ¿Volvemos a hablar del precio?',
    ar: 'لم أعد أجد هذا العرض. نتحدث عن السعر من جديد؟',
};

/**
 * ⛔ **An expired deal must never read as though it never happened** (the owner's rule), which
 * is why neither this nor the next is a fresh "would you like to haggle?" — both name what
 * lapsed. Neither promises anything about the basket: at the moment they render, the item is
 * not in it, and the model may be about to add it at the shelf price.
 *
 * ⚠ Neither names a seller. `bargaining-agent.md` § 11 records the agent inventing a human
 * seller and the prompt being rewritten to stop it; there is no human in this loop.
 */
const BARGAIN_LOCK_EXPIRED_PROMPT: Copy = {
    en: 'The price we agreed has run out. Shall we talk about it again?',
    fr: "Le prix qu'on avait convenu a expiré. On en reparle ?",
    pt: 'O preço que combinámos expirou. Voltamos a falar disso?',
    es: 'El precio que acordamos ha caducado. ¿Lo hablamos otra vez?',
    ar: 'انتهت صلاحية السعر الذي اتفقنا عليه. نتحدث عنه من جديد؟',
};

const BARGAIN_PRICE_CHANGED_PROMPT: Copy = {
    en: 'This price has changed since we agreed on it. Shall we talk about it again?',
    fr: 'Ce prix a changé depuis notre accord. On en reparle ?',
    pt: 'Este preço mudou desde o nosso acordo. Voltamos a falar disso?',
    es: 'Este precio ha cambiado desde que lo acordamos. ¿Lo hablamos otra vez?',
    ar: 'تغيّر هذا السعر منذ اتفاقنا. نتحدث عنه من جديد؟',
};

// ─────────────────────────────────────────────────────────────────────────────
//  The account surface (Stream H)
//
//  ⚠ **The menu is ONE list of eight** (the owner's decision), which forces every row title
//  to the 24-character WhatsApp list cap rather than the 20-character button cap: eight
//  options cannot be buttons, because a WhatsApp message carries three.
//
//  ⚠ **Nothing here interpolates**, the rule this whole table keeps. Where a value must
//  appear — the name of the app being disconnected, the site and code in a sign-in message —
//  the handler puts it on its own line ABOVE the fixed sentence. A placeholder inside a
//  translated sentence is a word order decision made by whoever wrote the English.
// ─────────────────────────────────────────────────────────────────────────────

const ACCOUNT_MENU_PROMPT: Copy = {
    en: 'What would you like to see?',
    fr: "Qu'est-ce que vous voulez voir ?",
    pt: 'O que quer ver?',
    es: '¿Qué quieres ver?',
    ar: 'ما الذي تريد الاطلاع عليه؟',
};

const ACCOUNT_ROW_PROFILE: Copy = {
    en: 'My details',
    fr: 'Mes informations',
    pt: 'Os meus dados',
    es: 'Mis datos',
    ar: 'بياناتي',
};

const ACCOUNT_ROW_ADDRESSES: Copy = {
    en: 'My addresses',
    fr: 'Mes adresses',
    pt: 'As minhas moradas',
    es: 'Mis direcciones',
    ar: 'عناويني',
};

const ACCOUNT_ROW_PAYMENTS: Copy = {
    en: 'Payment methods',
    fr: 'Moyens de paiement',
    pt: 'Formas de pagamento',
    es: 'Métodos de pago',
    ar: 'طرق الدفع',
};

const ACCOUNT_ROW_NOTIFY_SETTINGS: Copy = {
    en: 'Notification settings',
    fr: 'Réglages des alertes',
    pt: 'Definições de avisos',
    es: 'Ajustes de avisos',
    ar: 'إعدادات الإشعارات',
};

const ACCOUNT_ROW_INBOX: Copy = {
    en: 'Recent notifications',
    fr: 'Alertes récentes',
    pt: 'Avisos recentes',
    es: 'Avisos recientes',
    ar: 'أحدث الإشعارات',
};

const ACCOUNT_ROW_CHANNELS: Copy = {
    en: 'Connected apps',
    fr: 'Applications liées',
    pt: 'Aplicações ligadas',
    es: 'Apps conectadas',
    ar: 'التطبيقات المرتبطة',
};

const ACCOUNT_ROW_LANGUAGE: Copy = {
    en: 'Language',
    fr: 'Langue',
    pt: 'Idioma',
    es: 'Idioma',
    ar: 'اللغة',
};

const ACCOUNT_ROW_CLOSE: Copy = {
    en: 'Close my account',
    fr: 'Fermer mon compte',
    pt: 'Encerrar a minha conta',
    es: 'Cerrar mi cuenta',
    ar: 'إغلاق حسابي',
};

/** The answer to "Keep my account" — it must say that nothing happened, not merely stop. */
const ACCOUNT_KEPT: Copy = {
    en: "Okay, your account stays open. Nothing's changed.",
    fr: "D'accord, votre compte reste ouvert. Rien n'a changé.",
    pt: 'Certo, a sua conta continua aberta. Nada mudou.',
    es: 'Vale, tu cuenta sigue abierta. No ha cambiado nada.',
    ar: 'حسنًا، يبقى حسابك مفتوحًا. لم يتغيّر شيء.',
};


// ── Administrator-requested closure (ADR-A10) ───────────────────────────────

/**
 * Opens the preview when an administrator has asked to close the customer role. The
 * administrator's reason follows it verbatim, quoted — it is their words, not ours, and is
 * not translated.
 */
const CLOSURE_REQUEST_INTRO: Copy = {
    en: 'A Wi-Mall administrator has asked to close your shopping account. Their reason:',
    fr: 'Un administrateur de Wi-Mall a demandé la fermeture de votre compte client. Sa raison :',
    pt: 'Um administrador da Wi-Mall pediu o encerramento da sua conta de cliente. O motivo:',
    es: 'Un administrador de Wi-Mall ha pedido cerrar tu cuenta de cliente. Su motivo:',
    ar: 'طلب أحد مسؤولي Wi-Mall إغلاق حساب التسوّق الخاص بك. السبب:',
};

/**
 * The consequence when the person keeps OTHER roles (a shop, an agency…): only the shopping
 * profile goes, and they still sign in. `ACCOUNT_CLOSURE_PROMPT` is right when it is the last.
 */
const CLOSURE_REQUEST_PROMPT_OTHER_ROLES: Copy = {
    en: "Closing it removes your name, saved addresses and payment methods from your shopping account. Your past orders are kept as business records, without your details. Your other Wi-Mall accounts aren't affected. Nothing happens unless you confirm, and this can't be undone.",
    fr: "Sa fermeture supprime votre nom, vos adresses et vos moyens de paiement enregistrés de votre compte client. Vos commandes passées sont conservées comme documents commerciaux, sans vos coordonnées. Vos autres comptes Wi-Mall ne sont pas concernés. Rien ne se passe sans votre confirmation, et c'est irréversible.",
    pt: 'Encerrá-la remove o seu nome, moradas e métodos de pagamento guardados da sua conta de cliente. As suas encomendas anteriores são mantidas como registos comerciais, sem os seus dados. As suas outras contas Wi-Mall não são afetadas. Nada acontece sem a sua confirmação, e isto não pode ser desfeito.',
    es: 'Cerrarla elimina tu nombre, direcciones y métodos de pago guardados de tu cuenta de cliente. Tus pedidos anteriores se conservan como registros comerciales, sin tus datos. Tus otras cuentas de Wi-Mall no se ven afectadas. No pasa nada si no confirmas, y no se puede deshacer.',
    ar: 'إغلاقه يحذف اسمك وعناوينك وطرق الدفع المحفوظة من حساب التسوّق. تُحفظ طلباتك السابقة كسجلات تجارية دون بياناتك. لا تتأثر حساباتك الأخرى على Wi-Mall. لا يحدث شيء ما لم تؤكّد، ولا يمكن التراجع عن هذا.',
};

/** After "Keep my account" on an administrator's request: it is DECLINED, and they are told. */
const CLOSURE_REQUEST_DECLINED: Copy = {
    en: "Okay, you've declined. Your account stays open, and the administrator has been told.",
    fr: "D'accord, vous avez refusé. Votre compte reste ouvert, et l'administrateur a été prévenu.",
    pt: 'Certo, recusou. A sua conta continua aberta e o administrador foi avisado.',
    es: 'Vale, has rechazado. Tu cuenta sigue abierta y se ha avisado al administrador.',
    ar: 'حسنًا، لقد رفضت. يبقى حسابك مفتوحًا، وتم إبلاغ المسؤول.',
};

/** After confirming when other roles remain — the person is NOT signed out of those. */
const CLOSURE_REQUEST_ROLE_CLOSED: Copy = {
    en: 'Your shopping account is closed and its personal details have been removed. Your other Wi-Mall accounts are unchanged.',
    fr: 'Votre compte client est fermé et ses données personnelles ont été supprimées. Vos autres comptes Wi-Mall ne changent pas.',
    pt: 'A sua conta de cliente está encerrada e os seus dados pessoais foram removidos. As suas outras contas Wi-Mall não mudam.',
    es: 'Tu cuenta de cliente está cerrada y sus datos personales se han eliminado. Tus otras cuentas de Wi-Mall no cambian.',
    ar: 'أُغلق حساب التسوّق الخاص بك وحُذفت بياناته الشخصية. حساباتك الأخرى على Wi-Mall لم تتغيّر.',
};

const CONNECTIONS_PROMPT: Copy = {
    en: 'These apps are connected to your account. Pick one to disconnect it.',
    fr: 'Ces applications sont connectées à votre compte. Choisissez-en une pour la déconnecter.',
    pt: 'Estas aplicações estão ligadas à sua conta. Escolha uma para a desligar.',
    es: 'Estas apps están conectadas a tu cuenta. Elige una para desconectarla.',
    ar: 'هذه التطبيقات مرتبطة بحسابك. اختر واحدًا لفصله.',
};

/**
 * ⚠ **The branch where there is nothing to offer.** The app a customer is TALKING on can
 * never be disconnected, and the set is closed at two — so a customer connected only here
 * has no choice to make, and must be told that rather than shown an empty list.
 */
const CONNECTIONS_ONLY_CURRENT: Copy = {
    en: 'This is the only app connected to your account.',
    fr: "C'est la seule application connectée à votre compte.",
    pt: 'Esta é a única aplicação ligada à sua conta.',
    es: 'Esta es la única app conectada a tu cuenta.',
    ar: 'هذا هو التطبيق الوحيد المرتبط بحسابك.',
};

/** ⚠ Says what SURVIVES, because that is the question a customer is actually asking. */
const CONNECTION_DISCONNECT_PROMPT: Copy = {
    en: 'Disconnect this app? You can connect it again any time — your account and your orders stay just as they are.',
    fr: 'Déconnecter cette application ? Vous pourrez la reconnecter quand vous voulez — votre compte et vos commandes restent tels quels.',
    pt: 'Desligar esta aplicação? Pode voltar a ligá-la quando quiser — a sua conta e as suas encomendas ficam como estão.',
    es: '¿Desconectar esta app? Puedes volver a conectarla cuando quieras; tu cuenta y tus pedidos se quedan tal cual.',
    ar: 'هل تريد فصل هذا التطبيق؟ يمكنك ربطه مرة أخرى متى شئت — يبقى حسابك وطلباتك كما هي.',
};

const DISCONNECT_BUTTON: Copy = {
    en: 'Disconnect',
    fr: 'Déconnecter',
    pt: 'Desligar',
    es: 'Desconectar',
    ar: 'فصل',
};

const KEEP_CONNECTED_BUTTON: Copy = {
    en: 'Keep connected',
    fr: 'Rester connecté',
    pt: 'Manter ligada',
    es: 'Mantener',
    ar: 'الإبقاء عليه',
};

const CONNECTION_KEPT: Copy = {
    en: "No problem — nothing's changed, that app is still connected.",
    fr: "Pas de souci, rien n'a changé : cette application est toujours connectée.",
    pt: 'Sem problema — nada mudou, essa aplicação continua ligada.',
    es: 'Sin problema, no ha cambiado nada: esa app sigue conectada.',
    ar: 'لا مشكلة — لم يتغيّر شيء، لا يزال ذلك التطبيق مرتبطًا.',
};

const LANGUAGE_PROMPT: Copy = {
    en: 'Which language would you like me to use?',
    fr: 'Dans quelle langue voulez-vous que je vous écrive ?',
    pt: 'Em que idioma prefere que eu escreva?',
    es: '¿En qué idioma prefieres que te escriba?',
    ar: 'بأي لغة تفضّل أن أكتب لك؟',
};

/**
 * ⚠ **The one key rendered in the language just CHOSEN rather than the one in force**, which
 * is why each translation names its own language rather than carrying a placeholder. The five
 * options themselves are endonyms (English · Français · Português · Español · العربية) and are
 * deliberately NOT copy: a language's own name is not translated.
 */
const LANGUAGE_SET: Copy = {
    en: "Got it — I'll write in English from now on.",
    fr: "C'est noté, je vous écris en français à partir de maintenant.",
    pt: 'Combinado — a partir de agora escrevo em português.',
    es: 'Entendido, a partir de ahora te escribo en español.',
    ar: 'حسنًا، سأكتب لك بالعربية من الآن فصاعدًا.',
};

const ADDRESS_BOOK_PROMPT: Copy = {
    en: 'Here are your saved addresses. Pick one to make it your default or to remove it.',
    fr: 'Voici vos adresses enregistrées. Choisissez-en une pour la mettre par défaut ou la supprimer.',
    pt: 'Aqui estão as suas moradas guardadas. Escolha uma para a tornar padrão ou removê-la.',
    es: 'Aquí tienes tus direcciones guardadas. Elige una para hacerla predeterminada o eliminarla.',
    ar: 'إليك عناوينك المحفوظة. اختر واحدًا لجعله الافتراضي أو لحذفه.',
};

const PAYMENT_METHODS_PROMPT: Copy = {
    en: 'Here are your saved payment methods. Pick one to make it your default or to remove it.',
    fr: 'Voici vos moyens de paiement enregistrés. Choisissez-en un pour le mettre par défaut ou le supprimer.',
    pt: 'Aqui estão as suas formas de pagamento guardadas. Escolha uma para a tornar padrão ou removê-la.',
    es: 'Aquí tienes tus métodos de pago guardados. Elige uno para hacerlo predeterminado o eliminarlo.',
    ar: 'إليك طرق الدفع المحفوظة لديك. اختر واحدة لجعلها الافتراضية أو لحذفها.',
};

const SET_DEFAULT_BUTTON: Copy = {
    en: 'Make default',
    fr: 'Par défaut',
    pt: 'Tornar padrão',
    es: 'Predeterminada',
    ar: 'اجعله الافتراضي',
};

const REMOVE_BUTTON: Copy = {
    en: 'Remove',
    fr: 'Supprimer',
    pt: 'Remover',
    es: 'Eliminar',
    ar: 'حذف',
};

/** ⚠ Shared by addresses and payment methods — one sentence, no ambiguity, two fewer keys. */
const DEFAULT_SET: Copy = {
    en: "Done — that's your default now.",
    fr: "C'est fait, c'est maintenant votre choix par défaut.",
    pt: 'Feito — passou a ser o seu padrão.',
    es: 'Listo, ahora es tu opción predeterminada.',
    ar: 'تم، أصبح هذا خيارك الافتراضي.',
};

/** Shared, as `defaultSet` is. */
const ITEM_REMOVED: Copy = {
    en: 'Removed.',
    fr: 'Supprimé.',
    pt: 'Removido.',
    es: 'Eliminado.',
    ar: 'تم الحذف.',
};

const ADD_ADDRESS_BUTTON: Copy = {
    en: 'Add an address',
    fr: 'Ajouter une adresse',
    pt: 'Adicionar morada',
    es: 'Añadir dirección',
    ar: 'إضافة عنوان',
};

const RESEND_CODE_BUTTON: Copy = {
    en: 'Send it again',
    fr: 'Renvoyer',
    pt: 'Enviar de novo',
    es: 'Enviar de nuevo',
    ar: 'إعادة الإرسال',
};

const CANCEL_CHANGE_BUTTON: Copy = {
    en: 'Cancel change',
    fr: 'Annuler',
    pt: 'Cancelar',
    es: 'Cancelar',
    ar: 'إلغاء التغيير',
};

const CONTACT_CODE_RESENT: Copy = {
    en: "I've sent it again.",
    fr: "Je vous l'ai renvoyé.",
    pt: 'Enviei-o de novo.',
    es: 'Te lo he vuelto a enviar.',
    ar: 'أرسلته لك مرة أخرى.',
};

/**
 * ⚠ **Shown AFTER the setup questions, never before** (the owner's decision). A menu offered
 * to somebody who has not finished telling us who they are interrupts the one conversation
 * they came to have.
 */
const WELCOME_PROMPT: Copy = {
    en: "You're all set! What would you like to do?",
    fr: "Tout est prêt ! Qu'est-ce que je peux faire pour vous ?",
    pt: 'Está tudo pronto! O que quer fazer?',
    es: '¡Todo listo! ¿Qué quieres hacer?',
    ar: 'كل شيء جاهز! ماذا تريد أن تفعل؟',
};

/**
 * The button under a booking receipt, and the only chat copy the bookings screens need here —
 * their receipt sentences live in that stream's own copy file, so one definition serves the
 * chat, the screen and the WhatsApp form without passing through this registry.
 *
 * Emits `open:bl`.
 */
const MY_BOOKINGS_BUTTON: Copy = {
    en: 'My bookings',
    fr: 'Mes réservations',
    pt: 'As minhas reservas',
    es: 'Mis reservas',
    ar: 'حجوزاتي',
};

/** Under the Book invitation, and over the picker screen's button. Emits `open:bk:<productId>`. */
const BOOK_CHOOSE_TIME_BUTTON: Copy = {
    en: 'Choose a time',
    fr: 'Choisir un horaire',
    pt: 'Escolher hora',
    es: 'Elegir hora',
    ar: 'اختر موعدًا',
};

/** The sentence over the picker screen's button — a day first, then that day's times. */
const BOOKING_PICK_SCREEN_PROMPT: Copy = {
    en: 'Choose a day, then a time.',
    fr: 'Choisissez un jour, puis un horaire.',
    pt: 'Escolha um dia e depois uma hora.',
    es: 'Elige un día y luego una hora.',
    ar: 'اختر يومًا ثم موعدًا.',
};

/** The button that opens the booking payment screen. Reached from `bpay:<bookingId>[:b]`. */
const PAY_APPOINTMENT_BUTTON: Copy = {
    en: 'Pay now',
    fr: 'Payer maintenant',
    pt: 'Pagar agora',
    es: 'Pagar ahora',
    ar: 'ادفع الآن',
};

/**
 * The sentence over that button. ⚠ It names no amount: the figure is the screen's to resolve at
 * the moment it opens, because a balance moves when the shop settles the appointment.
 */
const BOOKING_PAY_SCREEN_PROMPT: Copy = {
    en: 'Tap below to pay for your appointment.',
    fr: 'Appuyez ci-dessous pour payer votre rendez-vous.',
    pt: 'Toque abaixo para pagar a sua marcação.',
    es: 'Toca abajo para pagar tu cita.',
    ar: 'اضغط أدناه لدفع قيمة موعدك.',
};

// ── Reviews ──────────────────────────────────────────────────────────────────
/**
 * ⚠ **The star options themselves need NO copy**, and that is the point of asking with stars:
 * ★★★★★ … ★ is language-neutral, five characters, and inside WhatsApp's 24-character row title.
 * Only the three sentences around them are words.
 */
const RATE_PROMPT: Copy = {
    en: 'How was it?',
    fr: "Alors, ça s'est bien passé ?",
    pt: 'Então, correu bem?',
    es: '¿Qué tal fue?',
    ar: 'كيف كانت تجربتك؟',
};

/** Asked only when the order held SEVERAL products — one product is one tap, never a question. */
const RATE_WHICH_PRODUCT_PROMPT: Copy = {
    en: 'Which one are you rating?',
    fr: 'Lequel notez-vous ?',
    pt: 'Qual está a avaliar?',
    es: '¿Cuál estás valorando?',
    ar: 'أيّ منتج تقيّمه؟',
};

const RATE_THANKS_PROMPT: Copy = {
    en: "Thanks — your review's in!",
    fr: 'Merci, votre avis est bien enregistré !',
    pt: 'Obrigado — a sua opinião ficou registada!',
    es: '¡Gracias! Tu opinión ya está registrada.',
    ar: 'شكرًا لك — تم تسجيل تقييمك!',
};

// ── Digital downloads ────────────────────────────────────────────────────────

const DOWNLOAD_BUTTON: Copy = {
    en: 'Download',
    fr: 'Télécharger',
    pt: 'Transferir',
    es: 'Descargar',
    ar: 'تنزيل',
};

const DOWNLOADS_PROMPT: Copy = {
    en: 'Which one would you like to download?',
    fr: 'Lequel voulez-vous télécharger ?',
    pt: 'Qual deseja transferir?',
    es: '¿Cuál quieres descargar?',
    ar: 'أيّها تريد تنزيله؟',
};

const NO_DOWNLOADS_PROMPT: Copy = {
    en: "You don't have anything to download yet.",
    fr: "Vous n'avez encore rien à télécharger.",
    pt: 'Ainda não tem nada para transferir.',
    es: 'Todavía no tienes nada que descargar.',
    ar: 'لا يوجد لديك ما تنزّله بعد.',
};

/**
 * ⭐ **The expiry is stated IN WORDS, and the number is baked into the sentence rather than
 * interpolated** — this table has no placeholders, by the decision `bargainInvitePrompt`
 * records. The discovery stream's suite pins the service's fifteen-minute TTL against these
 * five sentences, so changing the service turns a test red instead of turning the copy
 * quietly false.
 *
 * ⚠ It says *tap it now* because the link is single-use and short-lived, and because a
 * customer who saves it for later finds it dead.
 */
const DOWNLOAD_READY_PROMPT: Copy = {
    en: 'Here you go. The link opens once and expires in 15 minutes, so tap it now.',
    fr: "Et voilà. Le lien ne s'ouvre qu'une seule fois et expire dans 15 minutes, alors appuyez dessus maintenant.",
    pt: 'Aqui está. O link só abre uma vez e expira em 15 minutos, por isso toque agora.',
    es: 'Aquí lo tienes. El enlace se abre una sola vez y caduca en 15 minutos, así que tócalo ahora.',
    ar: 'تفضّل. يفتح الرابط مرة واحدة فقط وتنتهي صلاحيته خلال 15 دقيقة، فاضغط عليه الآن.',
};

/**
 * ⚠ **The honest answer when the file cannot be handed over at all**, which is a CONFIGURATION
 * state rather than a fault: the service returns a relative path and the tap must make it
 * absolute from `API_PUBLIC_URL`, so an unset or non-HTTPS origin leaves no way to deliver it.
 * Telegram refuses an inline URL button on a non-HTTPS scheme and drops the WHOLE message, and
 * the URL cannot go in the text because the chat app's link preview would spend the single-use
 * token before the customer tapped it. So the tap mints nothing and says this.
 */
const DOWNLOAD_UNAVAILABLE_PROMPT: Copy = {
    en: "I can't hand you that download right now. Tell me and I'll get it sorted.",
    fr: 'Je ne peux pas vous remettre ce téléchargement pour le moment. Dites-le-moi et je règle ça.',
    pt: 'Não consigo entregar essa transferência de momento. Diga-me e eu trato disso.',
    es: 'Ahora mismo no puedo entregarte esa descarga. Dímelo y lo soluciono.',
    ar: 'لا يمكنني تسليمك هذا الملف الآن. أخبرني وسأتولى الأمر.',
};

// ── The sign-in message ──────────────────────────────────────────────────────
/**
 * ⭐ **Six fixed phrases that an assembler stacks around three values** — the site, the code and
 * the validity — with every value on its OWN LINE under its label.
 *
 * ⚠ **That shape is what makes it safe in Arabic.** A URL or a digit string placed inside a
 * right-to-left sentence is reordered by the bidi algorithm, and the damage looks exactly like a
 * corrupted code: the customer types what they see and it is refused. A value alone on its line
 * cannot be reordered into anything.
 *
 * ⚠ **`signInCodeIntro` and `signInCodeOnly` are a PAIR and must stay one.** The first is used
 * when a link was offered above it ("**Or** sign in…"), the second when the code is the only
 * credential. Dropping either leaves a dangling "Or" in five languages.
 */
const SIGN_IN_TAP_TO_OPEN: Copy = {
    en: 'Tap to sign in on this device:',
    fr: 'Touchez pour vous connecter sur cet appareil :',
    pt: 'Toque para entrar neste dispositivo:',
    es: 'Toca para iniciar sesión en este dispositivo:',
    ar: 'اضغط لتسجيل الدخول على هذا الجهاز:',
};

const SIGN_IN_CODE_INTRO: Copy = {
    en: 'Or sign in with your phone number and this code:',
    fr: 'Ou connectez-vous avec votre numéro de téléphone et ce code :',
    pt: 'Ou entre com o seu número de telefone e este código:',
    es: 'O inicia sesión con tu número de teléfono y este código:',
    ar: 'أو سجّل الدخول برقم هاتفك وهذا الرمز:',
};

const SIGN_IN_CODE_ONLY: Copy = {
    en: 'Sign in with your phone number and this code:',
    fr: 'Connectez-vous avec votre numéro de téléphone et ce code :',
    pt: 'Entre com o seu número de telefone e este código:',
    es: 'Inicia sesión con tu número de teléfono y este código:',
    ar: 'سجّل الدخول برقم هاتفك وهذا الرمز:',
};

const SIGN_IN_WEBSITE: Copy = {
    en: 'Website:',
    fr: 'Site web :',
    pt: 'Site:',
    es: 'Sitio web:',
    ar: 'الموقع:',
};

/** The duration prints as `15 min`, a symbol that does not inflect — so no plural has to agree. */
const SIGN_IN_VALID_FOR: Copy = {
    en: 'Valid for:',
    fr: 'Valable :',
    pt: 'Válido:',
    es: 'Válido:',
    ar: 'صالح لمدة:',
};

/**
 * ⚠ **A credential's SINGLE USE, and it went missing once already.** The English-only message
 * this table replaced said "…expire in 10 minutes and can be used once"; the rewrite carried
 * the lifetime across and dropped the single use, so for one round the customer was told when
 * the code died but not that spending it killed it. `test:messaging-login` caught it.
 *
 * ⚠ **Number-neutral in all five, deliberately.** The message carries a link AND a code, or a
 * code alone, so anything that agrees with a count ("both", "each of the two" — Arabic has a
 * dual) is wrong in one of the two cases. These five agree with nothing.
 */
const SIGN_IN_SINGLE_USE: Copy = {
    en: 'Single use only.',
    fr: 'Utilisable une seule fois.',
    pt: 'Utilizável apenas uma vez.',
    es: 'Se puede usar una sola vez.',
    ar: 'للاستخدام مرة واحدة فقط.',
};

const SIGN_IN_IGNORE: Copy = {
    en: "Didn't ask to sign in? Just ignore this message.",
    fr: "Vous n'avez pas demandé à vous connecter ? Ignorez simplement ce message.",
    pt: 'Não pediu para entrar? Basta ignorar esta mensagem.',
    es: '¿No pediste iniciar sesión? Ignora este mensaje sin más.',
    ar: 'لم تطلب تسجيل الدخول؟ تجاهل هذه الرسالة فقط.',
};

// ── The notification inbox ───────────────────────────────────────────────────
const INBOX_PROMPT: Copy = {
    en: 'Here are your five latest notifications.',
    fr: 'Voici vos cinq dernières notifications.',
    pt: 'Aqui estão as suas cinco notificações mais recentes.',
    es: 'Aquí tienes tus cinco notificaciones más recientes.',
    ar: 'إليك أحدث خمسة إشعارات لديك.',
};

const MARK_ALL_READ_BUTTON: Copy = {
    en: 'Mark all read',
    fr: 'Tout marquer lu',
    pt: 'Marcar todas lidas',
    es: 'Marcar todas leídas',
    ar: 'تعليم الكل كمقروء',
};

const ALL_MARKED_READ: Copy = {
    en: 'Done — all marked as read.',
    fr: "C'est fait, tout est marqué comme lu.",
    pt: 'Feito — tudo marcado como lido.',
    es: 'Listo, todo marcado como leído.',
    ar: 'تم، عُلِّم الكل كمقروء.',
};

// ── Notification settings, in the chat ───────────────────────────────────────
/**
 * The owner's shape: ONE channel choice and FOUR switches, in the conversation rather than on a
 * screen. The four keys are the real preference names (`orderUpdates`, `bookingUpdates`,
 * `bookingReminders`, `marketing`), not a second vocabulary.
 *
 * ⚠ **THE FIVE ROW LABELS ARE CAPPED AT 22, NOT 24, AND THAT IS NOT A TYPO.** Each renders with
 * a state marker appended — "Order updates ✓" — inside WhatsApp's 24-character row title. A
 * 24-character label would have its marker truncated away, and **every switch would read as
 * on**. The cap is where that gets caught.
 *
 * ⚠ **The switches carry a TARGET STATE, never a toggle** (`acct:ntf:<key>:on|off`): a toggle
 * flips whatever the state happens to be when an old button is finally pressed, which is the
 * stale-button defect with a different name.
 */
const NOTIFY_SETTINGS_PROMPT: Copy = {
    en: "Here's what I send you, and where.",
    fr: 'Voici ce que je vous envoie, et où.',
    pt: 'Aqui está o que lhe envio, e para onde.',
    es: 'Esto es lo que te envío, y dónde.',
    ar: 'إليك ما أرسله إليك، وإلى أين.',
};

const NOTIFY_ROW_CHANNEL: Copy = {
    en: 'Where to send',
    fr: 'Où envoyer',
    pt: 'Para onde enviar',
    es: 'Dónde enviar',
    ar: 'إلى أين أرسل',
};

const NOTIFY_ROW_ORDER_UPDATES: Copy = {
    en: 'Order updates',
    fr: 'Suivi commandes',
    pt: 'Estado de encomendas',
    es: 'Estado de pedidos',
    ar: 'تحديثات الطلبات',
};

const NOTIFY_ROW_BOOKING_UPDATES: Copy = {
    en: 'Booking updates',
    fr: 'Suivi réservations',
    pt: 'Estado de reservas',
    es: 'Estado de reservas',
    ar: 'تحديثات الحجوزات',
};

const NOTIFY_ROW_BOOKING_REMINDERS: Copy = {
    en: 'Booking reminders',
    fr: 'Rappels de RDV',
    pt: 'Lembretes de reserva',
    es: 'Recordatorios',
    ar: 'تذكيرات الحجز',
};

/** The abandoned-basket reminder's off switch — the one proactive message nobody's action caused. */
const NOTIFY_ROW_CART_REMINDERS: Copy = {
    en: 'Basket reminders',
    fr: 'Rappels de panier',
    pt: 'Lembretes do cesto',
    es: 'Aviso de carrito',
    ar: 'تذكيرات السلة',
};

const NOTIFY_ROW_MARKETING: Copy = {
    en: 'Offers and news',
    fr: 'Offres et actus',
    pt: 'Ofertas e novidades',
    es: 'Ofertas y novedades',
    ar: 'العروض والأخبار',
};

const NOTIFY_CHANNEL_PROMPT: Copy = {
    en: 'Where should I send them?',
    fr: 'Où dois-je les envoyer ?',
    pt: 'Para onde devo enviá-las?',
    es: '¿Dónde debo enviarlas?',
    ar: 'إلى أين أرسلها؟',
};

/** ⚠ Telegram and WhatsApp get no key — brand literals, like the language endonyms. */
const NOTIFY_CHANNEL_EMAIL: Copy = {
    en: 'Email',
    fr: 'E-mail',
    pt: 'E-mail',
    es: 'Correo',
    ar: 'البريد الإلكتروني',
};

const NOTIFY_CHANNEL_NONE: Copy = {
    en: 'Do not send any',
    fr: 'Ne rien envoyer',
    pt: 'Não enviar nada',
    es: 'No enviar nada',
    ar: 'لا ترسل شيئًا',
};

const NOTIFY_UPDATED: Copy = {
    en: 'Saved.',
    fr: 'Enregistré.',
    pt: 'Guardado.',
    es: 'Guardado.',
    ar: 'تم الحفظ.',
};

const MY_ORDERS_BUTTON: Copy = {
    en: 'My orders',
    fr: 'Mes commandes',
    pt: 'Encomendas',
    es: 'Mis pedidos',
    ar: 'طلباتي',
};

/**
 * The sentence over the button that opens the order-history screen.
 *
 * ⚠ **It exists because a ROW TITLE was doing a BODY's job.** `open:ol` was passing
 * `loadMoreRow` ("Load more") as the message body, which is four words describing a control
 * rather than a sentence introducing a screen — and the shared default introduces *products*,
 * which an order list is not.
 *
 * ⚠ **THIS WAS THE SECOND KEY WRITTEN FOR ONE JOB.** `viewOrdersPrompt` already existed for
 * exactly this, with a docblock saying so; I added this one without finding it, the orders
 * stream wired this name, and the duplicate is now deleted. Two keys for one sentence is how a
 * surface ends up saying two different things in two places, and neither reads as wrong.
 *
 * ⚠ **The WORDING is the deleted key's, and its argument is why.** In production there is no
 * screen origin, so this sits above a storefront LINK — *"tap below to see"* is honest on both
 * paths, where *"here are your orders"* is a small lie next to a link, because they are not
 * here. That reasoning was written down in the key I removed, and keeping my own sentence would
 * have thrown away the better half of a duplicate.
 */
const ORDERS_SCREEN_PROMPT: Copy = {
    en: 'Tap below to see all your orders.',
    fr: 'Appuyez ci-dessous pour voir toutes vos commandes.',
    pt: 'Toque abaixo para ver todas as suas encomendas.',
    es: 'Toca abajo para ver todos tus pedidos.',
    ar: 'اضغط أدناه لرؤية جميع طلباتك.',
};

/**
 * The sentence over the button that opens the bookings screen.
 *
 * ⚠ **"Appointments", not "bookings", in every language** — it is what a customer calls the
 * thing. The screen's own heading (`inapp-copy.ts` `bookingsHeading`) says Your bookings, which
 * is the noun the rest of the product uses; this is the sentence in a chat window, where the
 * word that matters is the one they would have said themselves.
 */
/**
 * The sentence over the button that opens ONE product's screen.
 *
 * ⚠ **Singular, and that is the reason it exists.** This door used to borrow the product-grid
 * line, *"Tap below to see them with pictures and prices."* — "them" over a single product. The
 * owner saw it on the handset on 2026-09-22 (exec 1892).
 */
const PRODUCT_SCREEN_PROMPT: Copy = {
    en: 'Tap below to see this product in full.',
    fr: 'Appuyez ci-dessous pour voir ce produit en détail.',
    pt: 'Toque abaixo para ver este produto em detalhe.',
    es: 'Toca abajo para ver este producto en detalle.',
    ar: 'اضغط أدناه لرؤية هذا المنتج بالتفصيل.',
};

/** The sentence over the button that opens the shops screen — shops, not products. */
const STORES_SCREEN_PROMPT: Copy = {
    en: 'Tap below to see the shops.',
    fr: 'Appuyez ci-dessous pour voir les boutiques.',
    pt: 'Toque abaixo para ver as lojas.',
    es: 'Toca abajo para ver las tiendas.',
    ar: 'اضغط أدناه لرؤية المتاجر.',
};

const BOOKINGS_SCREEN_PROMPT: Copy = {
    en: 'Here are your appointments.',
    fr: 'Voici vos rendez-vous.',
    pt: 'Aqui estão as suas marcações.',
    es: 'Aquí tienes tus citas.',
    ar: 'إليك مواعيدك.',
};

/**
 * The sentence over the button that opens the support form.
 *
 * ⚠ **It promises ONE screen, and that promise is load-bearing.** A customer with a problem is
 * already out of patience; "it takes one screen" is what makes them open a form rather than
 * type a paragraph the assistant then has to take apart. The form must stay one screen for
 * this sentence to stay true.
 *
 * The button beside it reuses `getHelpButton` — the same words the order card already offers,
 * so the same act has one name everywhere.
 */
const SUPPORT_FORM_PROMPT: Copy = {
    en: 'Tell me what happened — it takes one screen.',
    fr: "Dites-moi ce qui s'est passé — tout tient sur un seul écran.",
    pt: 'Diga-me o que aconteceu — cabe tudo num só ecrã.',
    es: 'Cuéntame qué ha pasado — cabe todo en una sola pantalla.',
    ar: 'أخبرني بما حدث — كل شيء في شاشة واحدة.',
};

const CANCEL_REASON_PROMPT: Copy = {
    en: "What went wrong? Tell me in your own words and I'll pass it on.",
    fr: "Qu'est-ce qui ne va pas ? Dites-le-moi avec vos mots et je transmets.",
    pt: 'O que correu mal? Diga-me por palavras suas e eu passo a mensagem.',
    es: '¿Qué ha pasado? Cuéntamelo con tus palabras y lo paso.',
    ar: 'ما الذي حدث؟ أخبرني بكلماتك وسأوصل ذلك.',
};

/**
 * ⚠ **A status the customer can SEE and cannot interpret.** `handing_over` appears on their
 * shipment when a delivery moves between agents mid-route. Today they get the status and
 * silence, which reads as something having gone wrong.
 */
const HANDOVER_PROMPT: Copy = {
    en: "Just so you know, your parcel is moving to a different delivery agent. It's still on its way.",
    fr: 'Pour info, votre colis passe à un autre livreur. Il est toujours en route.',
    pt: 'Só para saber: a sua encomenda está a passar para outro estafeta. Continua a caminho.',
    es: 'Para que lo sepas: tu paquete está pasando a otro repartidor. Sigue en camino.',
    ar: 'للعلم، طردك يُنقل إلى مندوب توصيل آخر. لا يزال في طريقه إليك.',
};

/** Opens the in-app product screen, where variants can actually be chosen. */
const OPEN_BUTTON: Copy = {
    en: 'Open',
    fr: 'Ouvrir',
    pt: 'Abrir',
    es: 'Abrir',
    ar: 'افتح',
};

/**
 * The next five cards, IN THE CHAT — distinct from `seeMoreButton`, which now opens the
 * in-app listing. Two different destinations needed two different words, and the pair appears
 * side by side on one message, so a customer must be able to tell them apart at a glance.
 */
const NEXT_PAGE_BUTTON: Copy = {
    en: 'Show 5 more',
    fr: '5 de plus',
    pt: 'Mais 5',
    es: '5 más',
    ar: '٥ أخرى',
};

/** Opens the in-app listing — the whole result set, not the next page of it. */
const BROWSE_ALL_BUTTON: Copy = {
    en: 'See all',
    fr: 'Tout voir',
    pt: 'Ver tudo',
    es: 'Ver todo',
    ar: 'عرض الكل',
};

/** Opens the in-app store listing. There are too many stores for a chat picker. */
const VIEW_STORES_BUTTON: Copy = {
    en: 'Stores',
    fr: 'Boutiques',
    pt: 'Lojas',
    es: 'Tiendas',
    ar: 'المتاجر',
};

/**
 * The last row of a chat list, opening the in-app listing for the rest.
 *
 * ⚠ Capped at **24**, not 20 — it is a WhatsApp list ROW title rather than a reply button,
 * and rows have the wider cap. It is never rendered as a button.
 */
const LOAD_MORE_ROW: Copy = {
    en: 'Load more',
    fr: 'Afficher plus',
    pt: 'Carregar mais',
    es: 'Cargar más',
    ar: 'تحميل المزيد',
};

/** The three that follow every add-to-basket. Exactly three — WhatsApp's hard cap. */
const VIEW_CART_BUTTON: Copy = {
    en: 'View basket',
    fr: 'Voir le panier',
    pt: 'Ver carrinho',
    es: 'Ver cesta',
    ar: 'عرض السلة',
};

const CHECKOUT_BUTTON: Copy = {
    en: 'Checkout',
    fr: 'Commander',
    pt: 'Finalizar',
    es: 'Pagar',
    ar: 'إتمام الطلب',
};

const BROWSE_MORE_BUTTON: Copy = {
    en: 'Keep shopping',
    fr: 'Continuer',
    pt: 'Continuar',
    es: 'Seguir viendo',
    ar: 'متابعة التسوق',
};

/**
 * The universal confirm pair.
 *
 * ⚠ **These exist so that no consequential action is ever ended by a TYPED word.** Closing an
 * account, cancelling an order, emptying a basket and confirming a delivery are all decided
 * today by parsing whatever the customer wrote, in five languages — which is the exact
 * failure `bot-action-id.ts` was written to abolish and the one place it was never applied.
 */
const CONFIRM_BUTTON: Copy = {
    en: 'Yes',
    fr: 'Oui',
    pt: 'Sim',
    es: 'Sí',
    ar: 'نعم',
};

const DECLINE_BUTTON: Copy = {
    en: 'No',
    fr: 'Non',
    pt: 'Não',
    es: 'No',
    ar: 'لا',
};

/** Order and shipment actions. */
const TRACK_BUTTON: Copy = {
    en: 'Track',
    fr: 'Suivre',
    pt: 'Rastrear',
    es: 'Seguir',
    ar: 'تتبع',
};

const SHIPMENTS_BUTTON: Copy = {
    en: 'Shipments',
    fr: 'Colis',
    pt: 'Envios',
    es: 'Envíos',
    ar: 'الشحنات',
};

const GET_HELP_BUTTON: Copy = {
    en: 'Get help',
    fr: 'Aide',
    pt: 'Ajuda',
    es: 'Ayuda',
    ar: 'مساعدة',
};

/** ⚠ There is deliberately no "Resend" companion — a replacement code comes from the agent. */
const GET_CODE_BUTTON: Copy = {
    en: 'Get code',
    fr: 'Voir le code',
    pt: 'Ver código',
    es: 'Ver código',
    ar: 'رمز التسليم',
};

/** The two that ride the payment-result message. */
const CHECK_STATUS_BUTTON: Copy = {
    en: 'Check status',
    fr: 'Vérifier',
    pt: 'Verificar',
    es: 'Verificar',
    ar: 'تحقق من الحالة',
};

const TRY_AGAIN_BUTTON: Copy = {
    en: 'Try again',
    fr: 'Réessayer',
    pt: 'Tentar de novo',
    es: 'Reintentar',
    ar: 'حاول مجددًا',
};

// ── Checkout in the chat: the confirmation and the placement (2026-09-22) ────
/**
 * ⭐ **The server draws the money confirmation, and these are its words.** On 2026-09-22 (core
 * exec 2294) the model's own confirmation came back truncated to "Your order is 200 XAF," — the
 * customer never saw the question, and the order was placed without one. A confirmation whose
 * wording is fixed and whose answer is a button is exactly what this table is for.
 *
 * ⚠ **Fixed phrases stacked around values, the sign-in message's shape.** A label ends in its own
 * colon (French puts a space before it, so the colon is part of the translation, not the
 * assembler's), and the value follows it on the same line. Only the two TEMPLATE keys below put a
 * value INSIDE a sentence, and each declares its placeholders in `CHROME_TEMPLATES`, where the
 * boot assert checks that every language carries every one of them exactly once.
 */
const PLACE_ORDER_BUTTON: Copy = {
    en: 'Place order',
    fr: 'Passer la commande',
    pt: 'Fazer encomenda',
    es: 'Hacer pedido',
    ar: 'تأكيد الطلب',
};

const NOT_NOW_BUTTON: Copy = {
    en: 'Not now',
    fr: 'Pas maintenant',
    pt: 'Agora não',
    es: 'Ahora no',
    ar: 'ليس الآن',
};

const CHECKOUT_REVIEW_INTRO: Copy = {
    en: "Here's your order — have a quick look:",
    fr: 'Voici votre commande, jetez un œil :',
    pt: 'Aqui está a sua encomenda — dê uma vista de olhos:',
    es: 'Aquí tienes tu pedido, échale un vistazo:',
    ar: 'إليك طلبك — ألقِ نظرة سريعة:',
};

/**
 * The line that stands in for basket lines past the fifth. A TEMPLATE — `{count}` is filled by
 * `botChromeFill`. Written without a noun, so no plural has to agree with the number.
 */
const CHECKOUT_MORE_LINES: Copy = {
    en: '+ {count} more',
    fr: '+ {count} de plus',
    pt: '+ {count} mais',
    es: '+ {count} más',
    ar: '+ {count} أخرى',
};

const CHECKOUT_TOTAL_LABEL: Copy = {
    en: 'Total:',
    fr: 'Total :',
    pt: 'Total:',
    es: 'Total:',
    ar: 'المجموع:',
};

const CHECKOUT_DELIVER_TO_LABEL: Copy = {
    en: 'Deliver to:',
    fr: 'Livraison à :',
    pt: 'Entregar em:',
    es: 'Entregar en:',
    ar: 'التوصيل إلى:',
};

/**
 * A download is never carried anywhere, so it is not "delivered to" — the same distinction the
 * screen draws with `checkoutDigitalDelivery`. The value is the masked account identifier.
 */
const CHECKOUT_SENT_TO_LABEL: Copy = {
    en: 'Sent to:',
    fr: 'Envoyé à :',
    pt: 'Enviado para:',
    es: 'Enviado a:',
    ar: 'يُرسَل إلى:',
};

const CHECKOUT_MOBILE_MONEY_LABEL: Copy = {
    en: 'Mobile money:',
    fr: 'Mobile money :',
    pt: 'Mobile money:',
    es: 'Mobile money:',
    ar: 'المحفظة المحمولة:',
};

/**
 * Pay on delivery in the chat checkout (owner decision, 2026-09-27). When the basket qualifies, the
 * confirmation asks HOW to pay over **Pay now · Pay on delivery · Not now** — Pay now first.
 */
const CHECKOUT_PAY_NOW_BUTTON: Copy = {
    en: 'Pay now',
    fr: 'Payer maintenant',
    pt: 'Pagar agora',
    es: 'Pagar ahora',
    ar: 'ادفع الآن',
};

const CHECKOUT_PAY_ON_DELIVERY_BUTTON: Copy = {
    en: 'Pay on delivery',
    fr: 'Payer à la livraison',
    pt: 'Pagar na entrega',
    es: 'Pagar al recibir',
    ar: 'الدفع عند الاستلام',
};

/**
 * Cash for delivery (ADR-A11 § Cash for delivery, W-F): pay the items now by mobile money and
 * the delivery fee in cash to the rider. The button is the choice; the summary line names both
 * amounts (server-formatted — the chat computes nothing).
 */
const CHECKOUT_DELIVERY_FEE_CASH_BUTTON: Copy = {
    en: 'Delivery in cash',
    fr: 'Livraison en espèces',
    pt: 'Entrega em dinheiro',
    es: 'Envío en efectivo',
    ar: 'التوصيل نقدًا',
};

const CHECKOUT_DELIVERY_FEE_CASH_LINE: Copy = {
    en: 'Or pay {online} now and the delivery fee, {toRider}, in cash to the rider.',
    fr: 'Ou payez {online} maintenant et les frais de livraison, {toRider}, en espèces au livreur.',
    pt: 'Ou pague {online} agora e a taxa de entrega, {toRider}, em dinheiro ao estafeta.',
    es: 'O paga {online} ahora y la tarifa de envío, {toRider}, en efectivo al repartidor.',
    ar: 'أو ادفع {online} الآن ورسوم التوصيل {toRider} نقدًا لمندوب التوصيل.',
};

const CHECKOUT_PARTIAL_PAYMENT_LINE: Copy = {
    en: 'Or pay part now, from {minimum} to {maximum}, and the rest in cash at delivery: just tell me how much.',
    fr: 'Ou payez une partie maintenant, de {minimum} à {maximum}, et le reste en espèces à la livraison : dites-moi simplement combien.',
    pt: 'Ou pague uma parte agora, de {minimum} a {maximum}, e o resto em dinheiro na entrega: diga-me só quanto.',
    es: 'O paga una parte ahora, de {minimum} a {maximum}, y el resto en efectivo en la entrega: solo dime cuánto.',
    ar: 'أو ادفع جزءًا الآن، من {minimum} إلى {maximum}، والباقي نقدًا عند التسليم: فقط أخبرني بالمبلغ.',
};

const CHECKOUT_PARTIAL_PAYMENT_PLACED: Copy = {
    en: "You'll pay the remaining {cash} in cash at delivery. You'll receive a delivery code for each parcel — give it to the delivery agent at the door.",
    fr: 'Vous paierez les {cash} restants en espèces à la livraison. Vous recevrez un code de livraison pour chaque colis — donnez-le au livreur à la porte.',
    pt: 'Vai pagar os restantes {cash} em dinheiro na entrega. Vai receber um código de entrega para cada encomenda — entregue-o ao estafeta à porta.',
    es: 'Pagarás los {cash} restantes en efectivo en la entrega. Recibirás un código de entrega por cada paquete — dáselo al repartidor en la puerta.',
    ar: 'ستدفع المبلغ المتبقي {cash} نقدًا عند التسليم. ستتلقى رمز توصيل لكل طرد — أعطه لمندوب التوصيل عند الباب.',
};

const CHECKOUT_DELIVERY_FEE_CASH_PLACED: Copy = {
    en: "The delivery fee, {toRider}, is paid in cash to the rider. You'll receive a delivery code for each parcel — give it to the rider at the door.",
    fr: 'Les frais de livraison, {toRider}, se paient en espèces au livreur. Vous recevrez un code de livraison pour chaque colis — donnez-le au livreur à la porte.',
    pt: 'A taxa de entrega, {toRider}, paga-se em dinheiro ao estafeta. Vai receber um código de entrega para cada encomenda — entregue-o ao estafeta à porta.',
    es: 'La tarifa de envío, {toRider}, se paga en efectivo al repartidor. Recibirás un código de entrega por cada paquete — dáselo al repartidor en la puerta.',
    ar: 'تُدفع رسوم التوصيل {toRider} نقدًا لمندوب التوصيل. ستتلقى رمز توصيل لكل طرد — أعطه للمندوب عند الباب.',
};

const CHECKOUT_HOW_TO_PAY_QUESTION: Copy = {
    en: 'How would you like to pay?',
    fr: 'Comment voulez-vous payer ?',
    pt: 'Como quer pagar?',
    es: '¿Cómo quieres pagar?',
    ar: 'كيف تريد أن تدفع؟',
};

/**
 * Under the order numbers of a pay-on-delivery order. No amount is charged, and none is named.
 *
 * ⚠ **"You will receive", never "I will send you"** — the delivery code goes out on the customer's
 * NOTIFICATION channel (`DeliveryCodeService.sendToCustomer` → `notificationChannelFor`: Telegram,
 * then email, then WhatsApp), which is not always this chat. It is also in their order details.
 */
const CHECKOUT_CASH_ON_DELIVERY_PLACED: Copy = {
    en: "Pay the delivery agent in cash when it arrives. You'll receive a delivery code for each parcel — give it to the agent at the door.",
    fr: "Payez le livreur en espèces à la réception. Vous recevrez un code de livraison pour chaque colis — donnez-le au livreur à la porte.",
    pt: 'Pague ao estafeta em dinheiro quando chegar. Vai receber um código de entrega para cada encomenda — entregue-o ao estafeta à porta.',
    es: 'Paga al repartidor en efectivo cuando llegue. Recibirás un código de entrega por cada paquete — dáselo al repartidor en la puerta.',
    ar: 'ادفع لمندوب التوصيل نقدًا عند الاستلام. ستتلقى رمز توصيل لكل طرد — أعطه للمندوب عند الباب.',
};

const CHECKOUT_PLACE_QUESTION: Copy = {
    en: 'Shall I place the order?',
    fr: 'Je passe la commande ?',
    pt: 'Posso fazer a encomenda?',
    es: '¿Hago el pedido?',
    ar: 'هل أؤكد الطلب؟',
};

/** The question when the customer has several deliverable addresses: each option IS the answer. */
const CHECKOUT_CHOOSE_ADDRESS_QUESTION: Copy = {
    en: 'Where should we deliver it? Tap an address to place the order.',
    fr: 'On livre où ? Touchez une adresse pour passer la commande.',
    pt: 'Onde entregamos? Toque numa morada para fazer a encomenda.',
    es: '¿Dónde lo entregamos? Toca una dirección para hacer el pedido.',
    ar: 'إلى أين نوصل الطلب؟ اضغط على عنوان لتأكيد الطلب.',
};

/** Not now. ⚠ It must say NOTHING was ordered — the one fact a customer who hesitated needs. */
const CHECKOUT_DECLINED: Copy = {
    en: "No problem — nothing was ordered. Your basket is kept for whenever you're ready.",
    fr: "Pas de souci — rien n'a été commandé. Votre panier est conservé pour quand vous serez prêt.",
    pt: 'Sem problema — nada foi encomendado. O seu carrinho fica guardado para quando estiver pronto.',
    es: 'Sin problema — no se ha pedido nada. Tu cesta se guarda para cuando estés listo.',
    ar: 'لا مشكلة — لم يُطلب شيء. سلتك محفوظة متى كنت مستعدًا.',
};

/** Owner's ruling 2026-09-20: an address is added on the website, never captured in the chat. */
const CHECKOUT_ADD_ADDRESS_PROMPT: Copy = {
    en: "To place this order, add a delivery address on the website — then tell me and I'll carry on.",
    fr: 'Pour passer cette commande, ajoutez une adresse de livraison sur le site — puis dites-le-moi et je continue.',
    pt: 'Para fazer esta encomenda, adicione uma morada de entrega no site — depois diga-me e eu continuo.',
    es: 'Para hacer este pedido, añade una dirección de entrega en la web — luego dímelo y continúo.',
    ar: 'لإتمام هذا الطلب، أضف عنوان توصيل على الموقع — ثم أخبرني وسأكمل.',
};

/**
 * ADR-A07 as amended by ADR-A11 — a shop's part of the basket is too small for the shop to sell at
 * all: even with the customer paying delivery, the shop would earn nothing (its commission and the
 * cash-on-delivery fee stay its own). A shop that merely cannot AFFORD free delivery no longer
 * refuses — it falls back to customer-paid delivery and the review shows the fee (D-6).
 * Drawn by `checkout_review` in place of the confirmation. ⚠ Only the amount to ADD is ever named —
 * never the fee or the commission, which are the vendor's terms.
 */
const CHECKOUT_DELIVERY_MINIMUM_INTRO: Copy = {
    en: "I can't place this order yet — part of your basket is too small for its shop to send:",
    fr: "Je ne peux pas encore passer cette commande — une partie de votre panier est trop petite pour que la boutique l'envoie :",
    pt: 'Ainda não posso fazer esta encomenda — parte do seu cesto é demasiado pequena para a loja a enviar:',
    es: 'Todavía no puedo hacer este pedido: parte de tu cesta es demasiado pequeña para que la tienda la envíe:',
    ar: 'لا يمكنني إتمام هذا الطلب بعد — جزء من سلتك صغير جدًا ليرسله المتجر:',
};

/** One shop: `{shop}` is its Store name (or `checkoutThisShop`), `{amount}` a formatted price. */
const CHECKOUT_DELIVERY_MINIMUM_LINE: Copy = {
    en: '• {shop}: add {amount} more',
    fr: '• {shop} : ajoutez encore {amount}',
    pt: '• {shop}: adicione mais {amount}',
    es: '• {shop}: añade {amount} más',
    ar: '• {shop}: أضف {amount} إضافية',
};

/** No basket size from this shop can pass (the rule's backstop binds) — adding more will not help. */
const CHECKOUT_DELIVERY_MINIMUM_UNREACHABLE: Copy = {
    en: "• {shop}: these items can't be delivered on their own right now",
    fr: '• {shop} : ces articles ne peuvent pas être livrés seuls pour le moment',
    pt: '• {shop}: estes artigos não podem ser entregues sozinhos de momento',
    es: '• {shop}: estos artículos no se pueden entregar solos por ahora',
    ar: '• {shop}: لا يمكن توصيل هذه المنتجات وحدها حاليًا',
};

const CHECKOUT_DELIVERY_MINIMUM_OUTRO: Copy = {
    en: 'Add a bit more from the same shop, then ask me to check out again.',
    fr: 'Ajoutez-en un peu plus de la même boutique, puis redemandez-moi de commander.',
    pt: 'Adicione um pouco mais da mesma loja e depois peça-me para finalizar de novo.',
    es: 'Añade un poco más de la misma tienda y luego pídeme que finalice la compra de nuevo.',
    ar: 'أضف القليل من نفس المتجر، ثم اطلب مني إتمام الطلب مرة أخرى.',
};

/** Stands in for `{shop}` when the shop has no Store name. */
const CHECKOUT_THIS_SHOP: Copy = {
    en: 'This shop',
    fr: 'Cette boutique',
    pt: 'Esta loja',
    es: 'Esta tienda',
    ar: 'هذا المتجر',
};

// ── Customer-paid delivery (ADR-A11, 2026-10-04) ────────────────────────────
// The delivery line(s) of a checkout — chat review, Mini App, order listing — and the shop's
// free-delivery terms on a product card. ⚠ Every amount is the SERVER's (`formatBotPrice` over the
// cart quote / the shop's terms); these strings only place it. Built by `domain/delivery-lines.ts`.

/** The delivery row's label when ONE shop ships in this basket. */
const CHECKOUT_DELIVERY_LABEL: Copy = {
    en: 'Delivery',
    fr: 'Livraison',
    pt: 'Entrega',
    es: 'Envío',
    ar: 'التوصيل',
};

/** The delivery row's label when SEVERAL shops ship — one row each (one fee per shop and agency). */
const CHECKOUT_DELIVERY_SHOP_LABEL: Copy = {
    en: 'Delivery · {shop}',
    fr: 'Livraison · {shop}',
    pt: 'Entrega · {shop}',
    es: 'Envío · {shop}',
    ar: 'التوصيل · {shop}',
};

/** The delivery row's value when the shop pays it. */
const CHECKOUT_DELIVERY_FREE: Copy = {
    en: 'Free',
    fr: 'Offerte',
    pt: 'Grátis',
    es: 'Gratis',
    ar: 'مجاني',
};

/** A delivery row in a chat message: `{label}` from the two above, `{value}` an amount or "Free". */
const CHECKOUT_DELIVERY_LINE: Copy = {
    en: '{label}: {value}',
    fr: '{label} : {value}',
    pt: '{label}: {value}',
    es: '{label}: {value}',
    ar: '{label}: {value}',
};

/**
 * The non-blocking free-delivery hint (ADR-A11 D-6): the shop delivers free from a basket amount
 * (or the 30% cap fell back to customer-paid), and this much more FROM THAT SHOP makes it free.
 */
const CHECKOUT_FREE_DELIVERY_HINT: Copy = {
    en: 'Add {amount} more from {shop} and delivery is free.',
    fr: 'Ajoutez encore {amount} chez {shop} et la livraison est offerte.',
    pt: 'Adicione mais {amount} da loja {shop} e a entrega é grátis.',
    es: 'Añade {amount} más de {shop} y el envío es gratis.',
    ar: 'أضف {amount} إضافية من {shop} ويصبح التوصيل مجانيًا.',
};

/** The same hint when only one shop ships — naming it would be noise. */
const CHECKOUT_FREE_DELIVERY_HINT_ONE_SHOP: Copy = {
    en: 'Add {amount} more and delivery is free.',
    fr: 'Ajoutez encore {amount} et la livraison est offerte.',
    pt: 'Adicione mais {amount} e a entrega é grátis.',
    es: 'Añade {amount} más y el envío es gratis.',
    ar: 'أضف {amount} إضافية ويصبح التوصيل مجانيًا.',
};

/** A product card / detail line for a shop whose terms are `always` (the shop pays delivery). */
const CARD_FREE_DELIVERY: Copy = {
    en: 'Free delivery',
    fr: 'Livraison offerte',
    pt: 'Entrega grátis',
    es: 'Envío gratis',
    ar: 'توصيل مجاني',
};

/** …and for `above`: free once that shop's part of the basket reaches `{amount}`. */
const CARD_FREE_DELIVERY_FROM: Copy = {
    en: 'Free delivery from {amount}',
    fr: 'Livraison offerte dès {amount}',
    pt: 'Entrega grátis a partir de {amount}',
    es: 'Envío gratis desde {amount}',
    ar: 'توصيل مجاني ابتداءً من {amount}',
};

/** Under an order group's total on the order screen: how much of it was delivery. */
const ORDER_DELIVERY_INCLUDED: Copy = {
    en: 'Incl. {amount} delivery',
    fr: 'Dont {amount} de livraison',
    pt: 'Inclui {amount} de entrega',
    es: 'Incluye {amount} de envío',
    ar: 'يشمل {amount} للتوصيل',
};

const CHECKOUT_ORDER_PLACED_LABEL: Copy = {
    en: 'Order placed:',
    fr: 'Commande passée :',
    pt: 'Encomenda feita:',
    es: 'Pedido realizado:',
    ar: 'تم تقديم الطلب:',
};

/**
 * A TEMPLATE — `{amount}` and `{phone}` are filled by `botChromeFill`. The amount is the
 * transaction's own snapshot, formatted; the phone is MASKED.
 *
 * ⚠ **The PIN is named on purpose.** A push prompt that arrives with no warning reads as a scam,
 * and a customer who does not know it needs their PIN leaves it to time out — which is the most
 * common way a mobile-money payment fails.
 */
const CHECKOUT_PAYMENT_REQUEST_SENT: Copy = {
    en: "I've sent a payment request for {amount} to {phone}. Approve it on your phone with your PIN.",
    fr: "J'ai envoyé une demande de paiement de {amount} au {phone}. Validez-la sur votre téléphone avec votre code PIN.",
    pt: 'Enviei um pedido de pagamento de {amount} para {phone}. Aprove-o no seu telemóvel com o seu PIN.',
    es: 'He enviado una solicitud de pago de {amount} al {phone}. Apruébala en tu teléfono con tu PIN.',
    ar: 'أرسلت طلب دفع بقيمة {amount} إلى {phone}. وافق عليه على هاتفك باستخدام رمز PIN.',
};

const CHECKOUT_PAYMENT_WAIT: Copy = {
    en: "Mobile money can take a few minutes. You'll get a message here as soon as it's through.",
    fr: "Le mobile money peut prendre quelques minutes. Vous recevrez un message ici dès que c'est passé.",
    pt: 'O mobile money pode demorar alguns minutos. Receberá uma mensagem aqui assim que estiver concluído.',
    es: 'El mobile money puede tardar unos minutos. Recibirás un mensaje aquí en cuanto se complete.',
    ar: 'قد يستغرق الدفع عبر المحفظة المحمولة بضع دقائق. ستصلك رسالة هنا فور إتمامه.',
};

/**
 * A charge refused AS IT WAS OPENED. The orders exist and await payment — which is why it says
 * nothing was TAKEN and never that anything was cancelled.
 */
const CHECKOUT_PAYMENT_NOT_SENT: Copy = {
    en: "I couldn't send the payment request, so no money was taken.",
    fr: "Je n'ai pas pu envoyer la demande de paiement, donc rien n'a été prélevé.",
    pt: 'Não consegui enviar o pedido de pagamento, por isso não foi cobrado nenhum dinheiro.',
    es: 'No he podido enviar la solicitud de pago, así que no se ha cobrado nada.',
    ar: 'لم أتمكن من إرسال طلب الدفع، لذلك لم يُخصم أي مبلغ.',
};

const CHECKOUT_PAYMENT_RECEIVED: Copy = {
    en: 'Payment received — thank you!',
    fr: 'Paiement reçu — merci !',
    pt: 'Pagamento recebido — obrigado!',
    es: 'Pago recibido — ¡gracias!',
    ar: 'تم استلام الدفع — شكرًا لك!',
};

/**
 * Every chrome string, and the cap each one has to satisfy.
 *
 * The cap travels WITH the string rather than being applied at the call site, which is what
 * lets `assertBotChromeCopyFits` check the whole table at boot instead of trusting five
 * renderers to remember five different numbers. `null` means the string is a body rather
 * than a control and has no meaningful cap short of the channel's message limit.
 */
const CHROME = Object.freeze({
    contactButton: { copy: CONTACT_BUTTON, cap: null },
    choosePrompt: { copy: CHOOSE_PROMPT, cap: null },
    chooseListButton: { copy: CHOOSE_LIST_BUTTON, cap: 20 },
    chooseSectionTitle: { copy: CHOOSE_SECTION_TITLE, cap: 24 },
    skipButton: { copy: SKIP_BUTTON, cap: 20 },
    acceptTermsButton: { copy: ACCEPT_TERMS_BUTTON, cap: 20 },
    termsAlreadyAccepted: { copy: TERMS_ALREADY_ACCEPTED, cap: null },
    payPrompt: { copy: PAY_PROMPT, cap: null },
    payButton: { copy: PAY_BUTTON, cap: 20 },
    assistantUnavailable: { copy: ASSISTANT_UNAVAILABLE, cap: null },
    locationButton: { copy: LOCATION_BUTTON, cap: 24 },
    confirmPinPrompt: { copy: CONFIRM_PIN_PROMPT, cap: null },
    addressNotFound: { copy: ADDRESS_NOT_FOUND, cap: null },
    // ── Contact changes and account closure (MCP parity steps 6 and 7) ───────
    // All bodies, so all uncapped. Two of them are deliberately long: the phone-change
    // instruction and the closure prompt each state a consequence that cannot be shortened
    // without dropping the half that matters.
    contactEmailChangeStarted: { copy: CONTACT_EMAIL_CHANGE_STARTED, cap: null },
    contactPhoneChangeStarted: { copy: CONTACT_PHONE_CHANGE_STARTED, cap: null },
    contactPhoneChanged: { copy: CONTACT_PHONE_CHANGED, cap: null },
    contactChangeCancelled: { copy: CONTACT_CHANGE_CANCELLED, cap: null },
    connectionDisconnected: { copy: CONNECTION_DISCONNECTED, cap: null },
    accountClosurePrompt: { copy: ACCOUNT_CLOSURE_PROMPT, cap: null },
    accountClosed: { copy: ACCOUNT_CLOSED, cap: null },
    // ── Product cards ────────────────────────────────────────────────────────
    // The four buttons are capped at WhatsApp's 20-character reply-button title, which is the
    // tightest control any of them lands in. Telegram allows 64 and WhatsApp's carousel URL
    // button 20 as well, so one number covers every placement — and a fifth language added
    // later fails the boot here rather than arriving truncated in a customer's chat.
    browseProductsPrompt: { copy: BROWSE_PRODUCTS_PROMPT, cap: null },
    browseProductsButton: { copy: BROWSE_PRODUCTS_BUTTON, cap: 20 },
    buyNowButton: { copy: BUY_NOW_BUTTON, cap: 20 },
    addToCartButton: { copy: ADD_TO_CART_BUTTON, cap: 20 },
    seeMoreButton: { copy: SEE_MORE_BUTTON, cap: 20 },
    detailsButton: { copy: DETAILS_BUTTON, cap: 20 },
    moreProductsPrompt: { copy: MORE_PRODUCTS_PROMPT, cap: null },
    addedToCart: { copy: ADDED_TO_CART, cap: null },
    addedToCartCheckout: { copy: ADDED_TO_CART_CHECKOUT, cap: null },

    // ── The rich-UI vocabulary (declared together — see the block above) ─────
    bargainButton: { copy: BARGAIN_BUTTON, cap: 20 },
    bookButton: { copy: BOOK_BUTTON, cap: 20 },
    openButton: { copy: OPEN_BUTTON, cap: 20 },
    nextPageButton: { copy: NEXT_PAGE_BUTTON, cap: 20 },
    browseAllButton: { copy: BROWSE_ALL_BUTTON, cap: 20 },
    viewStoresButton: { copy: VIEW_STORES_BUTTON, cap: 20 },
    // ⚠ 24, not 20 — a WhatsApp list ROW title, never a reply button.
    loadMoreRow: { copy: LOAD_MORE_ROW, cap: 24 },
    viewCartButton: { copy: VIEW_CART_BUTTON, cap: 20 },
    checkoutButton: { copy: CHECKOUT_BUTTON, cap: 20 },
    browseMoreButton: { copy: BROWSE_MORE_BUTTON, cap: 20 },
    confirmButton: { copy: CONFIRM_BUTTON, cap: 20 },
    declineButton: { copy: DECLINE_BUTTON, cap: 20 },
    trackButton: { copy: TRACK_BUTTON, cap: 20 },
    shipmentsButton: { copy: SHIPMENTS_BUTTON, cap: 20 },
    getHelpButton: { copy: GET_HELP_BUTTON, cap: 20 },
    getCodeButton: { copy: GET_CODE_BUTTON, cap: 20 },
    checkStatusButton: { copy: CHECK_STATUS_BUTTON, cap: 20 },
    tryAgainButton: { copy: TRY_AGAIN_BUTTON, cap: 20 },
    // ── The two rungs that finish as a conversation, not as a write ──────────
    bargainInvitePrompt: { copy: BARGAIN_INVITE_PROMPT, cap: null },
    addedThenBargainPrompt: { copy: ADDED_THEN_BARGAIN_PROMPT, cap: null },
    addedAtRepeatPrice: { copy: ADDED_AT_REPEAT_PRICE, cap: null },
    repeatPriceSame: { copy: REPEAT_PRICE_SAME, cap: null },
    repeatPriceCheaperNow: { copy: REPEAT_PRICE_CHEAPER_NOW, cap: null },
    repeatPriceWentUp: { copy: REPEAT_PRICE_WENT_UP, cap: null },
    repeatPriceLapsed: { copy: REPEAT_PRICE_LAPSED, cap: null },
    repeatPriceYesButton: { copy: REPEAT_PRICE_YES_BUTTON, cap: 20 },
    repeatPriceNoButton: { copy: REPEAT_PRICE_NO_BUTTON, cap: 20 },
    // ── The website's Bargain link (`bargain-entry.service.ts`) ──────────────
    bargainAfterSetupPrompt: { copy: BARGAIN_AFTER_SETUP_PROMPT, cap: null },
    bargainFixedPricePrompt: { copy: BARGAIN_FIXED_PRICE_PROMPT, cap: null },
    bargainBookInsteadPrompt: { copy: BARGAIN_BOOK_INSTEAD_PROMPT, cap: null },
    bookInvitePrompt: { copy: BOOK_INVITE_PROMPT, cap: null },
    // ── Orders and fulfilment ────────────────────────────────────────────────
    cancelOrderButton: { copy: CANCEL_ORDER_BUTTON, cap: 20 },
    confirmDeliveryPrompt: { copy: CONFIRM_DELIVERY_PROMPT, cap: null },
    cancelOrderPrompt: { copy: CANCEL_ORDER_PROMPT, cap: null },
    cancelReasonPrompt: { copy: CANCEL_REASON_PROMPT, cap: null },
    handoverPrompt: { copy: HANDOVER_PROMPT, cap: null },
    ordersScreenPrompt: { copy: ORDERS_SCREEN_PROMPT, cap: null },
    productScreenPrompt: { copy: PRODUCT_SCREEN_PROMPT, cap: null },
    storesScreenPrompt: { copy: STORES_SCREEN_PROMPT, cap: null },
    bookingsScreenPrompt: { copy: BOOKINGS_SCREEN_PROMPT, cap: null },
    myBookingsButton: { copy: MY_BOOKINGS_BUTTON, cap: 20 },
    bookChooseTimeButton: { copy: BOOK_CHOOSE_TIME_BUTTON, cap: 20 },
    bookingPickScreenPrompt: { copy: BOOKING_PICK_SCREEN_PROMPT, cap: null },
    payAppointmentButton: { copy: PAY_APPOINTMENT_BUTTON, cap: 20 },
    bookingPayScreenPrompt: { copy: BOOKING_PAY_SCREEN_PROMPT, cap: null },

    // ── Reviews ──────────────────────────────────────────────────────────────
    ratePrompt: { copy: RATE_PROMPT, cap: null },
    rateWhichProductPrompt: { copy: RATE_WHICH_PRODUCT_PROMPT, cap: null },
    rateThanksPrompt: { copy: RATE_THANKS_PROMPT, cap: null },

    // ── Digital downloads ────────────────────────────────────────────────────
    downloadButton: { copy: DOWNLOAD_BUTTON, cap: 20 },
    downloadsPrompt: { copy: DOWNLOADS_PROMPT, cap: null },
    noDownloadsPrompt: { copy: NO_DOWNLOADS_PROMPT, cap: null },
    downloadReadyPrompt: { copy: DOWNLOAD_READY_PROMPT, cap: null },
    downloadUnavailablePrompt: { copy: DOWNLOAD_UNAVAILABLE_PROMPT, cap: null },
    supportFormPrompt: { copy: SUPPORT_FORM_PROMPT, cap: null },

    // ── Discovery and bargaining (Stream B) ──────────────────────────────────
    similarItemsButton: { copy: SIMILAR_ITEMS_BUTTON, cap: 20 },
    saveForLaterButton: { copy: SAVE_FOR_LATER_BUTTON, cap: 20 },
    readAllReviewsButton: { copy: READ_ALL_REVIEWS_BUTTON, cap: 20 },
    bargainAgainButton: { copy: BARGAIN_AGAIN_BUTTON, cap: 20 },
    // ⚠ Uncapped deliberately — see the constant: the price, not the label, is the title.
    lockItInButton: { copy: LOCK_IT_IN_BUTTON, cap: null },
    // ⚠ A template, uncapped for the same reason — see the constant.
    buyAtPriceButton: { copy: BUY_AT_PRICE_BUTTON, cap: null },
    listPriceChangedPrompt: { copy: LIST_PRICE_CHANGED_PROMPT, cap: null },
    seeOptionsButton: { copy: SEE_OPTIONS_BUTTON, cap: 20 },
    // Line prefixes inside a card's text, not button titles — nothing truncates them.
    cardPriceLabel: { copy: CARD_PRICE_LABEL, cap: null },
    cardVariantsLabel: { copy: CARD_VARIANTS_LABEL, cap: null },
    cardShopLabel: { copy: CARD_SHOP_LABEL, cap: null },
    browseCategoriesPrompt: { copy: BROWSE_CATEGORIES_PROMPT, cap: null },
    noCategoriesPrompt: { copy: NO_CATEGORIES_PROMPT, cap: null },
    categoryGonePrompt: { copy: CATEGORY_GONE_PROMPT, cap: null },
    similarItemsPrompt: { copy: SIMILAR_ITEMS_PROMPT, cap: null },
    noSimilarItemsPrompt: { copy: NO_SIMILAR_ITEMS_PROMPT, cap: null },
    savedForLaterPrompt: { copy: SAVED_FOR_LATER_PROMPT, cap: null },
    noReviewsYetPrompt: { copy: NO_REVIEWS_YET_PROMPT, cap: null },
    dealLockedPrompt: { copy: DEAL_LOCKED_PROMPT, cap: null },
    dealSupersededPrompt: { copy: DEAL_SUPERSEDED_PROMPT, cap: null },
    dealAlreadyOrderedPrompt: { copy: DEAL_ALREADY_ORDERED_PROMPT, cap: null },
    dealUnavailablePrompt: { copy: DEAL_UNAVAILABLE_PROMPT, cap: null },
    bargainLockExpiredPrompt: { copy: BARGAIN_LOCK_EXPIRED_PROMPT, cap: null },
    bargainPriceChangedPrompt: { copy: BARGAIN_PRICE_CHANGED_PROMPT, cap: null },

    // ── The account surface (Stream H) ───────────────────────────────────────
    // ⚠ The eight menu rows are capped at 24 — a WhatsApp list ROW title, never a button.
    // Eight options cannot be buttons at all: a WhatsApp message carries three.
    accountMenuPrompt: { copy: ACCOUNT_MENU_PROMPT, cap: null },
    accountRowProfile: { copy: ACCOUNT_ROW_PROFILE, cap: 24 },
    accountRowAddresses: { copy: ACCOUNT_ROW_ADDRESSES, cap: 24 },
    accountRowPayments: { copy: ACCOUNT_ROW_PAYMENTS, cap: 24 },
    accountRowNotifySettings: { copy: ACCOUNT_ROW_NOTIFY_SETTINGS, cap: 24 },
    accountRowInbox: { copy: ACCOUNT_ROW_INBOX, cap: 24 },
    accountRowChannels: { copy: ACCOUNT_ROW_CHANNELS, cap: 24 },
    accountRowLanguage: { copy: ACCOUNT_ROW_LANGUAGE, cap: 24 },
    accountRowClose: { copy: ACCOUNT_ROW_CLOSE, cap: 24 },
    accountKept: { copy: ACCOUNT_KEPT, cap: null },
    closureRequestIntro: { copy: CLOSURE_REQUEST_INTRO, cap: null },
    closureRequestPromptOtherRoles: { copy: CLOSURE_REQUEST_PROMPT_OTHER_ROLES, cap: null },
    closureRequestDeclined: { copy: CLOSURE_REQUEST_DECLINED, cap: null },
    closureRequestRoleClosed: { copy: CLOSURE_REQUEST_ROLE_CLOSED, cap: null },
    connectionsPrompt: { copy: CONNECTIONS_PROMPT, cap: null },
    connectionsOnlyCurrent: { copy: CONNECTIONS_ONLY_CURRENT, cap: null },
    connectionDisconnectPrompt: { copy: CONNECTION_DISCONNECT_PROMPT, cap: null },
    disconnectButton: { copy: DISCONNECT_BUTTON, cap: 20 },
    keepConnectedButton: { copy: KEEP_CONNECTED_BUTTON, cap: 20 },
    connectionKept: { copy: CONNECTION_KEPT, cap: null },
    languagePrompt: { copy: LANGUAGE_PROMPT, cap: null },
    languageSet: { copy: LANGUAGE_SET, cap: null },
    addressBookPrompt: { copy: ADDRESS_BOOK_PROMPT, cap: null },
    paymentMethodsPrompt: { copy: PAYMENT_METHODS_PROMPT, cap: null },
    setDefaultButton: { copy: SET_DEFAULT_BUTTON, cap: 20 },
    removeButton: { copy: REMOVE_BUTTON, cap: 20 },
    defaultSet: { copy: DEFAULT_SET, cap: null },
    itemRemoved: { copy: ITEM_REMOVED, cap: null },
    addAddressButton: { copy: ADD_ADDRESS_BUTTON, cap: 20 },
    resendCodeButton: { copy: RESEND_CODE_BUTTON, cap: 20 },
    cancelChangeButton: { copy: CANCEL_CHANGE_BUTTON, cap: 20 },
    contactCodeResent: { copy: CONTACT_CODE_RESENT, cap: null },
    welcomePrompt: { copy: WELCOME_PROMPT, cap: null },
    myOrdersButton: { copy: MY_ORDERS_BUTTON, cap: 20 },

    // ── The sign-in message: fixed phrases only, values on their own lines ────
    signInTapToOpen: { copy: SIGN_IN_TAP_TO_OPEN, cap: null },
    signInCodeIntro: { copy: SIGN_IN_CODE_INTRO, cap: null },
    signInCodeOnly: { copy: SIGN_IN_CODE_ONLY, cap: null },
    signInWebsite: { copy: SIGN_IN_WEBSITE, cap: null },
    signInValidFor: { copy: SIGN_IN_VALID_FOR, cap: null },
    signInSingleUse: { copy: SIGN_IN_SINGLE_USE, cap: null },
    signInIgnore: { copy: SIGN_IN_IGNORE, cap: null },

    // ── The notification inbox ───────────────────────────────────────────────
    inboxPrompt: { copy: INBOX_PROMPT, cap: null },
    markAllReadButton: { copy: MARK_ALL_READ_BUTTON, cap: 20 },
    allMarkedRead: { copy: ALL_MARKED_READ, cap: null },

    // ── Notification settings in the chat ────────────────────────────────────
    // ⚠ 22, not 24: each row title carries a state marker inside WhatsApp's 24. See above.
    notifySettingsPrompt: { copy: NOTIFY_SETTINGS_PROMPT, cap: null },
    notifyRowChannel: { copy: NOTIFY_ROW_CHANNEL, cap: 22 },
    notifyRowOrderUpdates: { copy: NOTIFY_ROW_ORDER_UPDATES, cap: 22 },
    notifyRowBookingUpdates: { copy: NOTIFY_ROW_BOOKING_UPDATES, cap: 22 },
    notifyRowBookingReminders: { copy: NOTIFY_ROW_BOOKING_REMINDERS, cap: 22 },
    notifyRowCartReminders: { copy: NOTIFY_ROW_CART_REMINDERS, cap: 22 },
    notifyRowMarketing: { copy: NOTIFY_ROW_MARKETING, cap: 22 },
    notifyChannelPrompt: { copy: NOTIFY_CHANNEL_PROMPT, cap: null },
    notifyChannelEmail: { copy: NOTIFY_CHANNEL_EMAIL, cap: 24 },
    notifyChannelNone: { copy: NOTIFY_CHANNEL_NONE, cap: 24 },
    notifyUpdated: { copy: NOTIFY_UPDATED, cap: null },

    // ── Checkout in the chat: the confirmation and the placement ─────────────
    // Two reply buttons, capped at 20; everything else is a body. `checkoutMoreLines` and
    // `checkoutPaymentRequestSent` are TEMPLATES — see `CHROME_TEMPLATES` below.
    placeOrderButton: { copy: PLACE_ORDER_BUTTON, cap: 20 },
    notNowButton: { copy: NOT_NOW_BUTTON, cap: 20 },
    checkoutReviewIntro: { copy: CHECKOUT_REVIEW_INTRO, cap: null },
    checkoutMoreLines: { copy: CHECKOUT_MORE_LINES, cap: null },
    checkoutTotalLabel: { copy: CHECKOUT_TOTAL_LABEL, cap: null },
    checkoutDeliverToLabel: { copy: CHECKOUT_DELIVER_TO_LABEL, cap: null },
    checkoutSentToLabel: { copy: CHECKOUT_SENT_TO_LABEL, cap: null },
    checkoutMobileMoneyLabel: { copy: CHECKOUT_MOBILE_MONEY_LABEL, cap: null },
    checkoutPlaceQuestion: { copy: CHECKOUT_PLACE_QUESTION, cap: null },
    checkoutPayNowButton: { copy: CHECKOUT_PAY_NOW_BUTTON, cap: 20 },
    checkoutPayOnDeliveryButton: { copy: CHECKOUT_PAY_ON_DELIVERY_BUTTON, cap: 20 },
    checkoutHowToPayQuestion: { copy: CHECKOUT_HOW_TO_PAY_QUESTION, cap: null },
    checkoutDeliveryFeeCashButton: { copy: CHECKOUT_DELIVERY_FEE_CASH_BUTTON, cap: 20 },
    checkoutDeliveryFeeCashLine: { copy: CHECKOUT_DELIVERY_FEE_CASH_LINE, cap: null },
    checkoutDeliveryFeeCashPlaced: { copy: CHECKOUT_DELIVERY_FEE_CASH_PLACED, cap: null },
    checkoutPartialPaymentLine: { copy: CHECKOUT_PARTIAL_PAYMENT_LINE, cap: null },
    checkoutPartialPaymentPlaced: { copy: CHECKOUT_PARTIAL_PAYMENT_PLACED, cap: null },
    checkoutCashOnDeliveryPlaced: { copy: CHECKOUT_CASH_ON_DELIVERY_PLACED, cap: null },
    checkoutChooseAddressQuestion: { copy: CHECKOUT_CHOOSE_ADDRESS_QUESTION, cap: null },
    checkoutDeclined: { copy: CHECKOUT_DECLINED, cap: null },
    checkoutAddAddressPrompt: { copy: CHECKOUT_ADD_ADDRESS_PROMPT, cap: null },
    checkoutDeliveryMinimumIntro: { copy: CHECKOUT_DELIVERY_MINIMUM_INTRO, cap: null },
    checkoutDeliveryMinimumLine: { copy: CHECKOUT_DELIVERY_MINIMUM_LINE, cap: null },
    checkoutDeliveryMinimumUnreachable: { copy: CHECKOUT_DELIVERY_MINIMUM_UNREACHABLE, cap: null },
    checkoutDeliveryMinimumOutro: { copy: CHECKOUT_DELIVERY_MINIMUM_OUTRO, cap: null },
    checkoutThisShop: { copy: CHECKOUT_THIS_SHOP, cap: null },
    // Customer-paid delivery (ADR-A11). Bodies and page rows — no control carries them.
    checkoutDeliveryLabel: { copy: CHECKOUT_DELIVERY_LABEL, cap: null },
    checkoutDeliveryShopLabel: { copy: CHECKOUT_DELIVERY_SHOP_LABEL, cap: null },
    checkoutDeliveryFree: { copy: CHECKOUT_DELIVERY_FREE, cap: null },
    checkoutDeliveryLine: { copy: CHECKOUT_DELIVERY_LINE, cap: null },
    checkoutFreeDeliveryHint: { copy: CHECKOUT_FREE_DELIVERY_HINT, cap: null },
    checkoutFreeDeliveryHintOneShop: { copy: CHECKOUT_FREE_DELIVERY_HINT_ONE_SHOP, cap: null },
    cardFreeDelivery: { copy: CARD_FREE_DELIVERY, cap: null },
    cardFreeDeliveryFrom: { copy: CARD_FREE_DELIVERY_FROM, cap: null },
    orderDeliveryIncluded: { copy: ORDER_DELIVERY_INCLUDED, cap: null },
    checkoutOrderPlacedLabel: { copy: CHECKOUT_ORDER_PLACED_LABEL, cap: null },
    checkoutPaymentRequestSent: { copy: CHECKOUT_PAYMENT_REQUEST_SENT, cap: null },
    checkoutPaymentWait: { copy: CHECKOUT_PAYMENT_WAIT, cap: null },
    checkoutPaymentNotSent: { copy: CHECKOUT_PAYMENT_NOT_SENT, cap: null },
    checkoutPaymentReceived: { copy: CHECKOUT_PAYMENT_RECEIVED, cap: null },
} as const);

export type BotChromeKey = keyof typeof CHROME;

/**
 * The chrome keys that are TEMPLATES, and the placeholders each must carry.
 *
 * ── WHY THIS TABLE HAS ANY TEMPLATES AT ALL ─────────────────────────────────
 * The rest of this file deliberately interpolates nothing (`contactEmailChangeStarted` says why: a
 * placeholder is one more thing to get wrong in five languages, and a half-filled one reaches the
 * customer as `{email}`). Two sentences on the chat checkout cannot be written without a value
 * inside them — "a payment request for 20 000 XAF was sent to +2376••••0001" is ONE fact, and
 * splitting it into labelled lines turns an instruction into a form.
 *
 * ⚠ **So the danger is made checkable instead of avoided.** Each template names its placeholders
 * here; `assertBotChromeCopyFits` refuses the boot when any language drops one, repeats one, or
 * carries one that nothing fills — the three ways a translation reaches a customer as a brace.
 * A key NOT listed here may carry no placeholder at all, which is what stops a template being
 * added without being declared.
 */
const CHROME_TEMPLATES: Readonly<Partial<Record<BotChromeKey, readonly string[]>>> = Object.freeze({
    checkoutMoreLines: Object.freeze(['count']),
    checkoutPaymentRequestSent: Object.freeze(['amount', 'phone']),
    // Cash for delivery (ADR-A11 § Cash for delivery, W-F).
    checkoutDeliveryFeeCashLine: Object.freeze(['online', 'toRider']),
    checkoutDeliveryFeeCashPlaced: Object.freeze(['toRider']),
    checkoutPartialPaymentLine: Object.freeze(['minimum', 'maximum']),
    checkoutPartialPaymentPlaced: Object.freeze(['cash']),
    checkoutDeliveryMinimumLine: Object.freeze(['shop', 'amount']),
    checkoutDeliveryMinimumUnreachable: Object.freeze(['shop']),
    // Customer-paid delivery (ADR-A11).
    checkoutDeliveryShopLabel: Object.freeze(['shop']),
    checkoutDeliveryLine: Object.freeze(['label', 'value']),
    checkoutFreeDeliveryHint: Object.freeze(['amount', 'shop']),
    checkoutFreeDeliveryHintOneShop: Object.freeze(['amount']),
    cardFreeDeliveryFrom: Object.freeze(['amount']),
    buyAtPriceButton: Object.freeze(['price']),
    addedThenBargainPrompt: Object.freeze(['price']),
    addedAtRepeatPrice: Object.freeze(['price']),
    repeatPriceSame: Object.freeze(['price']),
    repeatPriceCheaperNow: Object.freeze(['price']),
    repeatPriceWentUp: Object.freeze(['price']),
    repeatPriceLapsed: Object.freeze(['price']),
    orderDeliveryIncluded: Object.freeze(['amount']),
});

/** `{name}` — the one placeholder syntax. Static, never built from input. */
const PLACEHOLDER = /\{([a-zA-Z]+)\}/g;

const placeholdersIn = (value: string): string[] => [...value.matchAll(PLACEHOLDER)].map((m) => m[1]);

/**
 * A TEMPLATE chrome string, in the customer's language, with its placeholders filled.
 *
 * ⚠ **It never throws, and an unfilled placeholder is left as it is.** This runs on the placement
 * path AFTER the orders exist, where a throw would turn a placed order into a reported failure —
 * and a model told "that failed" tries again. The boot assert is what guarantees every language
 * carries exactly the declared placeholders; the caller's argument is what fills them.
 */
export function botChromeFill(
    key: BotChromeKey,
    language: string | null | undefined,
    values: Readonly<Record<string, string>>,
): string {
    return botChrome(key, language).replace(PLACEHOLDER, (whole: string, name: string) =>
        (Object.prototype.hasOwnProperty.call(values, name) ? values[name] : whole));
}

/**
 * One chrome string, in the customer's language.
 *
 * Falls back to English on a language with no entry and never to the key — a customer shown
 * the word `payButton` has been shown an internal identifier, which is the failure the
 * whole copy layer exists to prevent.
 */
export function botChrome(key: BotChromeKey, language: string | null | undefined): string {
    const { copy } = CHROME[key];
    return copy[toBotCopyLanguage(language)] ?? copy.en;
}

/**
 * Refuse to boot on a missing translation OR on one that a messaging client would truncate.
 *
 * The second half is the one worth having. A missing string is loud the first time anybody
 * reads that language; a string two characters over WhatsApp's button cap is silent
 * forever, arrives as `Pagar agor…` to exactly the customers who read Portuguese, and is
 * the kind of defect that is only ever reported as "the bot looks broken".
 *
 * A bare `Error` — this runs before any request exists, beside the other boot assertions.
 */
export function assertBotChromeCopyFits(): void {
    const gaps = botChromeCopyGaps(CHROME, CHROME_TEMPLATES);

    if (gaps.length > 0) {
        // eslint-disable-next-line no-restricted-syntax -- boot assertion, no request in flight
        throw new Error(`[BotSurface] chrome copy is unusable: ${gaps.join('; ')}`);
    }
}

/**
 * Every way a chrome table fails, one line each — the whole of what `assertBotChromeCopyFits`
 * decides, over a table it is HANDED.
 *
 * ⚠ **Parameterised so a suite can prove it bites.** Handed a copy of the real table with one
 * translation two characters too long or one placeholder dropped, it must name that key and that
 * language; `test:inapp-checkout` § 13 does exactly that. A guard only ever observed passing
 * against the tree as it stands is not yet a guard.
 */
export function botChromeCopyGaps(
    table: Readonly<Record<string, { copy: Readonly<Record<BotCopyLanguage, string>>; cap: number | null }>>,
    templates: Readonly<Partial<Record<string, readonly string[]>>>,
): string[] {
    const gaps: string[] = [];

    for (const key of Object.keys(table)) {
        const { copy, cap } = table[key];
        for (const lang of BOT_COPY_LANGUAGES) {
            const value = copy[lang];
            if (typeof value !== 'string' || value.trim().length === 0) {
                gaps.push(`${key}:${lang} is missing`);
                continue;
            }
            if (cap !== null && value.length > cap) {
                gaps.push(`${key}:${lang} is ${value.length} chars, cap is ${cap}`);
            }

            /**
             * ⚠ **Placeholders are checked in every language, both directions.** A dropped one
             * silently loses the value (the amount vanishes from a payment sentence); a stray one
             * reaches the customer as a brace. See `CHROME_TEMPLATES`.
             */
            const declared = templates[key] ?? [];
            const carried = placeholdersIn(value);
            for (const name of declared) {
                const count = carried.filter((found) => found === name).length;
                if (count !== 1) gaps.push(`${key}:${lang} carries {${name}} ${count} times, expected once`);
            }
            for (const name of carried) {
                if (!declared.includes(name)) gaps.push(`${key}:${lang} carries {${name}}, which nothing fills`);
            }
        }
    }

    return gaps;
}

/** ⚠ Exported for `test:bot-surface`, which re-checks the caps the assert above enforces. */
export const __CHROME_TABLE = CHROME;

/** ⚠ Exported for `test:inapp-checkout`, which re-checks the placeholders the assert enforces. */
export const __CHROME_TEMPLATES = CHROME_TEMPLATES;
