import { MessagingChannel } from '../../channel-connections';
import { BOT_COPY_LANGUAGES, BotCopyLanguage, toBotCopyLanguage } from './bot-error-copy';
import { BOT_ONBOARDING_STEPS, BotOnboardingStep, isRequiredStep } from './bot-onboarding';
import { botChrome } from './bot-chrome-copy';
import { bilingualText } from './bilingual-copy';

/**
 * What the bot SAYS when it asks for an onboarding field — a sentence, in the customer's
 * language.
 *
 * ── THIS FILE EXISTS BECAUSE THE FIRST VERSION OF `next` WAS WRONG ───────────
 * `bot-onboarding.ts` originally described the next step as a pure DESCRIPTOR — step,
 * required, skippable, field, kind — on the stated grounds that *"the sentence the customer
 * reads is the automation layer's to write, in the customer's own language"*.
 *
 * **That premise is false and was already known to be false.** The automation layer has no
 * copy table and no translator; what it can do is relay a string. It is the same premise
 * `bot-error-copy.ts` was written to correct for failures — and leaving it standing on the
 * SUCCESS path produced exactly the reported symptom: a Telegram sender is told
 * `next.step: 'phone'` and there is nothing to send them. A response that says what is
 * needed and cannot say it to the person needing it is only half an answer.
 *
 * So the rule is now uniform across this surface: **every response, success or failure,
 * carries a customer-ready string.** Errors carry `error.customerMessage`; prompts carry
 * `onboarding.next.prompt`.
 *
 * ── `requestContact` IS AN EXISTING PLATFORM CONVENTION, NOT A NEW ONE ───────
 * `/login` and `/reset-password` already answer a Telegram first contact with
 * `{ message, requestContact: true }`, and `api-doc/auth/magic-login.md` already tells n8n
 * to attach a `request_contact` keyboard when it sees that marker — so the handler exists on
 * the automation side. Reusing the exact key means the Telegram phone step needs no new n8n
 * branch. Inventing `ui: { keyboard: 'contact' }` here would have been a second spelling of
 * one instruction.
 *
 * It is **present only where it applies and absent — not `false` — everywhere else**, which
 * is the convention `LoginCommandResult.requestContact` documents: a client branches on
 * presence.
 *
 * ── WHAT THE COPY MAY AND MAY NOT DO ────────────────────────────────────────
 * It is written for a chat window: short, second person, no field names, no internal
 * concepts, no error codes.
 *
 * ⚠ **It also does not describe the interface**, and this paragraph used to say the
 * opposite: *"A skippable step SAYS SO in its own sentence — the customer cannot see
 * `skippable: true`, and a question they do not know they may decline is not really
 * optional."* The observation stands; the remedy was wrong, because it made the customer
 * TYPE a magic word in their own language. A skippable step now ships a **Skip button**
 * (see the `PROMPTS.email` note and `bot-action-id.ts`), so the sentence goes back to being
 * a plain question and the interface explains itself.
 *
 * ⚠ It must never name the platform, a shop or a product. This is the one prompt set shared
 * by every conversation on the platform, and a sentence that mentions a specific store is
 * wrong in most of them.
 */

/** One sentence per supported language. */
type Copy = Record<BotCopyLanguage, string>;

/**
 * The published legal documents — stable keys on the public bucket; an update overwrites the
 * object and the URL never changes. The `.html` is the canonical link: a chat client's
 * in-app browser renders it, where a PDF would download.
 */
function legalUrl(doc: 'terms-of-service' | 'privacy-policy', lang: 'en' | 'fr'): string {
    return `https://cdn.wi-mall.com/legal/${doc}-${lang}.html`;
}

/**
 * ⚠ **The phone prompt is CHANNEL-SPECIFIC and the WhatsApp half is nearly unreachable.**
 *
 * On WhatsApp the sender id IS the number, so the step is `provided` before anybody could be
 * asked — the only way to reach that copy is a legacy account whose `users` row carries no
 * `login_phone` at all. It is written honestly for that case (asking them to type it) rather
 * than left to fall back to the Telegram wording, which would tell them to tap a button no
 * WhatsApp client renders.
 */
const PHONE_TELEGRAM: Copy = {
    en: 'First, I need your phone number so I can set up your account. Tap the button below to share it.',
    fr: "D'abord, j'ai besoin de votre numéro de téléphone pour créer votre compte. Appuyez sur le bouton ci-dessous pour le partager.",
    pt: 'Primeiro, preciso do seu número de telefone para criar a sua conta. Toque no botão abaixo para partilhá-lo.',
    es: 'Primero necesito tu número de teléfono para crear tu cuenta. Toca el botón de abajo para compartirlo.',
    ar: 'أولًا، أحتاج إلى رقم هاتفك لإنشاء حسابك. اضغط على الزر أدناه لمشاركته.',
};

