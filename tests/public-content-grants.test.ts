// Public website content: "permission denied for table vehicle_standards / faqs / site_content" (production log
//   "[site] Supabase read failed; showing built-in website text").
//
// What is and is NOT verified here (no network, no live Supabase/Postgres):
//   * The SQL text of migration 0018 is parsed by a tiny GRANT/REVOKE evaluator, so the tests check what the migration would give the
//     anon role, not just that certain words appear in the file. It is a model of the SQL text, NOT a run on a real Postgres.
//   * A role-aware client (privileges from that evaluator + the RLS visibility rules written in 0002) feeds the real getSiteData(), so the
//     before/after behaviour of the public read path is exercised end to end against in-memory data.
//   * The admin write routes are called without an admin session to prove they still refuse and write nothing.
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
// @ts-ignore: plain JS helper
import { FakeDb } from "./integration/fakedb.mjs";

const MIGRATIONS = readdirSync("supabase/migrations").filter((f) => f.endsWith(".sql")).sort();
const sqlOf = (f: string) => readFileSync(`supabase/migrations/${f}`, "utf8");
const stripComments = (s: string) => s.replace(/--.*$/gm, "");
const ALL_SQL = MIGRATIONS.map((f) => stripComments(sqlOf(f))).join("\n");
const file0018 = MIGRATIONS.filter((f) => f.startsWith("0018"));

const REQUIRED = ["vehicle_standards", "faqs", "site_content"];

/** Evaluates the GRANT/REVOKE statements of a migration that loops over a table array, for ONE role, starting from "no privileges". */
function privilegesFor(sql: string, role: string): Set<string> {
  const code = stripComments(sql);
  const arr = code.match(/foreach\s+t\s+in\s+array\s+array\[([\s\S]*?)\]\s*loop/i);
  assert.ok(arr, "the migration loops over an explicit table list");
  const tables = [...arr![1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  const held = new Set<string>();
  const ops = [...code.matchAll(/execute\s+format\(\s*'(grant|revoke)\s+([a-z, ]+?)\s+on\s+public\.%I\s+(?:to|from)\s+([a-z_, ]+?)'\s*,\s*t\s*\)/gi)];
  assert.ok(ops.length >= 2, "grant and revoke statements were parsed");
  for (const t of tables) {
    for (const [, verb, privs, roles] of ops) {
      if (!roles.split(",").map((r) => r.trim()).includes(role)) continue;
      for (const p of privs.split(",").map((x) => x.trim())) {
        if (verb.toLowerCase() === "grant") held.add(`${t}:${p}`); else held.delete(`${t}:${p}`);
      }
    }
  }
  return held;
}

/** A role-aware client over FakeDb: table privileges first (42501, like Postgres), then row visibility (RLS), as in migration 0002. */
const rlsVisible: Record<string, (r: any) => boolean> = {
  faqs: (r) => r.is_active === true, vehicle_standards: (r) => r.is_active === true, site_content: (r) => r.group_name !== "Settings",
  vehicles: (r) => r.is_active === true, vehicle_categories: (r) => r.is_active === true, promotions: (r) => r.is_active === true,
};
function denied(table: string, message = `permission denied for table ${table}`): any {
  const res = { data: null, error: { code: "42501", message } };
  const p: any = new Proxy(function () {}, {
    get: (_t, k) => (k === "then" ? (a: any, b: any) => Promise.resolve(res).then(a, b) : k === "maybeSingle" || k === "single" ? () => Promise.resolve(res) : () => p),
  });
  return p;
}
function roleClient(base: any, held: Set<string>): any {
  return {
    from(table: string) {
      const view = () => { const tmp: any = new FakeDb(); tmp.tables = { ...base.tables, [table]: base.t(table).filter(rlsVisible[table] ?? (() => true)) }; return tmp.from(table); };
      const write = (op: string) => (...a: any[]) => (held.has(`${table}:${op}`) ? denied(table, `new row violates row-level security policy for table "${table}"`) : denied(table));
      return {
        select: (...a: any[]) => (held.has(`${table}:select`) ? (view() as any).select(...a) : denied(table)),
        insert: write("insert"), update: write("update"), upsert: write("insert"), delete: write("delete"),
      };
    },
  };
}

let db: any, content: any, contentApi: any;
const logs: { level: string; msg: string }[] = [];
const realConsole = { error: console.error, warn: console.warn, info: console.info };
const original = { ...process.env };
const use = (anon: any, service: any = null) => {
  (globalThis as any).__fakeDbByKey = { ...(anon ? { anon } : {}), ...(service ? { svckey: service } : {}) };
  if (anon) process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon"; else delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (service) process.env.SUPABASE_SERVICE_ROLE_KEY = "svckey"; else delete process.env.SUPABASE_SERVICE_ROLE_KEY;
};
const seedContent = () => {
  db.seed("faqs", [{ question: "Published?", answer: "Yes", sort_order: 1, is_active: true }, { question: "Draft?", answer: "Hidden", sort_order: 2, is_active: false }]);
  db.seed("vehicle_standards", [{ title: "Clean", description: "Always", sort_order: 1, is_active: true }, { title: "Draft standard", description: "x", sort_order: 2, is_active: false }]);
  db.seed("site_content", [
    { key: "home.headline", label: "h", group_name: "Home", value: "Published headline", is_placeholder: false },
    { key: "settings.notify_status_changes", label: "s", group_name: "Settings", value: true, is_placeholder: false },
  ]);
};

before(async () => {
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "http://fake" });
  for (const level of ["error", "warn", "info"] as const) (console as any)[level] = (...a: unknown[]) => logs.push({ level, msg: a.map((x) => (typeof x === "object" && x !== null ? JSON.stringify(x) : String(x))).join(" ") });
  content = await import("../src/lib/content.ts");
  contentApi = await import("../src/app/api/admin/content/route.ts");
});
beforeEach(() => {
  db = new FakeDb();
  (globalThis as any).__fakeDb = db;
  (globalThis as any).__cookies = {};
  (globalThis as any).__revalidated = 0;
  logs.length = 0;
  seedContent();
});
test.after?.(() => { Object.assign(console, realConsole); process.env = original; });

