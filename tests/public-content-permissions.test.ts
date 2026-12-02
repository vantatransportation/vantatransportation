// Public website content permissions ("permission denied for table vehicle_standards / faqs / site_content").
//
// What this proves: the migration SQL grants the public role SELECT only (static checks on the real .sql files), and the real
// getSiteData() / admin routes behave correctly against an in-memory role model that mirrors PostgreSQL's order of checks
// (table GRANT first, then RLS). The grants in that model are PARSED FROM migration 0018, so removing or widening them fails here.
// What this does NOT prove: that a live Supabase project has applied 0018. There is no network or Postgres here; verify with the
// queries in FIX_NOTES_PUBLIC_CONTENT_PERMISSIONS.md after running the migration.
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
// @ts-ignore: plain JS helper
import { FakeDb } from "./integration/fakedb.mjs";

const root = new URL("../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), "utf8");
const MIGRATIONS = readdirSync(new URL("supabase/migrations/", root)).filter((f) => f.endsWith(".sql")).sort();
const M18_FILE = "0018_public_content_read_grants.sql";
const m18 = read(`supabase/migrations/${M18_FILE}`);
/** SQL without comments, lower-cased: what the database would actually execute. */
const code = (sql: string) => sql.replace(/--[^\n]*/g, "").toLowerCase();

const REPORTED = ["vehicle_standards", "faqs", "site_content"];
const grantedTables = (): string[] => {
  const m = code(m18).match(/foreach t in array array\[([^\]]+)\]/);
  assert.ok(m, "0018 must list its tables in one array");
  return [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
};
const PUBLIC_TABLES = grantedTables();

// ---------------------------------------------------------------- migration: static checks
test("0018 is the next versioned migration and follows the existing file/idempotency conventions", () => {
  assert.ok(MIGRATIONS.includes(M18_FILE), "0018 must exist"); // later migrations (0019+) may follow it: it no longer has to be the newest
  assert.ok(MIGRATIONS.indexOf(M18_FILE) === MIGRATIONS.findIndex((f) => f.startsWith("0018_")), "0018 keeps its place in the sequence");
  assert.equal(MIGRATIONS.filter((f) => f.startsWith("0018_")).length, 1, "only one 0018");
  assert.match(m18, /^-- 0018:/, "starts with the same header comment style as 0015/0016/0017");
  assert.ok(code(m18).includes("to_regclass"), "tables that do not exist yet are skipped, not an error");
});

test("0018 covers the three reported tables and every other public-read content table", () => {
  for (const t of REPORTED) assert.ok(PUBLIC_TABLES.includes(t), `${t} is granted`);
  // Every table that a migration exposes through an anon SELECT policy needs the grant too (promotions was failing silently).
  const policyTables = new Set<string>();
  for (const f of MIGRATIONS) {
    for (const m of code(read(`supabase/migrations/${f}`)).matchAll(/create policy "[^"]+"\s+on public\.([a-z_]+)\s+for select to anon/g)) policyTables.add(m[1]);
  }
  for (const t of policyTables) {
    if (t === "vehicle_tiers") continue; // 0015 owns this one with column-level grants (hides fixed_price_cents)
    assert.ok(PUBLIC_TABLES.includes(t), `public.${t} has an anon read policy but no grant in 0018`);
  }
  for (const t of ["vehicle_tiers", "bookings", "customers", "payments", "pricing_configs", "admin_users", "fleet_applications", "drivers", "notification_logs"]) {
    assert.ok(!PUBLIC_TABLES.includes(t), `${t} must NOT be exposed`);
  }
});

test("0018 grants SELECT only: no write grants, no grant-all, no PUBLIC, no RLS bypass, nothing destructive", () => {
  const c = code(m18);
  const grants = [...c.matchAll(/execute format\('(grant[^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(grants, ["grant select on public.%i to anon, authenticated"], "exactly one grant: SELECT to anon, authenticated");
  assert.ok(!/grant\s+(all|insert|update|delete|truncate|references|trigger)/.test(c), "no write or broad grants");
  assert.ok(!/\bto\s+public\b/.test(c), "never granted to PUBLIC");
  assert.ok(!/service_role/.test(c), "service_role is not touched");
  assert.ok(!/disable row level security|no force row level security|bypassrls|security definer/.test(c), "RLS is never weakened");
  assert.ok(c.includes("enable row level security"), "RLS is (re-)enabled before anything is granted");
  assert.ok(c.indexOf("enable row level security") < c.indexOf("grant select"), "RLS is enabled BEFORE the grant");
  assert.ok(/revoke all on public\.%i from anon/.test(c), "stale anon privileges (writes) are removed");
  assert.ok(!/\b(drop\s+(table|policy|column|schema)|truncate|delete\s+from|insert\s+into|update\s+public)/.test(c), "no destructive or data-changing SQL");
});

test("0018 does not contain secrets", () => {
  assert.ok(!/eyJ[A-Za-z0-9_-]{20,}|sb_secret_|sk_(live|test)_/.test(m18));
});

test("row policies still allow the public to read ONLY published rows, and no migration lets anon write", () => {
  const all = MIGRATIONS.map((f) => code(read(`supabase/migrations/${f}`))).join("\n");
  const policies = [...all.matchAll(/create policy "([^"]+)"\s+on ([a-z_.]+)\s+for (\w+) to ([a-z_, ]+?)(?:\s+using|\s+with)/g)].map((m) => ({ name: m[1], table: m[2], cmd: m[3], roles: m[4].split(",").map((r) => r.trim()) }));
  const anon = policies.filter((p) => p.roles.includes("anon"));
  assert.ok(anon.length >= 9, "the public read policies are still defined");
  for (const p of anon) {
    if (p.table.startsWith("storage.")) continue;
    assert.equal(p.cmd, "select", `${p.table}: policy "${p.name}" gives anon more than SELECT`);
  }
  // 0002 + 0010 + 0011: unpublished or internal rows are excluded in the policy itself.
  assert.match(code(read("supabase/migrations/0002_rls.sql")), /"public read active faqs"[^;]*using \(is_active\)/);
  assert.match(code(read("supabase/migrations/0002_rls.sql")), /"public read active standards"[^;]*using \(is_active\)/);
  assert.match(code(read("supabase/migrations/0002_rls.sql")), /"public read site content"[^;]*using \(group_name <> 'settings'\)/);
  assert.match(code(read("supabase/migrations/0002_rls.sql")), /"public read live promotions"[^;]*using \(\s*is_active and/);
  // Admin writes are authenticated + is_admin() only.
  assert.match(code(read("supabase/migrations/0002_rls.sql")), /"admin full access" on public\.%i for all to authenticated using \(public\.is_admin\(\)\) with check \(public\.is_admin\(\)\)/);
});

// ---------------------------------------------------------------- code paths and key exposure
test("code paths: the public content read uses the anon client; service-role stays server-only", () => {
  const content = read("src/lib/content.ts");
  const publicBlock = content.slice(content.indexOf("export const getSiteData"));
  assert.match(publicBlock, /const db = getPublicClient\(\);/);
  for (const t of ["vehicle_standards", "faqs", "site_content"]) assert.ok(publicBlock.includes(`from("${t}")`), `${t} is read in getSiteData`);
  // Writes to the three tables exist only in admin routes behind guard() (service-role).
  for (const f of ["src/app/api/admin/content/route.ts", "src/app/api/admin/family/route.ts", "src/app/api/admin/crud/route.ts"]) assert.match(read(f), /guard\(request\)|requireAdmin|getAdminClient/);
  assert.match(read("src/lib/supabase/admin.ts"), /^import "server-only";/, "the admin client cannot be bundled for the browser");
  assert.match(read("src/lib/supabase/public.ts"), /NEXT_PUBLIC_SUPABASE_ANON_KEY/);
  assert.ok(!/SERVICE_ROLE/.test(read("src/lib/supabase/public.ts")));
});

test("the service-role key is never referenced from client components or NEXT_PUBLIC variables", () => {
  const walk = (dir: URL): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(new URL(`${e.name}/`, dir)) : [new URL(e.name, dir).pathname]));
  const files = walk(new URL("src/", root)).filter((f) => /\.(ts|tsx)$/.test(f));
  for (const f of files) {
    const s = readFileSync(f, "utf8");
    assert.ok(!/NEXT_PUBLIC_[A-Z_]*SERVICE/i.test(s), `${f} exposes a NEXT_PUBLIC service key`);
    if (/^\s*["']use client["']/.test(s)) {
      assert.ok(!/SUPABASE_SERVICE_ROLE_KEY|supabase\/admin/.test(s), `${f} is a client component and must not touch the service-role key`);
    }
  }
  assert.ok(!/SUPABASE_SERVICE_ROLE_KEY/.test(read("next.config.ts")), "not injected through next.config env");
});

// ---------------------------------------------------------------- behaviour against a GRANT-then-RLS role model
const logs: string[] = [];
const realConsole = { error: console.error, warn: console.warn, info: console.info };
let svc: any;
let content: any;
let contentRoute: any;
const original = { ...process.env };

const DENIED = (table: string) => ({ data: null, error: { message: `permission denied for table ${table}`, code: "42501" } });
/** A chain that resolves to "permission denied" whatever is called on it. */
const denyChain = (table: string): any => new Proxy(function () {}, { get: (_t, p) => (p === "then" ? (res: any, rej: any) => Promise.resolve(DENIED(table)).then(res, rej) : () => denyChain(table)), apply: () => denyChain(table) });

/** The anonymous role: PostgreSQL checks the GRANT first (42501), then RLS filters rows. Only SELECT is ever honoured. */
function anonRole(selectGrants: string[]) {
  const rls: Record<string, (r: any) => boolean> = {
    faqs: (r) => r.is_active === true,
    vehicle_standards: (r) => r.is_active === true,
    vehicle_categories: (r) => r.is_active === true,
    vehicles: (r) => r.is_active === true,
    hero_slides: (r) => r.is_active === true,
    hero_settings: () => true,
    vehicle_tier_assignments: () => true,
    site_content: (r) => r.group_name !== "Settings",
    promotions: (r) => r.is_active === true && (!r.starts_at || r.starts_at <= new Date().toISOString()) && (!r.ends_at || r.ends_at >= new Date().toISOString()),
  };
  return {
    from(table: string) {
      const granted = selectGrants.includes(table);
      return {
        select: (...a: any[]) => {
          if (!granted) return denyChain(table);
          const view: any = new FakeDb();
          view.tables = { ...svc.tables, [table]: svc.t(table).filter(rls[table] ?? (() => false)) };
          return view.from(table).select(...a);
        },
        insert: () => denyChain(table), update: () => denyChain(table), upsert: () => denyChain(table), delete: () => denyChain(table),
      };
    },
  };
}
const useClients = (anon: any) => {
  (globalThis as any).__fakeDbByKey = { anonkey: anon, svckey: svc };
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anonkey";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "svckey";
};
const seedContent = () => {
  svc.seed("faqs", [{ question: "Published Q", answer: "A1", sort_order: 1, is_active: true }, { question: "Draft Q", answer: "A2", sort_order: 2, is_active: false }]);
  svc.seed("vehicle_standards", [{ title: "Clean", description: "d", sort_order: 1, is_active: true }, { title: "Hidden standard", description: "d", sort_order: 2, is_active: false }]);
  svc.seed("site_content", [
    { key: "hero.title", label: "Hero", group_name: "Home", value: "Published hero", is_placeholder: false },
    { key: "settings.notify_status_changes", label: "Internal switch", group_name: "Settings", value: true, is_placeholder: false },
  ]);
  svc.seed("promotions", [
    { title: "Live promo", description: "", display_frequency: "once", show_on_mobile: true, is_active: true, starts_at: null, ends_at: null },
    { title: "Draft promo", description: "", display_frequency: "once", show_on_mobile: true, is_active: false, starts_at: null, ends_at: null },
  ]);
};

before(async () => {
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "http://fake" });
  for (const level of ["error", "warn", "info"] as const) (console as any)[level] = (...a: unknown[]) => logs.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "));
  content = await import("../src/lib/content.ts");
  contentRoute = await import("../src/app/api/admin/content/route.ts");
});
beforeEach(() => {
  logs.length = 0;
  svc = new FakeDb();
  (globalThis as any).__fakeDb = svc;
  svc.seed("admin_users", [{ user_id: "admin-1", email: "a@x.com" }]);
  (globalThis as any).__cookies = {};
  seedContent();
});
test.after(() => {
  Object.assign(console, realConsole);
  for (const k of Object.keys(process.env)) if (!(k in original)) delete process.env[k];
  Object.assign(process.env, original);
});

test("REPRODUCTION: without table grants the exact production error appears and the built-in text is shown", async () => {
  useClients(anonRole([]));
  const site = await content.getSiteData();
  assert.equal(site.source, "defaults");
  const line = logs.find((l) => l.includes("Supabase read failed; showing built-in website text"));
  assert.ok(line, "the production log line is reproduced");
  for (const t of REPORTED) assert.ok(line!.includes(`permission denied for table ${t}`), `${t} denied`);
});

test("FIX: with the grants from 0018 the public site reads Supabase, and only published rows", async () => {
  useClients(anonRole(PUBLIC_TABLES));
  const site = await content.getSiteData();
  assert.equal(site.source, "supabase");
  assert.ok(!logs.some((l) => l.includes("permission denied")), "no permission errors are logged");
  assert.deepEqual(site.faqs.map((f: any) => f.question), ["Published Q"], "inactive FAQ is not public");
  assert.deepEqual(site.standards.map((s: any) => s.title), ["Clean"], "inactive standard is not public");
  assert.equal(site.content["hero.title"], "Published hero");
  assert.ok(!("settings.notify_status_changes" in site.content), "the Settings group stays hidden from the public");
  assert.equal(site.promotion?.title, "Live promo", "only the live promotion is public");
});

test("a failed promotions read is logged, not silent", async () => {
  useClients(anonRole(PUBLIC_TABLES.filter((t) => t !== "promotions")));
  const site = await content.getSiteData();
  assert.equal(site.source, "supabase", "optional promotions do not take the whole site down");
  assert.equal(site.promotion, null);
  assert.ok(logs.some((l) => l.includes("promotions read failed") && l.includes("permission denied for table promotions")));
});

test("UNAUTHORIZED WRITES: the public role cannot insert, update, delete or upsert on any public content table", async () => {
  useClients(anonRole(PUBLIC_TABLES));
  const anon: any = anonRole(PUBLIC_TABLES);
  const before = JSON.stringify(svc.tables);
  for (const t of PUBLIC_TABLES) {
    for (const [op, run] of [
      ["insert", () => anon.from(t).insert({ question: "x", answer: "y" })],
      ["update", () => anon.from(t).update({ is_active: false }).eq("is_active", true)],
      ["delete", () => anon.from(t).delete().neq("id", "none")],
      ["upsert", () => anon.from(t).upsert({ key: "hero.title", value: "defaced" }, { onConflict: "key" })],
    ] as const) {
      const res = await (run as () => Promise<any>)();
      assert.equal(res.error?.code, "42501", `${op} on ${t} must be permission denied`);
    }
  }
  assert.equal(JSON.stringify(svc.tables), before, "no data changed");
});

test("the three admin-managed tables are still writable by the admin (service-role) route, and only by an admin", async () => {
  useClients(anonRole(PUBLIC_TABLES));
  const post = (body: object) => contentRoute.POST(new Request("http://site.test/api/admin/content", { method: "POST", headers: { "content-type": "application/json", origin: "http://site.test", "x-forwarded-host": "site.test" }, body: JSON.stringify(body) }));
  // No session: rejected, nothing written.
  const anonymous = await post({ key: "hero.title", value: "defaced" });
  assert.ok([401, 403].includes(anonymous.status), `unauthenticated write rejected (got ${anonymous.status})`);
  assert.equal(svc.t("site_content").find((r: any) => r.key === "hero.title").value, "Published hero");
  // Admin session: allowed, and the public read sees the new published value.
  (globalThis as any).__cookies = { vt_at: "good" };
  assert.equal((await post({ key: "hero.title", value: "New hero" })).status, 200);
  const site = await content.getSiteData();
  assert.equal(site.content["hero.title"], "New hero");
});
