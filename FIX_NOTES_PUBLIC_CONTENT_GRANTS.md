# Fix notes: "permission denied for table vehicle_standards / faqs / site_content"

## Symptom
```
[site] Supabase read failed; showing built-in website text
standards: permission denied for table vehicle_standards
faqs: permission denied for table faqs
content: permission denied for table site_content
```

## Root cause
`permission denied for table X` (SQLSTATE 42501) is a missing table **privilege** (GRANT), not row-level security. A row hidden by RLS returns an empty
result; it never raises an error. Migration `0002_rls.sql` enabled RLS and created the intended public-read policies, but no migration in 0001-0017
ever granted `SELECT` on these tables to `anon`. It relied on the Supabase project's default privileges, and in the production project those do not
cover these tables, so PostgREST rejects the query before any policy runs.

This is established from the code and SQL in this repository. It is NOT confirmed against the live database (no access from here): run the
read-only check below BEFORE applying the migration.

## Code paths and which client they use
| Table | Read in | Client |
|---|---|---|
| `vehicle_standards`, `faqs`, `site_content`, `promotions` | `getSiteData()` in `src/lib/content.ts` (home, about, rides, contact, terms, privacy, quote, site layout) | **anon only** (`getPublicClient()`): this is the path that failed |
| `site_content` (Family keys) | `src/lib/family-data.ts` | service-role first, anon fallback |
| `vehicle_categories`, `vehicles`, `vehicle_tier_assignments` | `loadFleetData()` | service-role first, anon fallback |
| `hero_slides`, `hero_settings` | `src/lib/hero-data.ts` | service-role first, anon fallback |
| `site_content` / the three tables (writes) | `/api/admin/content`, `/api/admin/family`, `/api/admin/crud`, admin pages | service-role, only after `guard()` (same-origin + valid admin session) |

The service-role-first loaders hide the same missing privilege: they succeed through the service key, so only the anon-only `getSiteData()` path
logged an error. `promotions` is read in the same batch but its error was silently ignored, so it was probably failing too.

## Intended access model (0002_rls.sql header)
Yes: these tables are meant to expose published content to the public and nothing else. `faqs`/`vehicle_standards`: `is_active`;
`site_content`: everything except `group_name = 'Settings'`; `promotions`: live only. Writes: only `admin full access` (`is_admin()`, authenticated),
and the app performs them with the server-side service-role key after the admin guard.

## The fix: migration `0018_public_content_select_grants.sql`
* `GRANT SELECT` on the nine tables that already have a public-read policy (`faqs`, `vehicle_standards`, `site_content`, `promotions`,
  `vehicle_categories`, `vehicles`, `vehicle_tier_assignments`, `hero_settings`, `hero_slides`) to `anon, authenticated`.
* `REVOKE insert, update, delete, truncate, references, trigger ... FROM anon` on the same tables (defence in depth, same idea as 0017).
* Nothing else: no policy, column, row or RLS setting changes; `vehicle_tiers` is left to 0015's column grants; no `ALL`, no `PUBLIC`.
* Idempotent; skips a table that does not exist yet. It does not read or alter any data.

Deliberately NOT done: switching `getSiteData()` to the service-role client. That would bypass the `group_name <> 'Settings'` filter and put
Settings rows (for example `settings.notify_status_changes`) into the public page data.

One code change: `src/lib/content.ts` now logs a failed `promotions` read (it was swallowed). Behaviour is otherwise unchanged.

## How to apply (manual, never automatic)
1. Supabase, SQL editor, run this **read-only** check first:
```sql
select c.relname as table_name, c.relrowsecurity as rls_on,
       has_table_privilege('anon', c.oid, 'SELECT') as anon_select,
       has_table_privilege('anon', c.oid, 'INSERT') as anon_insert,
       has_table_privilege('anon', c.oid, 'UPDATE') as anon_update,
       has_table_privilege('anon', c.oid, 'DELETE') as anon_delete
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r'
  and c.relname in ('faqs','vehicle_standards','site_content','promotions','vehicle_categories','vehicles',
                    'vehicle_tier_assignments','hero_settings','hero_slides')
order by 1;
```
   Expected BEFORE: `rls_on = true`, `anon_select = false` on at least the three failing tables. If `anon_select` is already `true`, this
   migration will not fix the error: check that `NEXT_PUBLIC_SUPABASE_ANON_KEY` really holds the project's anon/publishable key.
