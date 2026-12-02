// Affiliates & Partners: validation, the admin partners route, fulfilment assignment on a booking (Vanta / Needs staff review / Approved partner),
// history preservation, authorization and the migration. Route handlers are the real ones, run against an in-memory Supabase stand-in
// (tests/integration/fakedb.mjs, which mirrors the database rules of migration 0019). This does NOT prove a live Supabase project is migrated;
// see FEATURE_NOTES_AFFILIATES_PARTNERS.md for the manual steps.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
// @ts-ignore: plain JS helper
import { FakeDb } from "./integration/fakedb.mjs";

const db: any = new FakeDb();
(globalThis as any).__fakeDb = db;
Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "http://fake", SUPABASE_SERVICE_ROLE_KEY: "svc", BREVO_API_KEY: "k", BREVO_SENDER_EMAIL: "noreply@vanta.test", BUSINESS_NOTIFICATION_EMAIL: "ops@vanta.test", NEXT_PUBLIC_SITE_URL: "https://vanta.test" });

const lib = await import("../src/lib/partners.ts");
const partnersRoute = await import("../src/app/api/admin/partners/route.ts");
const opsRoute = await import("../src/app/api/admin/bookings/ops/route.ts");

const HDR = { "content-type": "application/json", origin: "https://vanta.test", host: "vanta.test" };
const partnersApi = (body: unknown, headers: Record<string, string> = {}) => partnersRoute.POST(new Request("https://vanta.test/api/admin/partners", { method: "POST", headers: { ...HDR, ...headers }, body: JSON.stringify(body) }));
const opsApi = (body: unknown, headers: Record<string, string> = {}) => opsRoute.POST(new Request("https://vanta.test/api/admin/bookings/ops", { method: "POST", headers: { ...HDR, ...headers }, body: JSON.stringify(body) }));
const signIn = () => { (globalThis as any).__cookies = { vt_at: "good", vt_rt: "rt" }; };
const read = (p: string) => readFileSync(p, "utf8");

const addPartner = async (name: string, notes?: string) => { const r = await partnersApi({ action: "create", name, notes }); assert.equal(r.status, 200, `create ${name}`); return (await r.json()).partner as any; };
const seedBooking = (extra: Record<string, unknown> = {}) => { db.seed("bookings", [{ reference: "VT-T1", status: "confirmed", fulfilment_mode: "review", partner_id: null, partner_name: null, requires_manual_review: true, customer_id: null, ...extra }]); return db.t("bookings").at(-1); };
const fulfil = (id: string, body: Record<string, unknown>) => opsApi({ id, action: "fulfilment", ...body });

beforeEach(() => {
  db.tables = {}; db.missing = new Set(); (globalThis as any).__cookies = {};
  delete (db as any).from; // drop any per-test interception, falling back to the class method
  db.seed("admin_users", [{ user_id: "admin-1", email: "a@x.com" }]);
  signIn();
});

// ============ 1. create / edit / activate / deactivate ============
test("admin can create, edit, deactivate and re-activate a partner", async () => {
  const p = await addPartner("  Acme   Executive Cars ", "Net-30 invoicing\n\nContact Dana");
  assert.equal(p.name, "Acme Executive Cars", "whitespace is collapsed");
  assert.equal(p.is_active, true, "new partners start active");
  assert.equal(p.notes, "Net-30 invoicing\n\nContact Dana");
  assert.ok(p.created_at && p.updated_at);

  const ed = await partnersApi({ action: "update", id: p.id, name: "Acme Executive Car Service", notes: "" });
  assert.equal(ed.status, 200);
  const edited = (await ed.json()).partner;
  assert.equal(edited.name, "Acme Executive Car Service"); assert.equal(edited.notes, null, "blank notes are stored as null");

  const off = await partnersApi({ action: "set_active", id: p.id, active: false });
  assert.equal((await off.json()).partner.is_active, false);
  const on = await partnersApi({ action: "set_active", id: p.id, active: true });
  assert.equal((await on.json()).partner.is_active, true);
  const logs = db.t("activity_logs").map((l: any) => l.action);
  assert.deepEqual(logs, ["partners.create", "partners.update", "partners.deactivate", "partners.activate"], "every change is recorded with the admin");
  assert.ok(db.t("activity_logs").every((l: any) => l.actor_id === "admin-1"));
});

