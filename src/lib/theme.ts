/** Theme preference: Dark, Light or System (default). Pure helpers, shared by the page script, the toggle and tests. */
export type ThemePref = "dark" | "light" | "system";
export type ResolvedTheme = "dark" | "light";
export const THEME_KEY = "vanta-theme";
/**
 * The admin dashboard keeps its OWN preference, so choosing a theme there never changes the public website (and vice versa).
 * The first time an admin opens the dashboard (no admin preference saved yet) it follows their current public choice.
 */
export const ADMIN_THEME_KEY = "vanta-admin-theme";

export const parsePref = (v: unknown): ThemePref => (v === "dark" || v === "light" ? v : "system");
export const resolveTheme = (pref: ThemePref, systemDark: boolean): ResolvedTheme => (pref === "system" ? (systemDark ? "dark" : "light") : pref);

type ReadStore = Pick<Storage, "getItem">;
type WriteStore = Pick<Storage, "setItem">;
export function readPref(store: ReadStore | null | undefined, key: string = THEME_KEY, fallbackKey?: string): ThemePref {
  try {
    const own = store?.getItem(key);
    if (own === "dark" || own === "light" || own === "system") return own;
    return fallbackKey ? parsePref(store?.getItem(fallbackKey)) : "system";
  } catch { return "system"; }
}
export function writePref(store: WriteStore | null | undefined, pref: ThemePref, key: string = THEME_KEY): boolean {
  try { store?.setItem(key, pref); return true; } catch { return false; }
}

/**
 * Runs in <head> before first paint so the right theme is applied without a flash.
 * Keep in sync with resolveTheme (a test evaluates this script against both).
 */
const initScript = (key: string, fallbackKey?: string) => `(function(){try{var p=localStorage.getItem("${key}");${fallbackKey ? `if(p!=="dark"&&p!=="light"&&p!=="system")p=localStorage.getItem("${fallbackKey}");` : ""}if(p!=="dark"&&p!=="light")p="system";var d=window.matchMedia("(prefers-color-scheme: dark)").matches;var t=p==="system"?(d?"dark":"light"):p;var r=document.documentElement;r.setAttribute("data-theme",t);r.setAttribute("data-theme-pref",p);r.style.colorScheme=t;}catch(e){}})();`;
export const THEME_INIT_SCRIPT = initScript(THEME_KEY);
/** Same script for the admin area: reads the admin preference (falling back to the public one on first visit). */
export const ADMIN_THEME_INIT_SCRIPT = initScript(ADMIN_THEME_KEY, THEME_KEY);
