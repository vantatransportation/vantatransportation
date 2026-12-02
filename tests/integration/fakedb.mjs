// Minimal in-memory stand-in for the parts of supabase-js the app uses.
import { randomUUID } from "node:crypto";

const REL = {
  // `vehicles -> vehicle_tiers` is deliberately NOT modelled: since migration 0010 PostgREST cannot resolve that embed (direct FK + junction
  // table), so FakeDb rejects it like the real API does (see run()). Vehicles reach their tiers through vehicle_tier_assignments.
  vehicles: { vehicle_categories: ["one", "category_id", "vehicle_categories"], vehicle_tier_assignments: ["many", "vehicle_id", "vehicle_tier_assignments"], pricing_configs: ["many", "vehicle_id", "pricing_configs"] },
  vehicle_tier_assignments: { vehicle_tiers: ["one", "tier_id", "vehicle_tiers"], vehicles: ["one", "vehicle_id", "vehicles"] },
  pricing_configs: { pricing_surcharges: ["many", "pricing_config_id", "pricing_surcharges"], vehicles: ["one", "vehicle_id", "vehicles"] },
  bookings: { vehicles: ["one", "vehicle_id", "vehicles"] },
  quote_requests: { vehicles: ["one", "vehicle_id", "vehicles"] },
};
// Composite unique constraints (all columns together).
const UNIQUE_SETS = { vehicle_tier_assignments: [["vehicle_id", "tier_id"]] };
const UNIQUE = { customers: ["email_normalized"], bookings: ["submission_key", "reference"], quote_requests: ["submission_key", "access_token"], notification_logs: ["dedupe_key"], admin_notifications: ["dedupe_key"], stripe_events: ["id"], paypal_events: ["id"], payments: ["stripe_session_id"], booking_messages: ["dedupe_key"], fleet_applications: ["submission_token"] };

// Case-insensitive, whitespace-collapsed unique indexes (mirrors partners_name_unique, migration 0019).
const UNIQUE_CI = { partners: ["name"] };
const ciKey = (v) => String(v ?? "").replace(/\s+/g, " ").trim().toLowerCase();

// Partial unique indexes (mirrors migration 0016): at most ONE live saved-card charge attempt per booking.
const UNIQUE_PARTIAL = { payments: [{ cols: ["booking_id"], where: (r) => r.saved_card === true && ["pending", "processing", "requires_action"].includes(r.status) }] };

function splitTop(s) { const out = []; let d = 0, cur = ""; for (const ch of s) { if (ch === "(") d++; if (ch === ")") d--; if (ch === "," && d === 0) { out.push(cur.trim()); cur = ""; } else cur += ch; } if (cur.trim()) out.push(cur.trim()); return out; }

export class FakeDb {
  constructor() { this.tables = {}; this.seq = 1000; this.auth = { getUser: async (t) => (t === "good" ? { data: { user: { id: "admin-1", email: "a@x.com" } }, error: null } : { data: { user: null }, error: { message: "bad" } }) }; this.storage = {}; this.missing = new Set(); this.failWritesFor = new Set(); }
  /** Simulates a table that has not been created yet (for example migration 0010 / 0011 not applied). */
  dropTableForTest(name) { this.missing.add(name); }
  /** Mirrors the backfill in migration 0010: one assignment per vehicle that has a legacy tier_id. Idempotent. */
  backfillTierAssignments() {
    for (const v of this.t("vehicles")) {
      if (v.tier_id && !this.t("vehicle_tier_assignments").some((a) => a.vehicle_id === v.id && a.tier_id === v.tier_id)) this.t("vehicle_tier_assignments").push({ id: randomUUID(), vehicle_id: v.id, tier_id: v.tier_id, created_at: new Date().toISOString() });
    }
  }
  /** Mirrors the database rules from migration 0019: partner_id only in partner mode (check), and only ever set/changed to an ACTIVE partner (trigger). */
  partnerRule(next, prev) {
    if (next.partner_id == null) return null;
    if (next.fulfilment_mode !== "partner") return { code: "23514", message: "bookings_partner_requires_partner_mode" };
    if (!prev || prev.partner_id !== next.partner_id) {
      const p = this.t("partners").find((x) => x.id === next.partner_id);
      if (!p || !p.is_active) return { code: "23514", message: "Partner is not active and cannot be assigned to a booking" };
    }
    return null;
  }
  t(name) { return (this.tables[name] ??= []); }
  seed(name, rows) { for (const r of rows) this.t(name).push({ id: randomUUID(), created_at: new Date().toISOString(), ...r }); }
  from(name) { return new Query(this, name); }
  embed(table, row, sel) {
    const out = { ...row };
    for (const item of splitTop(sel)) {
      const m = item.match(/^(\w+)\((.*)\)$/s);
      if (!m) continue;
      const rel = REL[table]?.[m[1]];
      if (!rel) continue;
      const [kind, fk, target] = rel;
      if (kind === "one") { const r = this.t(target).find((x) => x.id === row[fk]); out[m[1]] = r ? this.embed(target, r, m[2]) : null; }
      else out[m[1]] = this.t(target).filter((x) => x[fk] === row.id).map((x) => this.embed(target, x, m[2]));
    }
    return out;
  }
}

