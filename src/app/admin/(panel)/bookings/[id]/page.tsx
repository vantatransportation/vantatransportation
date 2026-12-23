import Link from "next/link";
import { notFound } from "next/navigation";
import FieldsForm from "@/components/admin/FieldsForm";
import NotesPanel, { type NoteRow } from "@/components/admin/NotesPanel";
import { fmtDate, fmtMoney, label } from "@/components/admin/util";
import { adminPage, loadRefOptions } from "@/lib/admin/data";
import { resources, toClient } from "@/lib/admin/resources";
import { BUSINESS_TZ } from "@/lib/config";
import BookingOps from "@/components/admin/BookingOps";
import BookingWorkflow from "@/components/admin/BookingWorkflow";
import BookingConversation, { type ConversationMessage } from "@/components/admin/BookingConversation";
import { DRIVER_FLOW, PAID_STATES, canTransition, type BookingStatus } from "@/lib/booking-status";
import { adminChecklist } from "@/lib/customer-stage";
import { getHelpline } from "@/lib/helpline";
import { loadBookingSettings } from "@/lib/policies";
import { REGION_LABEL, type Region } from "@/lib/coverage";
import { temperatureLabel } from "@/lib/ride-preferences";
import { fulfilmentSummary, partnerOptions } from "@/lib/partners";

export const metadata = { title: "Booking" };
const UUID_RE = /^[0-9a-f-]{36}$/i;

