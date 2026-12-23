-- Complimentary ride preferences saved with each booking. Additive only: no existing column, row, policy or grant is changed.
-- Existing bookings receive the defaults (no preference, off, off). These columns never affect pricing or payment.
-- Run this BEFORE deploying the matching application code.
alter table public.bookings
  add column if not exists ride_temperature text not null default 'none' check (ride_temperature in ('none', 'cool', 'warm')),
  add column if not exists quiet_ride boolean not null default false,
  add column if not exists help_with_bags boolean not null default false;
