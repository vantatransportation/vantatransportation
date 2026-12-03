import { json, readJson } from "@/lib/http";
import { guard } from "@/lib/admin/guard";
import { validateSubscription, vapidConfig } from "@/lib/push";

export const runtime = "nodejs";
const MAX_DEVICES = 10;

/** Saves (or refreshes) this admin's browser subscription. Same-origin + authenticated admin only (guard). */
export async function POST(request: Request) {
  const g = await guard(request);
  if (g instanceof Response) return g;
  if (!vapidConfig()) return json({ error: "Push notifications are not configured on the server yet." }, 503);
  const body = await readJson(request);
  const sub = validateSubscription(body?.subscription);
  if ("error" in sub) return json({ error: sub.error }, 400);
  const ua = typeof body?.userAgent === "string" ? body.userAgent.replace(/[\u0000-\u001f]/g, "").slice(0, 200) : "";
  const own = await g.db.from("push_subscriptions").select("endpoint").eq("user_id", g.admin.id);
  if (own.error) return json({ error: "Could not save the subscription." }, 500);
  const rows = (own.data ?? []) as { endpoint: string }[];
  if (!rows.some((r) => r.endpoint === sub.endpoint) && rows.length >= MAX_DEVICES) return json({ error: `You can enable up to ${MAX_DEVICES} devices. Remove one first.` }, 400);
  const up = await g.db.from("push_subscriptions").upsert({ user_id: g.admin.id, endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth, ...(ua ? { user_agent: ua } : {}), last_seen_at: new Date().toISOString() }, { onConflict: "endpoint" });
  if (up.error) { console.error("[push] could not save subscription", up.error.code); return json({ error: "Could not save the subscription." }, 500); }
  return json({ ok: true });
}

/** Removes one of this admin's subscriptions (by endpoint, or by id from the device list). Never touches another admin's rows. */
export async function DELETE(request: Request) {
  const g = await guard(request);
  if (g instanceof Response) return g;
  const body = await readJson(request);
  let q = g.db.from("push_subscriptions").delete().eq("user_id", g.admin.id);
  if (typeof body?.endpoint === "string") q = q.eq("endpoint", body.endpoint);
  else if (typeof body?.id === "string") q = q.eq("id", body.id);
  else return json({ error: "Nothing to remove." }, 400);
  const del = await q;
  if (del.error) return json({ error: "Could not remove the subscription." }, 500);
  return json({ ok: true });
}