// ---- migration 0018 -------------------------------------------------------------------------------------------------------------------

test("migration 0018 exists once, is additive and idempotent, and never widens access", () => {
  assert.equal(file0018.length, 1);
  const sql = stripComments(sqlOf(file0018[0])).toLowerCase();
  assert.ok(!/drop\s+(table|column|policy|function)|truncate\s+(table\s+)?public|delete\s+from|update\s+public\.|insert\s+into|alter\s+table|create\s+table|disable\s+row\s+level/.test(sql), "no destructive or schema-changing SQL, RLS never disabled");
  assert.ok(!/grant\s+all|to\s+public\b|service_role|with\s+grant\s+option|alter\s+default\s+privileges|on\s+all\s+tables/.test(sql), "no ALL grants, no PUBLIC, no blanket schema grants");
  assert.ok(/to_regclass/.test(sql), "tables that do not exist yet are skipped, not an error");
  assert.ok(!/(^|\W)grant\s+[^;]*\b(insert|update|delete|truncate)\b[^;]*\bto\b/.test(sql), "no write privilege is ever granted");
});

test("migration 0018 gives anon (and signed-in users) SELECT on exactly the published-content tables, and anon nothing that writes", () => {
  const sql = sqlOf(file0018[0]);
  const anon = privilegesFor(sql, "anon"), authed = privilegesFor(sql, "authenticated");
  for (const t of REQUIRED) assert.ok(anon.has(`${t}:select`), `anon can read ${t}`);
  for (const t of REQUIRED) assert.ok(authed.has(`${t}:select`), `signed-in users can read ${t}`);
  for (const p of anon) assert.ok(p.endsWith(":select"), `anon holds only SELECT (${p})`);
  for (const p of authed) assert.ok(p.endsWith(":select"), `authenticated is granted only SELECT here (${p})`);
  for (const t of ["customers", "bookings", "payments", "admin_users", "fleet_applications", "booking_settings", "vehicle_tiers", "notification_logs"]) assert.ok(![...anon, ...authed].some((p) => p.startsWith(`${t}:`)), `${t} is not touched`);
});