export default async function BookingDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();
  const { db } = await adminPage();
  const { data: b } = await db.from("bookings").select("*, customers(id,name,email,phone), vehicles(name), vehicle_tiers(name)").eq("id", id).maybeSingle();
  if (!b) notFound();
  const [payQ, legsQ, peopleQ, airportQ, settings] = await Promise.all([
    db.from("payments").select("id,kind,provider,provider_ref,provider_txn_id,status,amount_cents,refunded_cents,currency,failure_reason,created_at,paid_at,manual_capture,saved_card,capture_before,card_brand,card_last4,last_error,off_session,failure_code").eq("booking_id", id).order("created_at", { ascending: false }),
    db.from("booking_legs").select("leg_number,direction,pickup_address,dropoff_address,pickup_at,distance_miles,fare_cents").eq("booking_id", id).order("leg_number"),
    db.from("booking_people").select("role,full_name,phone,email,relationship").eq("booking_id", id).order("created_at"),
    db.from("booking_airport_details").select("*").eq("booking_id", id),
    loadBookingSettings(db),
  ]);
  // Partners are optional context: if the table is missing (migration 0019 not applied) the booking page still loads from the legacy partner_name.
  const partnersQ = await db.from("partners").select("id,name,is_active").order("name");
  const partnerRows = (partnersQ.error ? [] : (partnersQ.data ?? [])) as { id: string; name: string; is_active: boolean }[];
  const bookingPartnerId = (b.partner_id as string | null | undefined) ?? null;
  const bookingPartner = bookingPartnerId ? partnerRows.find((x) => x.id === bookingPartnerId) ?? null : null;
  const fulfil = fulfilmentSummary(b, bookingPartner);
  const payments = (payQ.data ?? []) as { id: string; kind: string; provider: string; provider_ref: string | null; provider_txn_id: string | null; status: string; amount_cents: number; refunded_cents: number; currency: string; failure_reason: string | null; created_at: string; paid_at: string | null }[];
  const seats = (Array.isArray(b.child_seats) ? b.child_seats : []) as { type: string; quantity: number }[];
  const legs = (legsQ.data ?? []) as { leg_number: number; direction: string; pickup_address: string; dropoff_address: string | null; pickup_at: string; distance_miles: number | null; fare_cents: number | null }[];
  const people = (peopleQ.data ?? []) as { role: string; full_name: string; phone: string | null; email: string | null; relationship: string | null }[];
  const airports = (airportQ.data ?? []) as Record<string, string | number | boolean | null>[];
  const passenger = people.find((x) => x.role === "passenger");
  const contacts = people.filter((x) => x.role === "emergency_contact" || x.role === "secondary_contact");
  const [driversQ, histQ, helpline] = await Promise.all([
    db.from("drivers").select("id,full_name,vehicle_plate,is_active").order("full_name"),
    db.from("booking_status_history").select("to_status,note,created_at,actor_type").eq("booking_id", id).order("created_at", { ascending: false }).limit(50),
    getHelpline(db),
  ]);
  const driverRows = (driversQ.data ?? []) as { id: string; full_name: string; vehicle_plate: string | null; is_active: boolean }[];
  const [stops, snaps, notes, refs] = await Promise.all([
    db.from("booking_stops").select("position,address").eq("booking_id", id).order("position"),
    db.from("pricing_snapshots").select("line_items,total_cents,snapshot,created_at").eq("booking_id", id).order("created_at"),
    db.from("crm_notes").select("id,body,created_at").eq("entity_type", "booking").eq("entity_id", id).order("created_at", { ascending: false }),
    loadRefOptions(db, resources.bookings),
  ]);
  const cust = b.customers as { id: string; name: string; email: string | null; phone: string | null } | null;
  const snap = (snaps.data ?? [])[0] as { line_items: { label: string; cents: number; detail?: string }[]; total_cents: number; snapshot: { override?: { priceCents: number; originalTotalCents: number | null } } } | undefined;

  return (
    <>
      <p><Link href="/admin/bookings" className="muted">← Bookings</Link></p>
      <h1>Booking {b.reference}</h1>
      <p className="adm-sub"><span className="pill">{label(b.status)}</span> · Received {fmtDate(b.created_at, BUSINESS_TZ)}</p>
      <div className="panel">
        <h3>Pricing and payment</h3>
        <dl className="kv">
          <dt>Tier</dt><dd>{b.tier_name ?? "Not recorded"}</dd>
          <dt>Total payable</dt><dd>{b.online_amount_cents != null ? <strong>{fmtMoney(b.online_amount_cents)}</strong> : "Not set up (trip fare or tier fixed fee was not available when this was requested)"} <span className="muted">(the complete amount charged to the saved card or paid by PayPal after the customer confirms)</span></dd>
          {b.online_amount_cents != null && (() => {
            const mg = b.meet_greet_selected ? b.meet_greet_fee_cents ?? 0 : 0; const seatsFee = b.child_seat_fee_cents ?? 0; const fixed = b.fixed_price_cents ?? 0;
            const est = b.online_amount_cents - fixed - mg - seatsFee;
            return <>
              <dt>Internal breakdown</dt><dd>tier fixed fee {fmtMoney(fixed)} + trip estimate {fmtMoney(est)}{mg > 0 ? ` + Meet & Greet ${fmtMoney(mg)}` : ""}{seatsFee > 0 ? ` + child seats ${fmtMoney(seatsFee)}` : ""} = {fmtMoney(b.online_amount_cents)} <span className="muted">(admin only)</span>{est === 0 && (b.estimated_fare_cents ?? 0) > 0 ? <span className="muted"> · created before the trip fare was included; re-priced automatically at payment time if nothing was held or paid</span> : null}</dd>
              <dt>Customer sees</dt><dd>Trip fare {fmtMoney(est + fixed)}{mg > 0 ? ` · Meet & Greet ${fmtMoney(mg)}` : ""}{seatsFee > 0 ? ` · Child seats ${fmtMoney(seatsFee)}` : ""} · <strong>Total {fmtMoney(b.online_amount_cents)}</strong></dd>
            </>;
          })()}
          <dt>Trip estimate at request</dt><dd>{b.estimated_fare_cents != null ? fmtMoney(b.estimated_fare_cents) : "To be confirmed"} <span className="muted">(distance/hourly fare, surcharges, tolls, discounts; internal)</span></dd>
          <dt>Meet &amp; Greet</dt><dd>{b.meet_greet_selected ? "Selected (fee frozen at request time)" : "Not selected"}</dd>
          <dt>Payment status</dt><dd>{String(b.payment_status).replace(/_/g, " ")} · collected {fmtMoney(b.amount_paid_cents ?? 0)}</dd>
          <dt>Card on file</dt><dd>{b.card_setup_at && b.card_last4 ? `${String(b.card_brand ?? "card").toUpperCase()} ending ${b.card_last4} (saved ${fmtDate(b.card_setup_at, BUSINESS_TZ)}; ${b.charge_consent_at ? "charged automatically after approval, as the customer authorized" : "charged only when the customer confirms"})` : b.card_flow ? "Not saved yet: the customer has not finished the card step" : "None (booking made before the saved-card workflow)"}</dd>
          <dt>Admin approval</dt><dd>{b.approved_at ? `Approved ${fmtDate(b.approved_at, BUSINESS_TZ)}` : "Not yet"}</dd>
          <dt>Charge authorization</dt><dd>{b.charge_consent_at ? `Customer authorized an automatic charge on approval (${fmtDate(b.charge_consent_at, BUSINESS_TZ)}, wording ${String(b.charge_consent_version ?? "")})` : "None (card saved before automatic charging existed): the customer must confirm on their booking page"}</dd>
          <dt>Customer confirmation</dt><dd>{b.customer_confirmed_at ? `Confirmed ${fmtDate(b.customer_confirmed_at, BUSINESS_TZ)}` : b.charge_consent_at ? "Not needed (authorized at booking); needed only to recover a failed automatic charge" : "Not yet (required before the card is charged)"}</dd>
          <dt>Confirmed</dt><dd>{b.confirmed_at ? `Yes, ${fmtDate(b.confirmed_at, BUSINESS_TZ)} (after verified payment)` : "Not yet"}</dd>
          <dt>Tracking ID</dt><dd>{b.tracking_code ?? "Not generated (apply migration 0009)"} <span className="muted">(customer credential; share it only with the customer)</span></dd>
          <dt>Child seats</dt><dd>{seats.length ? `${seats.map((x) => `${x.quantity} × ${x.type.replace(/_/g, "-")}`).join(", ")} (requested, subject to confirmation)` : "None requested"}</dd>
        </dl>
        {payments.length > 0 && <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Date</th><th>Provider</th><th>Type</th><th>Amount</th><th>Status</th><th>Reference</th></tr></thead><tbody>
          {payments.map((p) => <tr key={p.id}><td>{fmtDate(p.paid_at ?? p.created_at, BUSINESS_TZ)}</td><td>{p.provider === "paypal" ? "PayPal" : (p as { saved_card?: boolean }).saved_card ? ((p as { off_session?: boolean }).off_session ? "Stripe (saved card, automatic on approval)" : "Stripe (saved card, customer present)") : "Stripe"}</td><td>{p.kind}</td><td>{fmtMoney(p.amount_cents)}{p.refunded_cents > 0 ? ` (refunded ${fmtMoney(p.refunded_cents)})` : ""}</td><td>{p.status}{p.failure_reason ? ` · ${p.failure_reason}` : ""}</td><td><code>{p.provider_txn_id ?? p.provider_ref ?? ""}</code></td></tr>)}
        </tbody></table></div>}
        <p className="muted">A booking is confirmed only when an admin approved it, the customer authorized or confirmed the charge AND the provider verified the payment (Stripe API/webhook signature, or PayPal verification): never by an admin click alone or a customer returning to a page. A driver can be assigned only after that. Refunds are never automatic; issue them in the Stripe or PayPal dashboard and they appear here.</p>
      </div>
      {!helpline && <div className="banner">The Vanta support phone number is not set. Customers and drivers cannot see a Call Vanta Support button until you add it in Website content (contact.phone). <Link href="/admin/content" style={{ textDecoration: "underline" }}>Website content</Link></div>}
      <BookingWorkflow id={id} status={b.status} driverId={b.driver_id ?? null} driverName={driverRows.find((d) => d.id === b.driver_id)?.full_name ?? null} paymentReleased={Boolean(b.payment_released_at && b.driver_id)}
        {...(() => { const c = adminChecklist({ ...b, driver_id: b.driver_id }); return { checklist: c.items, stageHeadline: c.headline }; })()} cardFlow={Boolean(b.card_flow)} cardSaved={Boolean(b.card_setup_at)} autoCharge={Boolean(b.charge_consent_at)} retryable={b.status === "approved" && !b.confirmed_at && Boolean(b.charge_consent_at) && Boolean(payments[0] && (payments[0] as { saved_card?: boolean }).saved_card && (["processing", "failed"].includes(payments[0].status)) && (payments[0] as { failure_code?: string | null }).failure_code !== "authentication_required")} paid={PAID_STATES.includes(String(b.payment_status))}
        pickupAt={b.pickup_at} tz={BUSINESS_TZ} nextSteps={DRIVER_FLOW.filter((to) => to !== "assigned" && canTransition("admin", b.status as BookingStatus, to))} confirmedAt={b.confirmed_at ?? null}
        drivers={driverRows.map((d) => ({ id: d.id, name: d.full_name, plate: d.vehicle_plate, active: d.is_active }))}
        history={((histQ.data ?? []) as { to_status: string; note: string | null; created_at: string; actor_type: string }[]).map((h) => ({ to: h.to_status, at: h.created_at, note: h.note, actor: h.actor_type }))} />
      <div className="twocol">
        <div className="panel">
          <h3>Trip</h3>
          <dl className="kv">
            <dt>Customer</dt><dd>{cust ? <Link href={`/admin/customers/${cust.id}`} style={{ textDecoration: "underline" }}>{cust.name}</Link> : ""}</dd>
            <dt>Contact</dt><dd>{[cust?.phone, cust?.email].filter(Boolean).join(" · ")}</dd>
            <dt>Pickup time</dt><dd>{fmtDate(b.pickup_at, BUSINESS_TZ)}</dd>
            <dt>Pickup</dt><dd>{b.pickup_address}</dd>
            {((stops.data ?? []) as { position: number; address: string }[]).map((s) => [<dt key={`k${s.position}`}>Stop {s.position}</dt>, <dd key={`v${s.position}`}>{s.address}</dd>])}
            <dt>Destination</dt><dd>{b.dropoff_address}</dd>
            <dt>Trip type</dt><dd>{b.trip_type === "hourly" ? `Hourly (${b.hours} h)` : "Point to point"}</dd>
            <dt>Passengers</dt><dd>{b.passengers}</dd>
            <dt>Vehicle</dt><dd>{(b.vehicles as { name: string } | null)?.name} {(b.vehicle_tiers as { name: string } | null)?.name ? `(${(b.vehicle_tiers as { name: string }).name})` : ""}</dd>
            <dt>Route</dt><dd>{b.distance_miles} mi, about {b.duration_minutes} min{b.avoid_tolls ? ", avoiding tolls" : ""}</dd>
            {b.source_quote_request_id && <><dt>From quote</dt><dd><Link href={`/admin/quotes/${b.source_quote_request_id}`} style={{ textDecoration: "underline" }}>View quote request</Link></dd></>}
          </dl>
          <h3 style={{ marginTop: "1.1rem" }}>Ride Preferences</h3>
          <dl className="kv">
            <dt>Temperature</dt><dd>{temperatureLabel(b.ride_temperature)}</dd>
            <dt>Quiet Ride</dt><dd>{b.quiet_ride ? <strong>Yes</strong> : <span className="muted">No</span>}</dd>
            <dt>Help with Bags</dt><dd>{b.help_with_bags ? <strong>Yes</strong> : <span className="muted">No</span>}</dd>
          </dl>
        </div>
        <div className="panel">
          <h3>Price at time of booking</h3>
          {snap ? (
            <>
              <div className="tbl-wrap"><table className="tbl"><tbody>
                {snap.line_items.map((l, i) => <tr key={i}><td>{l.label}{l.detail && <span className="muted"> ({l.detail})</span>}</td><td style={{ textAlign: "right" }}>{fmtMoney(l.cents)}</td></tr>)}
                <tr><td><strong>Total quoted</strong></td><td style={{ textAlign: "right" }}><strong>{fmtMoney(snap.total_cents)}</strong></td></tr>
              </tbody></table></div>
              {snap.snapshot.override && <p className="muted">Agreed price (revised quote): {fmtMoney(snap.snapshot.override.priceCents)}</p>}
              <p className="muted">This snapshot is frozen and does not change when rates are edited.</p>
            </>
          ) : <p className="muted">No price was quoted online (pricing was not published for this vehicle). Current fare: {fmtMoney(b.estimated_fare_cents) || "to be confirmed"}.</p>}
        </div>
      </div>
      <div className="panel">
        <h3>Coverage and fulfilment</h3>
        <dl className="kv">
          <dt>Service region</dt><dd>{REGION_LABEL[(b.service_region ?? "unknown") as Region]}</dd>
          <dt>Fulfilment</dt><dd>{fulfil.text}{fulfil.inactive && <> <span className="pill">Inactive partner</span> <small className="muted">no longer available for new bookings</small></>}{fulfil.legacy && <> <small className="muted">(typed name, not linked to a partner record)</small></>}</dd>
          {b.requires_manual_review && <><dt>Staff review</dt><dd>{b.review_reason ?? "Required"}</dd></>}
          <dt>Trip</dt><dd>{b.trip_direction === "round_trip" ? "Round trip" : "One way"}</dd>
          <dt>Policies</dt><dd>{b.policies_acknowledged_at ? `Customer confirmed they read the waiting-time and no-show policies on ${fmtDate(b.policies_acknowledged_at, BUSINESS_TZ)}` : "Not recorded (for example a quote conversion)"}</dd>
        </dl>
      </div>
      {legs.length > 0 && b.trip_direction === "round_trip" && (
        <div className="panel"><h3>Journey legs</h3><div className="tbl-wrap"><table className="tbl"><thead><tr><th>Leg</th><th>Pickup time</th><th>Route</th><th>Leg fare</th></tr></thead><tbody>
          {legs.map((l) => <tr key={l.leg_number}><td>{label(l.direction)}</td><td>{fmtDate(l.pickup_at, BUSINESS_TZ)}</td><td>{l.pickup_address} → {l.dropoff_address}</td><td>{fmtMoney(l.fare_cents)}</td></tr>)}
        </tbody></table></div></div>
      )}
      <div className="twocol">
        <div className="panel">
          <h3>Booker and passenger</h3>
          <dl className="kv">
            <dt>Booked by</dt><dd>{cust?.name} · {[cust?.phone, cust?.email].filter(Boolean).join(" · ")}</dd>
            <dt>Travelling</dt><dd>{b.booking_for === "other" && passenger ? `${passenger.full_name} · ${[passenger.phone, passenger.email].filter(Boolean).join(" · ")}` : "The person who booked"}</dd>
            <dt>Luggage</dt><dd>{b.luggage_count ?? "Not given"}</dd>
            {b.assistance_notes && <><dt>Assistance</dt><dd>{b.assistance_notes}</dd></>}
            {b.pickup_instructions && <><dt>Pickup instructions</dt><dd>{b.pickup_instructions}</dd></>}
          </dl>
        </div>
        <div className="panel">
          <h3>Emergency and secondary contacts</h3>
          {contacts.length === 0 ? <p className="muted">None provided.</p> : <dl className="kv">{contacts.map((c, i) => [<dt key={`k${i}`}>{c.role === "secondary_contact" ? "Secondary" : "Emergency"}</dt>, <dd key={`v${i}`}>{c.full_name}{c.relationship ? ` (${c.relationship})` : ""} · {c.phone}</dd>])}</dl>}
          <p className="muted">Contact details for this trip only. Not monitoring or tracking. Never used for promotions.</p>
        </div>
      </div>
      {airports.map((a, i) => (
        <div className="panel" key={i}>
          <h3>Airport details</h3>
          <dl className="kv">
            <dt>Airport</dt><dd>{String(a.airport)} ({a.flight_direction === "departure" ? "departure" : "arrival"})</dd>
            <dt>Flight</dt><dd>{[a.airline, a.flight_number].filter(Boolean).join(" ")} {a.flight_date ? `· ${a.flight_date}` : ""} {a.flight_time ? `at ${a.flight_time}` : ""} {a.terminal ? `· Terminal ${a.terminal}` : ""}</dd>
            <dt>Passenger name</dt><dd>{String(a.passenger_name ?? "")}</dd>
            {a.pickup_instructions && <><dt>Instructions</dt><dd>{String(a.pickup_instructions)}</dd></>}
            <dt>Meet &amp; Greet</dt><dd>{a.meet_greet_requested ? (a.meet_greet_status === "confirmed" ? "Confirmed by Vanta" : a.meet_greet_status === "declined" ? "Declined" : "Requested, not yet confirmed") : "Not requested"}{a.meet_greet_requested && a.meet_greet_charge_cents == null ? " · no fee recorded" : a.meet_greet_charge_cents != null ? ` · ${fmtMoney(a.meet_greet_charge_cents)}` : ""}</dd>
          </dl>
        </div>
      ))}
      {(b.waiting_charge_status !== "none" || b.no_show_at) && (
        <div className="panel">
          <h3>Waiting and no-show records</h3>
          <dl className="kv">
            {b.waiting_charge_status !== "none" && <><dt>Waiting</dt><dd>{b.waiting_minutes_billed ?? 0} billable min · {b.waiting_charge_cents != null ? fmtMoney(b.waiting_charge_cents) : "no charge set"} · {b.waiting_charge_status}</dd></>}
            {b.no_show_at && <><dt>No-show</dt><dd>{fmtDate(b.no_show_at, BUSINESS_TZ)} by {b.no_show_marked_by_email ?? "staff"} · {b.no_show_reason} · {b.no_show_charge_cents != null ? fmtMoney(b.no_show_charge_cents) : "no charge set"} · {b.no_show_charge_status}</dd></>}
          </dl>
        </div>
      )}
      <BookingOps key={`${b.fulfilment_mode}:${bookingPartnerId ?? ""}`} id={id} status={b.status} fulfilmentMode={b.fulfilment_mode ?? "review"} partnerId={bookingPartnerId} partnerName={b.partner_name ?? null} partnerOptions={partnerOptions(partnerRows, bookingPartnerId)} hasMeetGreet={airports.some((a) => a.meet_greet_requested)} meetGreetStatus={(airports.find((a) => a.meet_greet_requested)?.meet_greet_status as string | undefined) ?? null} waitingIncluded={settings.waitingIncludedMinutes} waitingRateApproved={settings.waitingRateCents != null} />
      {b.notes && <div className="panel"><h3>Customer notes</h3><p>{b.notes}</p></div>}
      <BookingConversation messages={((await db.from("booking_messages").select("id,sender_role,body,quick_reply,created_at,driver_id").eq("booking_id", id).order("created_at", { ascending: true }).limit(500)).data ?? []) as ConversationMessage[]} customerName={(b.customers as { name?: string } | null)?.name ?? "Customer"} driverNames={Object.fromEntries(driverRows.map((d) => [d.id, d.full_name]))} tz={BUSINESS_TZ} />
      <h2>Manage</h2>
      <FieldsForm resource={toClient(resources.bookings)} id={id} initial={b} refOptions={refs} tz={BUSINESS_TZ} only={["vehicle_id", "pickup_address", "dropoff_address", "pickup_at", "passengers", "estimated_fare_cents", "admin_notes"]} />
      <NotesPanel entityType="booking" entityId={id} notes={(notes.data ?? []) as NoteRow[]} tz={BUSINESS_TZ} />
    </>
  );
}
