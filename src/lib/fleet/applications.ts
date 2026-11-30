import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { notify } from "@/lib/notify";
import { BUSINESS_TZ } from "@/lib/config";
import { displayName, LIMITS, tidy, type FleetInput, type FleetStatus } from "./validation";

export const ENTITY = "fleet_application";

/** Flood guard shared by every server instance (the in-memory limiter is per instance): more than this many new rows in the window pauses the form. */
export const FLOOD_LIMIT = 30;
export const FLOOD_WINDOW_MS = 10 * 60 * 1000;

export type SubmitResult =
  | { ok: true; id: string; duplicate: boolean }
  | { ok: false; reason: "flood" | "unavailable" | "error" };

const submittedAt = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone: BUSINESS_TZ, dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));

/**
 * Saves the application FIRST, then sends the emails. The emails never decide the outcome: notify() never throws, records
 * every attempt (status, error) in notification_logs, and de-duplicates by dedupe_key, so a retry cannot send twice.
 */
export async function submitApplication(db: SupabaseClient, input: FleetInput, token: string | null): Promise<SubmitResult> {
  const since = new Date(Date.now() - FLOOD_WINDOW_MS).toISOString();
  const recent = await db.from("fleet_applications").select("id", { count: "exact", head: true }).gte("created_at", since);
  if (recent.error) {
    console.error("[fleet] flood check failed:", recent.error.code, recent.error.message);
    return { ok: false, reason: recent.error.code === "42P01" ? "unavailable" : "error" };
  }
  if ((recent.count ?? 0) >= FLOOD_LIMIT) return { ok: false, reason: "flood" };

  const ins = await db.from("fleet_applications").insert({
    first_name: input.firstName, last_name: input.lastName, phone: input.phone, email: input.email,
    vehicle_make: input.vehicleMake, vehicle_model: input.vehicleModel, city: input.city, state: input.state,
    zip_code: input.zipCode || null, message: input.message || null, submission_token: token,
  }).select("id,created_at").single();

  if (ins.error) {
    if (ins.error.code === "23505" && token) {
      // Same form submitted twice (double click, retry after a slow response): the first one is the application. No second row, no second email.
      const first = await db.from("fleet_applications").select("id").eq("submission_token", token).maybeSingle();
      return first.data ? { ok: true, id: first.data.id as string, duplicate: true } : { ok: false, reason: "error" };
    }
    console.error("[fleet] could not save application:", ins.error.code, ins.error.message); // never logs the applicant's details
    return { ok: false, reason: ins.error.code === "42P01" ? "unavailable" : "error" };
  }

  const id = ins.data.id as string;
  await db.from("activity_logs").insert({ action: "fleet_application.created", entity_type: ENTITY, entity_id: id, meta: {} });
  await notify(db, "fleet.applied", { type: ENTITY, id }, {
    Applicant: displayName(input), Phone: input.phone, Email: input.email,
    Vehicle: `${input.vehicleMake} ${input.vehicleModel}`, Location: `${input.city}, ${input.state}`, "ZIP code": input.zipCode || undefined,
    Submitted: submittedAt(ins.data.created_at as string),
    _firstName: input.firstName, _customerEmail: input.email, _customerName: displayName(input),
  });
  return { ok: true, id, duplicate: false };
}

export type StatusResult =
  | { ok: true; changed: boolean; status: FleetStatus; emailEvent: "fleet.accepted" | "fleet.rejected" | null }
  | { ok: false; code: 404 | 409 | 500; error: string };

/**
 * Changes an application's status. The status is saved BEFORE any email is attempted. Only accepted/rejected send an email,
 * and each of those is sent at most once per application (notification_logs dedupe_key). Re-saving the same status, a refresh,
 * or moving accepted -> reviewing -> accepted again does not email again; a failed email is retried from Admin > Notifications.
 */
export async function changeStatus(db: SupabaseClient, id: string, next: FleetStatus, adminId: string): Promise<StatusResult> {
  const cur = await db.from("fleet_applications").select("id,status,first_name,last_name,email").eq("id", id).maybeSingle();
  if (cur.error) { console.error("[fleet] status read failed:", cur.error.message); return { ok: false, code: 500, error: "Could not load the application." }; }
  if (!cur.data) return { ok: false, code: 404, error: "Application not found." };
  const prev = cur.data.status as FleetStatus;
  if (prev === next) return { ok: true, changed: false, status: next, emailEvent: null };

  // Compare-and-set: if two admins act at once, only one of them wins the transition.
  const upd = await db.from("fleet_applications").update({ status: next, status_changed_at: new Date().toISOString(), status_changed_by: adminId }).eq("id", id).eq("status", prev).select("id");
  if (upd.error) { console.error("[fleet] status update failed:", upd.error.message); return { ok: false, code: 500, error: "Could not save the new status." }; }
  if (!upd.data?.length) return { ok: false, code: 409, error: "This application was just changed by someone else. Reload to see the latest status." };

  await db.from("activity_logs").insert({ actor_id: adminId, action: "fleet_application.status_changed", entity_type: ENTITY, entity_id: id, meta: { from: prev, to: next } });

  const emailEvent = next === "accepted" ? "fleet.accepted" : next === "rejected" ? "fleet.rejected" : null;
  if (emailEvent) {
    await notify(db, emailEvent, { type: ENTITY, id }, {
      _firstName: String(cur.data.first_name), _customerEmail: String(cur.data.email), _customerName: `${cur.data.first_name} ${cur.data.last_name}`.trim(),
    });
  }
  return { ok: true, changed: true, status: next, emailEvent };
}

export async function saveNotes(db: SupabaseClient, id: string, notes: unknown, adminId: string): Promise<{ ok: boolean; error?: string; code?: 404 | 500 }> {
  const clean = tidy(notes, LIMITS.notes, true);
  const upd = await db.from("fleet_applications").update({ admin_notes: clean || null }).eq("id", id).select("id");
  if (upd.error) { console.error("[fleet] notes update failed:", upd.error.message); return { ok: false, code: 500, error: "Could not save the notes." }; }
  if (!upd.data?.length) return { ok: false, code: 404, error: "Application not found." };
  await db.from("activity_logs").insert({ actor_id: adminId, action: "fleet_application.notes_updated", entity_type: ENTITY, entity_id: id, meta: {} });
  return { ok: true };
}

