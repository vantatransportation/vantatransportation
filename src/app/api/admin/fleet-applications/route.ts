import { json, readJson } from "@/lib/http";
import { guard } from "@/lib/admin/guard";
import { changeStatus, saveNotes } from "@/lib/fleet/applications";
import { isFleetStatus } from "@/lib/fleet/validation";

export const runtime = "nodejs";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Admin-only changes to one application: { id, status } and/or { id, notes }. Same guard as every other admin mutation (same-origin + signed-in admin). */
export async function POST(request: Request) {
  const g = await guard(request);
  if (g instanceof Response) return g;
  const body = await readJson(request);
  const id = typeof body?.id === "string" ? body.id : "";
  if (!UUID_RE.test(id)) return json({ error: "Invalid application." }, 400);
  const hasStatus = body !== null && "status" in body;
  const hasNotes = body !== null && "notes" in body;
  if (!hasStatus && !hasNotes) return json({ error: "Nothing to update." }, 400);
  if (hasStatus && !isFleetStatus(body!.status)) return json({ error: "Invalid status." }, 400);

  const out: Record<string, unknown> = { ok: true };
  if (hasNotes) {
    const n = await saveNotes(g.db, id, body!.notes, g.admin.id);
    if (!n.ok) return json({ error: n.error }, n.code ?? 500);
  }
  if (hasStatus) {
    const s = await changeStatus(g.db, id, body!.status as never, g.admin.id);
    if (!s.ok) return json({ error: s.error }, s.code);
    out.changed = s.changed; out.status = s.status; out.emailEvent = s.emailEvent;
  }
  return json(out);
}