test("every table with a public (anon) read policy is covered by 0018, or by 0015's column grants (no sibling table is left behind)", () => {
  const policies = [...ALL_SQL.matchAll(/create\s+policy\s+"[^"]*"\s+on\s+public\.([a-z_]+)\s+for\s+select\s+to\s+anon/gi)].map((m) => m[1]);
  assert.ok(policies.length >= 9, "public read policies were found in 0002/0010/0011");
  const covered = new Set([...privilegesFor(sqlOf(file0018[0]), "anon")].filter((p) => p.endsWith(":select")).map((p) => p.split(":")[0]));
  const columnGrants = new Set(["vehicle_tiers"]); // migration 0015: SELECT on every column except fixed_price_cents
  assert.ok(/grant select \(/i.test(ALL_SQL), "0015 still uses column-level grants for vehicle_tiers");
  for (const t of policies) assert.ok(covered.has(t) || columnGrants.has(t), `public read policy on ${t} has a matching table privilege`);
});

test("RLS stays on for every public content table, and no policy lets anon or public write; the only write policies are admin-only", () => {
  for (const t of ["faqs", "vehicle_standards", "site_content", "promotions", "vehicles", "vehicle_categories", "vehicle_tiers"]) assert.ok(new RegExp(`'${t}'`).test(sqlOf("0002_rls.sql")), `${t} is in the 0002 RLS loop`);
  for (const t of ["vehicle_tier_assignments", "hero_settings", "hero_slides"]) assert.ok(new RegExp(`alter table public\\.${t} enable row level security`, "i").test(ALL_SQL), `${t} has RLS enabled`);
  assert.ok(!/disable\s+row\s+level\s+security/i.test(ALL_SQL), "RLS is never disabled");
  const policies = [...ALL_SQL.matchAll(/create\s+policy\s+"([^"]*)"\s+on\s+(?:public|storage)\.([a-z_]+)\s+for\s+(select|insert|update|delete|all)\s+to\s+([a-z_, ]+?)\s+(?:using|with)/gi)];
  assert.ok(policies.length > 20);
  for (const [, name, table, cmd, roles] of policies) {
    const r = roles.split(",").map((x) => x.trim());
    if (cmd.toLowerCase() === "select") continue;
    assert.deepEqual(r, ["authenticated"], `${table}: "${name}" (${cmd}) is for signed-in users only`);
  }
  for (const m of ALL_SQL.matchAll(/create policy "admin full access" on public\.%?[a-z_I]+ for all to authenticated using \(([^)]*\)?)\) with check \(([^)]*\)?)\)/gi)) assert.match(m[0], /public\.is_admin\(\)/);
});

// ---- behaviour of the public read path, before and after ----------------------------------------------------------------------------------

test("BEFORE (no table privilege): the exact production symptom is reproduced and the built-in text is shown", async () => {
  use(roleClient(db, new Set())); // anon holds nothing, as in the failing project
  const site = await content.getSiteData();
  assert.equal(site.source, "defaults");
  const line = logs.find((l) => l.msg.includes("Supabase read failed; showing built-in website text"));
  assert.ok(line, "the failure is logged");
  for (const t of REQUIRED) assert.ok(line!.msg.includes(`permission denied for table ${t}`), `the log names ${t}`);
});

test("AFTER 0018: getSiteData() reads FAQs, standards and site content with the anon key; only published rows come through", async () => {
  use(roleClient(db, privilegesFor(sqlOf(file0018[0]), "anon")));
  const site = await content.getSiteData();
  assert.equal(site.source, "supabase");
  assert.deepEqual(site.faqs.map((f: any) => f.question), ["Published?"], "inactive FAQs stay hidden");
  assert.deepEqual(site.standards.map((s: any) => s.title), ["Clean"], "inactive standards stay hidden");
  assert.equal(site.content["home.headline"], "Published headline");
  assert.ok(!("settings.notify_status_changes" in site.content), "rows in the hidden Settings group never reach the public site");
  assert.ok(!logs.some((l) => l.level === "error"), "no error is logged");
});

test("a failed promotions read is now logged (it used to be swallowed), and the rest of the page still loads", async () => {
  const held = privilegesFor(sqlOf(file0018[0]), "anon"); held.delete("promotions:select");
  use(roleClient(db, held));
  const site = await content.getSiteData();
  assert.equal(site.source, "supabase");
  assert.equal(site.promotion, null);
  assert.ok(logs.some((l) => l.level === "error" && l.msg.includes("promotions read failed")));
});

// ---- unauthorized writes ------------------------------------------------------------------------------------------------------------

