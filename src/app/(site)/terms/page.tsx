import type { Metadata } from "next";
import LegalPage from "@/components/LegalPage";
import { getSiteData, text } from "@/lib/content";
import { getAdminClient } from "@/lib/supabase/admin";
import { loadPublicPolicies } from "@/lib/policies";
import { LEGAL_OWNER_APPROVED, terms } from "@/lib/legal-content";

export const revalidate = 60;

const base = terms({ email: "", phone: "" });
export const metadata: Metadata = {
  title: "Terms & Conditions", description: base.description, alternates: { canonical: "/terms" },
  robots: LEGAL_OWNER_APPROVED ? { index: true, follow: true } : { index: false, follow: true },
};

export default async function Terms() {
  const { content } = await getSiteData();
  const p = await loadPublicPolicies(getAdminClient()); // the same waiting / no-show / availability wording the home page already shows
  return <LegalPage doc={terms({ email: text(content, "contact.email"), phone: text(content, "contact.phone"), policies: { waitingText: p.waitingText, noShowText: p.noShowText, assistanceText: p.assistanceText, availabilityText: p.availabilityText } })} />;
}
