// Fleet applications: validation, the public submit route, admin authorization, status changes and email idempotency/failure paths.
// Route handlers are the real ones, run against an in-memory Supabase stand-in and a stubbed Brevo (global fetch). This does NOT prove
// a live Supabase project or Brevo account is configured correctly; see FLEET_APPLICATIONS_NOTES.md.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
// @ts-ignore: plain JS helper
import { FakeDb } from "./integration/fakedb.mjs";

const db: any = new FakeDb();
(globalThis as any).__fakeDb = db;
Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "http://fake", SUPABASE_SERVICE_ROLE_KEY: "svc", BREVO_API_KEY: "k", BREVO_SENDER_EMAIL: "noreply@vanta.test", BUSINESS_NOTIFICATION_EMAIL: "ops@vanta.test", NEXT_PUBLIC_SITE_URL: "https://vanta.test" });

const v = await import("../src/lib/fleet/validation.ts");
const publicRoute = await import("../src/app/api/fleet-applications/route.ts");
const adminRoute = await import("../src/app/api/admin/fleet-applications/route.ts");
const retryRoute = await import("../src/app/api/admin/notifications/retry/route.ts");
const { renderEmail } = await import("../src/lib/notify/templates.ts");

const GOOD = { firstName: "Jordan", lastName: "Reyes", phone: "(443) 555-0188", email: "Jordan@Example.com", vehicleMake: "Cadillac", vehicleModel: "Escalade", city: "Baltimore", state: "maryland", zipCode: "21201", message: "Five years of chauffeur experience." };

// ---------- Brevo stub ----------
let brevo: { to: string; subject: string; html: string; text: string }[] = [];
let brevoMode: "ok" | "fail-customer" | "fail-business" | "fail-all" = "ok";
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init: any) => {
  if (!String(url).startsWith("https://api.brevo.com/")) return realFetch(url, init);
  const b = JSON.parse(init.body);
  const to = b.to[0].email as string;
  const isBiz = to === "ops@vanta.test";
  brevo.push({ to, subject: b.subject, html: b.htmlContent, text: b.textContent });
  if (brevoMode === "fail-all" || (brevoMode === "fail-customer" && !isBiz) || (brevoMode === "fail-business" && isBiz)) return new Response(JSON.stringify({ code: "unauthorized", message: "Key not valid" }), { status: 401 });
  return new Response(JSON.stringify({ messageId: "<m@brevo>" }), { status: 201 });
}) as typeof fetch;

let ip = 0;
const submit = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  publicRoute.POST(new Request("https://vanta.test/api/fleet-applications", { method: "POST", headers: { "content-type": "application/json", origin: "https://vanta.test", host: "vanta.test", "x-forwarded-for": `10.9.0.${++ip}`, ...headers }, body: JSON.stringify({ ...GOOD, startedAt: Date.now() - 20_000, ...body }) }));
const admin = (body: unknown, headers: Record<string, string> = {}) =>
  adminRoute.POST(new Request("https://vanta.test/api/admin/fleet-applications", { method: "POST", headers: { "content-type": "application/json", origin: "https://vanta.test", host: "vanta.test", ...headers }, body: JSON.stringify(body) }));
const signIn = () => { (globalThis as any).__cookies = { vt_at: "good", vt_rt: "rt" }; };
const logs = () => db.t("notification_logs") as any[];

beforeEach(() => {
  db.tables = {}; db.missing = new Set(); brevo = []; brevoMode = "ok"; (globalThis as any).__cookies = {};
  db.seed("admin_users", [{ user_id: "admin-1", email: "a@x.com" }]);
});