const PHONE_TYPED: Copy = {
    en: "First, what's your phone number? Send it with the country code, like +237600000000.",
    fr: "D'abord, quel est votre numéro de téléphone ? Envoyez-le avec l'indicatif du pays, par exemple +237600000000.",
    pt: 'Primeiro, qual é o seu número de telefone? Envie-o com o indicativo do país, por exemplo +237600000000.',
    es: 'Primero, ¿cuál es tu número de teléfono? Envíalo con el código del país, por ejemplo +237600000000.',
    ar: 'أولًا، ما هو رقم هاتفك؟ أرسله مع رمز الدولة، مثل ‎+237600000000.',
};

const PROMPTS: Readonly<Record<Exclude<BotOnboardingStep, 'phone'>, Copy>> = Object.freeze({
    /**
     * The FIRST question a new account is asked (owner, 2026-10-02). Its answer is the picker
     * `onboardingReplyIntent` draws — English and Français only (`CHAT_LANGUAGES`).
     *
     * ⚠ **Not sent in one language: `onboardingPromptFor` sends the English AND French lines,
     * whatever the guess.** At this point the platform knows nothing reliable about the person
     * (WhatsApp sends no locale), and the owner's market is Cameroon — bilingual English/French
     * (owner, 2026-10-02: "just ask 2 languages, either French or English, so be the text").
     * The other three entries remain only so the table stays complete for the boot assert.
     */
    language: {
        en: 'Which language would you like me to use?',
        fr: 'Dans quelle langue voulez-vous que je vous écrive ?',
        pt: 'Em que idioma prefere que eu escreva?',
        es: '¿En qué idioma prefieres que te escriba?',
        ar: 'بأي لغة تفضّل أن أتواصل معك؟',
    },
    name: {
        en: "What name should I use for you? It's the name that goes on your deliveries.",
        fr: 'Quel nom dois-je utiliser pour vous ? C\'est celui qui apparaîtra sur vos livraisons.',
        pt: 'Que nome devo usar para si? É o nome que aparece nas suas entregas.',
        es: '¿Qué nombre debo usar para ti? Es el nombre que aparecerá en tus entregas.',
        ar: 'ما الاسم الذي أستخدمه لك؟ هذا هو الاسم الذي سيظهر على طلباتك.',
    },
    /**
     * ⚠ **A skippable step's copy DOES NOT mention skipping, and that REVERSES a rule this
     * file used to state.** It read: *"A skippable step SAYS SO in its own sentence — the
     * customer cannot see `skippable: true`, and a question they do not know they may
     * decline is not really optional."* The premise was right and the remedy was wrong.
     *
     * The old copy asked the customer to TYPE a magic word — *« passer »*, `saltar`,
     * `omitir`, `تخطٍّ`. That put a translation table somewhere on the path back (in the one
     * layer with no copy table), and put a quoted token inside an otherwise ordinary
     * sentence. The refusal is a **button** now (`skipActionId`), so the option is visible
     * without being explained, the label is translated for the human, and what comes back is
     * an untranslated machine token.
     *
     * The corollary, and it is the part to keep: **these sentences must stay QUESTIONS.** A
     * sentence describing the interface — "tap Skip if you would rather not" — re-creates
     * the problem one layer up, and is wrong on any channel that draws the control
     * differently or cannot draw it at all.
     */
    email: {
        en: 'Would you like to add an email address? Send it here.',
        fr: "Vous voulez ajouter une adresse e-mail ? Envoyez-la ici.",
        pt: 'Quer adicionar um endereço de e-mail? Envie-o aqui.',
        es: '¿Quieres añadir un correo electrónico? Envíalo aquí.',
        ar: 'هل تودّ إضافة بريد إلكتروني؟ أرسله هنا.',
    },
    /**
     * ⚠ Not "last one" any more — `terms` follows it for every new account. An account whose
     * checklist predates `terms` also reads this, so the wording is true for both.
     */
    address: {
        en: 'Almost done: where should I deliver to? Tap the button to send your location, or type a street and city.',
        fr: "On y est presque : où dois-je vous livrer ? Appuyez sur le bouton pour envoyer votre position, ou tapez une rue et une ville.",
        pt: 'Quase a terminar: onde devo entregar? Toque no botão para enviar a sua localização, ou escreva uma rua e cidade.',
        es: 'Ya casi terminamos: ¿dónde te entrego? Toca el botón para enviar tu ubicación, o escribe una calle y ciudad.',
        ar: 'اقتربنا من الانتهاء: إلى أين أوصل طلبك؟ اضغط على الزر لإرسال موقعك، أو اكتب اسم شارع ومدينة.',
    },
    /**
     * The consent step. A QUESTION, like every prompt here, answered by the one Accept button
     * `onboardingReplyIntent` draws (`yes:tos`). The links are the published documents
     * (`legal/` on the public bucket). They exist in English and French only, so pt/es/ar link
     * the English pair — see `legalUrl`.
     */
    terms: {
        en: `Last step: do you agree to our Terms of Service and Privacy Policy?\n\nTerms: ${legalUrl('terms-of-service', 'en')}\nPrivacy: ${legalUrl('privacy-policy', 'en')}`,
        fr: `Dernière étape : acceptez-vous nos Conditions d'utilisation et notre Politique de confidentialité ?\n\nConditions : ${legalUrl('terms-of-service', 'fr')}\nConfidentialité : ${legalUrl('privacy-policy', 'fr')}`,
        pt: `Último passo: aceita os nossos Termos de Serviço e a nossa Política de Privacidade?\n\nTermos: ${legalUrl('terms-of-service', 'en')}\nPrivacidade: ${legalUrl('privacy-policy', 'en')}`,
        es: `Último paso: ¿aceptas nuestros Términos de Servicio y nuestra Política de Privacidad?\n\nTérminos: ${legalUrl('terms-of-service', 'en')}\nPrivacidad: ${legalUrl('privacy-policy', 'en')}`,
        ar: `الخطوة الأخيرة: هل توافق على شروط الخدمة وسياسة الخصوصية؟\n\nالشروط: ${legalUrl('terms-of-service', 'en')}\nالخصوصية: ${legalUrl('privacy-policy', 'en')}`,
    },
});