2. Run `supabase/migrations/0018_public_content_select_grants.sql` (after 0017).
3. Run the check again. Expected AFTER: `rls_on = true`, `anon_select = true`, `anon_insert/update/delete = false`.
4. Reload the site. The log line should stop appearing. Edits saved in Admin show on the public site again via the existing revalidation.
5. Optional end-to-end check (keys from your environment, not typed into a shared place):
   `curl -s "$NEXT_PUBLIC_SUPABASE_URL/rest/v1/faqs?select=question&limit=1" -H "apikey: $NEXT_PUBLIC_SUPABASE_ANON_KEY" -H "Authorization: Bearer $NEXT_PUBLIC_SUPABASE_ANON_KEY"`
   returns only active FAQs; the same URL with `-X POST -d '{"question":"x","answer":"y"}' -H 'Content-Type: application/json'` must be refused.

Rollback (only if needed): `revoke select on public.<table> from anon;`. The site then falls back to the built-in text.

## Stripe "secure card form" error: investigated separately, NOT linked
Nothing in code establishes a connection with the three tables above:
* The card routes (`/api/bookings/card/setup`, `/complete`, `/api/payments/checkout`) and `src/lib/saved-card.ts` use only the service-role
  client on `bookings`, `payments`, `customers`; the publishable key comes from environment variables, not from `site_content`.
* A failing `getSiteData()` only swaps in default website text; it does not touch payments.
Two different messages exist, and they mean different things:
* Browser: "The secure card form could not be loaded. Please check your connection and try again." means `https://js.stripe.com/v3` did not
  load in that browser (network, a content/privacy blocker, a corporate firewall). `next.config.ts` sets no CSP, and the service worker ignores
  cross-origin requests, so neither blocks it.
* Server: "We could not open the secure card form. You have not been charged." means creating the Stripe customer or SetupIntent failed;
  the server log has `[card] customer failed <code>` or `[card] setup intent failed <code>`. A 503 "Card payment is not available right now"
  means the service client or the publishable key is missing (Admin > Payments shows `STRIPE_PUBLISHABLE_KEY missing`).
To go further I need the exact message shown and the matching server log line.

## Tests (`npm test`: 319 pass, 0 fail; 309 existing + 10 new in `tests/public-content-grants.test.ts`)
Privileges are modelled by evaluating the migration's own GRANT/REVOKE text; this is not a run on a real Postgres.
* 0018 is additive/idempotent, grants SELECT only, never ALL/PUBLIC/service_role, never disables RLS.
* anon gets SELECT on the three tables (and only SELECT); sensitive tables (`customers`, `bookings`, `payments`, `admin_users`, ...) untouched.
* Every table with an anon-read policy anywhere in the migrations is covered by 0018 or 0015 (catches the next forgotten table).
* RLS stays on; no anon/public write policy exists; every write policy is admin-only (`is_admin()`).
* Before: no privilege reproduces the exact production log and falls back to defaults. After: `getSiteData()` returns only published rows,
  hides inactive FAQs/standards and the `Settings` group, and logs no error.
* Anon insert/update/upsert/delete on every public content table is refused (42501) and changes no row; RLS blocks even a hypothetical write grant.
* `/api/admin/content` refuses no-session, invalid-session and cross-origin requests with no change, and still saves for a valid admin.
* The service-role client is server-only (`server-only`, no client component imports it, no `NEXT_PUBLIC_` service key, its value is never logged),
  and the anon client is never used to write.
Checked by mutation: removing `site_content` from the grant list, granting UPDATE to anon, or deleting the migration each makes tests fail.

## Not verified here (no network, no `node_modules`)
`npm install`, `next lint`, `next build` and a real `tsc` type check were not run; the migration was not run on a real Postgres or Supabase.
Run `npm run lint && npm run build` after installing dependencies.