// ---------- validation ----------
test("validation: required fields, formats and limits", () => {
  assert.deepEqual(v.validate(v.sanitize(GOOD)), {});
  const empty = v.validate(v.sanitize({}));
  for (const f of ["firstName", "lastName", "phone", "email", "vehicleMake", "vehicleModel", "city", "state"]) assert.ok((empty as any)[f], `${f} is required`);
  assert.equal((empty as any).zipCode, undefined, "ZIP is optional");
  assert.equal((empty as any).message, undefined, "message is optional");
  assert.ok(v.validate(v.sanitize({ ...GOOD, email: "not-an-email" })).email);
  assert.ok(v.validate(v.sanitize({ ...GOOD, email: "a@b.co,c@d.co" })).email, "two addresses are not one address");
  assert.ok(v.validate(v.sanitize({ ...GOOD, phone: "12345" })).phone);
  assert.ok(v.validate(v.sanitize({ ...GOOD, phone: "call me maybe 4435550188" })).phone);
  assert.equal(v.validate(v.sanitize({ ...GOOD, phone: "+1 443-555-0188" })).phone, undefined);
  assert.ok(v.validate(v.sanitize({ ...GOOD, city: "<script>" })).city);
  assert.ok(v.validate(v.sanitize({ ...GOOD, zipCode: "!!!" })).zipCode);
  assert.equal(v.validate(v.sanitize({ ...GOOD, vehicleModel: "F-150" })).vehicleModel, undefined);
});

test("sanitize trims, collapses whitespace, strips control characters, normalizes the state and enforces length limits", () => {
  const s = v.sanitize({ ...GOOD, firstName: "  Jo \n  rdan  ", state: " md ", email: "  A@B.CO ", message: "x".repeat(5000) });
  assert.equal(s.firstName, "Jo rdan"); assert.equal(s.state, "MD"); assert.equal(s.email, "a@b.co"); assert.equal(s.message.length, v.LIMITS.message);
  assert.equal(v.sanitize({ state: "Maryland" }).state, "MD");
  assert.equal(v.sanitize({ state: "Ontario" }).state, "Ontario", "non-US values are kept, never blocked");
  assert.equal(v.sanitize({ message: "a\u0000b\r\n\r\n\r\n\r\nc" }).message, "ab\n\nc");
});

// ---------- public submission ----------
test("a valid application is saved first, then both emails are sent; the record is a plain application (no driver, no account)", async () => {
  const res = await submit({ submissionId: "tok-aaaaaaaaaaaaaaaa" });
  assert.equal(res.status, 200); assert.deepEqual(await res.json(), { ok: true });
  const rows = db.t("fleet_applications");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "new"); assert.equal(rows[0].state, "MD"); assert.equal(rows[0].email, "jordan@example.com"); assert.equal(rows[0].first_name, "Jordan");
  assert.equal(db.t("drivers").length, 0, "no driver row"); assert.equal(db.t("admin_users").length, 1);

  const cust = brevo.find((m) => m.to === "jordan@example.com")!, biz = brevo.find((m) => m.to === "ops@vanta.test")!;
  assert.equal(cust.subject, "We’ve Received Your Vanta Fleet Application");
  assert.match(cust.text, /Hi Jordan,/); assert.match(cust.text, /does not guarantee acceptance/); assert.match(cust.text, /Vanta Transportation Team/);
  assert.doesNotMatch(cust.html, /admin|ops@vanta\.test/i, "no internal admin information in the applicant email");
  assert.match(biz.subject, /New Vanta Fleet Application — Jordan Reyes/);
  for (const needle of ["Jordan Reyes", "(443) 555-0188", "jordan@example.com", "Cadillac Escalade", "Baltimore, MD", "21201", "Submitted"]) assert.ok(biz.text.includes(needle), `admin email has ${needle}`);
  const link = biz.text.match(/https:\/\/vanta\.test\/admin\/fleet-applications\/[^\s]+/)?.[0];
  assert.equal(link, `https://vanta.test/admin/fleet-applications/${rows[0].id}`, "link is the admin path plus an opaque id only");
  assert.ok(!link!.includes("jordan") && !link!.includes("?") && !link!.includes("#"), "no applicant info or secret in the link");
  assert.deepEqual(logs().map((l) => l.status).sort(), ["sent", "sent"]);
  assert.equal(db.t("admin_notifications").length, 1);
  assert.doesNotMatch(JSON.stringify(db.t("admin_notifications")), /Jordan|555/, "the dashboard alert carries no applicant details");
});

test("server-side validation rejects bad input with field errors and saves nothing", async () => {
  const res = await submit({ email: "nope", city: "", phone: "1" });
  assert.equal(res.status, 422);
  const j: any = await res.json();
  assert.ok(j.fields.email && j.fields.city && j.fields.phone);
  assert.equal(db.t("fleet_applications").length, 0); assert.equal(brevo.length, 0);
});

