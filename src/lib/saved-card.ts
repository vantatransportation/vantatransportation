import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadBookingSettings } from "@/lib/policies";
import { paymentPlan } from "@/lib/payments";
import { availableProviders } from "@/lib/payment-providers";
import {
  SETUP_CONFIG_TAG, cancelPaymentIntent, classifyChargeFailure, createCustomer, createOffSessionCharge, createSavedCardCharge, createSetupIntent, detachPaymentMethod, logStripeFailure, publishableKey, retrievePaymentIntent, retrieveSetupIntent, stripeKeyModes,
  type FailureKind, type StripePI,
} from "@/lib/stripe";
import { BOOKING_COLUMNS, adminAlert, chargeForBooking, flagForReview, recordPaid, syncBooking, validToken, type Row } from "@/lib/payments-core";
import { PAID_STATES, AWAITING_REVIEW, awaitingCustomerConfirmation, isTerminal, type BookingStatus } from "@/lib/booking-status";
import { AUTO_CHARGE_CONSENT_VERSION, CARD_SAVE_CONSENT_TEXT, CARD_CHARGE_CONSENT_VERSION, autoChargeConsentText, cardChargeConsentText } from "@/lib/card-consent";
import { normalizeTrackingCode } from "@/lib/tracking";
import { formatMoney } from "@/lib/pricing/engine";
import { sendBookingCreatedNotice } from "@/lib/booking-notices";
import { notify } from "@/lib/notify";
import { trackingUrl } from "@/lib/tracking-url";

/**
 * Saved-card workflow (Stripe SetupIntent, then a customer-confirmed charge). The rules this file enforces:
 *
 *  1. SAVE: a SetupIntent saves the card for this ONE booking. No charge, no hold. Stripe.js sends the card number straight to Stripe; this server
 *     only ever sees Stripe object ids plus the brand and last four digits Stripe reports. The card counts as saved only after the SERVER has read the
 *     SetupIntent back from Stripe (never because the browser said so).
 *  2. APPROVE: an administrator approves (admin route only). Approval itself marks nothing paid and confirms nothing.
 *  3. CHARGE, one of two ways, both for the amount the SERVER calculated and both creating a PaymentIntent against the saved card:
 *       a. AUTO (chargeOnApproval): only for a booking whose customer gave the versioned auto-charge authorization at card setup. The server charges the
 *          saved card OFF-SESSION right after approval; the customer does not need to return. A decline, insufficient funds or a bank that wants
 *          authentication is recorded, the customer is told, and the customer-present flow below recovers it. Success is never assumed.
 *       b. CONFIRM (confirmAndCharge): the customer presses Confirm on their booking page (bookings saved before auto-charge existed, and recovery after a
 *          failed automatic charge). This is an ON-SESSION payment, so bank authentication (3-D Secure) works.
 *  4. VERIFY: a payment becomes "paid", and the booking "confirmed", only through recordPaid(), from Stripe's verified result (its own API reply, or a
 *     signature-verified webhook). Failed, incomplete or authentication-pending payments never confirm anything.
 *  5. ONE charge: a unique database index allows a single live charge attempt per booking, Stripe idempotency keys make retries return the same result,
 *     and every state change is a conditional update.
 */

export type CustomerCred = { kind: "token"; token: string } | { kind: "code"; code: string };

/** Reads the credential a customer request carries: the private booking token or the tracking ID. Anything else is not a credential. */
export function credentialFrom(body: Record<string, unknown> | null): CustomerCred | null {
  if (!body) return null;
  if (validToken(body.token)) return { kind: "token", token: body.token };
  const code = normalizeTrackingCode(body.trackingId);
  return code ? { kind: "code", code } : null;
}

const COLS = `${BOOKING_COLUMNS},tracking_code,pickup_at,card_consent_at,stripe_setup_intent_id`; // BOOKING_COLUMNS includes charge_consent_at / charge_consent_version
export async function bookingByCred(db: SupabaseClient, cred: CustomerCred): Promise<Row | null> {
  const q = db.from("bookings").select(COLS);
  const { data } = await (cred.kind === "token" ? q.eq("payment_token", cred.token) : q.eq("tracking_code", cred.code)).maybeSingle();
  return (data as Row | null) ?? null;
}

const NOT_FOUND = { ok: false as const, status: 404, code: "not_found", error: "We could not find that booking." };
const closed = (b: Row) => isTerminal(b.status as BookingStatus);
const stripeReady = (settings: Awaited<ReturnType<typeof loadBookingSettings>>) => availableProviders(settings).includes("stripe") && Boolean(publishableKey());

export type Fail = { ok: false; status: number; code: string; error: string };

// ================================================================ 1. SAVE THE CARD (SetupIntent)

export type SetupStart = { ok: true; clientSecret: string; publishableKey: string; currency: string } | Fail;

/**
 * Creates (or resumes) the SetupIntent for this booking and records the customer's consent to save the card. Safe to call repeatedly: an unfinished
 * SetupIntent is reused, so a refresh or a double click never produces a second one. Allowed while the booking awaits review, or after approval
 * (to replace a card that could not be charged). Charges nothing and holds nothing.
 */
