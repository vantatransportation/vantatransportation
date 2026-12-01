# Saved-card SetupIntent: `payment_method_types` no longer supported (HTTP 400)

## Root cause (confirmed by the production diagnostic)
`POST /v1/setup_intents` returned 400 `invalid_request_error`: "The payment_method_types parameter is no longer supported. Payment methods are now managed from your Dashboard settings."
`createSetupIntent()` in `src/lib/stripe.ts` sent `payment_method_types[0]=card`. Stripe removed that writable parameter from SetupIntents and PaymentIntents
(error code `payment_method_types_no_longer_supported`) and the `paymentMethodTypes` option from Stripe.js Elements:
- https://docs.stripe.com/changelog/dahlia/2026-08-26/removes-payment-method-types-parameter-from-payment-intents-setup-intents
- https://docs.stripe.com/changelog/endive/2026-09-30/remove-elements-deferred-intent-payment-method-types

The same parameter was also sent by the saved-card charge (`createSavedCardCharge`) and by the browser form (`CardSetupStep`), so those were fixed too: the charge would have failed the same way right after a successful setup.

Second finding: `idempotentReplayed: true`. The key was `setup-<booking>-first` for every attempt of a booking with no stored SetupIntent (a failed creation stores nothing). Stripe keeps the stored result of a key for 24 h
and replays it, so the rejected request was answered again; and once the body changes (this fix) the old key would give `idempotency_error` (a 400 with no `code`, logged as `http_400`).
Without a key change, bookings that already failed would have kept failing for up to 24 h after deployment.

## Changed
- `src/lib/stripe.ts`: new `setupIntentParams()` (no `payment_method_types`; customer, `usage=off_session`, `metadata[booking_id]`, description unchanged); new `idempotencyKeyFor()` appends a short hash of the request body to the key
  (same body = same key = safe retry and no duplicate SetupIntent; changed body = new key); `createSavedCardCharge()` no longer sends `payment_method_types` (the saved card is named via `payment_method`); `type` added to the SetupIntent's payment method typing.
- `src/lib/saved-card.ts`: `finalizeCardSetup()` refuses a saved payment method whose `type` is not `card` (availability is now Dashboard-managed, this workflow saves cards only). Nothing else changed.
- `src/components/CardSetupStep.tsx`: `paymentMethodTypes: ["card"]` -> `allowedPaymentMethodTypes: ["card"]`. Client-secret handling and `confirmSetup` are unchanged.
- `tests/workflow.test.ts`: the Stripe mock now behaves like Stripe (400 on `payment_method_types`; `idempotency_error` for a key reused with different parameters); new end-to-end test.
- `tests/setup-intent-params.test.ts` (new, 7 tests): request shape, charge shape, key stability/change, retry after network failure, recovery from the pre-fix cached failure, error visibility, and a source guard against reintroducing the parameter.

## Not changed
Pricing, PayPal, booking statuses, admin approval/charge workflow, RLS, webhooks, the Stripe API version (no `Stripe-Version` header is sent; the account default applies), Dashboard settings.

## Before / after deploying
1. Stripe Dashboard (live AND test mode, same account as the keys): Settings -> Payment methods -> confirm **Cards** is on for the payment method configuration used by this account. Do not rely on code to change it.
2. Deploy. No migration, no new environment variable.
3. Safe check: Stripe **test mode** keys (or a test booking) with card 4242 4242 4242 4242: the card form appears, "Save my card" succeeds, the booking shows the saved card, nothing is charged. Then in the live Dashboard -> Developers -> Logs, `POST /v1/setup_intents` should be 200.
4. If it still fails, the log line `[card] setup intent failed {...}` has the Stripe `code`, `param`, `message`, `requestId`.
5. Deterministic failures are replayed by Stripe for 24 h per key (same body). That is intended: it prevents duplicates; a corrected request gets a new key.