test("the honeypot gets a quiet success and stores nothing; too-fast posts and cross-site posts are refused", async () => {
  assert.equal((await submit({ website: "http://spam.example" })).status, 200);
  assert.equal(db.t("fleet_applications").length, 0); assert.equal(brevo.length, 0);
  assert.equal((await submit({ startedAt: Date.now() - 200 })).status, 429);
  assert.equal((await submit({}, { origin: "https://evil.example" })).status, 403);
  assert.equal(db.t("fleet_applications").length, 0);
});

test("rate limiting: the sixth post from one address in the window is refused", async () => {
  const h = { "x-forwarded-for": "203.0.113.77" };
  const codes: number[] = [];
  for (let i = 0; i < 6; i++) codes.push((await submit({ submissionId: `tok-rate-${i}-aaaaaaaaaaaa` }, h)).status);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 429]);
});

test("the same submission id (double click / retry) creates ONE application and ONE set of emails", async () => {
  const body = { submissionId: "tok-double-click-aaaa" };
  const [a, b] = await Promise.all([submit(body), submit(body)]);
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.equal(db.t("fleet_applications").length, 1);
  assert.equal(brevo.length, 2, "one applicant email and one admin email in total");
});

test("the same email address may apply again with a new form (no silent rejection)", async () => {
  await submit({ submissionId: "tok-first-aaaaaaaaaaaa" }); await submit({ submissionId: "tok-second-aaaaaaaaaaa" });
  assert.equal(db.t("fleet_applications").length, 2);
});

test("database flood guard pauses the form for everyone instead of accepting unlimited rows", async () => {
  for (let i = 0; i < 30; i++) db.seed("fleet_applications", [{ first_name: "A", last_name: "B", status: "new" }]);
  const res = await submit({ submissionId: "tok-flood-aaaaaaaaaaaa" });
  assert.equal(res.status, 429); assert.equal(db.t("fleet_applications").length, 30);
});

test("a missing table (migration not applied) answers 503 and never claims success", async () => {
  db.dropTableForTest("fleet_applications");
  const res = await submit({ submissionId: "tok-nomig-aaaaaaaaaaaa" });
  assert.equal(res.status, 503); assert.equal(brevo.length, 0);
});

// ---------- email failure paths ----------
test("applicant email fails: the application is kept, the failure is recorded, the admin email still goes out, and a retry sends it once", async () => {
  brevoMode = "fail-customer";
  const res = await submit({ submissionId: "tok-failcust-aaaaaaaaa" });
  assert.equal(res.status, 200, "submission does not depend on the email provider");
  assert.equal(db.t("fleet_applications").length, 1);
  const cust = logs().find((l) => l.dedupe_key.endsWith(":customer"))!, biz = logs().find((l) => l.dedupe_key.endsWith(":business"))!;
  assert.equal(cust.status, "failed"); assert.match(cust.error, /401|not valid/i); assert.equal(biz.status, "sent");
  brevoMode = "ok";
  signIn();
  const r = await retryRoute.POST(new Request("https://vanta.test/api/admin/notifications/retry", { method: "POST", headers: { "content-type": "application/json", origin: "https://vanta.test", host: "vanta.test" }, body: JSON.stringify({ id: cust.id }) }));
  assert.equal(r.status, 200); assert.equal(cust.status, "sent");
  const again = await retryRoute.POST(new Request("https://vanta.test/api/admin/notifications/retry", { method: "POST", headers: { "content-type": "application/json", origin: "https://vanta.test", host: "vanta.test" }, body: JSON.stringify({ id: cust.id }) }));
  assert.equal(again.status, 422, "an already-sent email is not sent twice");
  assert.equal(brevo.filter((m) => m.to === "jordan@example.com").length, 2, "one failed attempt plus one successful retry");
  assert.equal(brevo.filter((m) => m.to === "jordan@example.com" && /Hi Jordan/.test(m.text)).length, 2, "the retry re-sends the stored body");
});

test("admin email fails independently of the applicant email", async () => {
  brevoMode = "fail-business";
  assert.equal((await submit({ submissionId: "tok-failbiz-aaaaaaaaa" })).status, 200);
  assert.equal(logs().find((l) => l.dedupe_key.endsWith(":business")).status, "failed");
  assert.equal(logs().find((l) => l.dedupe_key.endsWith(":customer")).status, "sent");
  assert.equal(db.t("fleet_applications").length, 1);
});