test("set_active is idempotent: repeating it changes nothing and reports changed:false", async () => {
  const p = await addPartner("Repeat Co");
  assert.equal((await (await partnersApi({ action: "set_active", id: p.id, active: true })).json()).changed, false);
  assert.equal((await (await partnersApi({ action: "set_active", id: p.id, active: false })).json()).changed, true);
  assert.equal((await (await partnersApi({ action: "set_active", id: p.id, active: false })).json()).changed, false);
});

test("validation: a name is required, trimmed, bounded and must contain a letter or number", async () => {
  for (const name of ["", "   ", "A", "!!!", undefined, 42]) {
    const r = await partnersApi({ action: "create", name });
    assert.equal(r.status, 422, JSON.stringify(name)); assert.ok((await r.json()).fields.name);
  }
  const long = await partnersApi({ action: "create", name: "x".repeat(500) });
  assert.equal(long.status, 200); assert.equal((await long.json()).partner.name.length, lib.PARTNER_LIMITS.nameMax, "over-long names are cut to the limit");
  assert.equal((await partnersApi({ action: "update", id: "not-a-uuid", name: "Valid Name" })).status, 400);
  assert.equal((await partnersApi({ action: "update", id: crypto.randomUUID(), name: "Valid Name" })).status, 404);
  assert.equal((await partnersApi({ action: "set_active", id: crypto.randomUUID(), active: false })).status, 404);
  assert.equal((await partnersApi({ action: "set_active", id: crypto.randomUUID(), active: "no" })).status, 400);
  assert.equal((await partnersApi({ action: "delete", id: crypto.randomUUID() })).status, 400, "there is deliberately no delete action");
});

test("duplicates: case-insensitive and whitespace-insensitive on create and rename; a partner may keep its own name", async () => {
  const a = await addPartner("Acme Cars"); const b = await addPartner("Blue Line");
  for (const dup of ["acme cars", "ACME   CARS", " Acme Cars "]) {
    const r = await partnersApi({ action: "create", name: dup });
    assert.equal(r.status, 409, dup); assert.equal((await r.json()).code, "duplicate_name");
  }
  assert.equal((await partnersApi({ action: "update", id: b.id, name: "acme CARS" })).status, 409, "renaming onto another partner is refused");
  assert.equal((await partnersApi({ action: "update", id: a.id, name: "ACME CARS", notes: "case-only change of its own name" })).status, 200, "its own name is not a duplicate");
  assert.equal(db.t("partners").length, 2);
  // A race the friendly check cannot see: the unique index is the backstop and is reported the same way.
  const real = db.from.bind(db);
  (db as any).from = (t: string) => { const q = real(t); if (t === "partners" && !(db as any).__raced) { const sel = q.select.bind(q); q.select = (c: string, o: any) => { const r = sel(c, o); if (r.op === "select") (db as any).__raced = true; return r; }; } return q; };
  (db as any).tables.partners.push({ id: crypto.randomUUID(), name: "Race Cars", is_active: true });
  const race = await partnersApi({ action: "create", name: "race   cars" });
  assert.equal(race.status, 409);
  delete (db as any).from; delete (db as any).__raced;
});

test("nameKey ignores case and repeated or surrounding whitespace (the app-level twin of the unique index)", () => {
  assert.equal(lib.nameKey("  ACME   Cars "), lib.nameKey("acme cars"));
  assert.notEqual(lib.nameKey("Acme Cars"), lib.nameKey("Acme Car"));
  assert.equal(lib.nameKey("Ünal Cars"), lib.nameKey("ünal   cars"));
});

test("partners are stored once, in one unified table, with the fields the brief asks for", async () => {
  await addPartner("Unified Co", "note");
  assert.equal(db.t("partners").length, 1);
  const row = db.t("partners")[0];
  for (const k of ["id", "name", "notes", "is_active", "created_at", "updated_at"]) assert.ok(k in row, k);
  assert.equal(db.t("affiliates").length, 0, "no second, parallel affiliates table");
});

// ============ 2. only active partners are selectable ============
test("partnerOptions lists active partners only (alphabetical), plus a booking's own deactivated partner flagged inactive", () => {
  const all = [{ id: "1", name: "Zed", is_active: true }, { id: "2", name: "alpha", is_active: true }, { id: "3", name: "Gone", is_active: false }, { id: "4", name: "Old", is_active: false }];
  assert.deepEqual(lib.partnerOptions(all, null).map((o) => o.name), ["alpha", "Zed"]);
  assert.deepEqual(lib.partnerOptions(all, "1").map((o) => o.name), ["alpha", "Zed"], "an active current partner is not duplicated");
  assert.deepEqual(lib.partnerOptions(all, "3"), [{ id: "2", name: "alpha", active: true }, { id: "1", name: "Zed", active: true }, { id: "3", name: "Gone", active: false }]);
  assert.ok(!lib.partnerOptions(all, "3").some((o) => o.id === "4"), "other inactive partners never appear");
});