test("the anonymous role cannot insert, update, upsert or delete published content (privileges AND RLS)", async () => {
  const held = privilegesFor(sqlOf(file0018[0]), "anon");
  const anon = roleClient(db, held);
  const before = JSON.stringify(db.tables);
  for (const t of ["faqs", "vehicle_standards", "site_content", "promotions", "vehicles", "vehicle_categories", "hero_slides", "hero_settings", "vehicle_tier_assignments"]) {
    for (const r of [
      await anon.from(t).insert({ question: "x" }),
      await anon.from(t).update({ question: "hacked" }).eq("is_active", true),
      await anon.from(t).upsert({ key: "home.headline", value: "hacked" }, { onConflict: "key" }),
      await anon.from(t).delete().eq("is_active", true),
    ]) { assert.ok(r.error, `${t}: write refused`); assert.equal(r.error.code, "42501"); assert.equal(r.data, null); }
  }
  assert.equal(JSON.stringify(db.tables), before, "no row changed");
  // Even if a write privilege were somehow present, the missing write policy still blocks the row.
  const leaky = roleClient(db, new Set([...held, "faqs:update"]));
  const r = await leaky.from("faqs").update({ answer: "hacked" }).eq("is_active", true);
  assert.match(r.error.message, /row-level security/);
});

test("admin write routes still refuse requests without an admin session and write nothing (no sign-in cookie, and cross-origin)", async () => {
  use(roleClient(db, privilegesFor(sqlOf(file0018[0]), "anon")), db); // the service client exists on the server, as in production
  const before = JSON.stringify(db.tables.site_content);
  const call = (headers: Record<string, string>) => contentApi.POST(new Request("http://site.test/api/admin/content", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ key: "home.headline", value: "defaced" }) }));
  const same = { origin: "http://site.test", "x-forwarded-host": "site.test" };
  assert.equal((await call(same)).status, 401, "same-origin but not signed in");
  assert.equal((await call({ origin: "http://evil.test", "x-forwarded-host": "site.test" })).status, 403, "cross-origin");
  (globalThis as any).__cookies = { vt_at: "bad-token" };
  assert.equal((await call(same)).status, 401, "invalid session");
  assert.equal(JSON.stringify(db.tables.site_content), before, "content unchanged");
  // Admin write access is preserved: a valid admin session (checked against admin_users) can still save.
  db.seed("admin_users", [{ user_id: "admin-1", email: "a@x.com" }]);
  (globalThis as any).__cookies = { vt_at: "good" };
  assert.equal((await call(same)).status, 200);
  assert.equal(db.t("site_content").find((r: any) => r.key === "home.headline").value, "defaced");
});

// ---- the service-role key and the public client stay where they belong -------------------------------------------------------------------

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.(ts|tsx)$/.test(e.name) ? [`${dir}/${e.name}`] : []));
}

test("the service-role key and admin client are server-only, and nothing writes through the anonymous client", () => {
  const files = walk("src");
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    if (/^\s*["']use client["']/m.test(src)) {
      assert.ok(!/supabase\/admin|SUPABASE_SERVICE_ROLE_KEY/.test(src), `${f}: client component must not touch the service-role client`);
    }
    assert.ok(!/NEXT_PUBLIC_[A-Z_]*SERVICE/.test(src), `${f}: no NEXT_PUBLIC_ variable carries the service-role key`);
    if (f !== "src/lib/supabase/admin.ts") {
      // Mentioning the variable NAME in a message is fine; reading its VALUE inside a log call is not.
      assert.ok(!/console\.(log|info|warn|error)\([^)]*process\.env\.SUPABASE_SERVICE_ROLE_KEY/.test(src), `${f}: the key value is never logged`);
    }
  }
  assert.match(readFileSync("src/lib/supabase/admin.ts", "utf8"), /^import "server-only";/);
  // Files that create the anonymous client must not use it to write: it is read-only by design (see public.ts).
  for (const f of files.filter((x) => /getPublicClient\(\)/.test(readFileSync(x, "utf8")) && x !== "src/lib/supabase/public.ts")) {
    const src = readFileSync(f, "utf8");
    const anonVars = [...src.matchAll(/(?:const|let)\s+(?:\{[^}]*\}\s*=\s*)?(\w+)\s*=\s*getPublicClient\(\)/g)].map((m) => m[1]);
    for (const v of anonVars) assert.ok(!new RegExp(`\\b${v}\\s*\\.from\\([^)]*\\)\\s*\\.(insert|update|upsert|delete)\\b`).test(src), `${f}: ${v} (anon) is never used to write table rows`);
  }
});
