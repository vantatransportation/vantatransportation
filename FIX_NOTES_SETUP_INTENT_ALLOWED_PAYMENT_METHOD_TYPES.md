# Saved-card: Elements / SetupIntent payment-method mismatch

Error seen after the `payment_method_types` fix:
`Payment details were collected through Stripe Elements using allowed_payment_method_types cannot be confirmed through the API configured with automatic payment methods or payment_method_types.`

## Root cause
1. The previous fix removed `payment_method_types` from the server request but sent NO replacement, so Stripe created the SetupIntent with **automatic (Dashboard-managed) payment methods**. The browser, meanwhile, created Elements with
   `allowedPaymentMethodTypes: ["card"]`. Stripe refuses to confirm allowlist-Elements against an automatic-methods SetupIntent. Both sides must use the same explicit allowlist.
2. Stale reuse: `startCardSetup()` reuses the booking's stored unfinished SetupIntent. Every SetupIntent created since the previous deploy has the automatic configuration, so they would have been handed back to the form and kept failing.
   (A related edge: if another request won the claim and its SetupIntent could not be read, the code returned the client secret of a SetupIntent that was not the stored one.)

## Verified against Stripe docs
- `allowed_payment_method_types` exists on SetupIntent create, added in API version **2026-07-29.dahlia**; it is mutually exclusive with `payment_method_types`, `excluded_payment_method_types`, `automatic_payment_methods` and `payment_method_configuration`.
  https://docs.stripe.com/api/setup_intents/create , https://docs.stripe.com/changelog/dahlia/2026-07-29/allowed-payment-method-types-parameter
- Elements: `paymentMethodTypes` removed, `allowedPaymentMethodTypes` is the replacement. https://docs.stripe.com/changelog/endive/2026-09-30/remove-elements-deferred-intent-payment-method-types
- The project calls the REST API directly (no Stripe SDK is installed) and sends no `Stripe-Version`, so the ACCOUNT's default API version decides. It must be 2026-07-29.dahlia or later (see deployment).

## Changed
- `src/lib/stripe-client.ts`: `SETUP_PAYMENT_METHOD_TYPES = ["card"]` and `setupElementsOptions(currency)`: the single definition used by browser AND server.
- `src/components/CardSetupStep.tsx`: Elements are created from `setupElementsOptions(currency)` (same options as before: setup mode, off_session, `allowedPaymentMethodTypes: ["card"]`).
- `src/lib/stripe.ts`: SetupIntent body now has `allowed_payment_method_types[0]=card` and `metadata[pm_config]=allowed-card-v1`; still no `payment_method_types`, no `automatic_payment_methods`. The idempotency key still includes a hash of the body, so the corrected body gets a new key.
  New optional env `STRIPE_API_VERSION` (well-formed value only) sent as `Stripe-Version`; unset = unchanged behaviour.
- `src/lib/saved-card.ts`: a stored SetupIntent is reused only if it carries `pm_config=allowed-card-v1`; older ones are replaced (the booking is re-pointed to the new one with the existing conditional update). No client secret is returned for a SetupIntent that is not the stored one.
- Tests: `tests/setup-intent-params.test.ts` (request shape, frontend/backend match, API-version header, idempotency keys, source guards), `tests/workflow.test.ts` (mock now enforces Stripe's rules incl. the exact confirm error; stale-SetupIntent recovery end to end).

## Not changed
Saved-card charge (`createSavedCardCharge`): it names the saved card via `payment_method`, no Elements are involved, and it no longer sends `payment_method_types`. Admin approval / customer confirmation / charge flow, prices, fees, statuses, PayPal, webhooks, RLS, schema: untouched. No migration.
Orphaned old SetupIntents stay unconfirmed in Stripe; they hold nothing and expire/are harmless.

## Deploy
1. Stripe Workbench: confirm the account's API version is **2026-07-29.dahlia or later** (the account already rejects `payment_method_types`, which suggests it is). If it is older either upgrade it, or set `STRIPE_API_VERSION=2026-07-29.dahlia` (affects all server requests, so test the admin charge flow in test mode first).
2. Dashboard (test and live): Cards enabled. Do not change anything else.
3. Deploy; no migration. Existing bookings with an old SetupIntent get a fresh one automatically the next time the card form is submitted.
4. Test mode: new booking -> card 4242 4242 4242 4242 -> "Save my card" succeeds, booking shows the saved card, no charge. Dashboard logs: `POST /v1/setup_intents` 200 with `allowed_payment_method_types`.
5. If the log still shows `Received unknown parameter: allowed_payment_method_types`, the account version is too old (step 1).
