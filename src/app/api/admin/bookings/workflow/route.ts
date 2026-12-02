import { driverEmailFields } from "@/lib/driver/email";
import { json, readJson } from "@/lib/http";
import { guard } from "@/lib/admin/guard";
import { notify } from "@/lib/notify";
import { clean } from "@/lib/validation";
import { BUSINESS_TZ } from "@/lib/config";
import { AWAITING_PAYMENT_MESSAGE, AWAITING_REVIEW, DRIVER_FLOW, PAID_STATES, canApprove, canAssign, canTransition, rideMayProgress, type BookingStatus } from "@/lib/booking-status";
import { formatMoney } from "@/lib/pricing/engine";
import { trackingUrl } from "@/lib/tracking-url";
import { releaseAuthorization } from "@/lib/payments-server";
import { canAutoCharge, chargeOnApproval, hasAutoChargeConsent, releaseSavedCard, type AutoChargeResult } from "@/lib/saved-card";
import { siteBase } from "@/lib/tracking-url";

export const runtime = "nodejs";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const BOOKING_COLS = "id,reference,status,customer_id,driver_id,pickup_at,pickup_address,dropoff_address,passengers,checked_bags,carry_on_bags,payment_status,payment_token,tracking_code,confirmed_at,online_amount_cents,currency,payment_released_at,approved_at,customer_confirmed_at,card_flow,card_setup_at,card_brand,card_last4,charge_consent_at,charge_consent_version";

/**
 * Admin-only booking workflow: approve (charges the saved card automatically when the customer authorized it at booking; assigns no driver), retry a failed or
 * unfinished automatic charge, assign a driver (only once confirmed and paid), reassign, reject, cancel.
 * Every state change is a conditional update ("claim"), so two admins acting at once cannot both succeed.
 * Emails are sent only after the database change succeeded and are de-duplicated per assignment.
 */