export async function startCardSetup(db: SupabaseClient, cred: CustomerCred, consent: boolean, autoChargeConsent = false): Promise<SetupStart> {
  const b = await bookingByCred(db, cred);
  if (!b) return NOT_FOUND;
  if (closed(b)) return { ok: false, status: 409, code: "closed", error: "This booking is no longer open. Please contact us if you have questions." };
  if (b.confirmed_at || PAID_STATES.includes(String(b.payment_status))) return { ok: false, status: 409, code: "already_confirmed", error: "This booking is already confirmed. Nothing more is needed." };
  const awaitingReview = AWAITING_REVIEW.includes(b.status as BookingStatus);
  if (!awaitingReview && !awaitingCustomerConfirmation(b as never)) return { ok: false, status: 409, code: "not_available", error: "A card cannot be added to this booking right now. Please contact us." };
  if (b.online_amount_cents == null) return { ok: false, status: 409, code: "no_online_amount", error: "An online amount has not been set for this booking. We will confirm the price and payment with you." };
  const settings = await loadBookingSettings(db);
  if (!stripeReady(settings)) return { ok: false, status: 503, code: "unavailable", error: "Card payment is not available right now. Your booking is saved; we will contact you about payment." };
  if (consent !== true) return { ok: false, status: 422, code: "consent_required", error: "Please tick the box to allow us to save your card for this booking." };

  // The authorization the customer ticked. The wording (with THIS booking's total) is built here on the server and stored with the booking, so the record is what
  // the server believes was shown, never browser text. Only while the booking still awaits review: a card added after approval is charged through the
  // customer's own confirmation, never automatically. A setup WITHOUT the auto-charge box clears any earlier authorization (the latest consent act wins).
  const awaitingNow = AWAITING_REVIEW.includes(b.status as BookingStatus);
  const autoCharge = autoChargeConsent === true && awaitingNow;
  const consentText = autoCharge ? autoChargeConsentText(formatMoney(b.online_amount_cents, b.currency ?? "USD")) : CARD_SAVE_CONSENT_TEXT;
  if (awaitingNow) {
    const rec = await db.from("bookings").update(autoCharge ? { charge_consent_at: new Date().toISOString(), charge_consent_text: consentText, charge_consent_version: AUTO_CHARGE_CONSENT_VERSION } : { charge_consent_at: null, charge_consent_text: null, charge_consent_version: null }).eq("id", b.id).select("id");
    if (rec.error) return { ok: false, status: 500, code: "db", error: "We could not record your authorization. You have not been charged. Please try again." };
  }

  // A charge waiting for the customer's bank is abandoned when they choose a different card; one that is processing must finish first.
  const { data: live } = await db.from("payments").select("id,status,stripe_payment_intent_id").eq("booking_id", b.id).eq("saved_card", true).in("status", ["processing", "requires_action"]);
  if ((live ?? []).some((p: Row) => p.status === "processing")) return { ok: false, status: 409, code: "in_progress", error: "A payment for this booking is being processed. Please wait a moment and refresh." };
  for (const p of live ?? []) {
    if (p.stripe_payment_intent_id) await cancelPaymentIntent(p.stripe_payment_intent_id);
    await db.from("payments").update({ status: "canceled", failure_reason: "Replaced by a different card" }).eq("id", p.id).is("paid_at", null);
  }
  if (live?.length) await syncBooking(db, b.id);

  // Stripe customer for this booking (one per booking: the card is saved for THIS booking only).
  let customerId: string = b.stripe_customer_id ?? "";
  if (!customerId) {
    const { data: c } = await db.from("customers").select("name,email").eq("id", b.customer_id).maybeSingle();
    const made = await createCustomer({ email: c?.email ?? undefined, name: c?.name ?? undefined, bookingId: b.id, idempotencyKey: `cust-${b.id}` });
    if (!made.ok) { logStripeFailure("[card] customer failed", made, { bookingId: b.id, step: "create_customer", hasEmail: Boolean(c?.email), hasName: Boolean(c?.name) }); return { ok: false, status: 502, code: "stripe_error", error: "We could not open the secure card form. You have not been charged. Please try again in a moment." }; }
    const set = await db.from("bookings").update({ stripe_customer_id: made.id }).eq("id", b.id).is("stripe_customer_id", null).select("id");
    customerId = set.data?.length ? made.id : ((await db.from("bookings").select("stripe_customer_id").eq("id", b.id).maybeSingle()).data?.stripe_customer_id ?? made.id);
  }

  // Reuse the unfinished SetupIntent when there is one that belongs to this booking and customer AND was created with the current card-only configuration
  // (metadata pm_config). An earlier one created before this configuration (automatic payment methods, or an earlier failed attempt) cannot be confirmed by the
  // browser's card-only Elements, so it is replaced instead of being handed back to the form.
  const prevId: string | null = b.stripe_setup_intent_id ?? null;
  if (prevId) {
    const prev = await retrieveSetupIntent(prevId);
    if (prev.ok && prev.si.metadata?.booking_id === b.id && prev.si.metadata?.pm_config === SETUP_CONFIG_TAG && prev.si.customer === customerId && ["requires_payment_method", "requires_confirmation", "requires_action"].includes(prev.si.status) && prev.si.client_secret) {
      return { ok: true, clientSecret: prev.si.client_secret, publishableKey: publishableKey(), currency: String(b.currency ?? "USD").toLowerCase() };
    }
  }
  const made = await createSetupIntent({ customerId, bookingId: b.id, idempotencyKey: `setup-${b.id}-${prevId ?? "first"}` });
  if (!made.ok) logStripeFailure("[card] setup intent failed", made, { bookingId: b.id, step: "create_setup_intent", reusedAttempt: Boolean(prevId), hadStoredCustomer: Boolean(b.stripe_customer_id), hadStoredSetupIntent: Boolean(prevId) });
  else if (!made.si.client_secret) console.error("[card] setup intent failed", JSON.stringify({ bookingId: b.id, step: "create_setup_intent", reason: "no client secret in Stripe reply", setupIntentId: made.si.id, status: made.si.status }));
  else { const k = stripeKeyModes(); if (typeof made.si.livemode === "boolean" && (k.publishable.endsWith("_live") || k.publishable.endsWith("_test")) && made.si.livemode !== k.publishable.endsWith("_live")) console.error("[card] key mode mismatch", JSON.stringify({ bookingId: b.id, setupIntentLivemode: made.si.livemode, keys: k })); }
  if (!made.ok || !made.si.client_secret) { return { ok: false, status: 502, code: "stripe_error", error: "We could not open the secure card form. You have not been charged. Please try again in a moment." }; }
  const now = new Date().toISOString();
  const claim = prevId
    ? await db.from("bookings").update({ stripe_setup_intent_id: made.si.id, card_consent_at: now, card_consent_text: consentText }).eq("id", b.id).eq("stripe_setup_intent_id", prevId).select("id")
    : await db.from("bookings").update({ stripe_setup_intent_id: made.si.id, card_consent_at: now, card_consent_text: consentText }).eq("id", b.id).is("stripe_setup_intent_id", null).select("id");
  if (!claim.data?.length) {
    // Another tab or request won: use the SetupIntent it stored, so both end up on the SAME one.
    const cur = (await db.from("bookings").select("stripe_setup_intent_id").eq("id", b.id).maybeSingle()).data?.stripe_setup_intent_id;
    const same = cur ? await retrieveSetupIntent(cur) : null;
    if (same?.ok && same.si.client_secret) return { ok: true, clientSecret: same.si.client_secret, publishableKey: publishableKey(), currency: String(b.currency ?? "USD").toLowerCase() };
    // Never hand the browser a client secret for a SetupIntent that is NOT the booking's stored one: the server would later refuse it as stale.
    return { ok: false, status: 502, code: "stripe_error", error: "We could not open the secure card form. You have not been charged. Please try again in a moment." };
  }
  return { ok: true, clientSecret: made.si.client_secret, publishableKey: publishableKey(), currency: String(b.currency ?? "USD").toLowerCase() };
}

