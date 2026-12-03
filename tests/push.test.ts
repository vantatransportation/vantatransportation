// Native Web Push: RFC 8291 encryption (official test vector), VAPID signing, subscription validation, dedupe, failure isolation,
// admin-only endpoints and the service worker handlers. Delivery to a real browser push service is NOT exercised here (see PUSH_NOTIFICATIONS.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createECDH, createDecipheriv, createPublicKey, hkdfSync, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
// @ts-ignore: plain JS helper
import { FakeDb } from "./integration/fakedb.mjs";

const db: any = new FakeDb();
(globalThis as any).__fakeDb = db;
Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "http://fake", SUPABASE_SERVICE_ROLE_KEY: "svc", NEXT_PUBLIC_SITE_URL: "https://vanta.test" });
delete process.env.BREVO_API_KEY;

const wp = await import("../src/lib/push/webpush.ts");
const push = await import("../src/lib/push/index.ts");
const { notify } = await import("../src/lib/notify/index.ts");
const subscribeRoute = await import("../src/app/api/admin/push/subscribe/route.ts");
const statusRoute = await import("../src/app/api/admin/push/status/route.ts");
const testRoute = await import("../src/app/api/admin/push/test/route.ts");

const b64u = (b: Buffer) => b.toString("base64url");
function vapidKeys() { const e = createECDH("prime256v1"); e.generateKeys(); return { publicKey: b64u(e.getPublicKey()), privateKey: b64u(e.getPrivateKey()) }; }
function browserSub(host = "fcm.googleapis.com") { const ua = createECDH("prime256v1"); ua.generateKeys(); const auth = Buffer.from(Array.from({ length: 16 }, (_, i) => i + 7)); return { ua, auth, sub: { endpoint: `https://${host}/fcm/send/abc${Math.random().toString(36).slice(2)}`, keys: { p256dh: b64u(ua.getPublicKey()), auth: b64u(auth) } } }; }
const VAPID = { ...vapidKeys(), subject: "mailto:ops@vanta.test" };
Object.assign(process.env, { VAPID_PUBLIC_KEY: VAPID.publicKey, VAPID_PRIVATE_KEY: VAPID.privateKey, VAPID_SUBJECT: VAPID.subject });

test("encryption reproduces the RFC 8291 Appendix A test vector byte for byte", () => {
  const e = createECDH("prime256v1"); e.setPrivateKey(Buffer.from("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", "base64url"));
  const out = wp.encryptPayload(Buffer.from("When I grow up, I want to be a watermelon"), { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" }, { salt: Buffer.from("DGv6ra1nlYgDCS1FRnbzlw", "base64url"), ecdh: e });
  assert.equal(b64u(out.subarray(0, 21)), "DGv6ra1nlYgDCS1FRnbzlwAAEABB");
  assert.equal(b64u(out.subarray(86)), "8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ");
});

test("a fresh encryption is decryptable by the receiving browser key and differs every time", () => {
  const { ua, auth, sub } = browserSub();
  const msg = JSON.stringify({ title: "t", body: "b", url: "/admin/bookings/1", tag: "x" });
  const enc = wp.encryptPayload(Buffer.from(msg), { p256dh: sub.keys.p256dh, auth: sub.keys.auth });
  const salt = enc.subarray(0, 16), asPub = enc.subarray(21, 86), cipherText = enc.subarray(86);
  const secret = ua.computeSecret(asPub);
  const ikm = Buffer.from(hkdfSync("sha256", secret, auth, Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPub]), 32));
  const d = createDecipheriv("aes-128-gcm", Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16)), Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12)));
  d.setAuthTag(cipherText.subarray(-16));
  const plain = Buffer.concat([d.update(cipherText.subarray(0, -16)), d.final()]);
  assert.equal(plain.subarray(0, -1).toString(), msg); assert.equal(plain.at(-1), 2);
  assert.notEqual(b64u(enc), b64u(wp.encryptPayload(Buffer.from(msg), { p256dh: sub.keys.p256dh, auth: sub.keys.auth })));
  assert.throws(() => wp.encryptPayload(Buffer.alloc(5000), { p256dh: sub.keys.p256dh, auth: sub.keys.auth }));
});