test("the server refuses to newly assign an inactive partner, even if the browser sends it", async () => {
  const p = await addPartner("Soon Inactive"); await partnersApi({ action: "set_active", id: p.id, active: false });
  const b = seedBooking();
  const r = await fulfil(b.id, { mode: "partner", partnerId: p.id });
  assert.equal(r.status, 422); const body = await r.json(); assert.equal(body.code, "partner_inactive"); assert.equal(body.field, "partnerId");
  assert.equal(b.partner_id, null); assert.equal(b.fulfilment_mode, "review", "nothing was changed");
});

// ============ 3 + 4. Vanta / Needs staff review need no partner ============
test("Vanta and Needs staff review save without a partner and keep their existing meaning", async () => {
  const b = seedBooking({ fulfilment_mode: "partner", requires_manual_review: false });
  assert.equal((await fulfil(b.id, { mode: "vanta" })).status, 200);
  assert.equal(b.fulfilment_mode, "vanta"); assert.equal(b.requires_manual_review, false); assert.equal(b.partner_id, null);
  assert.equal((await fulfil(b.id, { mode: "review" })).status, 200);
  assert.equal(b.fulfilment_mode, "review"); assert.equal(b.requires_manual_review, true, "review still flags the booking for staff");
  assert.equal((await fulfil(b.id, { mode: "vanta", partnerId: "ignored-garbage" })).status, 200, "a stray partnerId is ignored in Vanta mode");
  assert.equal((await fulfil(b.id, { mode: "bogus" })).status, 422);
});

// ============ 5. Approved partner requires a valid active partner ============
test("Approved partner requires a valid, existing, active partner chosen from the list", async () => {
  const p = await addPartner("Valid Partner"); const b = seedBooking();
  for (const partnerId of [undefined, "", "not-a-uuid", 7]) {
    const r = await fulfil(b.id, { mode: "partner", partnerId });
    assert.equal(r.status, 422, JSON.stringify(partnerId)); assert.equal((await r.json()).code, "partner_required");
  }
  const ghost = await fulfil(b.id, { mode: "partner", partnerId: crypto.randomUUID() });
  assert.equal(ghost.status, 422); assert.equal((await ghost.json()).code, "partner_not_found");
  assert.equal(b.fulfilment_mode, "review", "none of the failed attempts changed the booking");
  const ok = await fulfil(b.id, { mode: "partner", partnerId: p.id });
  assert.equal(ok.status, 200);
  assert.equal(b.fulfilment_mode, "partner"); assert.equal(b.requires_manual_review, false);
});

// ============ 6. the stable id is persisted and restored ============
test("the partner's database id is stored on the booking (with its name as a snapshot) and the logs record who/what", async () => {
  const p = await addPartner("Persisted Partner"); const b = seedBooking();
  await fulfil(b.id, { mode: "partner", partnerId: p.id });
  assert.equal(b.partner_id, p.id, "the stable id is saved, not just a label");
  assert.equal(b.partner_name, "Persisted Partner");
  const log = db.t("activity_logs").find((l: any) => l.action === "booking.fulfilment");
  assert.equal(log.meta.partnerId, p.id); assert.equal(log.meta.mode, "partner"); assert.equal(log.actor_id, "admin-1");
});

test("reopening a booking restores the partner; a rename shows the live name; the legacy typed name still displays", async () => {
  const p = await addPartner("Before Rename"); const b = seedBooking();
  await fulfil(b.id, { mode: "partner", partnerId: p.id });
  await partnersApi({ action: "update", id: p.id, name: "After Rename" });
  const partner = db.t("partners").find((x: any) => x.id === b.partner_id);
  assert.equal(lib.fulfilmentSummary(b, partner).text, "Approved partner: After Rename");
  const opts = lib.partnerOptions(db.t("partners"), b.partner_id);
  assert.ok(opts.some((o) => o.id === b.partner_id && o.active), "the dropdown contains the saved partner, so it is shown as selected");
  // Older booking: only a typed name exists.
  const legacy = lib.fulfilmentSummary({ fulfilment_mode: "partner", partner_name: "Typed Name Cars" }, null);
  assert.deepEqual(legacy, { text: "Approved partner: Typed Name Cars", inactive: false, legacy: true });
  assert.equal(lib.fulfilmentSummary({ fulfilment_mode: "vanta" }, null).text, "Vanta");
  assert.equal(lib.fulfilmentSummary({ fulfilment_mode: "review" }, null).text, "Needs staff review");
  assert.equal(lib.fulfilmentSummary({ fulfilment_mode: null }, null).text, "Needs staff review");
});

