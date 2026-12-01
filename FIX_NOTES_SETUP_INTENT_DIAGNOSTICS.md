# Saved-card SetupIntent: safe Stripe diagnostics (`[card] setup intent failed http_400`)

## The exact path
Browser `CardSetupStep.save()` -> `POST /api/bookings/card/setup` (`src/app/api/bookings/card/setup/route.ts`) -> `startCardSetup()` (`src/lib/saved-card.ts`)
-> `createCustomer()` (only if the booking has no `stripe_customer_id`) -> `createSetupIntent()` -> `POST https://api.stripe.com/v1/setup_intents` (`src/lib/stripe.ts`).
Parameters sent: `customer`, `payment_method_types[0]=card`, `usage=off_session`, `metadata[booking_id]`, `description`; header `Idempotency-Key: setup-<booking id>-<previous SetupIntent id | first>`.
Any Stripe failure there is returned to the browser as HTTP 502 `{error: "We could not open the secure card form..."}`, which `CardSetupStep` shows verbatim.

## Why the log said only `http_400`
`call()` in `stripe.ts` reduced every failure to `decline_code ?? code ?? http_<status>`. `http_400` therefore means: Stripe answered 400 and the error object had
NO `code` (or the body was not JSON). Stripe errors without a `code` include `idempotency_error` and some `invalid_request_error`s. The type, param, message and
request ID were thrown away, so the log cannot say which.

## Changed
- `src/lib/stripe.ts`: failures now carry `diag` (method, path with ids masked, HTTP status, Stripe `type`, `code`, `decline_code`, `param`, redacted `message`, `request-id`,
  `idempotent-replayed`, whether the body was JSON); `redact()`; `stripeKeyModes()` (key kinds/modes from public prefixes only); `logStripeFailure()`. `code` semantics are unchanged.
- `src/lib/saved-card.ts`: customer and SetupIntent failures log one JSON line via `logStripeFailure`; a SetupIntent without a client secret is logged with its id/status;
  `[card] key mode mismatch` is logged if Stripe's `livemode` disagrees with the publishable key's mode. Customer-facing text, statuses and flow are unchanged.
- `tests/stripe-diagnostics.test.ts` (7 tests).

## Read the new log line
`[card] setup intent failed {"bookingId":"...","step":"create_setup_intent","code":"http_400","stripe":{"status":400,"type":"...","code":...,"param":...,"message":"...","requestId":"req_..."},"keys":{"secret":"sk_live","publishable":"pk_live","modesMatch":true,...}}`
Cross-check `requestId` in Stripe Dashboard -> Developers -> Logs (or Workbench -> Logs): filter `POST /v1/setup_intents`, status 400.

## Not changed (deliberately)
Idempotency-key scheme, pricing, charging, RLS, webhooks, flow. No fix is applied until the logged `type`/`code`/`param`/`message` confirms the cause.