test("VAPID header: ES256 signature verifies with the public key; audience is the push service origin; expiry under 24h", () => {
  const h = wp.vapidAuthorization("https://updates.push.services.mozilla.com/wpush/v2/xyz", VAPID, 1_000_000);
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h)!; assert.equal(m[4], VAPID.publicKey);
  const claims = JSON.parse(Buffer.from(m[2], "base64url").toString());
  assert.deepEqual(claims, { aud: "https://updates.push.services.mozilla.com", exp: 1_000_000 + 43200, sub: VAPID.subject });
  const pub = Buffer.from(VAPID.publicKey, "base64url");
  const key = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) } });
  assert.ok(verify("sha256", Buffer.from(`${m[1]}.${m[2]}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(m[3], "base64url")));
});

test("config is off unless all three variables are valid and the private key matches the public key", () => {
  assert.ok(push.vapidConfig());
  assert.equal(push.vapidConfig({ ...process.env, VAPID_PRIVATE_KEY: vapidKeys().privateKey }), null);
  assert.equal(push.vapidConfig({ ...process.env, VAPID_SUBJECT: "ops@vanta.test" }), null);
  assert.equal(push.vapidConfig({ ...process.env, VAPID_PRIVATE_KEY: "" }), null);
});

test("subscription validation accepts real browser keys and rejects bad or internal endpoints", () => {
  const ok = browserSub().sub; assert.ok(!("error" in push.validateSubscription(ok)));
  for (const endpoint of ["http://fcm.googleapis.com/x", "https://localhost/x", "https://127.0.0.1/x", "https://[::1]/x", "https://10.0.0.5/x", "https://db.internal/x", "https://fcm.googleapis.com:8443/x", "https://u:p@fcm.googleapis.com/x", "not a url", `https://fcm.googleapis.com/${"a".repeat(2100)}`])
    assert.ok("error" in push.validateSubscription({ ...ok, endpoint }), endpoint);
  assert.ok("error" in push.validateSubscription({ ...ok, keys: { ...ok.keys, auth: "short" } }));
  assert.ok("error" in push.validateSubscription({ ...ok, keys: { ...ok.keys, p256dh: b64u(Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)])) } })); // not on the curve
  assert.ok("error" in push.validateSubscription(null));
});

// ---- delivery ----
let calls: { url: string; headers: Record<string, string>; len: number }[] = [];
let respond: (url: string) => number = () => 201;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init: any) => {
  if (!String(url).includes("push.test") && !String(url).includes("fcm.googleapis.com")) return realFetch(url, init);
  calls.push({ url: String(url), headers: init.headers, len: init.body.length });
  return new Response(null, { status: respond(String(url)) });
}) as typeof fetch;
const reset = () => { db.tables = {}; calls = []; respond = () => 201; };
const addSub = (userId = "admin-1", host?: string) => { const s = browserSub(host); db.t("push_subscriptions").push({ id: `s${db.t("push_subscriptions").length + 1}`, user_id: userId, endpoint: s.sub.endpoint, p256dh: s.sub.keys.p256dh, auth: s.sub.keys.auth }); return s; };

