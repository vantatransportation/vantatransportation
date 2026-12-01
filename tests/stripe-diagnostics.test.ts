import test from "node:test";
import assert from "node:assert/strict";
import { createSetupIntent, logStripeFailure, redact, stripeKeyModes } from "../src/lib/stripe.ts";

const SK = "sk_test_51ABCDEFGHIJKLMNOPQRSTUV";
const PK = "pk_test_51ABCDEFGHIJKLMNOPQRSTUV";
const env = process.env as Record<string, string | undefined>;
const realFetch = globalThis.fetch;
function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T> | T): Promise<T> {
  const old: Record<string, string | undefined> = {};
  for (const k of Object.keys(vars)) { old[k] = env[k]; if (vars[k] === undefined) delete env[k]; else env[k] = vars[k]; }
  return Promise.resolve(fn()).finally(() => { for (const k of Object.keys(vars)) { if (old[k] === undefined) delete env[k]; else env[k] = old[k]; } globalThis.fetch = realFetch; });
}
async function captureErrors(fn: () => Promise<void> | void): Promise<string[]> {
  const lines: string[] = []; const orig = console.error;
  console.error = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  try { await fn(); } finally { console.error = orig; }
  return lines;
}
const stripeReply = (status: number, body: unknown, headers: Record<string, string> = {}) => (async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } })) as typeof fetch;

test("a code-less Stripe 400 keeps the legacy code but now exposes type, param, message, status and request id", () => withEnv({ STRIPE_SECRET_KEY: SK, STRIPE_PUBLISHABLE_KEY: PK }, async () => {
  globalThis.fetch = stripeReply(400, { error: { type: "idempotency_error", message: "Keys for idempotent requests can only be used with the same parameters they were first used with." } }, { "request-id": "req_ABC123", "idempotent-replayed": "false" });
  const r = await createSetupIntent({ customerId: "cus_1", bookingId: "b1", idempotencyKey: "k" });
  assert.equal(r.ok, false); if (r.ok) return;
  assert.equal(r.code, "http_400"); // unchanged behaviour for callers
  assert.equal(r.diag?.status, 400); assert.equal(r.diag?.type, "idempotency_error"); assert.equal(r.diag?.requestId, "req_ABC123");
  assert.equal(r.diag?.path, "/setup_intents"); assert.equal(r.diag?.bodyWasJson, true);
}));

test("param and code are captured for a typical invalid_request_error", () => withEnv({ STRIPE_SECRET_KEY: SK, STRIPE_PUBLISHABLE_KEY: PK }, async () => {
  globalThis.fetch = stripeReply(400, { error: { type: "invalid_request_error", code: "parameter_invalid_empty", param: "customer", message: "You passed an empty string for 'customer'." } }, { "request-id": "req_X" });
  const r = await createSetupIntent({ customerId: "", bookingId: "b1", idempotencyKey: "k" });
  assert.ok(!r.ok); if (r.ok) return;
  assert.equal(r.code, "parameter_invalid_empty"); assert.equal(r.diag?.param, "customer"); assert.equal(r.diag?.type, "invalid_request_error");
}));

test("a non-JSON error body (proxy, outage) is flagged instead of silently becoming an empty object", () => withEnv({ STRIPE_SECRET_KEY: SK }, async () => {
  globalThis.fetch = (async () => new Response("<html>Bad Request</html>", { status: 400 })) as typeof fetch;
  const r = await createSetupIntent({ customerId: "cus_1", bookingId: "b1", idempotencyKey: "k" });
  assert.ok(!r.ok); if (r.ok) return;
  assert.equal(r.code, "http_400"); assert.equal(r.diag?.bodyWasJson, false); assert.equal(r.diag?.type, undefined);
}));

test("network failures carry a diag too", () => withEnv({ STRIPE_SECRET_KEY: SK }, async () => {
  globalThis.fetch = (async () => { throw new Error("socket hang up"); }) as typeof fetch;
  const r = await createSetupIntent({ customerId: "cus_1", bookingId: "b1", idempotencyKey: "k" });
  assert.ok(!r.ok); if (r.ok) return;
  assert.equal(r.code, "network"); assert.equal(r.diag?.type, "network"); assert.equal(r.diag?.status, 0);
}));

test("redact removes keys, client secrets, card-number-like digit runs and e-mail addresses", () => {
  const dirty = `Invalid API Key provided: ${SK}; ${PK}; whsec_abc123; seti_1Abc_secret_ZZZ999; card 4242 4242 4242 4242 / 4242424242424242; mail jo.doe@example.com`;
  const clean = redact(dirty);
  for (const bad of [SK, PK, "whsec_abc123", "secret_ZZZ999", "4242", "jo.doe@example.com"]) assert.ok(!clean.includes(bad), `still contains ${bad}: ${clean}`);
  assert.ok(redact("x".repeat(1000)).length <= 300);
});

test("the log line is one JSON object with the diagnostic fields and never contains a key value", () => withEnv({ STRIPE_SECRET_KEY: SK, STRIPE_PUBLISHABLE_KEY: PK }, async () => {
  globalThis.fetch = stripeReply(400, { error: { type: "invalid_request_error", message: `Invalid API Key provided: ${SK}` } }, { "request-id": "req_LOG" });
  const r = await createSetupIntent({ customerId: "cus_1", bookingId: "b1", idempotencyKey: "k" });
  assert.ok(!r.ok); if (r.ok) return;
  const lines = await captureErrors(() => logStripeFailure("[card] setup intent failed", r, { bookingId: "b1", step: "create_setup_intent" }));
  assert.equal(lines.length, 1);
  assert.ok(lines[0].startsWith("[card] setup intent failed {"));
  const j = JSON.parse(lines[0].slice("[card] setup intent failed ".length));
  assert.equal(j.stripe.requestId, "req_LOG"); assert.equal(j.stripe.status, 400); assert.equal(j.stripe.type, "invalid_request_error"); assert.deepEqual(j.keys, { secret: "sk_test", publishable: "pk_test", modesMatch: true, secretLooksMalformed: false });
  assert.ok(!lines[0].includes(SK) && !lines[0].includes(PK) && !lines[0].includes("51ABCDEFGHIJ"));
}));

test("stripeKeyModes detects a live/test mismatch and a malformed secret key without returning key values", () => {
  return withEnv({ STRIPE_SECRET_KEY: "sk_live_51ABCDEFGH", STRIPE_PUBLISHABLE_KEY: PK, NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: undefined }, async () => {
    const m = stripeKeyModes(); assert.equal(m.secret, "sk_live"); assert.equal(m.publishable, "pk_test"); assert.equal(m.modesMatch, false);
    assert.ok(!JSON.stringify(m).includes("51ABCDEFGH"));
    env.STRIPE_SECRET_KEY = "\"sk_live_51ABCDEFGH\""; assert.equal(stripeKeyModes().secretLooksMalformed, true);
    delete env.STRIPE_PUBLISHABLE_KEY; assert.equal(stripeKeyModes().modesMatch, null);
  });
});