test("email not configured: nothing is claimed as sent (status skipped), the application is saved", async () => {
  const saved = process.env.BREVO_API_KEY; delete process.env.BREVO_API_KEY;
  try {
    assert.equal((await submit({ submissionId: "tok-noconf-aaaaaaaaaa" })).status, 200);
    assert.deepEqual(logs().map((l) => l.status), ["skipped", "skipped"]); assert.equal(brevo.length, 0);
  } finally { process.env.BREVO_API_KEY = saved; }
});

test("the admin notification goes only to the configured address, never to anything from the form", async () => {
  await submit({ submissionId: "tok-recip-aaaaaaaaaaa", adminEmail: "attacker@evil.test", to: "attacker@evil.test" });
  assert.deepEqual(brevo.map((m) => m.to).sort(), ["jordan@example.com", "ops@vanta.test"]);
});

test("applicant text is escaped in the emails", async () => {
  await submit({ submissionId: "tok-xss-aaaaaaaaaaaaa", firstName: "Jo<b>rdan", message: "<script>alert(1)</script>" });
  assert.equal(db.t("fleet_applications").length, 0, "markup in a name is rejected by validation");
  const html = renderEmail({ audience: "business", subject: "s", heading: "<h>", intro: "<i>", fields: { "<k>": "<script>x</script>" } }).html;
  assert.ok(!html.includes("<script>"));
});

// ---------- admin authorization ----------
test("anonymous and non-admin callers cannot change applications", async () => {
  db.seed("fleet_applications", [{ id: "11111111-1111-4111-8111-111111111111", first_name: "A", last_name: "B", email: "a@b.co", status: "new" }]);
  const body = { id: "11111111-1111-4111-8111-111111111111", status: "accepted" };
  assert.equal((await admin(body)).status, 401);
  (globalThis as any).__cookies = { vt_at: "good" }; db.tables.admin_users = [];
  assert.equal((await admin(body)).status, 401, "a signed-in user who is not an admin is refused");
  signIn(); db.seed("admin_users", [{ user_id: "admin-1", email: "a@x.com" }]);
  assert.equal((await admin(body, { origin: "https://evil.example" })).status, 403, "cross-site request refused");
  assert.equal(db.t("fleet_applications")[0].status, "new"); assert.equal(brevo.length, 0);
});

test("there is no public read endpoint and the table is admin-only in the migration", () => {
  const files = readdirSync("src/app/api").filter((d) => d.includes("fleet"));
  assert.deepEqual(files, ["fleet-applications"]);
  const publicSrc = readFileSync("src/app/api/fleet-applications/route.ts", "utf8");
  assert.ok(!/export\s+async\s+function\s+(GET|PUT|PATCH|DELETE)/.test(publicSrc), "the public route accepts POST only");
  const sql = readFileSync("supabase/migrations/0017_fleet_applications.sql", "utf8");
  assert.match(sql, /enable row level security/); assert.match(sql, /public\.is_admin\(\)/); assert.match(sql, /revoke all on public\.fleet_applications from anon/);
  assert.ok(!/create policy[^;]*to\s+(anon|public)/i.test(sql), "no anon/public policy");
  assert.ok(!/service_role/i.test(readFileSync("src/components/FleetApplicationForm.tsx", "utf8")), "no service key in browser code");
  assert.match(sql, /check \(status in \('new','reviewing','contacted','accepted','rejected','archived'\)\)/);
  assert.ok(!/drop table|delete from|alter table public\.(?!fleet_applications)/i.test(sql), "additive migration only");
});

// ---------- status changes ----------
const seedApp = () => { db.seed("fleet_applications", [{ id: "22222222-2222-4222-8222-222222222222", first_name: "Jordan", last_name: "Reyes", email: "jordan@example.com", status: "new" }]); return "22222222-2222-4222-8222-222222222222"; };

