import PartnersManager from "@/components/admin/PartnersManager";
import { adminPage } from "@/lib/admin/data";
import { BUSINESS_TZ } from "@/lib/config";
import type { PartnerRow } from "@/lib/partners";

export const metadata = { title: "Affiliates & Partners" };

export default async function Partners() {
  const { db } = await adminPage();
  const [list, assigned] = await Promise.all([
    db.from("partners").select("id,name,notes,is_active,created_at,updated_at").order("name", { ascending: true }).limit(2000),
    db.from("bookings").select("partner_id").not("partner_id", "is", null).limit(20000),
  ]);
  if (list.error) console.error("[admin] partners list failed:", list.error.code, list.error.message);
  const error = list.error ? (list.error.code === "42P01" ? "The partners table does not exist yet. Apply migration 0019_affiliates_partners.sql in Supabase." : "Could not load partners. Please refresh the page.") : null;
  // How many bookings each partner is on (history included), so deactivating shows what stays attached.
  const counts: Record<string, number> = {};
  for (const r of (assigned.error ? [] : (assigned.data ?? [])) as { partner_id: string }[]) counts[r.partner_id] = (counts[r.partner_id] ?? 0) + 1;
  return (
    <>
      <h1>Affiliates &amp; Partners</h1>
      <p className="adm-sub">Approved third-party partners who can fulfil rides when Vanta is not driving them directly. Only active partners can be chosen when you set a booking&rsquo;s fulfilment to Approved partner. Deactivating a partner never changes past bookings: they keep the partner&rsquo;s name.</p>
      <PartnersManager rows={(list.data ?? []) as PartnerRow[]} counts={counts} tz={BUSINESS_TZ} error={error} />
    </>
  );
}
