-- 0020: admin approval charges the customer's saved card off-session (one-time, per-booking amount; NOT a subscription).
-- ADDITIVE AND IDEMPOTENT. Run AFTER 0019. Nothing is dropped, reset or rewritten; existing bookings and payments keep their data.
-- Never stores card numbers or CVCs: only Stripe object ids, the consent record and non-sensitive payment metadata.
--
-- DO NOT run this automatically in production. Apply it manually in the Supabase SQL editor BEFORE deploying the matching code.

-- 1. Bookings: the customer's recorded authorization to charge the saved card after admin approval.
--    Only a booking with a charge_consent_version equal to the application's current version is ever charged automatically on approval.
--    Bookings whose card was saved before this migration (old wording: "you will be asked to confirm") have these columns NULL and keep the
--    existing "customer confirms on their booking page" flow. They are never charged automatically.
alter table public.bookings
  add column if not exists charge_consent_at timestamptz,       -- when the customer ticked the auto-charge authorization at card setup
  add column if not exists charge_consent_text text,            -- the exact wording shown (includes the booking total and the terms link)
  add column if not exists charge_consent_version text;         -- wording version, e.g. 'auto-charge-v1'

-- 2. Payments: how a saved-card charge was made and why it failed.
alter table public.payments
  add column if not exists off_session boolean not null default false,  -- true = charged by the server after admin approval (customer not present)
  add column if not exists failure_code text;                           -- Stripe's code/decline_code (for example 'authentication_required', 'insufficient_funds')

-- No new status values are needed (processing / requires_action / failed / paid already exist), and the one-live-attempt-per-booking unique
-- index from 0016 (payments_one_live_saved_card_attempt) already prevents a second concurrent charge attempt for a booking.

-- EXISTING DATA
--  * Existing bookings and payments are untouched (new columns default to NULL / false).
--  * Stripe webhook: no new event types are required beyond those already added for 0016
--    (setup_intent.succeeded, payment_intent.processing, payment_intent.requires_action, payment_intent.payment_failed,
--    payment_intent.canceled, payment_intent.succeeded).
