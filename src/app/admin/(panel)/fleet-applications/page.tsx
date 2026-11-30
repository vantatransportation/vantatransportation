import FleetApplicationsList, { type FleetRow } from "@/components/admin/FleetApplicationsList";
import { adminPage } from "@/lib/admin/data";
import { BUSINESS_TZ } from "@/lib/config";

export const metadata = { title: "Fleet Applications" };

export default async function FleetApplications() {
  const { db } = await adminPage();
  const { data, error } = await db.from("fleet_applications").select("id,first_name,last_name,phone,email,vehicle_make,vehicle_model,city,state,status,created_at").order("created_at", { ascending: false }).limit(1000);
  if (error) console.error("[admin] fleet applications list failed:", error.code, error.message);
  const msg = error ? (error.code === "42P01" ? "The fleet_applications table does not exist yet. Apply migration 0017_fleet_applications.sql in Supabase." : "Could not load applications. Please refresh the page.") : null;
  return (
    <>
      <h1>Fleet Applications</h1>
      <p className="adm-sub">People who asked to join the Vanta fleet from the website. An application is only an expression of interest: it is separate from Drivers, and accepting one does not create a driver account.</p>
      <FleetApplicationsList rows={(data ?? []) as FleetRow[]} tz={BUSINESS_TZ} error={msg} />
    </>
  );
}