export type FinalizeSetup = { ok: true; first: boolean; brand: string | null; last4: string | null } | Fail;

/**
 * Marks the card as saved ONLY after reading the SetupIntent back from Stripe and checking it: it succeeded, belongs to this booking and customer,
 * and is the booking's current SetupIntent. Idempotent: the browser callback and the setup_intent.succeeded webhook may both call it, in any order.
 * The first completion finishes the booking request (admin alert and customer email), exactly once.
 */
export async function finalizeCardSetup(db: SupabaseClient, bookingId: string, setupIntentId?: string): Promise<FinalizeSetup> {
  const { data: b } = await db.from("bookings").select(COLS).eq("id", bookingId).maybeSingle();
  if (!b) return NOT_FOUND;
  const siId = setupIntentId ?? b.stripe_setup_intent_id;
  if (!siId || siId !== b.stripe_setup_intent_id) return { ok: false, status: 409, code: "stale", error: "That card form is out of date. Please reload the page and try again." };
  const r = await retrieveSetupIntent(siId);
  if (!r.ok) return { ok: false, status: 502, code: "stripe_error", error: "We could not check your card with Stripe. You have not been charged. Please try again." };
  const si = r.si;
  if (si.metadata?.booking_id !== b.id || (b.stripe_customer_id && si.customer !== b.stripe_customer_id)) return { ok: false, status: 409, code: "mismatch", error: "We could not match that card to this booking." };
  if (si.status !== "succeeded") return { ok: false, status: 409, code: si.status, error: si.status === "processing" ? "Your bank is still checking your card. This page updates when it is done." : "Your card was not saved. You have not been charged. Please try again." };
  const pm = si.payment_method && typeof si.payment_method === "object" ? si.payment_method : null;
  const pmId = pm?.id ?? (typeof si.payment_method === "string" ? si.payment_method : null);
  if (!pmId || (pm && b.stripe_customer_id && pm.customer && pm.customer !== b.stripe_customer_id)) return { ok: false, status: 409, code: "mismatch", error: "We could not match that card to this booking." };
  // Payment methods are now managed in the Stripe Dashboard, so the SetupIntent is no longer pinned to cards server-side. This workflow saves CARDS only.
  if (pm?.type && pm.type !== "card") return { ok: false, status: 409, code: "not_a_card", error: "Only a credit or debit card can be saved for this booking. Please try again with a card." };
  const brand = pm?.card?.brand ?? null; const last4 = pm?.card?.last4 ?? null;
  const first = !b.card_setup_at;
  const now = new Date().toISOString();
  const fields = { stripe_payment_method_id: pmId, card_brand: brand, card_last4: last4, card_setup_at: now };
  if (first) {
    const won = await db.from("bookings").update(fields).eq("id", b.id).is("card_setup_at", null).select("id");
    if (won.error) return { ok: false, status: 500, code: "db", error: "We could not save your card details. You have not been charged. Please try again." };
    if (!won.data?.length) return { ok: true, first: false, brand, last4 }; // another delivery finished it first
  } else if (b.stripe_payment_method_id !== pmId) {
    // The customer replaced their card (for example after a decline). Only while nothing has been charged or confirmed.
    if (b.confirmed_at || PAID_STATES.includes(String(b.payment_status))) return { ok: false, status: 409, code: "already_confirmed", error: "This booking is already confirmed." };
    const upd = await db.from("bookings").update(fields).eq("id", b.id).eq("stripe_payment_method_id", b.stripe_payment_method_id).select("id");
    if (!upd.data?.length) return { ok: true, first: false, brand, last4 };
    if (b.stripe_payment_method_id) await detachPaymentMethod(b.stripe_payment_method_id);
  } else {
    return { ok: true, first: false, brand, last4 };
  }
  await syncBooking(db, b.id);
  await db.from("activity_logs").insert({ action: "booking.card_saved", entity_type: "booking", entity_id: b.id, meta: { brand, last4, replaced: !first, charged: false, held: false } });
  await db.from("booking_status_history").insert({ booking_id: b.id, from_status: b.status, to_status: b.status, actor_type: "customer", actor_id: null, note: `${first ? "Card saved" : "Card replaced"}${last4 ? ` (${(brand ?? "card").toUpperCase()} ending ${last4})` : ""}. Nothing was charged and no funds are held.` });
  if (first) await sendBookingCreatedNotice(db, b.id); // the request is complete now: tell the business and the customer, once
  return { ok: true, first, brand, last4 };
}

