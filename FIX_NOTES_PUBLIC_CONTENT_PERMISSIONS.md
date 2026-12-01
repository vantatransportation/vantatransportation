# Fix: `permission denied for table vehicle_standards / faqs / site_content`

## Cause
`getSiteData()` (`src/lib/content.ts`) reads `vehicle_standards`, `faqs`, `site_content` (and `promotions`) with the **anonymous**
client (`getPublicClient()`, publishable key, subject to RLS). PostgreSQL checks the table **GRANT** before RLS, and
`permission denied for table X` (42501) means the `anon` role has no GRANT on X. The row policies in `0002_rls.sql`
("public read active faqs", ...) are correct but were never reached: no migration ever granted anything, because the schema relied on
Supabase's implicit default privileges for `public`, which Supabase has been switching off in favour of explicit grants.
(Whether your project lost them through that change or in some other way cannot be told from the repo; the migration fixes it either way.)

Other readers are not affected because they use the service-role client: admin routes, `loadPublicPolicies`/`getHelpline` (called with
`getAdminClient()` in `/`, `/book`, `/pay/[token]`), and the primary path of fleet, family and hero loaders. Their **anon fallbacks** hit the
same missing grant.

## Which client reads what
| Path | Tables | Client |
|---|---|---|
| `getSiteData` (home, FAQs, standards, copy) | `vehicle_standards`, `faqs`, `site_content`, `promotions` | anon (RLS) |
| `loadFleetData` | `vehicle_categories`, `vehicles`, tiers | service first, anon fallback |
| `loadFamilyContent` | `site_content` (6 keys) | service first, anon fallback |
| `loadHeroView` | `hero_settings`, `hero_slides` | service first, anon fallback |
| All `/api/admin/*` writes | all of the above | service-role behind `guard()` |

## Intended access model (from `0002_rls.sql`, `0010`, `0011`)
Public: read published rows only (active FAQs/standards/categories/vehicles/slides; `site_content` except `group_name = 'Settings'`;
live promotions). Writes: admin only, through the server's service-role client; `admin full access` RLS policies for `authenticated` + `is_admin()`.

## Fix (files changed)
- **NEW** `supabase/migrations/0018_public_content_read_grants.sql`: for `faqs, vehicle_standards, site_content, promotions,
  vehicle_categories, vehicles, vehicle_tier_assignments, hero_settings, hero_slides` it (1) re-enables RLS (no-op, safety net so the grant can
  never expose unfiltered rows), (2) `revoke all ... from anon`, (3) `grant select ... to anon, authenticated`. Tables that don't exist are skipped.
  Nothing is dropped, rewritten or deleted. `vehicle_tiers` (0015 column grants), bookings, customers, payments, pricing and drivers are untouched.
- `src/lib/content.ts`: a failed `promotions` read is now logged. It was silently treated as "no promotion", which hid the same problem.
- **NEW** `tests/public-content-permissions.test.ts` (12 tests).
- **NEW** this file.

Not changed: no code switch to the service-role key (it would bypass RLS and require re-implementing the visibility filters), no RLS
disabled, no unrestricted grants, no key exposed to the browser.

## Apply
1. Back up as usual. The migration changes no data.
2. Run `supabase/migrations/0018_public_content_read_grants.sql` once (Supabase SQL editor, or `supabase db push`). It is idempotent.
3. Redeploy is not required for the grant, but the home page is cached: trigger revalidation (save any item in Admin) or redeploy.

## Verify (read-only SQL, run in the SQL editor)
```sql
select table_name, grantee, string_agg(privilege_type, ', ') as privileges
from information_schema.role_table_grants
where table_schema = 'public' and grantee in ('anon','authenticated')
  and table_name in ('faqs','vehicle_standards','site_content','promotions','vehicle_categories','vehicles','vehicle_tier_assignments','hero_settings','hero_slides')
group by 1, 2 order by 1, 2;            -- expect SELECT only for anon

select relname, relrowsecurity from pg_class
where relnamespace = 'public'::regnamespace and relname in ('faqs','vehicle_standards','site_content');   -- expect true
```
Then load the site: the log line `[site] Supabase read failed...` must disappear. From a terminal, an anonymous write must fail
(use your own anon key from the environment, never paste it into tickets):
`curl -s -X POST "$NEXT_PUBLIC_SUPABASE_URL/rest/v1/faqs" -H "apikey: $NEXT_PUBLIC_SUPABASE_ANON_KEY" -H "Content-Type: application/json" -d '{"question":"x","answer":"y"}'` -> expect `42501` permission denied.

Also confirm the server role can still reach the tables (the admin CMS works if it does):
`select has_table_privilege('service_role','public.site_content','select');` -> expect `true`. If it is `false`, that is a separate,
broader grant gap (every admin save would be failing too); do not guess, tell me and I will extend the migration.

## Stripe secure-card-form error
Investigated separately: nothing here connects it. The booking, `/pay/[token]`, card-setup and checkout paths read policies, helpline and
bookings with the service-role client, so the missing anon grants don't touch them. The Stripe error is not diagnosed or fixed by this change.

## Checks run
`npm test`: 321/321 pass (309 existing + 12 new). Lint, `tsc` and `next build` could NOT be run here (no `node_modules`, no network); run
`npm ci && npm run lint && npx tsc --noEmit && npm run build` locally. The tests use in-memory doubles and static checks on the SQL; they
do not prove a live Supabase project has applied 0018, hence the verification queries above.
