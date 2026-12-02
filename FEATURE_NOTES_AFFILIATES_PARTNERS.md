# Feature notes: Admin theme switcher + Affiliates & Partners

## Feature 1: Admin theme switcher (audit result: it already existed and works)

A working Light / Dark / System control was already in the project and connected: `ThemeToggle` (sidebar on desktop, compact icon bar on mobile),
its own preference key `vanta-admin-theme` (the public site keeps `vanta-theme`), a pre-paint script in `src/app/admin/layout.tsx` (no flash on
reload), `AdminThemeScope` (applies the admin theme on entry and restores the public one when leaving), and live System-follows-device updates.
It was reused, **not duplicated**. What the audit did find and fix (all in admin screens, so the public site is untouched):

| File | Problem in Light mode | Fix |
|---|---|---|
| `src/components/admin/BarChart.tsx` | bars were hard-coded teal `#2dd4bf` (about 1.8:1 on white) | `var(--silver)` (theme token) |
| `src/app/admin/(panel)/page.tsx` | "needs payment / hold expired" text hard-coded `#e5484d` (below AA on white) | `var(--danger)` |
| `src/components/admin/BookingConversation.tsx` | hard-coded teal/gold borders and `#333` fallback | `var(--silver)`, `var(--gold)`, `var(--line)` |

New regression tests in `tests/admin-theme.test.ts` (see "Tests") keep it that way.

## Feature 2: Affiliates & Partners

### What was found first (and how the brief maps to it)
* The fulfilment dropdown is in **Operations** on the booking page (`BookingOps.tsx`, route `/api/admin/bookings/ops`, action `fulfilment`), not in the
  approve/assign panel (`BookingWorkflow.tsx`, which is untouched). Values stay `review` / `vanta` / `partner`; labels are unchanged
  ("Needs staff review", "Vanta", "Approved partner / affiliate").
* Before this change a partner was a **free-text `bookings.partner_name`**, and the route saved whatever was typed even when Vanta was selected
  (a stale-assignment bug). That is now fixed: non-partner modes clear the partner.
* Existing bookings are not modified. Older "partner" bookings keep their typed name, shown as "(typed name, not linked to a partner record)".

### Behaviour
* **Admin > Affiliates & Partners** (`/admin/partners`): searchable table, status filter (all/active/inactive), add, edit, activate, deactivate (with a
  confirmation that says how many bookings keep the partner), loading / empty / success / error states, desktop table and mobile cards.
  No delete: partners are deactivated.
* **Fulfilment dropdown**: Vanta and Needs staff review show no partner field. **Approved partner** shows a required **Select Affiliate / Partner**
  dropdown (active partners only). The booking stores `partner_id` (stable FK) plus a `partner_name` snapshot; the booking page shows the live partner name.
* Switching away from Approved partner clears `partner_id` and `partner_name` in the same write; the audit log (`activity_logs`) records the previous partner.
* A deactivated partner stays on its past bookings (name still shown, flagged "Inactive partner"). Re-saving such a booking is allowed; no other booking can take it.

### Database: `supabase/migrations/0019_affiliates_partners.sql` (additive, idempotent)
The SQL to apply is **exactly the contents of that file** (paste into the Supabase SQL editor). It:
1. creates `public.partners` (`id, name, notes, is_active, created_by, updated_by, created_at, updated_at`), unique name ignoring case and repeated spaces;
2. adds nullable `bookings.partner_id` -> `partners(id)` **ON DELETE RESTRICT** + index;
3. adds check `bookings_partner_requires_partner_mode` (partner only while `fulfilment_mode = 'partner'`) and trigger `enforce_active_booking_partner`
   (only an active partner can be newly assigned; unchanged re-saves allowed);
4. RLS on, `admin full access` policy (`is_admin()`), `revoke all ... from anon`, `grant select, insert, update ... to service_role` (no delete).
No existing table is dropped, reset or rewritten; no existing booking row changes.

### Security
Every write goes through `guard()` (same-origin + signed-in admin in `admin_users`) and the server-side service-role client; the key never reaches the
browser (a test checks the client components). Partner assignment is validated on the server (exists, active, id format); the database enforces the
same rules independently (constraint, trigger, FK).

## Files changed
New: `supabase/migrations/0019_affiliates_partners.sql`, `src/lib/partners.ts`, `src/app/api/admin/partners/route.ts`,
`src/app/admin/(panel)/partners/page.tsx`, `src/components/admin/PartnersManager.tsx`, `tests/partners.test.ts`, this file.
Changed: `src/app/api/admin/bookings/ops/route.ts`, `src/components/admin/BookingOps.tsx`, `src/app/admin/(panel)/bookings/[id]/page.tsx`,
`src/components/admin/AdminSidebar.tsx`, `src/components/admin/BarChart.tsx`, `src/components/admin/BookingConversation.tsx`,
`src/app/admin/(panel)/page.tsx`, `tests/admin-theme.test.ts`, `tests/integration/fakedb.mjs` (models the 0019 rules),
`tests/public-content-permissions.test.ts` (one assertion: it demanded 0018 be the *newest* migration; it now only requires 0018 to exist in place).

## Deploy
1. **Apply `0019_affiliates_partners.sql` in Supabase first**, then deploy the code. (If the code goes first, the site still works: Vanta / review
   fulfilment saves as before and the partners screen shows "apply migration 0019"; only partner assignment waits for the migration.)
2. No new environment variables. 3. Add partners under Admin > Affiliates & Partners, then assign on a booking.
4. Optional: link older partner bookings by opening them and choosing the matching partner.

## Tests
`npm test`: 368 tests (339 existing + 29 new), all passing. New coverage: partner CRUD / activate / deactivate / duplicates / validation; only active
partners selectable; Vanta and review need no partner; Approved partner requires a valid active partner; id persisted and restored; stale partner cleared;
deactivation keeps history; database backstops; 401/403 for unauthorised callers; behaviour before the migration; migration static checks;
Light/Dark/System across all admin routes, persistence, no theme leak to the public site, no hard-coded admin colours.
Existing booking confirmation, payment, Stripe, PayPal and notification tests are part of the same run and pass unchanged.

## Checks that could NOT be run in this environment
`npm ci` is impossible here (no network), so **`tsc` on the whole project, `npm run lint` and `npm run build` were not run**. Instead: the new `.ts`
modules and both API routes were type-checked strictly against minimal module stubs (clean), and every changed `.tsx` file was syntax-checked.
Please run `npm ci && npx tsc --noEmit && npm run lint && npm run build` before deploying. Also not exercised: a live Supabase (the migration was
reviewed and modelled, not executed) and a real browser (no visual or mobile-viewport check).