/** The browser reports that card entry finished. The server verifies it with Stripe (the report itself proves nothing). */
export async function completeCardSetup(db: SupabaseClient, cred: CustomerCred): Promise<FinalizeSetup> {
  const b = await bookingByCred(db, cred);
  if (!b) return NOT_FOUND;
  return finalizeCardSetup(db, b.id);
}

// ================================================================ 3. CUSTOMER CONFIRMS -> CHARGE THE SAVED CARD

export type ChargeOutcome =
  | { ok: true; state: "paid" }
  | { ok: true; state: "processing"; message: string }
  | { ok: true; state: "requires_action"; clientSecret: string }
  | Fail;

const DECLINE_TEXT: Record<string, string> = {
  insufficient_funds: "Your card has insufficient funds.", expired_card: "Your card has expired.", incorrect_cvc: "The card security code was not accepted.",
  card_declined: "Your card was declined.", processing_error: "Your bank could not process the payment.", lost_card: "Your card was declined.", stolen_card: "Your card was declined.",
};
const declineText = (code?: string | null) => `${(code && DECLINE_TEXT[code]) || "Your card was declined."} You have not been charged. Please try again or use a different card.`;
const AUTH_TEXT = "Your bank needs you to verify this payment, which it cannot do without you. You have not been charged. Please open your booking page to complete it.";
/** The customer-facing reason for a failed charge, from Stripe's code. */
const failureText = (code?: string | null): { kind: FailureKind; text: string } => {
  const kind = classifyChargeFailure(code, true);
  return { kind, text: kind === "authentication_required" ? AUTH_TEXT : declineText(code) };
};

const totalLabel = (cents: number, currency: string) => formatMoney(cents, currency);

/** Does Stripe's PaymentIntent match the payment row and booking we expect? Anything else is never marked paid. */
function piMatches(pi: StripePI, p: Row, b: Row): boolean {
  return pi.amount === p.amount_cents && String(pi.currency).toLowerCase() === String(p.currency).toLowerCase() && pi.metadata?.booking_id === b.id && pi.metadata?.payment_id === p.id
    && (!b.stripe_customer_id || pi.customer === b.stripe_customer_id);
}

const LIVE = ["processing", "requires_action"];

/** Tells the customer, once per payment, that an AUTOMATIC charge did not go through and what to do. Never claims the charge succeeded or will. */
async function sendPaymentNeedsAttention(db: SupabaseClient, p: Row, bookingId: string, kind: FailureKind, reason: string) {
  const { data: b } = await db.from("bookings").select("id,reference,tracking_code,pickup_at,customer_id,currency,online_amount_cents,card_brand,card_last4").eq("id", bookingId).maybeSingle();
  if (!b) return;
  const { data: c } = await db.from("customers").select("name,email").eq("id", b.customer_id).maybeSingle();
  if (!c?.email) return;
  await notify(db, "payment.needs_attention", { type: "booking", id: b.id }, {
    Reference: String(b.reference), Amount: formatMoney(p.amount_cents, p.currency), "Card": b.card_last4 ? `${String(b.card_brand ?? "card").toUpperCase()} ending ${b.card_last4}` : undefined,
    "What happened": reason, _kind: kind, _trackingId: b.tracking_code ?? undefined, "Booking page": trackingUrl(b.tracking_code) ?? undefined,
    _customerEmail: c.email, _customerName: c.name ?? undefined,
  }, { dedupeSuffix: p.id }); // one e-mail per payment attempt, even if the webhook and the request both report the failure
}

/**
 * Records a FAILED charge attempt. Conditional on the attempt still being live and unpaid, so a late, duplicate or out-of-order report (the request AND the
 * webhook both report the same failure) changes nothing the second time and can never undo a payment that succeeded. Only the report that wins the update
 * alerts the admin and, for an automatic (off-session) charge, e-mails the customer. Returns true when this call recorded the failure.
 */
async function markFailed(db: SupabaseClient, p: Row, bookingId: string, reason: string, code: string | null, piId: string | null, o: { notifyCustomer?: boolean } = {}): Promise<boolean> {
  const { kind } = failureText(code);
  const upd = await db.from("payments").update({ status: "failed", failure_reason: reason.slice(0, 300), last_error: reason.slice(0, 300), failure_code: code ? String(code).slice(0, 80) : null, ...(piId ? { stripe_payment_intent_id: piId } : {}) }).eq("id", p.id).is("paid_at", null).in("status", LIVE).select("id");
  await syncBooking(db, bookingId);
  if (!upd.data?.length) return false;
  const auto = p.off_session === true;
  await adminAlert(db, bookingId, "payment.failed", auto ? "Automatic card charge failed" : "Card payment failed", auto
    ? `The automatic charge after approval did not go through (${kind === "authentication_required" ? "the bank needs the customer to authenticate" : "declined"}). The booking stays approved and NOT confirmed or paid. The customer was e-mailed to complete payment on their booking page.`
    : "The customer's saved card could not be charged. The booking stays approved and NOT confirmed or paid; the customer can retry or use another card.");
  if (auto) {
    if (piId) await cancelPaymentIntent(piId); // a failed off-session PaymentIntent is never reused: recovery creates a fresh, customer-present one
    if (o.notifyCustomer !== false) await sendPaymentNeedsAttention(db, p, bookingId, kind, reason);
  }
  return true;
}

async function failAttempt(db: SupabaseClient, p: Row, b: Row, code: string | null | undefined, piId?: string | null): Promise<Fail> {
  const { kind, text } = failureText(code);
  await markFailed(db, p, b.id, text, code ?? null, piId ?? null);
  // `authentication_required` is reported only for an automatic charge: a customer-present payment hands the bank's check to the browser instead of failing.
  return { ok: false, status: 402, code: kind === "authentication_required" && p.off_session === true ? "authentication_required" : "payment_failed", error: text };
}