test("a new booking request, inquiry and quote each push once with generic wording and the right admin link", async () => {
  reset(); addSub(); addSub("admin-2");
  await notify(db, "booking.created", { type: "booking", id: "11111111-1111-4111-8111-111111111111" }, { Reference: "VT-4821", Customer: "Jane Roe", Email: "jane@example.com", Pickup: "1 Secret St" });
  assert.equal(calls.length, 2); // two admin devices
  assert.equal(calls[0].headers["Content-Encoding"], "aes128gcm"); assert.match(calls[0].headers.Authorization, /^vapid t=.+, k=/); assert.ok(calls[0].len < 400);
  await notify(db, "lead.created", { type: "lead", id: "22222222-2222-4222-8222-222222222222" }, { Customer: "A", Email: "a@b.co", Message: "hello" });
  await notify(db, "quote.created", { type: "quote_request", id: "33333333-3333-4333-8333-333333333333" }, { Customer: "A" });
  assert.equal(calls.length, 6);
  const alerts = db.t("admin_notifications"); assert.deepEqual(alerts.map((a: any) => a.link), ["/admin/bookings/11111111-1111-4111-8111-111111111111", "/admin/leads/22222222-2222-4222-8222-222222222222", "/admin/quotes/33333333-3333-4333-8333-333333333333"]);
});

test("the pushed message holds no customer or payment data (decrypted and inspected)", async () => {
  reset(); const s = addSub(); let body: Uint8Array | null = null;
  const orig = globalThis.fetch; globalThis.fetch = (async (u: any, i: any) => { body = i.body; return new Response(null, { status: 201 }); }) as typeof fetch;
  await notify(db, "booking.created", { type: "booking", id: "44444444-4444-4444-8444-444444444444" }, { Reference: "VT-9999", Customer: "Jane Roe", Email: "jane@example.com", Pickup: "1 Secret St", Total: "$412.00" });
  globalThis.fetch = orig;
  const enc = Buffer.from(body!); const salt = enc.subarray(0, 16), asPub = enc.subarray(21, 86), ct = enc.subarray(86);
  const ikm = Buffer.from(hkdfSync("sha256", s.ua.computeSecret(asPub), s.auth, Buffer.concat([Buffer.from("WebPush: info\0"), s.ua.getPublicKey(), asPub]), 32));
  const d = createDecipheriv("aes-128-gcm", Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16)), Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12)));
  d.setAuthTag(ct.subarray(-16)); const text = Buffer.concat([d.update(ct.subarray(0, -16)), d.final()]).subarray(0, -1).toString();
  const p = JSON.parse(text); assert.deepEqual(Object.keys(p).sort(), ["body", "tag", "title", "url"]);
  for (const secret of ["VT-9999", "Jane", "jane@", "Secret", "412"]) assert.ok(!text.includes(secret), secret);
});

test("duplicates never push twice: same event repeated, retried, or replayed by a webhook", async () => {
  reset(); addSub();
  const id = "55555555-5555-4555-8555-555555555555";
  for (let i = 0; i < 4; i++) await notify(db, "booking.created", { type: "booking", id }, { Reference: "VT-1" });
  assert.equal(calls.length, 1); assert.equal(db.t("admin_notifications").length, 1);
});

test("events outside new inquiry / booking request / quote request never push", async () => {
  reset(); addSub();
  await notify(db, "payment.paid", { type: "booking", id: "66666666-6666-4666-8666-666666666666" }, { Reference: "VT-2", Confirmed: "Yes" });
  await notify(db, "fleet.applied", { type: "fleet_application", id: "77777777-7777-4777-8777-777777777777" }, { Customer: "X" });
  assert.equal(calls.length, 0);
});

test("expired subscriptions (404/410) are removed; other failures keep them; delivery problems never break the submission", async () => {
  reset(); const gone = addSub(); const flaky = addSub(); const fine = addSub();
  respond = (u) => (u === gone.sub.endpoint ? 410 : u === flaky.sub.endpoint ? 503 : 201);
  await notify(db, "lead.created", { type: "lead", id: "88888888-8888-4888-8888-888888888888" }, { Customer: "A", Email: "a@b.co", Message: "m" });
  assert.deepEqual(db.t("push_subscriptions").map((r: any) => r.endpoint).sort(), [flaky.sub.endpoint, fine.sub.endpoint].sort());
  assert.equal(db.t("admin_notifications").length, 1);
  const orig = globalThis.fetch; globalThis.fetch = (async () => { throw new Error("network down"); }) as typeof fetch;
  await assert.doesNotReject(notify(db, "lead.created", { type: "lead", id: "99999999-9999-4999-8999-999999999999" }, { Customer: "A", Email: "a@b.co", Message: "m" }));
  globalThis.fetch = orig;
  assert.equal(db.t("push_subscriptions").length, 2);
});

