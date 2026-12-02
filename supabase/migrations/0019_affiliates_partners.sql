-- 0019: Affiliates & Partners.
-- ADDITIVE AND IDEMPOTENT. Run AFTER 0018, BEFORE deploying the matching code. Nothing existing is dropped, rewritten, reset or deleted.
--
-- What it adds
--   1. public.partners: ONE unified table for approved third-party affiliates and partners (no separate affiliate table).
--        name (required, unique ignoring case and repeated spaces), notes (internal), is_active, created_at / updated_at (+ who).
--   2. public.bookings.partner_id: nullable foreign key to partners(id), ON DELETE RESTRICT, so a partner that was ever assigned to a
--      booking can never be deleted and history cannot be orphaned. Partners are deactivated, never deleted (the app has no delete).
--   3. Integrity rules enforced in the database itself (the service-role key bypasses RLS, but never bypasses constraints or triggers):
--        * bookings_partner_requires_partner_mode: partner_id may be set only while fulfilment_mode = 'partner'. Switching a booking to
--          'vanta' or 'review' therefore MUST clear partner_id, so a stale assignment can never misstate who is fulfilling a ride.
--        * enforce_active_booking_partner trigger: partner_id can only be set (or changed) to an ACTIVE partner. Re-saving a booking that
--          already points at a since-deactivated partner is allowed (the value is unchanged); assigning that partner to anything else is not.
--
-- What it keeps
--   * bookings.fulfilment_mode ('vanta' | 'partner' | 'review') and its meanings are untouched.
--   * bookings.partner_name (free text, migration 0004) is kept. It is the frozen name shown for older bookings that were assigned
--     before this migration and have no partner_id, and it is written alongside partner_id as a snapshot for new assignments.
--     No existing booking is modified by this file: every existing booking has partner_id NULL until an admin links one.
--
-- Security (same model as 0017 fleet_applications)
--   * Row Level Security is ON; the only policy is "admin full access" (public.is_admin(), role authenticated).
--   * The anon role gets no privileges at all. The browser never talks to this table: the admin pages and /api/admin/partners use the
--     server-side service-role client AFTER the admin session is verified (src/lib/admin/guard.ts). The service role gets
--     SELECT, INSERT and UPDATE only: no DELETE.
--   * Explicit GRANTs are included because Supabase no longer grants new tables implicitly (see 0018 for the symptom).
--
-- Rollback (only if nothing has been assigned yet; otherwise keep the tables):
--   drop trigger if exists enforce_active_booking_partner on public.bookings;
--   drop function if exists public.enforce_active_booking_partner();
--   alter table public.bookings drop constraint if exists bookings_partner_requires_partner_mode;
--   alter table public.bookings drop column if exists partner_id;
--   drop table if exists public.partners;

create table if not exists public.partners (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 2 and 120),
  notes text check (notes is null or char_length(notes) <= 2000),
  is_active boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Case-insensitive duplicate protection ("Acme Cars", "acme  cars" and "ACME CARS" are the same partner).
create unique index if not exists partners_name_unique on public.partners (lower(regexp_replace(btrim(name), '\s+', ' ', 'g')));
create index if not exists partners_active_idx on public.partners (is_active, lower(name));

drop trigger if exists set_updated_at on public.partners;
create trigger set_updated_at before update on public.partners
  for each row execute function public.set_updated_at();

alter table public.partners enable row level security;
drop policy if exists "admin full access" on public.partners;
create policy "admin full access" on public.partners
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

revoke all on public.partners from anon;
grant select, insert, update on public.partners to service_role;

-- Stable reference from a booking to the partner responsible for fulfilling it.
alter table public.bookings add column if not exists partner_id uuid references public.partners(id) on delete restrict;
create index if not exists bookings_partner_idx on public.bookings (partner_id) where partner_id is not null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'bookings_partner_requires_partner_mode' and conrelid = 'public.bookings'::regclass) then
    -- Safe on existing data: partner_id is NULL on every existing row.
    alter table public.bookings add constraint bookings_partner_requires_partner_mode
      check (partner_id is null or fulfilment_mode = 'partner');
  end if;
end $$;

create or replace function public.enforce_active_booking_partner() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.partner_id is not null and (tg_op = 'INSERT' or new.partner_id is distinct from old.partner_id) then
    -- FOR SHARE blocks a concurrent deactivation until this transaction ends, so a partner cannot be deactivated mid-assignment.
    perform 1 from public.partners p where p.id = new.partner_id and p.is_active for share;
    if not found then
      raise exception 'Partner is not active and cannot be assigned to a booking' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists enforce_active_booking_partner on public.bookings;
create trigger enforce_active_booking_partner
  before insert or update of partner_id on public.bookings
  for each row execute function public.enforce_active_booking_partner();