/**
 * The lead on the FIRST reply a new customer gets (owner, 2026-10-02): tell them, before the
 * first setup question, that setup comes first and their request has not been forgotten.
 *
 * ⚠ **"Your message" is a promise the automation layer keeps, not this service.** n8n holds the
 * first message (`wi-mall:firstmsg:<channel>:<externalId>`) and answers it once the checklist is
 * finished. If that carry is ever removed, this sentence becomes untrue and must change with it.
 *
 * ⚠ It never names the platform, for the reason the file header gives.
 */
const ONBOARDING_INTRO: Copy = {
    en: "Hi! Before I can help with your request, I need to set up your account. It only takes a minute, and I'll come back to your message as soon as we're done.",
    fr: "Bonjour ! Avant de pouvoir répondre à votre demande, je dois créer votre compte. Ça ne prend qu'une minute, et je reviens à votre message dès que c'est fait.",
    pt: 'Olá! Antes de poder ajudar com o seu pedido, preciso de criar a sua conta. Leva só um minuto, e volto à sua mensagem assim que terminarmos.',
    es: '¡Hola! Antes de poder ayudarte con tu solicitud, necesito crear tu cuenta. Solo toma un minuto, y volveré a tu mensaje en cuanto terminemos.',
    ar: 'مرحبًا! قبل أن أتمكن من مساعدتك في طلبك، أحتاج إلى إنشاء حسابك. لن يستغرق ذلك سوى دقيقة، وسأعود إلى رسالتك فور الانتهاء.',
};

/**
 * The first-contact lead. Prepended by the identity controller, never alone.
 *
 * ⚠ **In BOTH English and French when the question it leads is the language question** — the
 * person has not chosen yet, so writing the lead in one guessed language would defeat the
 * question underneath it. Once a language is known (Telegram's contact turn), it is one line.
 */
export function onboardingIntroFor(
    language: string | null | undefined,
    step?: BotOnboardingStep,
): string {
    if (step === 'language') return `${ONBOARDING_INTRO.en}\n\n${ONBOARDING_INTRO.fr}`;
    const lang = toBotCopyLanguage(language);
    return ONBOARDING_INTRO[lang] ?? ONBOARDING_INTRO.en;
}

/** What a caller needs in order to actually ASK for a step. */
export interface BotOnboardingPrompt {
    /** The verbatim text to relay. Never empty. */
    prompt: string;
    /**
     * Attach a Telegram `request_contact` keyboard to this reply.
     *
     * Present only on the Telegram phone step. **Absent, not `false`, everywhere else** —
     * the same convention `LoginCommandResult.requestContact` documents, so a client
     * branches on presence and an older handler that does not know the key is unaffected.
     */
    requestContact?: true;
    /**
     * Attach a location-request control to this reply.
     *
     * Present only on the address step, on **both** channels — Telegram draws a
     * `request_location` keyboard button, WhatsApp a `location_request_message`. Absent, not
     * `false`, everywhere else, exactly as `requestContact` is.
     *
     * ⚠ **It does not mean the customer MUST pin.** Typing an address still works and still
     * goes through `/geo/search`; the pin is the shortcut, and the prompt offers both.
     */
    requestLocation?: true;
    /**
     * The exact string a Telegram Skip **keyboard** button will send back, in the customer's
     * language. Present only when the step is skippable AND the control is a reply keyboard.
     *
     * ⚠ **This is handed over precisely so the automation layer does not need a copy table.**
     * A reply-keyboard press arrives as an ordinary text message — Telegram's `reply_markup`
     * is a union, so a turn asking for a location cannot also carry an inline keyboard with a
     * machine token. Comparing the inbound text to THIS string is an equality check against a
     * value the caller was just given; it is not the five-spellings-of-"skip" table §14.6
     * abolished, which lived in the layer that has no copy at all.
     */
    skipLabel?: string;
}