test("no VAPID configuration: push is silently skipped and the alert still records", async () => {
  reset(); addSub(); const saved = process.env.VAPID_PRIVATE_KEY; delete process.env.VAPID_PRIVATE_KEY;
  await notify(db, "lead.created", { type: "lead", id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }, { Customer: "A", Email: "a@b.co", Message: "m" });
  process.env.VAPID_PRIVATE_KEY = saved;
  assert.equal(calls.length, 0); assert.equal(db.t("admin_notifications").length, 1);
});

// ---- endpoints ----
const req = (method: string, body?: unknown, origin = "https://vanta.test") => new Request("https://vanta.test/api/admin/push/subscribe", { method, headers: { "content-type": "application/json", host: "vanta.test", origin, cookie: "" }, body: body === undefined ? undefined : JSON.stringify(body) });
const asAdmin = (token: string | null) => { (globalThis as any).__cookies = token ? { vt_at: token } : {}; };
test("endpoints: unauthenticated and cross-origin requests are rejected; an admin can save, list, remove only their own devices", async () => {
  reset(); db.t("admin_users").push({ user_id: "admin-1" });
  const mine = browserSub().sub;
  asAdmin(null);
  assert.equal((await subscribeRoute.POST(req("POST", { subscription: mine }))).status, 401);
  assert.equal((await statusRoute.GET()).status, 401);
  assert.equal((await testRoute.POST(req("POST"))).status, 401);
  asAdmin("good");
  assert.equal((await subscribeRoute.POST(req("POST", { subscription: mine }, "https://evil.example"))).status, 403); // CSRF
  assert.equal((await subscribeRoute.POST(req("POST", { subscription: { ...mine, endpoint: "https://127.0.0.1/x" } }))).status, 400);
  assert.equal((await subscribeRoute.POST(req("POST", { subscription: mine, userAgent: "UA\u0000" + "x".repeat(500) }))).status, 200);
  assert.equal((await subscribeRoute.POST(req("POST", { subscription: mine }))).status, 200); // refresh, no duplicate row
  assert.equal(db.t("push_subscriptions").length, 1); assert.equal(db.t("push_subscriptions")[0].user_id, "admin-1"); assert.ok(db.t("push_subscriptions")[0].user_agent.length <= 200);
  db.t("push_subscriptions").push({ id: "other", user_id: "admin-2", endpoint: "https://fcm.googleapis.com/other", p256dh: "p", auth: "a" });
  const st: any = await (await statusRoute.GET()).json();
  assert.equal(st.configured, true); assert.equal(st.publicKey, VAPID.publicKey); assert.equal(st.devices.length, 1);
  assert.ok(!JSON.stringify(st).includes(mine.endpoint) && !JSON.stringify(st).includes(mine.keys.auth));
  assert.equal((await subscribeRoute.DELETE(req("DELETE", { id: "other" }))).status, 200); // someone else's id: matches nothing
  assert.equal(db.t("push_subscriptions").length, 2);
  assert.equal((await subscribeRoute.DELETE(req("DELETE", { endpoint: mine.endpoint }))).status, 200);
  assert.equal(db.t("push_subscriptions").length, 1);
  const t = await testRoute.POST(req("POST")); assert.equal(t.status, 400); // no device left for this admin
});

test("endpoints: device limit and test send", async () => {
  reset(); db.t("admin_users").push({ user_id: "admin-1" }); asAdmin("good");
  for (let i = 0; i < 10; i++) assert.equal((await subscribeRoute.POST(req("POST", { subscription: browserSub().sub }))).status, 200);
  assert.equal((await subscribeRoute.POST(req("POST", { subscription: browserSub().sub }))).status, 400);
  calls = []; const t: any = await (await testRoute.POST(req("POST"))).json(); assert.equal(t.sent, 10); assert.equal(calls.length, 10);
});