class Query {
  constructor(db, table) { this.db = db; this.table = table; this.op = "select"; this.f = []; this.sel = "*"; this.ord = null; this.lim = null; this.head = false; this.countMode = false; }
  select(cols = "*", opts = {}) { this.sel = cols; if (opts.head) this.head = true; if (opts.count) this.countMode = true; return this; }
  insert(p) { this.op = "insert"; this.p = p; return this; }
  upsert(p, opts = {}) { this.op = "upsert"; this.p = p; this.upsertOn = opts.onConflict; return this; }
  update(p) { this.op = "update"; this.p = p; return this; }
  delete() { this.op = "delete"; return this; }
  eq(c, v) { this.f.push((r) => r[c] === v); return this; }
  neq(c, v) { this.f.push((r) => r[c] !== v); return this; }
  in(c, v) { this.f.push((r) => v.includes(r[c])); return this; }
  ilike(c, v) { this.f.push((r) => String(r[c] ?? "").toLowerCase() === String(v).toLowerCase()); return this; }
  is(c, v) { this.f.push((r) => (v === null ? r[c] == null : r[c] === v)); return this; }
  lt(c, v) { this.f.push((r) => r[c] < v); return this; }
  lte(c, v) { this.f.push((r) => r[c] <= v); return this; }
  gt(c, v) { this.f.push((r) => r[c] > v); return this; }
  gte(c, v) { this.f.push((r) => r[c] >= v); return this; }
  not(c, op, v) { this.f.push((r) => !(op === "is" && v === null ? r[c] == null : r[c] === v)); return this; }
  order(c, o = {}) { this.ord = [c, o.ascending !== false]; return this; }
  limit(n) { this.lim = n; return this; }
  maybeSingle() { this.mode = "maybe"; return this.run(); }
  single() { this.mode = "single"; return this.run(); }
  then(res, rej) { return this.run().then(res, rej); }