test("changing Approved partner to Vanta or Needs staff review clears the partner: no stale assignment is left", async () => {
  const p = await addPartner("Clear Me"); const b = seedBooking();
  for (const mode of ["vanta", "review"]) {
    await fulfil(b.id, { mode: "partner", partnerId: p.id }); assert.equal(b.partner_id, p.id);
    assert.equal((await fulfil(b.id, { mode })).status, 200);
    assert.equal(b.partner_id, null, `${mode}: id cleared`); assert.equal(b.partner_name, null, `${mode}: name cleared`);
    const log = db.t("activity_logs").filter((l: any) => l.action === "booking.fulfilment").at(-1);
    assert.equal(log.meta.previousPartnerId, p.id, "the audit log still records who it was moved away from");
  }
});

test("switching directly from one partner to another replaces the assignment", async () => {
  const a = await addPartner("First"); const c = await addPartner("Second"); const b = seedBooking();
  await fulfil(b.id, { mode: "partner", partnerId: a.id }); await fulfil(b.id, { mode: "partner", partnerId: c.id });
  assert.equal(b.partner_id, c.id); assert.equal(b.partner_name, "Second");
});

// ============ 7. deactivation never breaks history ============
test("deactivating a partner keeps its bookings, its name and its association; it is still readable and re-savable there only", async () => {
  const p = await addPartner("History Partner"); const b = seedBooking(); const other = seedBooking({ reference: "VT-T2" });
  await fulfil(b.id, { mode: "partner", partnerId: p.id });
  await partnersApi({ action: "set_active", id: p.id, active: false });
  assert.equal(b.partner_id, p.id, "the association is untouched"); assert.equal(b.fulfilment_mode, "partner");
  const partner = db.t("partners").find((x: any) => x.id === p.id);
  const s = lib.fulfilmentSummary(b, partner);
  assert.deepEqual([s.text, s.inactive], ["Approved partner: History Partner", true], "the historical name shows, flagged inactive");
  assert.ok(lib.partnerOptions(db.t("partners"), b.partner_id).some((o) => o.id === p.id && !o.active), "still visible (as inactive) on its own booking");
  assert.ok(!lib.partnerOptions(db.t("partners"), other.partner_id).some((o) => o.id === p.id), "but not offered on any other booking");
  // Re-saving the same assignment (for example to fix nothing else) must not fail because the partner was deactivated later.
  assert.equal((await fulfil(b.id, { mode: "partner", partnerId: p.id })).status, 200);
  // A different booking cannot take it.
  assert.equal((await fulfil(other.id, { mode: "partner", partnerId: p.id })).status, 422);
  assert.equal(other.partner_id, null);
  // Booking can still move to Vanta afterwards (and the partner row stays).
  assert.equal((await fulfil(b.id, { mode: "vanta" })).status, 200);
  assert.equal(db.t("partners").length, 1);
});

test("database backstops (as migration 0019 defines them): no delete of a referenced partner; no partner on a non-partner booking; no inactive partner on a new assignment", async () => {
  const p = await addPartner("Backstop"); const b = seedBooking();
  await fulfil(b.id, { mode: "partner", partnerId: p.id });
  const del = await db.from("partners").delete().eq("id", p.id);
  assert.equal(del.error.code, "23503", "ON DELETE RESTRICT");
  assert.equal(db.t("partners").length, 1);
  const bad = await db.from("bookings").update({ fulfilment_mode: "vanta" }).eq("id", b.id); // forgets to clear partner_id
  assert.equal(bad.error.code, "23514", "bookings_partner_requires_partner_mode");
  // A partner deactivated in the instant between the route's check and its write is stopped by the trigger; the route turns that into a clear message.
  const q = await addPartner("Race Partner"); const c = seedBooking({ reference: "VT-T3" });
  const orig = db.from.bind(db);
  (db as any).from = (t: string) => { if (t === "partners") { const r = orig(t); const m = r.maybeSingle.bind(r); r.maybeSingle = async () => { const out = await m(); db.t("partners").find((x: any) => x.id === q.id).is_active = false; return out; }; return r; } return orig(t); };
  const raced = await fulfil(c.id, { mode: "partner", partnerId: q.id });
  assert.equal(raced.status, 422); assert.match((await raced.json()).error, /just deactivated/);
  assert.equal(c.partner_id, null);
});

