import { json } from "@/lib/http";
import { getAdminForApi } from "@/lib/admin/auth";
import { getAdminClient } from "@/lib/supabase/admin";
import { endpointHash, vapidConfig } from "@/lib/push";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Read-only: is push configured, and which devices does THIS admin have? Returns the public VAPID key (public by design) and endpoint hashes, never endpoints or keys. */
export async function GET() {
  const admin = await getAdminForApi();
  if (!admin) return json({ error: "Please sign in again." }, 401);
  const cfg = vapidConfig();
  const db = getAdminClient();
  if (!db) return json({ error: "Database is not configured." }, 503);
  if (!cfg) return json({ configured: false, publicKey: null, devices: [] });
  const { data, error } = await db.from("push_subscriptions").select("id,endpoint,user_agent,created_at,last_seen_at").eq("user_id", admin.id).order("created_at");
  if (error) return json({ configured: true, publicKey: cfg.publicKey, devices: [], setupNeeded: true });
  const devices = ((data ?? []) as { id: string; endpoint: string; user_agent: string | null; created_at: string; last_seen_at: string }[])
    .map((r) => ({ id: r.id, hash: endpointHash(r.endpoint), userAgent: r.user_agent, createdAt: r.created_at, lastSeenAt: r.last_seen_at }));
  return json({ configured: true, publicKey: cfg.publicKey, devices });
}