// ---- service worker ----
function loadSw() {
  const listeners: Record<string, (e: any) => void> = {}; const shown: any[] = []; const opened: string[] = []; const navigated: string[] = []; let windows: any[] = [];
  const self: any = { location: { origin: "https://vanta.test" }, addEventListener: (n: string, f: any) => { listeners[n] = f; }, registration: { showNotification: (t: string, o: any) => { shown.push({ t, o }); return Promise.resolve(); } },
    clients: { matchAll: async () => windows, openWindow: async (u: string) => { opened.push(u); } }, caches: {}, skipWaiting() {} };
  vm.runInNewContext(readFileSync(new URL("../public/sw.js", import.meta.url), "utf8"), { self, URL, caches: {}, fetch: () => {} });
  return { listeners, shown, opened, navigated, setWindows: (w: any[]) => { windows = w; } };
}
const pushEvent = (data: unknown) => { const p: Promise<unknown>[] = []; return { data: data === undefined ? null : { json: () => { if (data === "BAD") throw new Error("x"); return data; } }, waitUntil: (x: Promise<unknown>) => p.push(x), done: () => Promise.all(p) }; };
test("service worker: shows a notification from the push, defends against bad payloads, and opens/focuses the right admin page", async () => {
  const sw = loadSw();
  let e = pushEvent({ title: "Vanta: new booking request", body: "Open it.", url: "/admin/bookings/abc-1", tag: "t1" }); sw.listeners.push(e); await e.done();
  assert.equal(sw.shown[0].t, "Vanta: new booking request"); assert.equal(sw.shown[0].o.tag, "t1"); assert.equal(sw.shown[0].o.data.url, "/admin/bookings/abc-1");
  for (const bad of [{ url: "https://evil.example/x" }, { url: "//evil.example" }, { url: "/admin/../x?y" }, "BAD", undefined]) { e = pushEvent(bad); sw.listeners.push(e); await e.done(); }
  assert.deepEqual(sw.shown.slice(1).map((s: any) => s.o.data.url), ["/admin", "/admin", "/admin", "/admin", "/admin"]);
  let closed = 0; const note = (url: unknown) => ({ notification: { close: () => closed++, data: { url } }, waitUntil: (p: Promise<unknown>) => (note as any).p = p });
  const n1 = note("/admin/leads/9"); sw.listeners.notificationclick(n1); await (note as any).p; assert.deepEqual(sw.opened, ["https://vanta.test/admin/leads/9"]); // no window: open one
  const win = { url: "https://vanta.test/admin/bookings", navigate: async (u: string) => { sw.navigated.push(u); }, focus: async () => {} };
  sw.setWindows([win]); const n2 = note("/admin/quotes/5"); sw.listeners.notificationclick(n2); await (note as any).p; assert.deepEqual(sw.navigated, ["https://vanta.test/admin/quotes/5"]); // reuse the open admin tab
  const n3 = note("https://evil.example"); sw.listeners.notificationclick(n3); await (note as any).p; assert.equal(sw.navigated.at(-1), "https://vanta.test/admin"); assert.equal(closed, 3);
});

test("migration: RLS on, own-rows policy for admins only, no public access, no change to other tables", () => {
  const sql = readFileSync(new URL("../supabase/migrations/0021_push_subscriptions.sql", import.meta.url), "utf8");
  assert.match(sql, /enable row level security/); assert.match(sql, /user_id = auth\.uid\(\) and public\.is_admin\(\)/); assert.match(sql, /revoke all on public\.push_subscriptions from anon/); assert.match(sql, /endpoint text not null unique/);
  assert.ok(!/alter table (?!public\.push_subscriptions)/.test(sql) && !/disable row level security/i.test(sql));
});
