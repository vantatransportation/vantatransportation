import type { Metadata } from "next";
import LegalPage from "@/components/LegalPage";
import { getSiteData, text } from "@/lib/content";
import { LEGAL_OWNER_APPROVED, privacyPolicy } from "@/lib/legal-content";

export const revalidate = 60;

const base = privacyPolicy({ email: "", phone: "" });
export const metadata: Metadata = {
  title: "Privacy Policy", description: base.description, alternates: { canonical: "/privacy-policy" },
  // Not indexed until the owner has approved the wording (see LEGAL_OWNER_APPROVED).
  robots: LEGAL_OWNER_APPROVED ? { index: true, follow: true } : { index: false, follow: true },
};

export default async function PrivacyPolicy() {
  const { content } = await getSiteData();
  return <LegalPage doc={privacyPolicy({ email: text(content, "contact.email"), phone: text(content, "contact.phone") })} />;
}