/** Turns a Stripe PaymentIntent into an outcome and the matching stored state. Never marks anything paid except through recordPaid() on a verified success. */
async function applyIntent(db: SupabaseClient, p: Row, b: Row, pi: StripePI): Promise<ChargeOutcome> {
  if (!piMatches(pi, p, b)) { await flagForReview(db, p, "Stripe's payment does not match this booking.", pi.id); return { ok: false, status: 409, code: "mismatch", error: "We could not verify this payment. Our team will review it; please do not try again." }; }
  if (!p.stripe_payment_intent_id) await db.from("payments").update({ stripe_payment_intent_id: pi.id }).eq("id", p.id).is("paid_at", null);
  switch (pi.status) {
    case "succeeded": {
      if (Number(pi.amount_received) !== p.amount_cents) { await flagForReview(db, p, "Charged amount did not match.", pi.id); return { ok: false, status: 409, code: "mismatch", error: "We could not verify this payment. Our team will review it; please do not try again." }; }
      await recordPaid(db, { ...p, saved_card: true }, pi.id);
      return { ok: true, state: "paid" };
    }
    case "requires_action": {
      if (!pi.client_secret) return { ok: true, state: "processing", message: "Your payment is waiting for your bank. Please refresh this page in a moment." };
      await db.from("payments").update({ status: "requires_action", stripe_payment_intent_id: pi.id }).eq("id", p.id).is("paid_at", null).in("status", ["processing", "requires_action"]);
      await syncBooking(db, b.id);
      return { ok: true, state: "requires_action", clientSecret: pi.client_secret };
    }
    case "processing":
      await db.from("payments").update({ status: "processing", stripe_payment_intent_id: pi.id }).eq("id", p.id).is("paid_at", null).in("status", ["processing", "requires_action"]);
      await syncBooking(db, b.id);
      return { ok: true, state: "processing", message: "Your payment is processing. This page updates when your bank confirms it. Please do not pay again." };
    case "requires_payment_method":
    case "canceled":
      return failAttempt(db, p, b, pi.last_payment_error?.decline_code ?? pi.last_payment_error?.code ?? null, pi.id);
    default:
      return { ok: true, state: "processing", message: "Your payment is being checked. Please refresh this page in a moment." };
  }
}

/** Resumes a charge attempt that is already live (a double click, a second tab, a return from the bank, a retry after a network error). */
async function resumeAttempt(db: SupabaseClient, b: Row, p: Row, siteUrl: string): Promise<ChargeOutcome> {
  if (p.stripe_payment_intent_id) {
    const r = await retrievePaymentIntent(p.stripe_payment_intent_id);
    if (!r.ok) return { ok: true, state: "processing", message: "We could not reach Stripe to check your payment just now. You have not been charged twice; please refresh this page in a moment." };
    return applyIntent(db, p, b, r.pi);
  }
  // The earlier request did not learn the outcome (for example a network error). Repeating it with the SAME idempotency key returns Stripe's original result: never a second charge.
  return submitCharge(db, b, p, siteUrl);
}

async function submitCharge(db: SupabaseClient, b: Row, p: Row, siteUrl: string): Promise<ChargeOutcome> {
  const input = {
    amountCents: p.amount_cents, currency: p.currency, customerId: b.stripe_customer_id, paymentMethodId: b.stripe_payment_method_id, bookingId: b.id, paymentId: p.id,
    returnUrl: `${siteUrl}/book/confirmation?t=${encodeURIComponent(String(b.payment_token))}&charge=return`, description: `Vanta Transportation booking ${b.reference}`, idempotencyKey: `charge-${p.id}`,
  };
  // The attempt remembers HOW it was made (payments.off_session), so a retry after a dropped connection repeats the SAME request with the SAME idempotency key
  // (Stripe then returns the original result: never a second charge) instead of switching to a differently-shaped request, which Stripe would reject.
  const res = p.off_session === true ? await createOffSessionCharge({ ...input, consentVersion: String(b.charge_consent_version ?? AUTO_CHARGE_CONSENT_VERSION) }) : await createSavedCardCharge(input);
  if (!res.ok) {
    if (res.pi && res.pi.status === "requires_action") return applyIntent(db, p, b, res.pi);
    // Only a real card/payment error is a failure. A dropped connection, a Stripe outage, a rate limit or an idempotency-key collision (a concurrent request is
    // already creating this very charge) says nothing about the card: the attempt stays live, and a retry with the SAME key returns Stripe's original result.
    if (classifyChargeFailure(res.code, Boolean(res.pi)) === "unknown") return { ok: true, state: "processing", message: "We could not confirm the result with Stripe just now. You have not been charged twice; please refresh this page in a moment." };
    return failAttempt(db, p, b, res.code, res.pi?.id ?? null);
  }
  return applyIntent(db, p, b, res.pi);
}

/**
 * The customer's explicit "Confirm Booking & Authorize Charge". Verifies on the SERVER, in this order: the booking is theirs, an admin approved it,
 * it is not already confirmed/closed, the consent was given, a usable saved card belongs to this booking, and the amount (recalculated from the
 * database, never taken from the browser) is due. Only then is the saved card charged, once.
 */
