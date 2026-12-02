import { json, readJson } from "@/lib/http";
import { guard } from "@/lib/admin/guard";
import { notify } from "@/lib/notify";
import { clean } from "@/lib/validation";
import { loadBookingSettings } from "@/lib/policies";
import { waitingCharge } from "@/lib/pricing/roundtrip";
import { BUSINESS_TZ } from "@/lib/config";
import { canAssignPartner, isUuid } from "@/lib/partners";

export const runtime = "nodejs";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAY = ["none", "pending", "invoiced", "paid", "waived"];
const cents = (v: unknown): number | null | "bad" => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n < 1_000_000 ? Math.round(n * 100) : "bad";
};

/**
 * Staff-only booking operations: no-show, waiting charges, fulfilment (Vanta / approved partner / staff review), Meet & Greet confirmation.
 * Records who did it and never charges a payment method: it only records amounts and payment status.
 */
export async function POST(request: Request) {
  const g = await guard(request);
  if (g instanceof Response) return g;
  const body = await readJson(request);
  const id = typeof body?.id === "string" && UUID_RE.test(body.id) ? body.id : null;
  if (!id) return json({ error: "Missing booking." }, 400);
  const { data: b } = await g.db.from("bookings").select("id,reference,status,customer_id,pickup_at,pickup_address,dropoff_address").eq("id", id).maybeSingle();
  if (!b) return json({ error: "Booking not found." }, 404);
  const log = (action: string, meta: Record<string, unknown> = {}) => g.db.from("activity_logs").insert({ actor_id: g.admin.id, action, entity_type: "booking", entity_id: id, meta });

  switch (body?.action) {
    case "no_show": {
      const reason = clean(body.reason, 500);
      if (reason.length < 3) return json({ error: "Enter the reason for marking a no-show." }, 422);
      const charge = cents(body.chargeDollars);
      if (charge === "bad") return json({ error: "Enter a valid charge amount or leave it blank." }, 422);
      const status = typeof body.chargeStatus === "string" && PAY.includes(body.chargeStatus) ? body.chargeStatus : "none";
      const upd = await g.db.from("bookings").update({
        status: "no_show", no_show_at: new Date().toISOString(), no_show_reason: reason, no_show_marked_by: g.admin.id, no_show_marked_by_email: g.admin.email,
        no_show_charge_cents: charge, no_show_charge_status: status,
      }).eq("id", id);
      if (upd.error) return json({ error: "Could not save." }, 500);
      await log("booking.no_show", { reason, charge, status });
      const cust = await g.db.from("customers").select("name,email").eq("id", b.customer_id).maybeSingle();
      if (cust.data?.email) {
        await notify(g.db, "booking.status_changed", { type: "booking", id }, {
          Reference: String(b.reference), Status: "no show", Pickup: String(b.pickup_address ?? ""), Destination: b.dropoff_address ?? undefined,
          When: b.pickup_at ? new Date(b.pickup_at).toLocaleString("en-US", { timeZone: BUSINESS_TZ, dateStyle: "medium", timeStyle: "short" }) : undefined,
          _status: "no_show", _customerEmail: cust.data.email, _customerName: cust.data.name,
        }, { dedupeSuffix: "no_show" });
      }
      return json({ ok: true });
    }
    case "waiting": {
      const minutes = Number(body.minutesWaited);
      if (!Number.isFinite(minutes) || minutes < 0 || minutes > 1440) return json({ error: "Enter the minutes the driver waited." }, 422);
      const s = await loadBookingSettings(g.db);
      const calc = waitingCharge(Math.floor(minutes), s.waitingIncludedMinutes, s.waitingIncrementMinutes, s.waitingRateCents);
      const override = cents(body.chargeDollars);
      if (override === "bad") return json({ error: "Enter a valid charge amount or leave it blank." }, 422);
      const finalCents = override ?? calc.cents; // staff may enter an amount; otherwise only an approved rate is used
      const status = typeof body.chargeStatus === "string" && PAY.includes(body.chargeStatus) ? body.chargeStatus : finalCents ? "pending" : "none";
      const upd = await g.db.from("bookings").update({ waiting_minutes_billed: calc.billableMinutes, waiting_charge_cents: finalCents, waiting_charge_status: status }).eq("id", id);
      if (upd.error) return json({ error: "Could not save." }, 500);
      await log("booking.waiting_recorded", { minutes, billable: calc.billableMinutes, cents: finalCents, status });
      return json({ ok: true, billableMinutes: calc.billableMinutes, chargeCents: finalCents, rateApproved: s.waitingRateCents != null });
    }
    case "fulfilment": {
      const mode = ["vanta", "partner", "review"].includes(String(body.mode)) ? String(body.mode) : null;
      if (!mode) return json({ error: "Choose a fulfilment option." }, 422);
      // Which partner (if any) the booking points at now. Read separately so a database that has not had migration 0019 yet still works for Vanta / review.
      const current = await g.db.from("bookings").select("partner_id").eq("id", id).maybeSingle();
      const previousPartnerId = (current.data?.partner_id as string | null | undefined) ?? null;
      const MIGRATION = "Partner assignment needs migration 0019_affiliates_partners.sql. Apply it in Supabase, then try again.";

      if (mode === "partner") {
        // Approved partner: a specific, valid partner is REQUIRED. Validated here on the server; the dropdown is only a convenience.
        if (!isUuid(body.partnerId)) return json({ error: "Select an affiliate / partner before saving.", code: "partner_required", field: "partnerId" }, 422);
        if (current.error) return json({ error: current.error.code === "42703" ? MIGRATION : "Could not save." }, current.error.code === "42703" ? 503 : 500);
        const found = await g.db.from("partners").select("id,name,is_active").eq("id", body.partnerId).maybeSingle();
        if (found.error) return json({ error: found.error.code === "42P01" ? MIGRATION : "Could not save." }, found.error.code === "42P01" ? 503 : 500);
        if (!found.data) return json({ error: "That affiliate / partner does not exist. Reload the page and choose again.", code: "partner_not_found", field: "partnerId" }, 422);
        // Only ACTIVE partners can be newly assigned. A booking that already has this partner may keep it after the partner is deactivated.
        if (!canAssignPartner(found.data as { id: string; is_active: boolean }, previousPartnerId)) return json({ error: `${found.data.name} is inactive and cannot be assigned to bookings. Choose an active partner.`, code: "partner_inactive", field: "partnerId" }, 422);
        const upd = await g.db.from("bookings").update({ fulfilment_mode: "partner", partner_id: found.data.id, partner_name: found.data.name, requires_manual_review: false }).eq("id", id).select("id");
        if (upd.error) return json({ error: upd.error.code === "23514" ? "That partner was just deactivated. Reload the page and choose an active partner." : "Could not save." }, upd.error.code === "23514" ? 422 : 500);
        await log("booking.fulfilment", { mode, partnerId: found.data.id, partnerName: found.data.name, previousPartnerId });
        return json({ ok: true, partnerId: found.data.id, partnerName: found.data.name });
      }

      // Vanta / Needs staff review: no partner. Any earlier partner assignment is cleared in the same write, so the booking never
      // claims a partner is fulfilling a ride that Vanta (or staff review) now owns. (partner_id and fulfilment_mode are also tied by a database check.)
      const cleared = { fulfilment_mode: mode, partner_name: null, requires_manual_review: mode === "review" };
      let upd = await g.db.from("bookings").update({ ...cleared, partner_id: null }).eq("id", id).select("id");
      if (upd.error?.code === "42703") upd = await g.db.from("bookings").update(cleared).eq("id", id).select("id"); // migration 0019 not applied yet: behave exactly as before
      if (upd.error) return json({ error: "Could not save." }, 500);
      await log("booking.fulfilment", { mode, previousPartnerId });
      return json({ ok: true });
    }
    case "meet_greet": {
      const st = ["requested", "confirmed", "declined"].includes(String(body.status)) ? String(body.status) : null;
      if (!st) return json({ error: "Choose a status." }, 422);
      // The Meet & Greet fee is the tier fee frozen when the customer requested it; staff change only the status here.
      const upd = await g.db.from("booking_airport_details").update({ meet_greet_status: st }).eq("booking_id", id).eq("meet_greet_requested", true);
      if (upd.error) return json({ error: "Could not save." }, 500);
      await log("booking.meet_greet", { status: st });
      return json({ ok: true });
    }
  }
  return json({ error: "Unknown action." }, 400);
}
