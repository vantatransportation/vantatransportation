import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { createSavedCardCharge, createSetupIntent, idempotencyKeyFor, setupIntentParams } from "../src/lib/stripe.ts";

// Stripe removed `payment_method_types` from SetupIntents and PaymentIntents (400 payment_method_types_no_longer_supported) and from Stripe.js
// `elements({ paymentMethodTypes })`. These tests pin the corrected request shape and the retry/idempotency behaviour. Mocked network only.
const env = process.env as Record<string, string | undefined>;
const realFetch = globalThis.fetch;
type Sent = { url: string; key?: string; form: URLSearchParams };
function mockStripe(reply: (n: number, s: Sent) => Response | Promise<Response>): Sent[] {
  const sent: Sent[] = [];
  globalThis.fetch = (async (url: unknown, init: { headers?: Record<string, string>; body?: URLSearchParams }) => {
    const s: Sent = { url: String(url), key: init.headers?.["Idempotency-Key"], form: init.body as URLSearchParams };
    sent.push(s); return reply(sent.length, s);
  }) as typeof fetch;
  return sent;
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const withKey = async (fn: () => Promise<void>) => { const old = env.STRIPE_SECRET_KEY; env.STRIPE_SECRET_KEY = "sk_test_51ABCDEFGHIJKLMNOPQRSTUV"; try { await fn(); } finally { globalThis.fetch = realFetch; if (old === undefined) delete env.STRIPE_SECRET_KEY; else env.STRIPE_SECRET_KEY = old; } };
const input = { customerId: "cus_1", bookingId: "b1", idempotencyKey: "setup-b1-first" };

test("SetupIntent request never includes payment_method_types and keeps the saved-card parameters", () => withKey(async () => {
  const sent = mockStripe(() => json(200, { id: "seti_1", status: "requires_payment_method", client_secret: "seti_1_secret_abc" }));
  const r = await createSetupIntent(input);
  assert.ok(r.ok); if (!r.ok) return;
  assert.equal(r.si.client_secret, "seti_1_secret_abc");
  assert.equal(sent.length, 1); assert.equal(sent[0].url, "https://api.stripe.com/v1/setup_intents");
  const keys = [...sent[0].form.keys()];
  assert.ok(!keys.some((k) => k.startsWith("payment_method_types")), `unexpected keys: ${keys}`);
  assert.deepEqual(keys.sort(), ["customer", "description", "metadata[booking_id]", "usage"]);
  assert.equal(sent[0].form.get("usage"), "off_session"); assert.equal(sent[0].form.get("customer"), "cus_1"); assert.equal(sent[0].form.get("metadata[booking_id]"), "b1");
  assert.ok(!sent[0].form.has("confirm") && !sent[0].form.has("amount")); // nothing is charged or confirmed at setup
}));

test("the saved-card charge request no longer includes payment_method_types either, and still names the saved card explicitly", () => withKey(async () => {
  const sent = mockStripe(() => json(200, { id: "pi_1", status: "succeeded", amount: 1000, currency: "usd" }));
  const r = await createSavedCardCharge({ amountCents: 1000, currency: "USD", customerId: "cus_1", paymentMethodId: "pm_1", bookingId: "b1", paymentId: "p1", returnUrl: "https://x.test/r", description: "d", idempotencyKey: "charge-p1" });
  assert.ok(r.ok);
  const keys = [...sent[0].form.keys()];
  assert.ok(!keys.some((k) => k.startsWith("payment_method_types")));
  assert.equal(sent[0].form.get("payment_method"), "pm_1"); assert.equal(sent[0].form.get("confirm"), "true"); assert.equal(sent[0].form.get("amount"), "1000");
  assert.equal(sent[0].key, "charge-p1"); // charge idempotency key untouched
}));

test("idempotency key: identical retries reuse the same key; a changed request body gets a different one; the readable base is kept", () => {
  const a = idempotencyKeyFor("setup-b1-first", setupIntentParams({ customerId: "cus_1", bookingId: "b1" }));
  assert.equal(a, idempotencyKeyFor("setup-b1-first", setupIntentParams({ customerId: "cus_1", bookingId: "b1" })));
  assert.notEqual(a, idempotencyKeyFor("setup-b1-first", setupIntentParams({ customerId: "cus_2", bookingId: "b1" })));
  const old = new URLSearchParams(setupIntentParams({ customerId: "cus_1", bookingId: "b1" })); old.set("payment_method_types[0]", "card");
  assert.notEqual(a, idempotencyKeyFor("setup-b1-first", old)); // the pre-fix body can never share a key with the corrected one
  assert.ok(a.startsWith("setup-b1-first-")); assert.ok(a.length < 255);
  assert.equal(idempotencyKeyFor("k", new URLSearchParams("b=2&a=1")), idempotencyKeyFor("k", new URLSearchParams("a=1&b=2"))); // order-independent
});

test("safe retry: after a network failure the retry carries the SAME Idempotency-Key, so Stripe returns the original SetupIntent instead of a duplicate", () => withKey(async () => {
  const stored = new Map<string, unknown>(); let created = 0;
  const sent = mockStripe((n, s) => {
    if (n === 1) throw new Error("socket hang up"); // request may or may not have reached Stripe
    if (!stored.has(s.key!)) { created++; stored.set(s.key!, { id: `seti_${created}`, status: "requires_payment_method", client_secret: `seti_${created}_secret_z` }); }
    return json(200, stored.get(s.key!));
  });
  const first = await createSetupIntent(input); assert.ok(!first.ok); if (first.ok) return; assert.equal(first.code, "network");
  const retry = await createSetupIntent(input); const again = await createSetupIntent(input);
  assert.ok(retry.ok && again.ok); if (!retry.ok || !again.ok) return;
  assert.equal(sent[0].key, sent[1].key); assert.equal(sent[1].key, sent[2].key);
  assert.equal(created, 1); assert.equal(retry.si.id, again.si.id);
}));

test("a corrected request is not answered by an earlier failed attempt stored under the pre-fix key (idempotentReplayed / idempotency_error)", () => withKey(async () => {
  const oldKey = "setup-b1-first"; // what the pre-fix code sent
  const sent = mockStripe((_n, s) => {
    if (s.key === oldKey) return json(400, { error: { type: "invalid_request_error", code: "payment_method_types_no_longer_supported", message: "The payment_method_types parameter is no longer supported." } });
    return json(200, { id: "seti_ok", status: "requires_payment_method", client_secret: "seti_ok_secret_q" });
  });
  const r = await createSetupIntent(input);
  assert.ok(r.ok); assert.notEqual(sent[0].key, oldKey); assert.ok(sent[0].key!.startsWith(`${oldKey}-`));
}));

test("a Stripe rejection of the removed parameter is reported with its code and param (so a regression is visible in the log line)", () => withKey(async () => {
  mockStripe(() => json(400, { error: { type: "invalid_request_error", code: "payment_method_types_no_longer_supported", param: "payment_method_types", message: "The payment_method_types parameter is no longer supported. Payment methods are now managed from your Dashboard settings." } }));
  const r = await createSetupIntent(input);
  assert.ok(!r.ok); if (r.ok) return;
  assert.equal(r.code, "payment_method_types_no_longer_supported"); assert.equal(r.diag?.param, "payment_method_types"); assert.equal(r.diag?.status, 400);
}));

test("source guard: no code path sends payment_method_types to Stripe or passes paymentMethodTypes to Stripe.js Elements", () => {
  const root = path.resolve(import.meta.dirname, "../src");
  const files: string[] = [];
  (function walk(d: string) { for (const n of readdirSync(d)) { const p = path.join(d, n); if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(n)) files.push(p); } })(root);
  const bad: string[] = [];
  for (const f of files) {
    const code = readFileSync(f, "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n").replace(/\/\*[\s\S]*?\*\//g, "");
    if (/["'`]payment_method_types(\[|["'`])/.test(code) || /\bpaymentMethodTypes\s*:/.test(code)) bad.push(path.relative(root, f));
  }
  assert.deepEqual(bad, []);
  assert.match(readFileSync(path.join(root, "components/CardSetupStep.tsx"), "utf8"), /allowedPaymentMethodTypes:\s*\["card"\]/);
});
