# Fleet applications, legal pages and admin theme

## What changed
1. **Admin theme switcher.** The admin sidebar (desktop) and mobile top bar now have a Dark / Light / System control with its own saved preference (`vanta-admin-theme`). It reuses `ThemeToggle` and `lib/theme.ts` (no second theme system). On first visit it follows the admin's existing public choice; after that the two are independent. `AdminThemeScope` restores the public preference when leaving `/admin` by client-side navigation; `ADMIN_THEME_INIT_SCRIPT` applies the admin theme before first paint on a full load. The preference is stored per browser (localStorage), so it survives refreshes and logins on that browser; it is not stored per account.
2. **`/privacy-policy` and `/terms`.** Content lives in `src/lib/legal-content.ts`, rendered by `LegalPage`. Linked from the footer. Only verifiable facts are stated; every owner decision is marked "Owner to confirm". While `LEGAL_OWNER_APPROVED` is `false` the pages show a "Draft pending owner review" notice and are `noindex`.
3. **Join the Vanta Fleet.** Section at the very end of the home page (immediately before the footer) and the form page `/join-our-fleet`. The picture is the first vehicle photo already managed in the fleet (Cloudinary); without one a branded panel is shown.
4. **Public API** `POST /api/fleet-applications`: same-origin check, per-IP rate limit (5 / 10 min), shared database flood guard (30 rows / 10 min), honeypot, minimum fill time, server-side validation (same rules as the browser), per-form `submissionId` so double clicks/retries create one application. The same email may apply again; there is no unique rule on email. It never touches `drivers` or creates an auth user.
5. **Admin "Fleet Applications"** (`/admin/fleet-applications`, `/admin/fleet-applications/[id]`), separate from Drivers: search (name, email, phone), status filter, newest-first sort, loading/empty/error states, mobile card layout, detail page with status, internal notes, call/email/copy actions, archive/restore with confirmation, and an Email delivery panel with Retry.
6. **Emails (Brevo, existing `notify()` pipeline).** After the row is saved: applicant confirmation, admin notification to the existing business address, and an in-dashboard alert. Accept/reject emails are sent only after the status is saved. Each email is logged in `notification_logs` (status, attempts, error) with a unique `dedupe_key`, so a failure never removes the application and nothing is sent twice. Failed or skipped emails show in the application's Email delivery panel and in Admin > Notifications, where they can be retried.

### Status email rules (decided deliberately)
- Only `accepted` and `rejected` send an email. Each is sent **once per application**: re-saving the same status, refreshing, or going accepted → reviewing → accepted again does not email again. Changing accepted → rejected sends the rejection (a different decision). A failed email is retried from the log, not by re-clicking.
- Accepting never creates a driver, assigns rides or grants access.

## Files
Created: `supabase/migrations/0017_fleet_applications.sql`, `src/lib/fleet/validation.ts`, `src/lib/fleet/applications.ts`, `src/lib/legal-content.ts`, `src/app/api/fleet-applications/route.ts`, `src/app/api/admin/fleet-applications/route.ts`, `src/app/(site)/join-our-fleet/page.tsx`, `src/app/(site)/privacy-policy/page.tsx`, `src/app/(site)/terms/page.tsx`, `src/app/admin/(panel)/fleet-applications/{page,loading}.tsx`, `src/app/admin/(panel)/fleet-applications/[id]/page.tsx`, `src/components/{FleetApplicationForm,FleetJoinSection,LegalPage}.tsx`, `src/components/admin/{FleetApplicationsList,FleetApplicationDetail,ConfirmDialog,AdminThemeScope}.tsx`, `tests/fleet-applications.test.ts`, `tests/admin-theme.test.ts`, this file.
Modified: `src/app/(site)/page.tsx`, `src/components/SiteFooter.tsx`, `src/components/ThemeToggle.tsx`, `src/components/admin/AdminSidebar.tsx`, `src/app/admin/layout.tsx`, `src/app/admin/admin.css`, `src/app/globals.css`, `src/lib/theme.ts`, `src/lib/notify/{index,templates}.ts`, `tests/integration/fakedb.mjs`, `tests/tracking.test.ts` (allowlist: staff-only `tel:` links for fleet applicants).

## Deploy
1. Apply `supabase/migrations/0017_fleet_applications.sql` in the Supabase SQL editor **before** deploying (additive, idempotent, one new table, RLS admin-only).
2. Deploy. No new environment variables.
3. Confirm existing variables: `BREVO_API_KEY`, `BREVO_SENDER_EMAIL` (a sender/domain verified in Brevo), `BUSINESS_NOTIFICATION_EMAIL` (admin notification address; falls back to the address already in `src/lib/config.ts`), `NEXT_PUBLIC_SITE_URL` (public https URL; without it the admin email has no "Open application" link), `SUPABASE_SERVICE_ROLE_KEY` (server only).
4. Submit a test application and check both emails and the admin tab.

## Owner decisions before publishing the legal pages
Legal business name/address; data retention periods; cancellation window, fees and refund policy; liability, insurance and accessibility terms; governing law and dispute process; any statement about selling/sharing data or privacy-law rights. Then fill them into `legal-content.ts` and set `LEGAL_OWNER_APPROVED = true` (and `LEGAL_LAST_REVIEWED`). The accept/reject email wording is also new copy for the owner to approve.

## Known limits
- The in-memory per-IP rate limiter is per server instance (existing project behaviour); the database flood guard covers multi-instance bursts. A WAF/Turnstile is the stronger option if spam appears.
- Business emails keep the existing `[Vanta] ` subject prefix.