test("accepting saves the status FIRST, then sends one acceptance email, and creates no driver or login", async () => {
  signIn(); const id = seedApp();
  const r = await admin({ id, status: "accepted" });
  assert.equal(r.status, 200); const j: any = await r.json(); assert.equal(j.changed, true); assert.equal(j.emailEvent, "fleet.accepted");
  assert.equal(db.t("fleet_applications")[0].status, "accepted");
  assert.equal(brevo.length, 1); assert.equal(brevo[0].to, "jordan@example.com"); assert.match(brevo[0].text, /Hi Jordan,/); assert.match(brevo[0].text, /not an activated driver account/);
  assert.equal(db.t("drivers").length, 0); assert.equal(db.t("admin_users").length, 1);
});

test("duplicate status emails are prevented: same status again, refresh, and flipping away and back", async () => {
  signIn(); const id = seedApp();
  await admin({ id, status: "accepted" });
  const same: any = await (await admin({ id, status: "accepted" })).json();
  assert.equal(same.changed, false); assert.equal(brevo.length, 1);
  await admin({ id, status: "reviewing" }); await admin({ id, status: "accepted" });
  assert.equal(brevo.length, 1, "returning to accepted does not email a second time");
  await admin({ id, notes: "called, left voicemail" });
  assert.equal(brevo.length, 1, "editing notes never emails");
  await admin({ id, status: "rejected" });
  assert.equal(brevo.length, 2, "a different final decision is a different email");
  assert.match(brevo[1].text, /unable to move forward/);
});

test("non-notifying statuses send nothing; status saves even if the email provider is down, and the failure is retryable", async () => {
  signIn(); const id = seedApp();
  for (const s of ["reviewing", "contacted", "archived"]) { const r = await admin({ id, status: s }); assert.equal(r.status, 200); }
  assert.equal(brevo.length, 0);
  brevoMode = "fail-all";
  const r = await admin({ id, status: "rejected" });
  assert.equal(r.status, 200); assert.equal(db.t("fleet_applications")[0].status, "rejected");
  const l = logs().find((x) => x.event === "fleet.rejected"); assert.equal(l.status, "failed"); assert.ok(l.error);
});

test("invalid input to the admin route is refused; notes are saved and trimmed", async () => {
  signIn(); const id = seedApp();
  assert.equal((await admin({ id: "nope", status: "new" })).status, 400);
  assert.equal((await admin({ id, status: "hired" })).status, 400);
  assert.equal((await admin({ id })).status, 400);
  assert.equal((await admin({ id: "33333333-3333-4333-8333-333333333333", status: "new" })).status, 404);
  assert.equal((await admin({ id, notes: "  great candidate  " })).status, 200);
  assert.equal(db.t("fleet_applications")[0].admin_notes, "great candidate");
});

// ---------- UI / wiring (source-level checks; the UI itself needs a browser) ----------
test("homepage: the Join Our Fleet section is the LAST section, immediately before the footer", () => {
  const page = readFileSync("src/app/(site)/page.tsx", "utf8");
  const tail = page.slice(page.indexOf("<FleetJoinSection"));
  assert.ok(page.indexOf("<CtaBand") < page.indexOf("<FleetJoinSection"));
  assert.ok(tail.trim().endsWith("</>\n  );\n}") || /<\/>\s*\);\s*\}\s*$/.test(tail), "nothing renders after the fleet section");
  const layout = readFileSync("src/app/(site)/layout.tsx", "utf8");
  assert.ok(layout.indexOf("{children}") < layout.indexOf("<SiteFooter"), "the footer follows the page content");
});

test("footer links to the legal pages and the fleet form; admin sidebar has its own Fleet Applications item next to Drivers", () => {
  const f = readFileSync("src/components/SiteFooter.tsx", "utf8");
  for (const href of ["/privacy-policy", "/terms", "/join-our-fleet"]) assert.ok(f.includes(`href="${href}"`), href);
  const nav = readFileSync("src/components/admin/AdminSidebar.tsx", "utf8");
  assert.match(nav, /\["\/admin\/drivers", "Drivers"\], \["\/admin\/fleet-applications", "Fleet Applications"\]/);
});

test("the form shows the required fields, City and State, and blocks repeat submits", () => {
  const src = readFileSync("src/components/FleetApplicationForm.tsx", "utf8");
  for (const f of ["firstName", "lastName", "phone", "email", "vehicleMake", "vehicleModel", "city", "state", "zipCode"]) assert.ok(src.includes(`"${f}"`), f);
  assert.match(src, /sending\.current/); assert.match(src, /disabled=\{busy\}/);
});
