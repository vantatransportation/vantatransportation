import { json, readJson } from "@/lib/http";
import { guard } from "@/lib/admin/guard";
import { hasPartnerErrors, isUuid, nameKey, sanitizePartner, validatePartner } from "@/lib/partners";

export const runtime = "nodejs";

const COLS = "id,name,notes,is_active,created_at,updated_at";
const MIGRATION_HINT = "The partners table does not exist yet. Apply migration 0019_affiliates_partners.sql in Supabase, then try again.";

type DbErr = { code?: string; message?: string } | null;
/** One mapping for every database failure, so no raw database text ever reaches the browser. */
function failed(e: NonNullable<DbErr>): Response {
  if (e.code === "42P01" || e.code === "42703") return json({ error: MIGRATION_HINT, code: "migration_missing" }, 503);
  if (e.code === "23505") return json({ error: "A partner with that name already exists.", code: "duplicate_name", field: "name" }, 409);
  if (e.code === "23514" || e.code === "23502") return json({ error: "One of the values is not allowed. Check the form and try again." }, 422);
  console.error("[admin/partners]", e.code, e.message);
  return json({ error: "The change could not be saved. Please try again." }, 500);
}

/**
 * Admin-only management of affiliates and partners: { action: "create", name, notes } | { action: "update", id, name, notes } |
 * { action: "set_active", id, active }. There is deliberately NO delete: a partner that was ever on a booking must stay readable, so
 * partners are deactivated instead (the database also refuses to delete a referenced partner). Same guard as every admin mutation:
 * same-origin request, signed-in admin (admin_users), server-side service-role client. Every rule is enforced here, not in the browser.
 */
export async function POST(request: Request) {
  const g = await guard(request);
  if (g instanceof Response) return g;
  const { admin, db } = g;
  const body = await readJson(request);
  if (!body) return json({ error: "Invalid request." }, 400);
  const log = async (action: string, id: string, meta: Record<string, unknown> = {}) => {
    const r = await db.from("activity_logs").insert({ actor_id: admin.id, action: `partners.${action}`, entity_type: "partners", entity_id: id, meta });
    if (r.error) console.error("[admin/partners] activity log failed", r.error.code);
  };

  switch (body.action) {
    case "create":
    case "update": {
      const isUpdate = body.action === "update";
      const id = isUpdate ? (isUuid(body.id) ? body.id : null) : null;
      if (isUpdate && !id) return json({ error: "Invalid partner." }, 400);
      const input = sanitizePartner(body);
      const errors = validatePartner(input);
      if (hasPartnerErrors(errors)) return json({ error: errors.name ?? errors.notes ?? "Check the form.", fields: errors }, 422);

      // Friendly duplicate check (case-insensitive, whitespace-collapsed). The unique index in the database is the backstop for races.
      const all = await db.from("partners").select("id,name").limit(5000);
      if (all.error) return failed(all.error);
      const key = nameKey(input.name);
      if ((all.data ?? []).some((p: { id: string; name: string }) => p.id !== id && nameKey(p.name) === key)) return json({ error: "A partner with that name already exists.", code: "duplicate_name", field: "name" }, 409);

      if (!isUpdate) {
        const ins = await db.from("partners").insert({ name: input.name, notes: input.notes, is_active: true, created_by: admin.id, updated_by: admin.id }).select(COLS).single();
        if (ins.error) return failed(ins.error);
        await log("create", ins.data.id, { name: input.name });
        return json({ ok: true, partner: ins.data });
      }
      const upd = await db.from("partners").update({ name: input.name, notes: input.notes, updated_by: admin.id }).eq("id", id).select(COLS).maybeSingle();
      if (upd.error) return failed(upd.error);
      if (!upd.data) return json({ error: "That partner no longer exists.", code: "not_found" }, 404);
      await log("update", upd.data.id, { name: input.name });
      return json({ ok: true, partner: upd.data });
    }

    case "set_active": {
      if (!isUuid(body.id)) return json({ error: "Invalid partner." }, 400);
      if (typeof body.active !== "boolean") return json({ error: "Choose active or inactive." }, 400);
      const cur = await db.from("partners").select(COLS).eq("id", body.id).maybeSingle();
      if (cur.error) return failed(cur.error);
      if (!cur.data) return json({ error: "That partner no longer exists.", code: "not_found" }, 404);
      if (cur.data.is_active === body.active) return json({ ok: true, changed: false, partner: cur.data }); // double click / second admin: nothing to do
      // Only partners.is_active changes. Bookings keep their partner_id, so history is untouched.
      const upd = await db.from("partners").update({ is_active: body.active, updated_by: admin.id }).eq("id", body.id).select(COLS).maybeSingle();
      if (upd.error) return failed(upd.error);
      if (!upd.data) return json({ error: "That partner no longer exists.", code: "not_found" }, 404);
      await log(body.active ? "activate" : "deactivate", upd.data.id, { name: upd.data.name });
      return json({ ok: true, changed: true, partner: upd.data });
    }
  }
  return json({ error: "Unknown action." }, 400);
}