// ============ 8. authorization ============
test("unauthorized users cannot manage partners or assign them", async () => {
  const p = await addPartner("Protected"); const b = seedBooking();
  const calls = () => [
    partnersApi({ action: "create", name: "Intruder Cars" }), partnersApi({ action: "update", id: p.id, name: "Hacked" }), partnersApi({ action: "set_active", id: p.id, active: false }),
    fulfil(b.id, { mode: "partner", partnerId: p.id }),
  ];
  (globalThis as any).__cookies = {};
  for (const r of await Promise.all(calls())) assert.equal(r.status, 401, "no session");
  (globalThis as any).__cookies = { vt_at: "bad-token" };
  for (const r of await Promise.all(calls())) assert.equal(r.status, 401, "invalid session");
  signIn(); db.tables.admin_users = []; // a valid Supabase user who is NOT in admin_users
  for (const r of await Promise.all(calls())) assert.equal(r.status, 401, "signed in but not an admin");
  db.seed("admin_users", [{ user_id: "admin-1", email: "a@x.com" }]);
  for (const r of await Promise.all([partnersApi({ action: "create", name: "CSRF Cars" }, { origin: "https://evil.test" }), fulfil(b.id, { mode: "vanta" }).then(() => opsApi({ id: b.id, action: "fulfilment", mode: "vanta" }, { origin: "https://evil.test" }))])) assert.equal(r.status, 403, "cross-site request");
  assert.equal(db.t("partners").length, 1); assert.equal(db.t("partners")[0].name, "Protected"); assert.equal(db.t("partners")[0].is_active, true);
  assert.equal(b.partner_id, null);
});

test("the service-role key and partner writes stay server-side; bookings are not writable through the generic editor", () => {
  const client = ["src/components/admin/PartnersManager.tsx", "src/components/admin/BookingOps.tsx"].map(read).join("\n");
  assert.doesNotMatch(client, /SERVICE_ROLE|supabase\/admin|getAdminClient|createClient/, "no database client or key in browser code");
  assert.match(read("src/app/api/admin/partners/route.ts"), /guard\(request\)/);
  assert.match(read("src/app/api/admin/bookings/ops/route.ts"), /guard\(request\)/);
  const resources = read("src/lib/admin/resources.ts");
  assert.doesNotMatch(resources, /partner_id|fulfilment_mode|partner_name/, "partner assignment is not in the generic CRUD whitelist");
  assert.doesNotMatch(read("src/app/api/admin/partners/route.ts"), /\.delete\(\)/, "no delete path");
});

// ============ 9. existing workflows keep working ============
test("bookings without a partner keep working: other operations are unaffected", async () => {
  const b = seedBooking({ status: "confirmed" });
  const r = await opsApi({ id: b.id, action: "no_show", reason: "Passenger did not appear", chargeDollars: "", chargeStatus: "none" });
  assert.equal(r.status, 200); assert.equal(b.status, "no_show"); assert.equal(b.partner_id, null);
  assert.equal((await opsApi({ id: crypto.randomUUID(), action: "fulfilment", mode: "vanta" })).status, 404, "unknown booking is still a 404");
  assert.equal((await opsApi({ id: b.id, action: "nope" })).status, 400);
});

test("before migration 0019 is applied: Vanta / review still save exactly as before, partner assignment says what to do, nothing crashes", async () => {
  const b = seedBooking({ fulfilment_mode: "partner", partner_name: "Typed Name" });
  const real = db.from.bind(db);
  (db as any).from = (t: string) => {
    const q = real(t);
    if (t === "bookings") {
      const upd = q.update.bind(q);
      q.update = (p: any) => { const r = upd(p); if ("partner_id" in p) r.run = async () => ({ data: null, error: { code: "42703", message: "column bookings.partner_id does not exist" }, count: null }); return r; };
      const sel = q.select.bind(q);
      q.select = (c: string, o: any) => { const r = sel(c, o); if (c === "partner_id") r.run = async () => ({ data: null, error: { code: "42703", message: "column bookings.partner_id does not exist" }, count: null }); return r; };
    }
    return q;
  };
  assert.equal((await fulfil(b.id, { mode: "vanta" })).status, 200);
  assert.equal(b.fulfilment_mode, "vanta"); assert.equal(b.partner_name, null);
  db.dropTableForTest("partners");
  const r = await fulfil(b.id, { mode: "partner", partnerId: crypto.randomUUID() });
  assert.equal(r.status, 503); assert.match((await r.json()).error, /0019/);
  const list = await partnersApi({ action: "create", name: "No Table Yet" });
  assert.equal(list.status, 503); assert.match((await list.json()).error, /0019_affiliates_partners/);
});