/**
 * The prompt for one step, on one channel, in one language.
 *
 * Falls back to English on a language with no entry, and never to the step name: a customer
 * shown the word `address` has been shown an internal identifier, which is the failure this
 * whole file exists to prevent.
 */
export function onboardingPromptFor(
    step: BotOnboardingStep,
    channel: MessagingChannel,
    language: string | null | undefined,
): BotOnboardingPrompt {
    const lang = toBotCopyLanguage(language);

    if (step === 'phone') {
        // Telegram is the only channel with a verified-contact mechanism, and it is the only
        // channel on which this step is normally pending at all.
        //
        // ⭐ English AND French, whatever the guess (owner, 2026-10-26): the phone comes BEFORE the
        // language question, so nobody knows yet which one the customer reads — see
        // `bilingual-copy.ts`. `lang` is no longer read for this step.
        if (channel === 'telegram') {
            return { prompt: bilingualText(PHONE_TELEGRAM), requestContact: true };
        }
        return { prompt: bilingualText(PHONE_TYPED) };
    }

    const copy = PROMPTS[step];
    const prompt = copy[lang] ?? copy.en;

    if (step === 'language') {
        // Both lines, whatever the guess — see the ⚠ on `PROMPTS.language`.
        return { prompt: `${copy.en}\n${copy.fr}` };
    }

    if (step === 'address') {
        return {
            prompt,
            requestLocation: true,
            // ⚠ Telegram only. The location control there is a REPLY KEYBOARD, and Telegram's
            // `reply_markup` is a union — so the Skip a skippable step is entitled to cannot
            // be an inline button carrying a machine token, and has to be a second keyboard
            // button whose press arrives as this exact text. WhatsApp's
            // `location_request_message` admits no second button at all, so there is nothing
            // to name and the key is absent.
            ...(channel === 'telegram' && !isRequiredStep(step)
                ? { skipLabel: botChrome('skipButton', language) }
                : {}),
        };
    }

    return { prompt };
}

/**
 * Refuse to boot on a missing prompt.
 *
 * A step added to `BOT_ONBOARDING_STEPS` with no copy here would produce a `next` the caller
 * cannot voice — the reported symptom, arriving again by a different door. Covering the step
 * list rather than this file's own keys is what makes that impossible: the assert is driven
 * by the checklist, so the checklist is what it fails on.
 *
 * A bare `Error` — this runs before any request exists, beside the other boot assertions.
 */
export function assertBotOnboardingCopyComplete(): void {
    const gaps: string[] = [];

    for (const { step } of BOT_ONBOARDING_STEPS) {
        for (const lang of BOT_COPY_LANGUAGES) {
            for (const channel of ['whatsapp', 'telegram'] as const) {
                const { prompt } = onboardingPromptFor(step, channel, lang);
                if (typeof prompt !== 'string' || prompt.trim().length === 0) {
                    gaps.push(`${step}/${channel}:${lang}`);
                }
            }
        }
    }

    if (gaps.length > 0) {
        // eslint-disable-next-line no-restricted-syntax -- boot assertion, no request in flight
        throw new Error(
            `[BotSurface] onboarding prompt copy is missing: ${gaps.join(', ')}`,
        );
    }
}

/**
 * ⚠ Exported for `test:bot-surface`, which asserts a skippable step's copy does **NOT**
 * mention skipping — the one property of this table a reader cannot check from the types.
 *
 * That assertion is INVERTED from what it used to be, and the inversion is the point: the
 * old copy taught the customer a magic word to type, so the test insisted on finding it.
 * The refusal is a button now, so finding that word again would mean somebody had put the
 * interface back into the prose.
 */
/** ⚠ Exported for `test:house-voice`, which scans every customer sentence here in all five languages. */
export const __ONBOARDING_COPY: Readonly<Record<string, Copy>> = Object.freeze({
    phoneTelegram: PHONE_TELEGRAM,
    phoneTyped: PHONE_TYPED,
    intro: ONBOARDING_INTRO,
    ...PROMPTS,
});

export const __SKIPPABLE_STEPS: readonly BotOnboardingStep[] = Object.freeze(
    BOT_ONBOARDING_STEPS.filter(({ step }) => !isRequiredStep(step)).map(({ step }) => step),
);
