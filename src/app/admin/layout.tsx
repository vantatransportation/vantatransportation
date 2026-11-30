import type { Metadata } from "next";
import "./admin.css";
import AdminThemeScope from "@/components/admin/AdminThemeScope";
import { ADMIN_THEME_INIT_SCRIPT } from "@/lib/theme";

export const metadata: Metadata = { title: { default: "Admin", template: "%s | Vanta Admin" }, robots: { index: false, follow: false } };

export default function AdminRoot({ children }: { children: React.ReactNode }) {
  return (
    <>
      {/* Applies the admin's own theme before first paint on a full page load (no flash, no hydration mismatch: <html> suppresses attribute warnings). */}
      <script dangerouslySetInnerHTML={{ __html: ADMIN_THEME_INIT_SCRIPT }} />
      <AdminThemeScope />
      {children}
    </>
  );
}