export async function confirmAndCharge(db: SupabaseClient, cred: CustomerCred, consent: boolean, siteUrl: string): Promise<ChargeOutcome> {
  const b = await bookingByCred(db, cred);
  if (!b) return NOT_FOUND;
  if (closed(b)) return { ok: false, status: 409, code: "closed", error: "This booking is no longer open for confirmation. Please contact us if you have questions." };
  if (b.confirmed_at || PAID_STATES.includes(String(b.payment_status))) return { ok: true, state: "paid" }; // a repeat click on an already confirmed booking changes nothing
  if (!awaitingCustomerConfirmation(b as never)) return { ok: false, status: 409, code: "not_approved", error: "This booking has not been approved yet, so it cannot be confirmed. You have not been charged." };
  if (consent !== true) return { ok: false, status: 422, code: "consent_required", error: "Please tick the box to confirm your booking and authorize the charge." };
  const settings = await loadBookingSettings(db);
  if (!availableProviders(settings).includes("stripe")) return { ok: false, status: 503, code: "unavailable", error: "Card payment is not available right now. Please contact us. You have not been charged." };
  if (!b.stripe_customer_id || !b.stripe_payment_method_id || !b.card_setup_at) return { ok: false, status: 409, code: "card_required", error: "Please add a card first. You have not been charged." };
  const c = await chargeForBooking(db, b);
  if (!c.ok) return { ok: false, status: 409, code: "no_amount", error: c.error };
  // This workflow charges the COMPLETE approved total, whatever the deposit setting says; the amount is the server's, never the browser's.
  const plan = paymentPlan({ ...settings.payment, mode: "full" }, c.charge.totalCents, b.amount_paid_cents ?? 0);
  if (!plan) return { ok: false, status: 409, code: "nothing_due", error: "There is nothing to pay online for this booking right now." };

  const { data: rows } = await db.from("payments").select("*").eq("booking_id", b.id).eq("saved_card", true).order("created_at", { ascending: false });
  const live = (rows ?? []).find((r: Row) => ["processing", "requires_action"].includes(r.status));
  if (live) return resumeAttempt(db, b, live, siteUrl);

  // Record the explicit confirmation (the latest one wins) before any money moves.
  const now = new Date().toISOString();
  await db.from("bookings").update({ customer_confirmed_at: now }).eq("id", b.id);
  await db.from("activity_logs").insert({ action: "booking.customer_confirmed", entity_type: "booking", entity_id: b.id, meta: { amountCents: plan.amountCents, consentVersion: CARD_CHARGE_CONSENT_VERSION, consentText: cardChargeConsentText(totalLabel(plan.amountCents, b.currency ?? "USD")), card: b.card_last4 ?? null } });
  await db.from("booking_status_history").insert({ booking_id: b.id, from_status: b.status, to_status: b.status, actor_type: "customer", actor_id: null, note: `Customer confirmed the booking and authorized a charge of ${totalLabel(plan.amountCents, b.currency ?? "USD")}` });

  const currency = b.currency ?? "USD";
  const ins = await db.from("payments").insert({
    booking_id: b.id, provider: "stripe", amount_cents: plan.amountCents, currency, kind: plan.kind, status: "processing", saved_card: true, manual_capture: false, stripe_payment_method_id: b.stripe_payment_method_id,
    card_brand: b.card_brand ?? null, card_last4: b.card_last4 ?? null,
    tier_id: c.charge.tierId, tier_name: c.charge.tierName, fixed_price_cents: c.charge.fixedPriceCents, meet_greet_cents: c.charge.meetGreetCents,
    other_addons_cents: c.charge.addonsCents, estimated_trip_fare_cents: c.charge.tripEstimateCents,
  }).select("*").single();
  if (ins.error || !ins.data) {
    if (ins.error?.code === "23505") { // a concurrent request created the single live attempt: join it, never add a second
      const { data: again } = await db.from("payments").select("*").eq("booking_id", b.id).eq("saved_card", true).in("status", ["processing", "requires_action"]).order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (again) return resumeAttempt(db, b, again, siteUrl);
    }
    return { ok: false, status: 500, code: "db", error: "We could not start the payment. You have not been charged. Please try again." };
  }
  await syncBooking(db, b.id);
  return submitCharge(db, { ...b, customer_confirmed_at: now }, ins.data, siteUrl);
}

/** After the customer completes their bank's authentication (or returns from it), or to refresh a payment that was processing: re-check with Stripe. */
export async function finalizeCharge(db: SupabaseClient, cred: CustomerCred, siteUrl: string): Promise<ChargeOutcome> {
  const b = await bookingByCred(db, cred);
  if (!b) return NOT_FOUND;
  if (b.confirmed_at || PAID_STATES.includes(String(b.payment_status))) return { ok: true, state: "paid" };
  const { data: rows } = await db.from("payments").select("*").eq("booking_id", b.id).eq("saved_card", true).order("created_at", { ascending: false });
  const latest = (rows ?? [])[0] as Row | undefined;
  if (!latest) return { ok: false, status: 409, code: "no_payment", error: "There is no payment in progress for this booking." };
  if (["processing", "requires_action"].includes(latest.status)) return resumeAttempt(db, b, latest, siteUrl);
  if (latest.status === "failed") return { ok: false, status: 402, code: "payment_failed", error: latest.failure_reason ?? declineText() };
  return { ok: false, status: 409, code: "no_payment", error: "There is no payment in progress for this booking." };
}

// ================================================================ AUTOMATIC CHARGE AFTER ADMIN APPROVAL (off-session)

/** Automatic attempts allowed per booking. A bank that declined twice will not change its mind; the customer is asked to pay another way instead of the card being hammered. */
export const MAX_AUTO_CHARGE_ATTEMPTS = 3;

/** A booking carries the customer's recorded, versioned authorization to be charged automatically on approval. Bookings saved before the wording existed never do. */
export const hasAutoChargeConsent = (b: Row): boolean => Boolean(b.charge_consent_at) && b.charge_consent_version === AUTO_CHARGE_CONSENT_VERSION;

export type AutoChargeSkip = "closed" | "already_paid" | "not_approved" | "no_consent" | "unavailable" | "no_card" | "no_amount" | "nothing_due" | "exhausted" | "needs_customer" | "already_attempted";
export type AutoChargeResult =
  | { attempted: false; reason: AutoChargeSkip; message: string }
  | { attempted: true; state: "paid" | "processing" | "declined" | "authentication_required" | "review"; message: string };

type Pre = { ok: true; b: Row; charge: Awaited<ReturnType<typeof chargeForBooking>> & { ok: true }; amountCents: number; kind: string } | { ok: false; reason: AutoChargeSkip; message: string };

