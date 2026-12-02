# Admin-approved, off-session charge of the saved card

One-time charge per booking (never a subscription). The amount is the booking's frozen, server-calculated total (tier price + trip estimate + selected add-ons).

## Flow
1. Booking: customer saves a card (existing SetupIntent flow) and ticks the auto-charge authorization. The server stores the wording (with the booking total), a timestamp and a version (`bookings.charge_consent_*`).
2. Admin Approve: the approval is recorded first. If the booking has a current-version authorization, Stripe is available and an amount is due, the server creates and confirms a PaymentIntent (`customer`, `payment_method`, `confirm=true`, `off_session=true`, idempotency key `charge-<payment id>`).
3. Paid/confirmed ONLY from Stripe's verified result (API reply or signed webhook) via `recordPaid`. The confirmation e-mail is sent there, once.
4. Declined / insufficient funds / authentication required: recorded (`payments.failure_code`), admin alerted, customer e-mailed once ("payment needs attention", nothing charged, not confirmed). Recovery: the customer's own booking page (existing customer-present flow, supports 3-D Secure). Admin can "Retry / re-check charge" (never while an attempt is live except to re-check it; refused when the bank needs the customer; max 3 automatic attempts).
5. Bookings whose card was saved before this change (no authorization) are never auto-charged; they keep the "customer confirms" flow.

## Migration (required)
`supabase/migrations/0020_auto_charge_on_approval.sql` — additive (3 booking columns, 2 payment columns). Run it manually BEFORE deploying the code.

## Deploy / test
- No new env vars. Stripe webhook events needed are the same as 0016 (`payment_intent.succeeded/processing/requires_action/payment_failed/canceled`, `setup_intent.succeeded`).
- Turn OFF Stripe's own customer receipt e-mails if you do not want two receipts (we send none via Stripe: `receipt_email` is not set).
- Test mode only: use a Stripe TEST key and test cards: `4242 4242 4242 4242` (success), `4000 0000 0000 0341` (attaches, then charge declines), `4000 0025 0000 3155` / `4000 0027 6000 3184` (authentication required), `4000 0000 0000 9995` (insufficient funds). Save the card with the authorization ticked, approve in admin, and watch the Stripe dashboard, the booking page in admin, and the two e-mails.
- Tests: `npm test` (377 pass). They use a Stripe mock: they prove the application logic, NOT live Stripe behavior.
