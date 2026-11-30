"use client";

import { useLayoutEffect } from "react";
import { applyTheme } from "../ThemeToggle";
import { ADMIN_THEME_KEY, readPref, THEME_KEY } from "@/lib/theme";

/**
 * Keeps the admin theme and the public theme separate. Admin and public pages share one <html> element, so when the admin area
 * mounts it applies the admin preference, and when it unmounts (client-side navigation back to the site) it restores the
 * public preference. A full page load is handled before paint by ADMIN_THEME_INIT_SCRIPT (see admin/layout.tsx).
 */
export default function AdminThemeScope() {
  useLayoutEffect(() => {
    applyTheme(readPref(localStorage, ADMIN_THEME_KEY, THEME_KEY));
    return () => applyTheme(readPref(localStorage, THEME_KEY));
  }, []);
  return null;
}
