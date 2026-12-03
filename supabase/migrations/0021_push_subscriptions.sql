-- Native Web Push: one row per admin browser/device subscription.
-- Narrow on purpose: no existing table or policy is changed. Event de-duplication needs no new table because every
-- admin alert already has a UNIQUE dedupe_key (admin_notifications); a push is sent only when that insert succeeds.
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique check (char_length(endpoint) <= 2048),
  p256dh text not null check (char_length(p256dh) <= 200),
  auth text not null check (char_length(auth) <= 100),
  user_agent text check (user_agent is null or char_length(user_agent) <= 200),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions(user_id);

alter table public.push_subscriptions enable row level security;
-- An admin can only ever see or change their own subscriptions. The server (service role) does the sending.
drop policy if exists "own push subscriptions" on public.push_subscriptions;
create policy "own push subscriptions" on public.push_subscriptions for all to authenticated
  using (user_id = auth.uid() and public.is_admin()) with check (user_id = auth.uid() and public.is_admin());
-- Subscription keys are secrets: nothing public.
revoke all on public.push_subscriptions from anon;
