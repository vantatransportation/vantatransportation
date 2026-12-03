# Browser push notifications (admin)

Native Web Push (service worker + PushManager + VAPID). No OneSignal, Firebase SDK, Pusher or other notification SaaS, no new npm
dependency, no polling. Encryption (RFC 8291) and VAPID signing use Node's built-in `crypto` (`src/lib/push/webpush.ts`).

**Transparency:** browsers deliver pushes through their vendor's push service (Google for Chrome/Edge, Mozilla for Firefox, Apple for
Safari). That is how Web Push works in every browser and cannot be avoided; this app uses no third-party notification *platform*. Messages
are end-to-end encrypted to the browser, so the push service sees only an encrypted blob.

## What triggers a push
A push is sent when `notify()` records a NEW admin alert for: `booking.created` (new booking request), `lead.created` (website inquiry),
`quote.created` (custom quote request). Nothing else pushes. Wording is fixed and generic (for example "Vanta: new booking request /
Open the admin dashboard to review it."): no names, addresses, references, prices or payment data ever go into a push message.
Clicking opens `/admin/bookings/<id>`, `/admin/leads/<id>` or `/admin/quotes/<id>` (reusing an open admin tab if there is one).

## Duplicates and failures
`admin_notifications.dedupe_key` is UNIQUE. The push starts only when that insert succeeds, so repeated requests, retries and webhook
replays (all of which hit the same key) never push again. The notification `tag` is the alert id, so the browser also replaces rather than
stacks. Push runs alongside the Brevo emails, has a 5 s timeout per device, never throws, and never blocks or fails a submission.
Subscriptions answered with 404/410 are deleted automatically. Logs contain only an HTTP status, never endpoints, keys or customer data.

## One migration
`supabase/migrations/0021_push_subscriptions.sql` creates `push_subscriptions` (RLS on; an admin can only touch their own rows; no anon
access). No existing table or policy changes. **Run it manually** in the Supabase SQL editor (it is not run automatically).

## Environment variables (Vercel, Production + Preview)
Generate once: `node scripts/generate-vapid-keys.mjs`
- `VAPID_PUBLIC_KEY`  public key (safe to expose; the admin page receives it from an authenticated endpoint)
- `VAPID_PRIVATE_KEY` private key, server only. Never commit it, never prefix with NEXT_PUBLIC_
- `VAPID_SUBJECT`     contact, `mailto:you@yourdomain.com` or an `https://` URL
If any is missing, or the private key does not match the public key, push stays off (the Settings page says so) and nothing else is affected.
Changing the keys later invalidates existing subscriptions: each admin presses "Enable" again (the page resubscribes automatically).

## Admin use
Admin > Settings > **Browser notifications**: "Enable Browser Notifications" (asks permission only on that click), "Send test notification",
"Refresh subscription", "Turn off on this device", and a device list (up to 10 per admin, each removable). It explains denied permission
and unsupported browsers. iPhone/iPad need the site added to the Home Screen first (iOS rule). The site must be served over https.

## Security
Subscription endpoints require a signed-in admin and a same-origin request (CSRF). Subscription payloads are validated (https push-service
host only, no IP literals/localhost/internal names/ports, valid P-256 key, 16-byte auth secret) so the server cannot be pointed at internal
addresses. The service-role key and VAPID private key stay server side.

## Test checklist (real browser; the automated tests cannot reach a real push service)
1. Deploy, apply migration, set the 3 variables, redeploy. Settings shows the three VAPID rows "Set".
2. Settings > Enable Browser Notifications > Allow. Press "Send test notification": a notification appears.
3. With the dashboard open: submit a test inquiry on /contact. Notification appears (same alert from the 30 s in-tab list replaces it).
4. Close every tab of the site (keep the browser running). Submit a booking request. The notification still arrives; click it: the booking opens.
5. Enable on a second browser/device: both receive. Remove one in the device list: only the other receives.
6. Block notifications in site settings: the page shows "Blocked". Unsupported browser: shows the unsupported message.
7. Submit the same request twice quickly or replay a webhook: one notification.

## Limits (be aware)
- A completely powered-off or offline device receives nothing at that moment. The browser push service holds the message (TTL is 24 h);
  whether and when it is delivered after the device reconnects depends on that service and the browser, and expired messages are dropped.
- The browser must be allowed to run in the background (desktop Chrome/Edge/Firefox need the browser process alive, even with no tabs;
  phones need notifications and background activity allowed for the browser).
- Do Not Disturb / Focus modes and OS notification settings still apply.
- Quote requests are included as customer inquiries. To push only bookings and inquiries, remove `quote.created` from `PUSH_EVENTS` in `src/lib/push/index.ts`.
