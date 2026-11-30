import Link from "next/link";
import { notFound } from "next/navigation";
import FleetApplicationDetail, { type EmailLog, type FleetDetail } from "@/components/admin/FleetApplicationDetail";
import { adminPage } from "@/lib/admin/data";
import { BUSINESS_TZ } from "@/lib/config";

export const metadata = { title: "Fleet application" };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function FleetApplicationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();
  const { db } = await adminPage(); // signs the admin in (or redirects to the login page) before anything is read
  const { data: app } = await db.from("fleet_applications").select("id,first_name,last_name,phone,email,vehicle_make,vehicle_model,city,state,zip_code,message,status,admin_notes,created_at,updated_at,status_changed_at").eq("id", id).maybeSingle();
  if (!app) notFound();
  const { data: rows } = await db.from("notification_logs").select("id,event,status,attempts,error,last_attempt_at,payload,created_at").eq("entity_type", "fleet_application").eq("entity_id", id).order("created_at", { ascending: true });
  const logs: EmailLog[] = (rows ?? []).map((r) => ({
    id: r.id as string, event: r.event as string, status: r.status as string, attempts: Number(r.attempts ?? 0), error: (r.error as string | null) ?? null, last_attempt_at: (r.last_attempt_at as string | null) ?? null,
    to: ((r.payload as { to?: { email?: string } } | null)?.to?.email) ?? null,
  }));
  return (
    <>
      <p><Link href="/admin/fleet-applications" className="muted">← Fleet Applications</Link></p>
      <h1>{app.first_name} {app.last_name}</h1>
      <p className="adm-sub">Fleet application. This is not a driver record.</p>
      <FleetApplicationDetail app={app as FleetDetail} logs={logs} tz={BUSINESS_TZ} />
    </>
  );
}