test("the booking page loads partners defensively and the dropdown is wired to the real data", () => {
  const page = read("src/app/admin/(panel)/bookings/[id]/page.tsx");
  assert.match(page, /from\("partners"\)/); assert.match(page, /partnersQ\.error \? \[\]/, "a missing table does not break the booking page");
  assert.match(page, /partnerId=\{bookingPartnerId\}/); assert.match(page, /partnerOptions=\{partnerOptions\(partnerRows, bookingPartnerId\)\}/);
  assert.match(page, /key=\{`\$\{b\.fulfilment_mode\}:/, "the form re-initialises from saved data");
  const ui = read("src/components/admin/BookingOps.tsx");
  assert.match(ui, /Select Affiliate \/ Partner/); assert.match(ui, /mode === "partner" && \(/, "the selector is shown only for Approved partner");
  assert.match(ui, /value="review">Needs staff review/); assert.match(ui, /value="vanta">Vanta/); assert.match(ui, /value="partner">Approved partner/);
  assert.match(ui, /required aria-required="true"/); assert.match(ui, /disabled=\{busy === "fulfilment"\}/, "no double submit");
  assert.match(ui, /\.\.\.\(mode === "partner" \? \{ partnerId \} : \{\}\)/, "a partner id is only sent for Approved partner");
  assert.match(read("src/components/admin/AdminSidebar.tsx"), /\["\/admin\/partners", "Affiliates & Partners"\]/);
});

// ============ migration ============
const MIGRATIONS = readdirSync("supabase/migrations").filter((f) => f.endsWith(".sql")).sort();
const M19 = "0019_affiliates_partners.sql";
const sql = read(`supabase/migrations/${M19}`);
const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

test("0019 is the next versioned migration, additive, and only touches partners and one new bookings column", () => {
  assert.equal(MIGRATIONS.filter((f) => f.startsWith("0019_")).length, 1);
  assert.equal(MIGRATIONS.indexOf(M19), MIGRATIONS.indexOf("0018_public_content_read_grants.sql") + 1, "directly after 0018");
  assert.match(sql, /^-- 0019:/);
  assert.doesNotMatch(code, /\b(drop\s+table|truncate|delete\s+from|drop\s+column|update\s+public\.|alter\s+table\s+public\.(?!partners|bookings))/i, "nothing destructive, no data rewrite");
  assert.match(code, /create table if not exists public\.partners/); assert.match(code, /add column if not exists partner_id uuid references public\.partners\(id\) on delete restrict/);
  assert.doesNotMatch(code, /payments|stripe|paypal|pricing/i, "payment and pricing tables are not touched");
});

test("0019 secures the table: RLS on, admin-only policy, no anon access, no delete grant, explicit service-role grant", () => {
  assert.match(code, /alter table public\.partners enable row level security/);
  assert.match(code, /create policy "admin full access" on public\.partners\s+for all to authenticated using \(public\.is_admin\(\)\) with check \(public\.is_admin\(\)\)/);
  assert.match(code, /revoke all on public\.partners from anon/);
  assert.match(code, /grant select, insert, update on public\.partners to service_role/);
  assert.doesNotMatch(code, /to anon|to public/i, "nothing is granted to anon or public");
  assert.doesNotMatch(code, /grant[^;]*delete/i);
});

test("0019 enforces the integrity rules in the database: unique name ignoring case, partner only in partner mode, active partners only, idempotent", () => {
  assert.match(code, /create unique index if not exists partners_name_unique on public\.partners \(lower\(regexp_replace\(btrim\(name\)/);
  assert.match(code, /check \(partner_id is null or fulfilment_mode = 'partner'\)/);
  assert.match(code, /enforce_active_booking_partner/); assert.match(code, /is_active for share/);
  assert.match(code, /create or replace function public\.enforce_active_booking_partner/); assert.match(code, /drop trigger if exists enforce_active_booking_partner/);
  assert.match(code, /create trigger set_updated_at before update on public\.partners/);
  assert.match(code, /char_length\(btrim\(name\)\) between 2 and 120/);
});
