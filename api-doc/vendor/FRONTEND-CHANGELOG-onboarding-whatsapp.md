# Onboarding starts by confirming the WhatsApp number

**2026-12-25 · for the vendor dashboard and app (vendor-dash) · not deployed yet · switched off on the server until the apps ship this screen.**

## Why

Many accounts stay `pending_verification` because nothing asks for the WhatsApp code during
onboarding. Confirming the number is what activates the account (with a name, which sign-up
already collects). The owner decided it becomes the first, compulsory step.

## What the backend now sends

`GET /api/vendor/onboarding/status` and `GET /api/vendor/profile/completion-status` carry:

```json
"phoneVerification": { "required": true, "verified": false }
```

| Field | Meaning |
|---|---|
| `required` | show the WhatsApp screen now, before the step in `currentStep` / `onboardingStep` |
| `verified` | the number is confirmed |

While `required` is `true`, the four `PUT /api/vendor/onboarding/*` steps, and `POST /api/vendor/listings/:id/submit` for a service provider answer `422 ONBOARDING_PHONE_UNVERIFIED`.
The step numbers do not change, and an account that finished onboarding is never sent back.

**Service providers** (`vendorKind: "provider"`) have no onboarding steps. Show them the same screen after sign-up, and again if submitting a listing is refused with the code below. They get `required: true` even though `currentStep` is `0`.

⚠ `required` is always `false` while the server switch is off. **Show the screen when
`verified` is `false` and onboarding is not finished**, whatever `required` says: that way it
works from the day the app ships. Until the switch is on, a failed send must not block the user,
so offer "Later" when `required` is `false`, and no "Later" when it is `true`.

## The screen

1. Show the number (`GET /api/me/phone/verify` → `phoneMasked`) and a "Send code" button.
2. `POST /api/me/phone/verify/request`, no body. The code arrives on WhatsApp.
3. Six-digit field → `POST /api/me/phone/verify/confirm` with `{ "code": "123456" }`.
4. On success, read the status again and go on to step 1.
5. "Wrong number?" → `PATCH /api/me/phone` with the new number, then request a code again. It goes
   to the new number, and confirming it also changes the sign-in number.

Refusals, the 60-second resend wait and the attempts left:
[me/phone-verification.md](../me/phone-verification.md#refusals).

## Prompt for the app

> Add a "Confirm your WhatsApp number" screen as the first part of onboarding, following
> `api-doc/vendor/FRONTEND-CHANGELOG-onboarding-whatsapp.md`. Reuse `src/services/phone-verification.service.ts`, already used by `ContactDetailsSection.tsx`; do not write a second
> client. Show it when `phoneVerification.verified` is false and onboarding is not finished (for a service provider: whenever it is false). Offer
> "Later" only when `phoneVerification.required` is false. Treat a missing `phoneVerification` as
> an older server and skip the screen. Handle `422 ONBOARDING_PHONE_UNVERIFIED` from any step by
> opening this screen. Include "Wrong number?", the resend countdown from
> `details.retryAfterSeconds` and `details.attemptsLeft`. Add the copy in every language the app
> supports, plus tests.
