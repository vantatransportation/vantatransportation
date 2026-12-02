import "server-only";
import { createHash } from "node:crypto";
import { SETUP_PAYMENT_METHOD_TYPES } from "./stripe-client";

/**
 * Minimal Stripe client over the REST API (no SDK, so there is nothing extra to install). Server only.
 *
 * Saved-card workflow (see docs/SAVED_CARD_WORKFLOW.md):
 *   Customer + SetupIntent (card saved at booking, nothing charged or held)  ->  later, after admin approval AND the customer's explicit
 *   confirmation, a PaymentIntent for the saved card. Card numbers never reach this server: Stripe.js in the browser sends them to Stripe.
 */
const API = "https://api.stripe.com/v1";
export const stripeConfigured = () => Boolean(process.env.STRIPE_SECRET_KEY?.trim());
export const webhookSecret = () => process.env.STRIPE_WEBHOOK_SECRET?.trim() || "";
/** The publishable key is public by design (it can only create tokens in the browser). Read at request time so no rebuild is needed to change it. */
export const publishableKey = () => process.env.STRIPE_PUBLISHABLE_KEY?.trim() || process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.trim() || "";

/** Safe, loggable facts about a failed Stripe call. Never holds a key, a client secret, card data or the raw response body. */
export interface StripeDiag {
  method: string; path: string; status: number;
  type?: string; code?: string; declineCode?: string; param?: string; message?: string;
  requestId?: string; idempotentReplayed?: boolean; bodyWasJson: boolean;
}
export type Fail = { ok: false; code: string; error: string; pi?: StripePI; diag?: StripeDiag };
type Obj = Record<string, unknown>;

/** Strips anything secret-looking from text before it is logged: API keys, webhook secrets, client secrets, long digit runs (card numbers), e-mail addresses. */
export function redact(text: unknown, max = 300): string {
  return String(text ?? "")
    .replace(/\b(?:sk|rk|pk|whsec)_(?:live_|test_)?[A-Za-z0-9*_]+/g, "[redacted-key]")
    .replace(/\b(?:seti|pi)_[A-Za-z0-9]+_secret_[A-Za-z0-9]+/g, "[redacted-client-secret]")
    .replace(/_secret_[A-Za-z0-9]+/g, "_secret_[redacted]")
    .replace(/\b\d(?:[ -]?\d){11,18}\b/g, "[redacted-number]")
    .replace(/[^\s@'"<>]+@[^\s@'"<>]+\.[^\s@'"<>]+/g, "[redacted-email]")
    .slice(0, max);
}

/**
 * What kind of keys are configured, read from their public prefixes only (sk_live_, sk_test_, rk_..., pk_live_, pk_test_). Values are never returned.
 * A secret key and a publishable key from different modes (or different Stripe accounts) cannot work together: the SetupIntent is created by the
 * secret key, but the browser must confirm it with the publishable key of the SAME account and mode.
 */