  async run() {
    const db = this.db;
    if (db.missing.has(this.table)) return { data: null, error: { code: "42P01", message: `relation "public.${this.table}" does not exist` }, count: null };
    // Real PostgREST (once the junction table exists) refuses to guess between the direct FK and the many-to-many path.
    if (this.op === "select" && this.table === "vehicles" && /vehicle_tiers\s*\(/.test(this.sel) && !db.missing.has("vehicle_tier_assignments")) {
      return { data: null, error: { code: "PGRST201", message: "Could not embed because more than one relationship was found for 'vehicles' and 'vehicle_tiers'" }, count: null };
    }
    const rows = db.t(this.table);
    const match = () => rows.filter((r) => this.f.every((fn) => fn(r)));
    let result; let error = null;
    if (this.op === "insert") {
      const list = Array.isArray(this.p) ? this.p : [this.p]; result = [];
      for (const raw of list) {
        const row = { id: randomUUID(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...raw };
        if (this.table === "customers") { row.email_normalized = row.email ? row.email.trim().toLowerCase() : null; row.phone_digits = row.phone ? row.phone.replace(/\D/g, "").slice(-10) || null : null; row.status ??= "active"; }
        if (this.table === "bookings") { row.reference ??= "VT-" + ++db.seq; row.status ??= "new_request"; row.payment_token ??= randomUUID(); row.amount_paid_cents ??= 0; row.child_seat_fee_cents ??= 0; row.payment_status ??= "not_required"; }
        if (this.table === "payments") { row.refunded_cents ??= 0; row.status ??= "pending"; }
        if (this.table === "quote_requests") { row.access_token ??= randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, ""); row.status ??= "new"; row.customer_response ??= "pending"; row.discount_decision ??= "pending"; }
        if (this.table === "notification_logs") { row.attempts ??= 0; }
        if (this.table === "fleet_applications") { row.status ??= "new"; row.admin_notes ??= null; row.status_changed_at ??= null; }
        if (this.table === "partners") { row.is_active ??= true; row.notes ??= null; }
        const ciDup = (UNIQUE_CI[this.table] ?? []).find((c) => rows.some((x) => ciKey(x[c]) === ciKey(row[c])));
        if (ciDup) { error = { code: "23505", message: "duplicate " + ciDup }; result = null; break; }
        const rule = this.table === "bookings" ? db.partnerRule(row, null) : null;
        if (rule) { error = rule; result = null; break; }
        const dup = (UNIQUE[this.table] ?? []).find((c) => row[c] != null && rows.some((x) => x[c] === row[c]))
          ?? (UNIQUE_SETS[this.table] ?? []).find((cols) => rows.some((x) => cols.every((c) => x[c] === row[c])))?.join("+");
        const dupPartial = (UNIQUE_PARTIAL[this.table] ?? []).find((u) => u.where(row) && rows.some((x) => u.where(x) && u.cols.every((c) => x[c] === row[c])));
        if (!dup && dupPartial) { error = { code: "23505", message: "duplicate live attempt" }; result = null; break; }
        if (dup) { error = { code: "23505", message: "duplicate " + dup }; result = null; break; }
        rows.push(row); result.push(row);
      }
    } else if (this.op === "upsert") {
      const list = Array.isArray(this.p) ? this.p : [this.p]; result = [];
      if (db.failWritesFor?.has(this.table)) return { data: null, error: { code: "XX000", message: "simulated write failure" }, count: null };
      for (const raw of list) {
        if (this.upsertOn) {
          // Real upsert: insert, or update the row that has the same conflict column(s) (PostgREST on_conflict).
          const cols = this.upsertOn.split(",");
          const hit = rows.find((x) => cols.every((c) => x[c] === raw[c]));
          if (hit) { Object.assign(hit, raw, { updated_at: new Date().toISOString() }); result.push(hit); }
          else { const row = { id: randomUUID(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...raw }; rows.push(row); result.push(row); }
          continue;
        }
        const ex = rows.find((x) => x.notification_id === raw.notification_id && x.user_id === raw.user_id);
        if (!ex) { const row = { created_at: new Date().toISOString(), ...raw }; rows.push(row); result.push(row); }
      }
    } else if (this.op === "update") {
      result = match();
      for (const r of result) {
        const next = { ...r, ...this.p };
        const ci = (UNIQUE_CI[this.table] ?? []).find((c) => rows.some((x) => x !== r && ciKey(x[c]) === ciKey(next[c])));
        if (ci) return { data: null, error: { code: "23505", message: "duplicate " + ci }, count: null };
        const rule = this.table === "bookings" ? db.partnerRule(next, r) : null;
        if (rule) return { data: null, error: rule, count: null };
      }
      result.forEach((r) => Object.assign(r, this.p, { updated_at: new Date().toISOString() }));
    } else if (this.op === "delete") {
      const del = match();
      if (this.table === "partners" && del.some((p) => db.t("bookings").some((b) => b.partner_id === p.id))) return { data: null, error: { code: "23503", message: "partner is referenced by a booking" }, count: null };
      del.forEach((r) => rows.splice(rows.indexOf(r), 1)); result = del;
    } else {
      result = match();
      if (this.ord) { const [c, asc] = this.ord; result = [...result].sort((a, b) => (a[c] > b[c] ? 1 : a[c] < b[c] ? -1 : 0) * (asc ? 1 : -1)); }
      if (this.lim != null) result = result.slice(0, this.lim);
      result = result.map((r) => db.embed(this.table, r, this.sel));
    }
    const count = Array.isArray(result) ? result.length : 0;
    if (this.head) return { data: null, error, count };
    if (this.mode === "maybe") return { data: result?.[0] ?? null, error, count };
    if (this.mode === "single") return result?.[0] ? { data: result[0], error } : { data: null, error: error ?? { code: "PGRST116", message: "no rows" } };
    return { data: result, error, count };
  }
}
