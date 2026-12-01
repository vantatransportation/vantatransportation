-- 0018: give the public (anon) role READ-ONLY table privileges on the published website content tables.
--
-- Symptom (production log):
--   [site] Supabase read failed; showing built-in website text
--   standards: permission denied for table vehicle_standards / faqs: ... table faqs / content: ... table site_content
--
-- Cause: PostgreSQL checks TABLE privileges (GRANT) before Row Level Security. "permission denied for table X" (SQLSTATE 42501) means the
-- role has no GRANT at all on X; a role that has the GRANT but is filtered by RLS just gets zero rows and no error. The row policies in
-- 0002 / 0010 / 0011 ("public read active faqs" etc.) are correct, but no migration ever GRANTed anything: the project relied on Supabase's
-- implicit default privileges for the public schema, which Supabase has turned off for new projects (and is moving to explicit grants).
-- Without a grant the policies are never reached.
--
-- What this does (additive and idempotent; no row, table, column, policy or function is dropped, rewritten or deleted):
--   1. makes sure Row Level Security is ENABLED on each listed table (already true from 0002/0010/0011; repeated here because a SELECT grant
--      on a table without RLS would expose every row, including inactive FAQs and the hidden group_name = 'Settings' content rows);
--   2. revokes every privilege the anon role holds on those tables (a no-op where none exist), so the public role cannot write, truncate
--      or alter anything even if an older default privilege granted it;
--   3. grants SELECT only to anon and authenticated. Which rows they see is still decided by the existing policies:
--        faqs, vehicle_standards, vehicle_categories, vehicles, hero_slides ... active rows only
--        site_content .................................................... every row except group_name = 'Settings'
--        promotions ...................................................... active and inside its start/end window
--        vehicle_tier_assignments ........................................ links between an active vehicle and an active tier
--        hero_settings ................................................... the single settings row
--
-- Not touched on purpose:
--   * Writes. There are still no public INSERT/UPDATE/DELETE grants or policies. Admin writes go through the server-side service-role
--     client (src/lib/admin/guard.ts), unaffected by this file. "admin full access" policies (authenticated + is_admin()) are unchanged.
--   * vehicle_tiers: 0015 deliberately uses column-level grants to keep fixed_price_cents private. Do not re-grant it here.
--   * All booking, customer, payment, pricing and driver tables: they stay with no anon privileges.
--
-- Tables that do not exist yet (for example hero_* before 0011) are skipped, so the file is safe on any migration level.
-- Rollback (restores the broken behaviour; only if you know you need it):
--   revoke select on public.faqs, public.vehicle_standards, public.site_content from anon;

do $$
declare t text;
begin
  foreach t in array array[
    'faqs','vehicle_standards','site_content','promotions',
    'vehicle_categories','vehicles','vehicle_tier_assignments',
    'hero_settings','hero_slides']
  loop
    if to_regclass(format('public.%I', t)) is null then
      raise notice '0018: public.% does not exist, skipped', t;
      continue;
    end if;
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select on public.%I to anon, authenticated', t);
  end loop;
end $$;