export async function POST(request: Request) {
  const g = await guard(request);
  if (g instanceof Response) return g;
  const body = await readJson(request);
  const id = typeof body?.id === "string" && UUID_RE.test(body.id) ? body.id : null;
  if (!id) return json({ error: "Missing booking." }, 400);
  const { data: b } = await g.db.from("bookings").select(BOOKING_COLS).eq("id", id).maybeSingle();
  if (!b) return json({ error: "Booking not found." }, 404);
  const status = b.status as BookingStatus;

  const history = (from: string | null, to: string, note?: string) =>
    g.db.from("booking_status_history").insert({ booking_id: id, from_status: from, to_status: to, actor_type: "admin", actor_id: g.admin.id, note: note ?? null });
  const log = (action: string, meta: Record<string, unknown> = {}) => g.db.from("activity_logs").insert({ actor_id: g.admin.id, action, entity_type: "booking", entity_id: id, meta });
  const when = b.pickup_at ? new Date(b.pickup_at).toLocaleString("en-US", { timeZone: BUSINESS_TZ, dateStyle: "medium", timeStyle: "short" }) : undefined;
  const luggage = b.checked_bags != null || b.carry_on_bags != null ? `${b.checked_bags ?? 0} checked, ${b.carry_on_bags ?? 0} carry-on` : undefined;
  const customer = async () => (await g.db.from("customers").select("name,email").eq("id", b.customer_id).maybeSingle()).data as Row | null;
  const driverOf = async (driverId: string) => (await g.db.from("drivers").select("id,full_name,first_name,preferred_name,email,phone,vehicle_plate,is_active").eq("id", driverId).maybeSingle()).data as Row | null;

  switch (body?.action) {
    case "approve": {
      // Admin approval records the decision, then (only if the customer authorized it when saving the card) the server charges the saved card OFF-SESSION.
      // Approval itself never marks anything paid or confirmed and assigns NO driver: the booking becomes paid/confirmed only when Stripe's verified result
      // arrives (recordPaid). Without a recorded authorization (cards saved before auto-charge existed) nothing is charged and the customer confirms on their booking page.
      // Only the request that wins the approval claim below can trigger the charge, so a repeated click or a second admin charges nothing.
      if (!canApprove(status)) return json({ error: "This booking was already reviewed." }, 409);
      if (b.card_flow && !b.card_setup_at) return json({ error: "The customer has not finished adding their card, so this booking cannot be approved yet. Nothing was charged.", code: "card_setup_incomplete" }, 409);
      const now = new Date().toISOString();
      const upd = await g.db.from("bookings").update({ status: "approved", approved_at: now, approved_by: g.admin.id, payment_released_at: now }).eq("id", id).in("status", AWAITING_REVIEW).is("approved_at", null).select("id");
      if (upd.error || !upd.data?.length) return json({ error: "This booking was just changed by someone else. Reload and try again." }, 409);
      await releaseAuthorization(g.db, id); // an old card hold from the previous workflow is released (never captured); the customer then follows the new flow
      const auto = hasAutoChargeConsent(b) && (await canAutoCharge(g.db, id)); // decided from stored facts BEFORE anything is charged, so the e-mail says only what is true
      await history(status, "approved", auto ? "Approved by admin. The customer authorized the charge when saving their card, so the saved card is being charged now. Not paid or confirmed until Stripe verifies it." : "Approved by admin. The customer has not been charged and must confirm the booking first.");
      await log("booking.approved", { autoCharge: auto });
      const cust = await customer();
      if (cust?.email) {
        const card = b.card_last4 ? `${String(b.card_brand ?? "card").toUpperCase()} ending ${b.card_last4}` : undefined;
        await notify(g.db, "booking.approved", { type: "booking", id }, {
          Reference: String(b.reference), When: when, Pickup: String(b.pickup_address ?? ""), Destination: b.dropoff_address ?? undefined,
          "Booking page": trackingUrl(b.tracking_code) ?? undefined, _trackingId: b.tracking_code ?? undefined, Total: b.online_amount_cents != null ? formatMoney(b.online_amount_cents, b.currency ?? "USD") : undefined,
          "Card on file": card, _autoCharge: auto ? "yes" : undefined, _customerEmail: cust.email, _customerName: cust.name,
        }, { dedupeSuffix: "approved" });
      }
      let payment: AutoChargeResult | null = null;
      if (auto) {
        // Approval is already saved. A problem charging must never undo it or surface as a failed approval: the outcome is reported, and the booking simply stays approved and unpaid.
        try { payment = await chargeOnApproval(g.db, id, siteBase() ?? new URL(request.url).origin); }
        catch (e) { console.error("[approve] automatic charge errored", e instanceof Error ? e.message : e); payment = { attempted: true, state: "processing", message: "The charge could not be confirmed just now. It will be reconciled from Stripe's events; use Retry charge to check it." }; }
      }
      return json({ ok: true, status: "approved", payment });
    }

    case "retry_charge": {
      // Re-checks or re-attempts the automatic charge of an approved, unpaid booking. A live attempt is resumed with the SAME Stripe idempotency key (never a second
      // charge); a new attempt is created only after a failed one, never when the bank needs the customer, and at most MAX_AUTO_CHARGE_ATTEMPTS times.
      if (status !== "approved" || b.confirmed_at) return json({ error: "Only an approved booking that is not yet paid can be charged." }, 409);
      if (!hasAutoChargeConsent(b)) return json({ error: "This customer did not authorize an automatic charge. They confirm the booking on their booking page." }, 409);
      let payment: AutoChargeResult;
      try { payment = await chargeOnApproval(g.db, id, siteBase() ?? new URL(request.url).origin, { retry: true }); }
      catch (e) { console.error("[retry_charge] errored", e instanceof Error ? e.message : e); return json({ error: "Could not reach Stripe just now. Nothing was charged twice. Try again in a moment." }, 502); }
      await log("booking.auto_charge_retried", { attempted: payment.attempted, outcome: payment.attempted ? payment.state : payment.reason });
      return json({ ok: true, payment });
    }

    case "assign":
    case "reassign": {
      const isAssign = body.action === "assign";
      const driverId = typeof body.driverId === "string" && UUID_RE.test(body.driverId) ? body.driverId : null;
      if (!driverId) return json({ error: "Choose a driver." }, 422);
      if (isAssign) {
        // A driver is assigned only AFTER the booking is confirmed: admin approved, customer confirmed, payment verified by the provider.
        if (status !== "confirmed" || !b.confirmed_at || !PAID_STATES.includes(String(b.payment_status))) return json({ error: "A driver can be assigned only after the booking is confirmed and paid (admin approval, customer confirmation and a verified payment).", code: "not_confirmed" }, 409);
        if (b.driver_id) return json({ error: "A driver is already assigned. Use Reassign." }, 409);
      } else if (!(canAssign(status) && b.driver_id)) {
        return json({ error: "A driver can be changed only before the passenger is picked up." }, 409);
      }
      if (!isAssign && b.driver_id === driverId) return json({ error: "That driver is already assigned." }, 409);
      const driver = await driverOf(driverId);
      if (!driver) return json({ error: "Driver not found." }, 404);
      if (!driver.is_active) return json({ error: "That driver is not active." }, 422);
      const now = new Date().toISOString();
      const previous = b.driver_id as string | null;

      // 1. Close the current assignment (reassign only). Zero rows means another admin changed it first.
      if (!isAssign) {
        const closed = await g.db.from("booking_assignments").update({ unassigned_at: now, unassigned_reason: "reassigned" }).eq("booking_id", id).eq("driver_id", previous).is("unassigned_at", null).select("id");
        if (closed.error || !closed.data?.length) return json({ error: "This booking was just changed by someone else. Reload and try again." }, 409);
      }
      // 2. Create the new assignment. The database allows only one open assignment per booking.
      const assignment = await g.db.from("booking_assignments").insert({ booking_id: id, driver_id: driverId, assigned_by: g.admin.id, assigned_at: now }).select("id").single();
      if (assignment.error) {
        if (!isAssign && previous) await g.db.from("booking_assignments").insert({ booking_id: id, driver_id: previous, assigned_by: g.admin.id, assigned_at: now }); // restore
        return json({ error: assignment.error.code === "23505" ? "Another assignment was just made for this booking. Reload and try again." : "Could not save the assignment." }, assignment.error.code === "23505" ? 409 : 500);
      }
      // 3. Update the booking only if it is still in the state we read (compare-and-set).
      let q = g.db.from("bookings").update(isAssign ? { status: "assigned", driver_id: driverId } : { driver_id: driverId }).eq("id", id);
      q = isAssign ? q.eq("status", "confirmed").is("driver_id", null) : q.eq("driver_id", previous);
      const upd = await q.select("id");
      if (upd.error || !upd.data?.length) {
        await g.db.from("booking_assignments").update({ unassigned_at: now, unassigned_reason: "claim failed" }).eq("id", assignment.data.id);
        return json({ error: "This booking was just changed by someone else. Reload and try again." }, 409);
      }
      await history(status, isAssign ? "assigned" : status, isAssign ? `Driver assigned: ${driver.full_name}` : `Reassigned to ${driver.full_name}`);
      await log(isAssign ? "booking.driver_assigned" : "booking.reassigned", { driverId, previous });

      // Emails only after the change is saved. Keys include the assignment id so a retry never duplicates and a later reassignment still notifies.
      const cust = await customer();
      const ref = String(b.reference);
      const common = { Reference: ref, When: when, Pickup: String(b.pickup_address ?? ""), Destination: b.dropoff_address ?? undefined };
      const site = (process.env.NEXT_PUBLIC_SITE_URL || "").replace(/\/$/, "");
      // The booking is confirmed and paid, so the customer may now see the driver's details.
      if (cust?.email) {
        await notify(g.db, isAssign ? "booking.driver_assigned" : "booking.reassigned", { type: "booking", id }, {
          ...common, ...(await driverEmailFields(g.db, driverId)), _trackingId: b.tracking_code ?? undefined, _customerEmail: cust.email, _customerName: cust.name,
        }, { dedupeSuffix: assignment.data.id });
      }
      if (!isAssign && previous) {
        const old = await driverOf(previous);
        if (old?.email) await notify(g.db, "driver.unassigned", { type: "booking", id }, { Reference: ref, When: when, _driverEmail: old.email, _driverName: old.full_name }, { dedupeSuffix: assignment.data.id });
      }
      await notify(g.db, "driver.assigned", { type: "booking", id }, { ...common, Passengers: String(b.passengers), Luggage: luggage, _driverEmail: driver.email, _driverName: driver.full_name, _driverUrl: site ? `${site}/driver` : undefined }, { dedupeSuffix: assignment.data.id });
      return json({ ok: true, status: isAssign ? "assigned" : status, driver: driver.full_name });
    }

    case "reject": {
      if (!canApprove(status)) return json({ error: "Only requests awaiting review can be declined." }, 409);
      const reason = clean(body.reason, 500);
      if (reason.length < 3) return json({ error: "Enter the reason. It is included in the email to the customer." }, 422);
      const now = new Date().toISOString();
      const upd = await g.db.from("bookings").update({ status: "rejected", rejected_at: now, rejection_reason: reason, payment_released_at: null }).eq("id", id).in("status", AWAITING_REVIEW).select("id");
      if (upd.error || !upd.data?.length) return json({ error: "This booking was already reviewed." }, 409);
      await history(status, "rejected", reason); await log("booking.rejected", { reason });
      await releaseAuthorization(g.db, id); // frees an old card hold from the previous workflow (nothing was charged)
      await releaseSavedCard(g.db, id); // the saved card is removed from Stripe: it was never charged
      const cust = await customer();
      if (cust?.email) await notify(g.db, "booking.rejected", { type: "booking", id }, { Reference: String(b.reference), When: when, Pickup: String(b.pickup_address ?? ""), Destination: b.dropoff_address ?? undefined, Reason: reason, _customerEmail: cust.email, _customerName: cust.name });
      return json({ ok: true, status: "rejected" });
    }

    case "cancel": {
      if (!canTransition("admin", status, "cancelled")) return json({ error: "This booking can no longer be cancelled here." }, 409);
      const reason = clean(body.reason, 500);
      if (reason.length < 3) return json({ error: "Enter the cancellation reason." }, 422);
      const now = new Date().toISOString();
      const upd = await g.db.from("bookings").update({ status: "cancelled", cancelled_at: now, cancellation_reason: reason, payment_released_at: null }).eq("id", id).eq("status", status).select("id");
      if (upd.error || !upd.data?.length) return json({ error: "This booking was just changed by someone else. Reload and try again." }, 409);
      const prev = b.driver_id as string | null;
      await g.db.from("booking_assignments").update({ unassigned_at: now, unassigned_reason: "booking cancelled" }).eq("booking_id", id).is("unassigned_at", null);
      await history(status, "cancelled", reason); await log("booking.cancelled", { reason });
      await releaseAuthorization(g.db, id); // releases an UNCAPTURED legacy hold only; captured money follows the existing refund process
      await releaseSavedCard(g.db, id); // removes an UNUSED saved card; a card that was charged is left alone
      const cust = await customer();
      if (cust?.email) await notify(g.db, "booking.status_changed", { type: "booking", id }, { Reference: String(b.reference), Status: "cancelled", Pickup: String(b.pickup_address ?? ""), Destination: b.dropoff_address ?? undefined, When: when, _status: "cancelled", _customerEmail: cust.email, _customerName: cust.name }, { dedupeSuffix: "cancelled" });
      if (prev) { const d = await driverOf(prev); if (d?.email) await notify(g.db, "driver.unassigned", { type: "booking", id }, { Reference: String(b.reference), When: when, _driverEmail: d.email, _driverName: d.full_name }, { dedupeSuffix: "cancelled" }); }
      // No refund is issued or promised automatically: a refund needs a defined policy and a deliberate admin action in Stripe/PayPal.
      const paid = ["paid", "deposit_paid", "partially_refunded"].includes(String(b.payment_status));
      return json({ ok: true, status: "cancelled", refundReviewNeeded: paid });
    }
    case "reschedule": {
      // The ONLY way the official pickup time changes (a chat message never does). Admin-only, recorded, customer notified.
      if (["picked_up", "in_progress", "completed", "cancelled", "rejected", "no_show"].includes(status)) return json({ error: "The pickup time can no longer be changed for this booking." }, 409);
      const next = typeof body.pickupAt === "string" ? new Date(body.pickupAt) : null;
      if (!next || Number.isNaN(next.getTime())) return json({ error: "Enter a valid new pickup date and time." }, 422);
      if (next.getTime() <= Date.now()) return json({ error: "The new pickup time must be in the future." }, 422);
      if (b.pickup_at && next.getTime() === new Date(b.pickup_at).getTime()) return json({ error: "That is already the pickup time." }, 422);
      const reason = clean(body.reason, 300);
      const fmtT = (x: string | Date) => new Date(x).toLocaleString("en-US", { timeZone: BUSINESS_TZ, dateStyle: "medium", timeStyle: "short" });
      const previousIso = b.pickup_at as string | null;
      // Conditional update: if another admin changed the time or status meanwhile, nothing is written.
      const upd = await g.db.from("bookings").update({ pickup_at: next.toISOString() }).eq("id", id).eq("status", status).eq("pickup_at", previousIso).select("id");
      if (upd.error || !upd.data?.length) return json({ error: "This booking was just changed by someone else. Reload and try again." }, 409);
      const was = previousIso ? fmtT(previousIso) : "not set"; const now2 = fmtT(next);
      await history(status, status, `Pickup time changed from ${was} to ${now2}${reason ? `: ${reason}` : ""}`);
      await log("booking.rescheduled", { previous: previousIso, next: next.toISOString(), reason: reason || null });
      const cust = await customer();
      const drv = b.driver_id ? await driverOf(b.driver_id as string) : null;
      const data = { Reference: String(b.reference), "Previous pickup time": was, "New pickup time": now2, Pickup: String(b.pickup_address ?? ""), Destination: String(b.dropoff_address ?? "") || undefined, "Tracking ID": b.tracking_code ? String(b.tracking_code) : undefined };
      if (cust?.email || drv?.email) await notify(g.db, "booking.rescheduled", { type: "booking", id }, { ...data, _customerEmail: cust?.email ?? undefined, _customerName: cust?.name ?? undefined, _driverEmail: drv?.email ?? undefined, _driverName: drv?.full_name ?? undefined }, { dedupeSuffix: next.toISOString() });
      return json({ ok: true, pickupAt: next.toISOString() });
    }
    case "advance": {
      // Admin may move a ride through the same driver steps (for example to complete a ride a driver could not). Never to
      // assigned / confirmed (those come from approval and verified payment), and never out of a terminal state.
      const to = typeof body.status === "string" && (DRIVER_FLOW as string[]).includes(body.status) && body.status !== "assigned" ? (body.status as BookingStatus) : null;
      if (!to) return json({ error: "Choose a valid next step." }, 422);
      if (!canTransition("admin", status, to)) return json({ error: "That step is not valid from the current status." }, 409);
      if (!b.driver_id) return json({ error: "Assign a driver first: a ride moves forward only with a driver on it." }, 409);
      if (!rideMayProgress(b)) return json({ error: AWAITING_PAYMENT_MESSAGE.replace("You will be able to continue", "The ride can continue"), code: "awaiting_payment" }, 409);
      const upd = await g.db.from("bookings").update({ status: to }).eq("id", id).eq("status", status).not("confirmed_at", "is", null).in("payment_status", ["paid", "deposit_paid", "partially_refunded"]).select("id");
      if (upd.error || !upd.data?.length) return json({ error: "This booking was just changed by someone else. Reload and try again." }, 409);
      await history(status, to, "Updated by admin"); await log("booking.advanced", { from: status, to });
      return json({ ok: true, status: to });
    }
    default:
      return json({ error: "Unknown action." }, 400);
  }
}
