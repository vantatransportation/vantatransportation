-- 0017: "Join Our Fleet" driver/vehicle applications.
-- ADDITIVE AND IDEMPOTENT. Run AFTER 0016. Creates one new table; nothing existing is altered, dropped or rewritten.
--
-- An application is only an expression of interest. It is NEVER a driver record: nothing here touches the drivers table,
-- creates an auth user, or grants dashboard access. Driver onboarding stays a separate, deliberate admin action.
--
-- Security model (same as the other public forms, see 0002_rls.sql):
--   * Row Level Security is ON and the ONLY policy is "admin full access" (public.is_admin()).
--   * There are deliberately NO anon/public policies, so visitors cannot list, read, update or delete applications.
--   * The public form is written by the server route /api/fleet-applications using the service-role key (bypasses RLS)
--     after server-side validation, rate limiting and spam checks.
--
-- Email delivery is tracked in the existing notification_logs table (entity_type = 'fleet_application'), which already
-- records status/attempts/errors, de-duplicates by dedupe_key and can be retried from Admin > Notifications.
--
-- DO NOT run this automatically in production. Apply it manually in the Supabase SQL editor BEFORE deploying the matching code.

create table if not exists public.fleet_applications (
  id uuid primary key default gen_random_uuid(),
  first_name text not null check (char_length(first_name) between 1 and 60),
  last_name text not null check (char_length(last_name) between 1 and 60),
  phone text not null check (char_length(phone) between 7 and 30),
  email text not null check (char_length(email) between 5 and 254),
  vehicle_make text not null check (char_length(vehicle_make) between 1 and 60),
  vehicle_model text not null check (char_length(vehicle_model) between 1 and 60),
  city text not null check (char_length(city) between 2 and 80),
  state text not null check (char_length(state) between 2 and 50),
  zip_code text check (zip_code is null or char_length(zip_code) between 3 and 12),
  message text check (message is null or char_length(message) <= 2000),
  status text not null default 'new' check (status in ('new','reviewing','contacted','accepted','rejected','archived')),
  admin_notes text check (admin_notes is null or char_length(admin_notes) <= 4000),
  -- Random per-form-load id sent by the browser. A retried or double-clicked submit hits this unique index and is
  -- treated as the same application (no duplicate row, no duplicate emails). The same email may still apply again
  -- later with a new form: there is deliberately NO unique rule on email.
  submission_token text unique,
  status_changed_at timestamptz,
  status_changed_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists fleet_applications_created_idx on public.fleet_applications(created_at desc);
create index if not exists fleet_applications_status_idx on public.fleet_applications(status, created_at desc);
create index if not exists fleet_applications_email_idx on public.fleet_applications(lower(email));

drop trigger if exists set_updated_at on public.fleet_applications;
create trigger set_updated_at before update on public.fleet_applications
  for each row execute function public.set_updated_at();

alter table public.fleet_applications enable row level security;
drop policy if exists "admin full access" on public.fleet_applications;
create policy "admin full access" on public.fleet_applications
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- Defence in depth: the anonymous role gets no table privileges at all (RLS already denies it).
revoke all on public.fleet_applications from anon;