/**
 * Can this booking be charged automatically RIGHT NOW? Everything is read from the database and recalculated on the server (the amount is the booking's
 * configured tier price plus selected add-ons plus the frozen trip estimate, via chargeForBooking; the browser supplies no amount). Pure checks, no money moves.
 */
async function autoChargePreflight(db: SupabaseClient, bookingId: string): Promise<Pre> {
  const { data: b } = await db.from("bookings").select(COLS).eq("id", bookingId).maybeSingle();
  const no = (reason: AutoChargeSkip, message: string): Pre => ({ ok: false, reason, message });
  if (!b) return no("not_approved", "Booking not found.");
  if (closed(b)) return no("closed", "This booking is closed.");
  if (b.confirmed_at || PAID_STATES.includes(String(b.payment_status))) return no("already_paid", "This booking is already paid.");
  if (!awaitingCustomerConfirmation(b as never)) return no("not_approved", "An administrator must approve this booking first.");
  if (!hasAutoChargeConsent(b)) return no("no_consent", "This customer did not authorize an automatic charge when saving their card, so they confirm the booking themselves on their booking page.");
  const settings = await loadBookingSettings(db);
  if (!availableProviders(settings).includes("stripe")) return no("unavailable", "Card payment is switched off, so nothing was charged. The customer can confirm on their booking page when it is back on.");
  if (!b.stripe_customer_id || !b.stripe_payment_method_id || !b.card_setup_at) return no("no_card", "No saved card is on file for this booking.");
  const c = await chargeForBooking(db, b);
  if (!c.ok) return no("no_amount", c.error);
  const plan = paymentPlan({ ...settings.payment, mode: "full" }, c.charge.totalCents, b.amount_paid_cents ?? 0); // the COMPLETE final amount, whatever the deposit setting says
  if (!plan) return no("nothing_due", "There is nothing to pay online for this booking.");
  return { ok: true, b, charge: c, amountCents: plan.amountCents, kind: plan.kind };
}

/** Would approval charge this booking automatically? (Used to word the approval e-mail truthfully before anything is charged.) */
export async function canAutoCharge(db: SupabaseClient, bookingId: string): Promise<boolean> {
  return (await autoChargePreflight(db, bookingId)).ok;
}

const fromOutcome = (r: ChargeOutcome): AutoChargeResult => {
  if (r.ok) {
    if (r.state === "paid") return { attempted: true, state: "paid", message: "Stripe confirmed the payment. The booking is confirmed." };
    if (r.state === "requires_action") return { attempted: true, state: "authentication_required", message: "The customer's bank needs them to verify the payment. They were told to open their booking page." };
    return { attempted: true, state: "processing", message: r.message };
  }
  if (r.code === "authentication_required") return { attempted: true, state: "authentication_required", message: "The customer's bank needs them to verify the payment, so it was not charged automatically. They were e-mailed to complete it on their booking page." };
  if (r.code === "payment_failed") return { attempted: true, state: "declined", message: "The card was declined. Nothing was charged. The customer was e-mailed to retry or use another card." };
  return { attempted: true, state: "review", message: r.error };
};

/**
 * Charges the saved card OFF-SESSION for an APPROVED booking. Called by the admin route after the approval itself was recorded (and by the admin retry).
 * What makes it safe to call twice, or from two places at once:
 *  - the booking must still be approved, unpaid and carry the customer's recorded authorization;
 *  - one payment row per attempt, and the database allows only ONE live saved-card attempt per booking (unique partial index), so a second concurrent call joins
 *    the first one instead of creating another;
 *  - the Stripe request carries the idempotency key `charge-<payment id>`, so repeating it after a dropped connection returns Stripe's original result;
 *  - an attempt whose outcome is unknown stays "processing" and is resumed (same key) rather than replaced;
 *  - the approval route calls this once, only for the request that won the approval claim; a repeat (retry) is a separate, deliberate admin action
 *    that never creates a new attempt while one is live, only after a failed one, and at most MAX_AUTO_CHARGE_ATTEMPTS times.
 * Nothing here marks anything paid: only Stripe's verified result does, through recordPaid().
 */
export async function chargeOnApproval(db: SupabaseClient, bookingId: string, siteUrl: string, opts: { retry?: boolean } = {}): Promise<AutoChargeResult> {
  const pre = await autoChargePreflight(db, bookingId);
  if (!pre.ok) return { attempted: false, reason: pre.reason, message: pre.message };
  const { b, charge: c, amountCents, kind } = pre;
  const { data: rows } = await db.from("payments").select("*").eq("booking_id", b.id).eq("saved_card", true).order("created_at", { ascending: false });
  const all = (rows ?? []) as Row[];
  const live = all.find((r) => LIVE.includes(r.status));
  if (live) return fromOutcome(await resumeAttempt(db, b, live, siteUrl)); // the same attempt, the same Stripe idempotency key
  const auto = all.filter((r) => r.off_session === true);
  if (!opts.retry && auto.length > 0) return { attempted: false, reason: "already_attempted", message: "An automatic charge was already attempted for this booking." };
  if (all[0] && all[0].status === "failed" && all[0].failure_code === "authentication_required") return { attempted: false, reason: "needs_customer", message: "The bank needs the customer to verify the payment, so another automatic attempt would fail. Ask them to open their booking page." };
  if (auto.length >= MAX_AUTO_CHARGE_ATTEMPTS) return { attempted: false, reason: "exhausted", message: `The card was declined ${auto.length} times. Ask the customer to use another card or PayPal on their booking page.` };

  const currency = b.currency ?? "USD";
  const ins = await db.from("payments").insert({
    booking_id: b.id, provider: "stripe", amount_cents: amountCents, currency, kind, status: "processing", saved_card: true, off_session: true, manual_capture: false, stripe_payment_method_id: b.stripe_payment_method_id,
    card_brand: b.card_brand ?? null, card_last4: b.card_last4 ?? null,
    tier_id: c.charge.tierId, tier_name: c.charge.tierName, fixed_price_cents: c.charge.fixedPriceCents, meet_greet_cents: c.charge.meetGreetCents,
    other_addons_cents: c.charge.addonsCents, estimated_trip_fare_cents: c.charge.tripEstimateCents,
  }).select("*").single();
  if (ins.error || !ins.data) {
    if (ins.error?.code === "23505") { // a concurrent request already created the single live attempt: join it, never add a second
      const { data: again } = await db.from("payments").select("*").eq("booking_id", b.id).eq("saved_card", true).in("status", LIVE).order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (again) return fromOutcome(await resumeAttempt(db, b, again, siteUrl));
    }
    return { attempted: false, reason: "no_amount", message: "The payment could not be started. Nothing was charged." };
  }
  await db.from("activity_logs").insert({ action: "booking.auto_charge_started", entity_type: "booking", entity_id: b.id, meta: { paymentId: ins.data.id, amountCents, consentVersion: b.charge_consent_version, card: b.card_last4 ?? null, attempt: auto.length + 1, label: totalLabel(amountCents, currency) } });
  await syncBooking(db, b.id);
  return fromOutcome(await submitCharge(db, b, ins.data, siteUrl));
}

