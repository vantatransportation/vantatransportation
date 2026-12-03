import { json } from "@/lib/http";
import { guard } from "@/lib/admin/guard";
import { deliver, vapidConfig } from "@/lib/push";
import { randomUUID } from "node:crypto";

export const runtime = "nodejs";

/** Sends a clearly labelled test push to THIS admin's own devices only. Writes nothing to the alerts list. */
export async function POST(request: Request) {
  const g = await guard(request);
  if (g instanceof Response) return g;
  const cfg = vapidConfig();
  if (!cfg) return json({ error: "Push notifications are not configured on the server yet." }, 503);
  const { data, error } = await g.db.from("push_subscriptions").select("id,endpoint,p256dh,auth").eq("user_id", g.admin.id).limit(10);
  if (error) return json({ error: "Could not load your devices." }, 500);
  if (!data?.length) return json({ error: "No device is enabled yet." }, 400);
  const sum = await deliver(g.db, data as { id: string; endpoint: string; p256dh: string; auth: string }[], { title: "Vanta: test notification", body: "Browser notifications are working on this device.", url: "/admin/settings", tag: randomUUID() }, cfg);
  return json({ ok: sum.sent > 0, ...sum });
}
