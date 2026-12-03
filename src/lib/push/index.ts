import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isValidP256Key, publicKeyFor, sendWebPush, type VapidConfig } from "./webpush";

/** Server-side VAPID settings. Returns null (push silently off) when unset or when the private key does not match the public key. */
export function vapidConfig(env: Record<string, string | undefined> = process.env): VapidConfig | null {
  const publicKey = (env.VAPID_PUBLIC_KEY ?? env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "").trim();
  const privateKey = (env.VAPID_PRIVATE_KEY ?? "").trim();
  const subject = (env.VAPID_SUBJECT ?? "").trim();
  if (!publicKey || !privateKey || !/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(subject)) return null;
  try { if (publicKeyFor(privateKey) !== publicKey) return null; } catch { return null; }
  return { subject, publicKey, privateKey };
}

/**
 * Only these events push, and only with this fixed, generic wording: nothing about the customer, the trip or any payment is
 * ever placed in a push message (it can show on a locked screen and travels through the browser vendor's push service).
 */
export const PUSH_EVENTS: Record<string, { title: string; body: string }> = {
  "booking.created": { title: "Vanta: new booking request", body: "Open the admin dashboard to review it." },
  "lead.created": { title: "Vanta: new website inquiry", body: "Open the admin dashboard to read it." },
  "quote.created": { title: "Vanta: new quote request", body: "Open the admin dashboard to review it." },
};

export interface ValidSubscription { endpoint: string; p256dh: string; auth: string }

/** Validates a browser PushSubscription JSON. Endpoints must be plain https push-service URLs (no private hosts), so this server never calls internal addresses. */
export function validateSubscription(input: unknown): ValidSubscription | { error: string } {
  const o = input && typeof input === "object" ? (input as Record<string, unknown>) : null;
  const keys = o?.keys && typeof o.keys === "object" ? (o.keys as Record<string, unknown>) : null;
  const endpoint = typeof o?.endpoint === "string" ? o.endpoint : "";
  const p256dh = typeof keys?.p256dh === "string" ? keys.p256dh : "";
  const auth = typeof keys?.auth === "string" ? keys.auth : "";
  if (!endpoint || endpoint.length > 2048) return { error: "Invalid subscription." };
  let u: URL;
  try { u = new URL(endpoint); } catch { return { error: "Invalid subscription." }; }
  const h = u.hostname.toLowerCase();
  const bad = u.protocol !== "https:" || u.username || u.password || u.port || !h.includes(".") || h.startsWith("[") || /^\d+(\.\d+){3}$/.test(h)
    || h === "localhost" || /\.(local|localhost|internal|lan|home)$/.test(h);
  if (bad) return { error: "Invalid subscription." };
  if (!/^[A-Za-z0-9_-]+$/.test(p256dh) || !/^[A-Za-z0-9_-]+$/.test(auth) || Buffer.from(auth, "base64url").length !== 16 || !isValidP256Key(p256dh)) return { error: "Invalid subscription." };
  return { endpoint, p256dh, auth };
}

export const endpointHash = (endpoint: string) => createHash("sha256").update(endpoint).digest("hex");

interface SubRow { id: string; endpoint: string; p256dh: string; auth: string }
export interface DeliverySummary { sent: number; removed: number; failed: number }

/** Sends to a set of stored subscriptions, deletes the ones the push service says are gone, and never throws. */
export async function deliver(db: SupabaseClient, subs: SubRow[], payload: { title: string; body: string; url: string; tag: string }, vapid: VapidConfig, fetchImpl?: typeof fetch): Promise<DeliverySummary> {
  const sum: DeliverySummary = { sent: 0, removed: 0, failed: 0 };
  const results = await Promise.all(subs.map(async (s) => ({ s, r: await sendWebPush(s, payload, vapid, { topic: payload.tag.replace(/-/g, "").slice(0, 32), fetchImpl }) })));
  const gone: string[] = [];
  for (const { r, s } of results) {
    if (r.ok) sum.sent++;
    else if (r.gone) { gone.push(s.id); sum.removed++; }
    else { sum.failed++; console.error(`[push] delivery failed (status ${r.status})`); } // status only: never the endpoint or keys
  }
  if (gone.length) { try { await db.from("push_subscriptions").delete().in("id", gone); } catch { /* cleanup is best effort */ } }
  return sum;
}

/** Called once per NEW admin alert (the caller's unique dedupe_key insert succeeded), so repeats, retries and webhook replays never reach here. Never throws. */
export async function notifyAdminPush(db: SupabaseClient, a: { id: string; event: string; link: string }): Promise<void> {
  try {
    const text = PUSH_EVENTS[a.event];
    const vapid = vapidConfig();
    if (!text || !vapid || !a.link.startsWith("/admin/") || a.link.includes("//")) return;
    const { data, error } = await db.from("push_subscriptions").select("id,endpoint,p256dh,auth").limit(200);
    if (error || !data?.length) return;
    await deliver(db, data as SubRow[], { ...text, url: a.link, tag: a.id }, vapid);
  } catch (e) {
    console.error("[push] unexpected error", e instanceof Error ? e.message : "unknown");
  }
}