// ================================================================ cleanup when a booking is declined or cancelled

/** Best effort: removes an unused saved card from Stripe when the booking is declined or cancelled uncharged. Never touches money. */
export async function releaseSavedCard(db: SupabaseClient, bookingId: string): Promise<void> {
  const { data: b } = await db.from("bookings").select("stripe_payment_method_id,payment_status,confirmed_at").eq("id", bookingId).maybeSingle();
  if (!b?.stripe_payment_method_id || b.confirmed_at || PAID_STATES.includes(String(b.payment_status))) return;
  // A charge that is mid-flight is left alone.
  const { data: live } = await db.from("payments").select("id").eq("booking_id", bookingId).eq("saved_card", true).in("status", ["processing", "requires_action"]);
  if (live?.length) return;
  await detachPaymentMethod(b.stripe_payment_method_id);
  await db.from("bookings").update({ stripe_payment_method_id: null }).eq("id", bookingId);
}

// ================================================================ webhooks

async function paymentFor(db: SupabaseClient, o: Row): Promise<Row | null> {
  const byIntent = await db.from("payments").select("*").eq("stripe_payment_intent_id", o.id).maybeSingle();
  if (byIntent.data) return byIntent.data as Row;
  // The event can arrive before our own request stored the PaymentIntent id: the metadata we set at creation identifies the payment row.
  if (typeof o.metadata?.payment_id === "string" && validToken(o.metadata.payment_id)) return ((await db.from("payments").select("*").eq("id", o.metadata.payment_id).maybeSingle()).data as Row | null) ?? null;
  return null;
}


/**
 * Handles verified Stripe events about a saved card or a charge of one. Returns true when the event was ours (so the legacy handlers skip it).
 * Safe against duplicates and out-of-order delivery: every update is conditional on the payment still being live and unpaid, so a late
 * "processing" or "failed" event can never undo a payment that already succeeded, and nothing is "paid" without an amount/currency/booking match.
 */
export async function onSavedCardEvent(db: SupabaseClient, type: string, o: Row): Promise<boolean> {
  if (type === "setup_intent.succeeded" || type === "setup_intent.setup_failed") {
    const byMeta = typeof o.metadata?.booking_id === "string" && validToken(o.metadata.booking_id) ? o.metadata.booking_id : null;
    const b = byMeta ? { id: byMeta } : (await db.from("bookings").select("id").eq("stripe_setup_intent_id", o.id).maybeSingle()).data;
    if (!b) return true; // not one of ours: nothing to do
    if (type === "setup_intent.succeeded") await finalizeCardSetup(db, b.id, String(o.id)); // verifies with Stripe again; stale or foreign intents are ignored
    return true;
  }
  if (!type.startsWith("payment_intent.")) return false;
  const p = await paymentFor(db, o);
  if (!p || p.saved_card !== true) return false;
  const bookingId: string = p.booking_id;
  if (p.paid_at) return true; // already recorded: duplicates and late events change nothing
  switch (type) {
    case "payment_intent.succeeded": {
      const { data: b } = await db.from("bookings").select("id,stripe_customer_id").eq("id", bookingId).maybeSingle();
      const ok = b && Number(o.amount_received) === p.amount_cents && String(o.currency ?? "").toLowerCase() === String(p.currency).toLowerCase() && o.metadata?.booking_id === bookingId && o.metadata?.payment_id === p.id && (!b.stripe_customer_id || o.customer === b.stripe_customer_id);
      if (!ok) { await flagForReview(db, p, "Charged amount, currency or booking did not match.", o.id ?? null); return true; }
      await recordPaid(db, p, String(o.id));
      return true;
    }
    case "payment_intent.processing":
      await db.from("payments").update({ status: "processing", stripe_payment_intent_id: String(o.id) }).eq("id", p.id).is("paid_at", null).in("status", LIVE);
      await syncBooking(db, bookingId);
      return true;
    case "payment_intent.requires_action":
      await db.from("payments").update({ status: "requires_action", stripe_payment_intent_id: String(o.id) }).eq("id", p.id).is("paid_at", null).in("status", LIVE);
      await syncBooking(db, bookingId);
      return true;
    case "payment_intent.payment_failed":
    case "payment_intent.canceled": {
      // Same conditional recording as the request path (markFailed): the first report wins, a duplicate or late one changes nothing, and a payment that already
      // succeeded can never be undone. A cancellation (for example Vanta cancelling a failed attempt) never e-mails the customer.
      const canceled = type === "payment_intent.canceled";
      const code: string | null = o.last_payment_error?.decline_code ?? o.last_payment_error?.code ?? null;
      await markFailed(db, p, bookingId, canceled ? "The payment was cancelled." : failureText(code).text, canceled ? null : code, String(o.id), { notifyCustomer: !canceled });
      return true;
    }
  }
  return false;
}