export function stripeKeyModes(): { secret: string; publishable: string; modesMatch: boolean | null; secretLooksMalformed: boolean } {
  const rawSk = process.env.STRIPE_SECRET_KEY ?? "";
  const sk = rawSk.trim();
  const pk = publishableKey();
  const mode = (k: string, prefixes: string[]) => { for (const p of prefixes) { if (k.startsWith(`${p}_live_`)) return `${p}_live`; if (k.startsWith(`${p}_test_`)) return `${p}_test`; } return k ? "unrecognised" : "missing"; };
  const secret = mode(sk, ["sk", "rk"]); const publishable = mode(pk, ["pk"]);
  const m = (v: string) => (v.endsWith("_live") ? "live" : v.endsWith("_test") ? "test" : null);
  const a = m(secret), b = m(publishable);
  return { secret, publishable, modesMatch: a && b ? a === b : null, secretLooksMalformed: rawSk !== sk || /^["']|["']$/.test(sk) || /\s/.test(sk) };
}

/** One structured log line for a failed Stripe call. Safe by construction (see StripeDiag). */
export function logStripeFailure(tag: string, f: Fail, ctx: Record<string, string | number | boolean | null | undefined> = {}): void {
  console.error(tag, JSON.stringify({ ...ctx, code: f.code, stripe: f.diag ?? null, keys: stripeKeyModes() }));
}

/**
 * Optional pin of the Stripe API version for requests made by this server (env STRIPE_API_VERSION, e.g. "2026-07-29.dahlia"). Unset = the account's default
 * version, which is what the project has always used. `allowed_payment_method_types` on SetupIntents needs API version 2026-07-29.dahlia or later.
 * Only a well-formed version string is sent; anything else is ignored.
 */
export const stripeApiVersion = (): string | null => { const v = process.env.STRIPE_API_VERSION?.trim() ?? ""; return /^\d{4}-\d{2}-\d{2}(\.[a-z]+)?$/.test(v) ? v : null; };

async function call<T>(method: "GET" | "POST", path: string, body?: URLSearchParams, idempotencyKey?: string): Promise<{ ok: true; data: T } | Fail> {
  if (!stripeConfigured()) return { ok: false, code: "not_configured", error: "Stripe is not configured." };
  try {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`, ...(method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}), ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}), ...(stripeApiVersion() ? { "Stripe-Version": stripeApiVersion()! } : {}) },
      body: method === "POST" ? body ?? new URLSearchParams() : undefined, signal: AbortSignal.timeout(20_000),
    });
    const rawBody = await res.text().catch(() => "");
    let bodyWasJson = true; let parsed: unknown = {};
    try { parsed = rawBody ? JSON.parse(rawBody) : {}; } catch { bodyWasJson = false; }
    const data = parsed as T & { id?: string; error?: { message?: string; code?: string; decline_code?: string; type?: string; param?: string; payment_intent?: StripePI } };
    if (!res.ok || !(data as { id?: string }).id) {
      const e = data.error;
      const diag: StripeDiag = {
        method, path: path.split("?")[0].replace(/\/(?:cus|seti|pi|pm)_[A-Za-z0-9]+/g, "/$ID"), status: res.status, type: e?.type, code: e?.code, declineCode: e?.decline_code, param: e?.param,
        message: e?.message ? redact(e.message) : undefined, requestId: res.headers.get("request-id") ?? undefined,
        idempotentReplayed: res.headers.get("idempotent-replayed") === "true" || undefined, bodyWasJson,
      };
      return { ok: false, code: e?.decline_code ?? e?.code ?? `http_${res.status}`, error: e?.message ?? `Stripe returned ${res.status}`, pi: e?.payment_intent, diag };
    }
    return { ok: true, data };
  } catch (e) {
    return { ok: false, code: "network", error: e instanceof Error ? e.message : "Stripe request failed", diag: { method, path: path.split("?")[0].replace(/\/(?:cus|seti|pi|pm)_[A-Za-z0-9]+/g, "/$ID"), status: 0, type: "network", message: redact(e instanceof Error ? e.message : "Stripe request failed"), bodyWasJson: false } };
  }
}

// ---------------------------------------------------------------- Customer
export async function createCustomer(i: { email?: string; name?: string; bookingId: string; idempotencyKey: string }): Promise<{ ok: true; id: string } | Fail> {
  const b = new URLSearchParams({ "metadata[booking_id]": i.bookingId });
  if (i.email) b.set("email", i.email);
  if (i.name) b.set("name", i.name.slice(0, 120));
  const r = await call<{ id: string }>("POST", "/customers", b, i.idempotencyKey);
  return r.ok ? { ok: true, id: r.data.id } : r;
}

// ---------------------------------------------------------------- SetupIntent: save the card WITHOUT charging or holding anything
export interface StripeSetupIntent {
  id: string; status: string; client_secret?: string; customer?: string | null; usage?: string;
  payment_method?: { id: string; type?: string; customer?: string | null; card?: { brand?: string; last4?: string } } | string | null;
  metadata?: Record<string, string>; last_setup_error?: { message?: string } | null; livemode?: boolean;
}

/** Written to the SetupIntent's metadata. Only SetupIntents carrying this tag were created with the card-only allowlist, so only they may be handed to the browser form. */
export const SETUP_CONFIG_TAG = "allowed-card-v1";

/**
 * The exact form body of POST /v1/setup_intents.
 *  - NO `payment_method_types`: Stripe no longer accepts it (400 `payment_method_types_no_longer_supported`).
 *  - `allowed_payment_method_types[0]=card`: the supported allowlist (API version 2026-07-29.dahlia+). It is mutually exclusive with `automatic_payment_methods`,
 *    `excluded_payment_method_types`, `payment_method_configuration` and `payment_method_types`, so NONE of those is sent.
 *    It MUST match the Elements allowlist in the browser (`allowedPaymentMethodTypes`): Stripe refuses to confirm Elements that use an allowlist against a
 *    SetupIntent created with automatic payment methods. Both come from SETUP_PAYMENT_METHOD_TYPES (stripe-client.ts).
 *  - Reference: https://docs.stripe.com/api/setup_intents/create and
 *    https://docs.stripe.com/changelog/dahlia/2026-07-29/allowed-payment-method-types-parameter
 */
export function setupIntentParams(i: { customerId: string; bookingId: string }): URLSearchParams {
  const b = new URLSearchParams({
    customer: i.customerId,
    // Saved for later use by us, with the customer's consent (recorded on the booking). Stripe runs any authentication (SCA/3-D Secure) NOW, while the customer is present.
    usage: "off_session", "metadata[booking_id]": i.bookingId, "metadata[pm_config]": SETUP_CONFIG_TAG, description: "Vanta Transportation: card saved for this booking (no charge, no hold)",
  });
  SETUP_PAYMENT_METHOD_TYPES.forEach((t, n) => b.set(`allowed_payment_method_types[${n}]`, t));
  return b;
}

/**
 * Stripe remembers the result of an Idempotency-Key for 24 hours and answers a reused key with the stored result (even a stored 400), or with an
 * `idempotency_error` when the same key arrives with different parameters. So the key must change whenever the request body changes: this appends a
 * short fingerprint of the body. A genuine retry (same body) keeps the same key and gets the same SetupIntent back; a corrected request gets a fresh key
 * and is never answered with an earlier, failed attempt.
 */
export function idempotencyKeyFor(base: string, params: URLSearchParams): string {
  const canonical = [...params.entries()].map(([k, v]) => `${k}=${v}`).sort().join("&");
  return `${base}-${createHash("sha256").update(canonical).digest("hex").slice(0, 12)}`;
}

export async function createSetupIntent(i: { customerId: string; bookingId: string; idempotencyKey: string }): Promise<{ ok: true; si: StripeSetupIntent } | Fail> {
  const b = setupIntentParams(i);
  const r = await call<StripeSetupIntent>("POST", "/setup_intents", b, idempotencyKeyFor(i.idempotencyKey, b));
  return r.ok ? { ok: true, si: r.data } : r;
}

export async function retrieveSetupIntent(id: string): Promise<{ ok: true; si: StripeSetupIntent } | Fail> {
  const r = await call<StripeSetupIntent>("GET", `/setup_intents/${encodeURIComponent(id)}?expand[]=payment_method`);
  return r.ok ? { ok: true, si: r.data } : r;
}

/** Best effort: removes a saved card from its Stripe customer (declined/cancelled bookings, or when a card is replaced). Never throws. */
export async function detachPaymentMethod(id: string): Promise<boolean> {
  const r = await call<Obj>("POST", `/payment_methods/${encodeURIComponent(id)}/detach`);
  return r.ok;
}

// ---------------------------------------------------------------- PaymentIntent
export interface StripePI {
  id: string; status: string; amount: number; amount_capturable?: number; amount_received?: number; currency: string; cancellation_reason?: string | null;
  client_secret?: string; customer?: string | null; payment_method?: string | { id: string } | null; metadata?: Record<string, string>;
  last_payment_error?: { message?: string; code?: string; decline_code?: string } | null;
  latest_charge?: { payment_method_details?: { card?: { brand?: string; last4?: string; capture_before?: number } } } | string | null;
}
const authHeader = () => ({ Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}` });

/** Reads a PaymentIntent from Stripe: the source of truth for what is actually charged. */
export async function retrievePaymentIntent(id: string): Promise<{ ok: true; pi: StripePI } | { ok: false; error: string }> {
  if (!stripeConfigured()) return { ok: false, error: "Stripe is not configured." };
  try {
    const res = await fetch(`${API}/payment_intents/${encodeURIComponent(id)}?expand[]=latest_charge`, { headers: authHeader(), signal: AbortSignal.timeout(15_000) });
    const data = (await res.json().catch(() => ({}))) as StripePI & { error?: { message?: string } };
    if (!res.ok || !data.id) return { ok: false, error: `Stripe ${res.status}: ${data.error?.message ?? "could not read the payment"}` };
    return { ok: true, pi: data };
  } catch (e) { return { ok: false, error: e instanceof Error ? `Stripe request failed: ${e.message}` : "Stripe request failed" }; }
}

export interface ChargeInput {
  amountCents: number; currency: string; customerId: string; paymentMethodId: string; bookingId: string; paymentId: string;
  returnUrl: string; description: string; idempotencyKey: string;
}

/**
 * Charges the saved card for the booking total. Called ONLY after the server verified admin approval, the customer's explicit confirmation
 * and the authoritative amount. The customer is present (they just clicked Confirm), so this is an ON-SESSION payment: if the bank asks for
 * authentication, Stripe returns requires_action and the browser completes it with stripe.handleNextAction. Nothing is marked paid here:
 * the caller records a payment only from Stripe's verified result.
 */
// No `payment_method_types`: Stripe no longer accepts it on PaymentIntents either. The saved card is named explicitly via `payment_method`, which is what is charged.
export async function createSavedCardCharge(i: ChargeInput): Promise<{ ok: true; pi: StripePI } | Fail> {
  const b = new URLSearchParams({
    amount: String(i.amountCents), currency: i.currency.toLowerCase(), customer: i.customerId, payment_method: i.paymentMethodId,
    confirm: "true", return_url: i.returnUrl, description: i.description.slice(0, 200),
    "metadata[booking_id]": i.bookingId, "metadata[payment_id]": i.paymentId, "metadata[kind]": "saved_card_charge",
  });
  const r = await call<StripePI>("POST", "/payment_intents", b, i.idempotencyKey);
  return r.ok ? { ok: true, pi: r.data } : r;
}

/**
 * Charges the saved card for the booking total WITHOUT the customer present (admin approval triggers this on the server).
 * Parameters are the documented off-session set: customer + payment_method + confirm=true + off_session=true. Like the on-session call it sends NO
 * `payment_method_types` (no longer accepted by Stripe) and no deprecated parameter. It sends no `receipt_email`, so Stripe sends no second receipt:
 * the customer's payment confirmation is our own e-mail, sent only after Stripe verifies the payment.
 *
 * Off-session outcomes (Stripe): success -> status `succeeded`; a decline or a bank that needs the customer (SCA / 3-D Secure) -> HTTP 402 carrying the
 * PaymentIntent (status `requires_payment_method`, last_payment_error.code `authentication_required` for the latter). Nothing is marked paid here:
 * the caller records a payment only from Stripe's verified result (see saved-card.ts).
 */
export async function createOffSessionCharge(i: ChargeInput & { consentVersion: string }): Promise<{ ok: true; pi: StripePI } | Fail> {
  const b = new URLSearchParams({
    amount: String(i.amountCents), currency: i.currency.toLowerCase(), customer: i.customerId, payment_method: i.paymentMethodId,
    confirm: "true", off_session: "true", return_url: i.returnUrl, description: i.description.slice(0, 200),
    "metadata[booking_id]": i.bookingId, "metadata[payment_id]": i.paymentId, "metadata[kind]": "saved_card_off_session_charge", "metadata[consent_version]": i.consentVersion,
  });
  const r = await call<StripePI>("POST", "/payment_intents", b, i.idempotencyKey);
  return r.ok ? { ok: true, pi: r.data } : r;
}

/** What Stripe's error code means for the customer: the bank needs them (authentication), the card was declined, or we simply do not know yet (network, outage, key reuse). */
export type FailureKind = "authentication_required" | "declined" | "unknown";
export function classifyChargeFailure(code: string | null | undefined, hasPaymentIntent: boolean): FailureKind {
  const c = String(code ?? "");
  if (c === "authentication_required" || c === "authentication_not_handled" || c === "payment_intent_authentication_failure") return "authentication_required";
  if (hasPaymentIntent || /declin|card|expired|cvc|cvv|funds|incorrect|invalid_(number|expiry)|processing_error|insufficient/i.test(c)) return "declined";
  return "unknown"; // a dropped connection, a Stripe outage, a rate limit or an idempotency-key collision says nothing about the card
}

/** Releases an uncaptured hold (legacy "authorize now" bookings only). Best effort; the caller records the outcome. */
export async function cancelPaymentIntent(id: string): Promise<boolean> {
  const r = await call<Obj>("POST", `/payment_intents/${encodeURIComponent(id)}/cancel`, new URLSearchParams({ cancellation_reason: "requested_by_customer" }), `cancel-${id}`);
  return r.ok;
}
