-- 0018: give the anonymous (public) role the table-level SELECT privilege that the published-content RLS policies already assume.
-- ADDITIVE AND IDEMPOTENT. Run AFTER 0017. No table, column, policy or row is created, changed, dropped or rewritten.
--
-- Symptom this fixes (production server log):
--   [site] Supabase read failed; showing built-in website text
--   standards: permission denied for table vehicle_standards / faqs: ... table faqs / content: ... table site_content
-- "permission denied for table X" (SQLSTATE 42501) is a missing table PRIVILEGE (GRANT), not row-level security: a row hidden by RLS
-- comes back as an empty result, never as an error. Migration 0002 enabled RLS and created the "public read ..." SELECT policies, but
-- nothing in 0001-0017 ever GRANTed SELECT on these tables to anon/authenticated; it relied on the Supabase project's default
-- privileges. When those defaults do not cover a table, PostgREST refuses the query before any policy is evaluated.
--
-- Security model (unchanged, see 0002_rls.sql): the public can only READ published content. WHICH rows is still decided by the
-- existing policies, which this file does not touch: faqs / vehicle_standards / vehicles / vehicle_categories / hero_slides need
-- is_active, promotions need to be live, site_content hides group_name = 'Settings', vehicle_tier_assignments need an active vehicle
-- and an active tier. A GRANT only lets a role reach the policy; it does not widen what the policy allows.
--
-- This migration deliberately:
--   * grants SELECT only (never INSERT / UPDATE / DELETE / TRUNCATE) and never uses ALL or PUBLIC;
--   * additionally revokes every write-type privilege from anon on these tables (defence in depth, same idea as 0017). RLS already
--     rejects anon writes because there is no anon write policy;
--   * leaves RLS enabled everywhere and does not touch the service-role key (it bypasses RLS and is server-only);
--   * leaves vehicle_tiers alone: 0015 already manages its COLUMN-level grants so fixed_price_cents stays private;
--   * does not change what signed-in admins can write: admin writes keep going through the server routes (service role) after the
--     is_admin() check, and the existing "admin full access" policies still apply to the authenticated role.
--
-- DO NOT run this automatically in production. Apply it manually in the Supabase SQL editor, then reload the site.
-- Rollback (only if you know you need it): revoke select on public.<table> from anon;   -- the public site then falls back to built-in text.

do $$
declare t text;
begin
  foreach t in array array[
    'faqs', 'vehicle_standards', 'site_content', 'promotions',                      -- read by getSiteData() with the anon key
    'vehicle_categories', 'vehicles', 'vehicle_tier_assignments',                    -- public fleet cards (anon is the fallback client)
    'hero_settings', 'hero_slides']                                                  -- public hero slideshow (anon is the fallback client)
  loop
    if to_regclass(format('public.%I', t)) is null then
      raise notice 'skipped public.%: table does not exist (earlier migration not applied)', t;
      continue;
    end if;
    execute format('grant select on public.%I to anon, authenticated', t);
    execute format('revoke insert, update, delete, truncate, references, trigger on public.%I from anon', t);
  end loop;
end $$;
