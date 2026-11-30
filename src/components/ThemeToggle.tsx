"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { readPref, resolveTheme, THEME_KEY, writePref, type ThemePref } from "@/lib/theme";

const CHANGE = "vanta:theme-change";
const OPTIONS: { value: ThemePref; label: string; icon: string }[] = [{ value: "dark", label: "Dark", icon: "☾" }, { value: "light", label: "Light", icon: "☀" }, { value: "system", label: "System", icon: "◐" }];

export function applyTheme(pref: ThemePref) {
  const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const t = resolveTheme(pref, dark);
  const r = document.documentElement;
  r.setAttribute("data-theme", t); r.setAttribute("data-theme-pref", pref); r.style.colorScheme = t;
}

/**
 * Three-way theme selector (Dark, Light, System). System follows the operating system and updates live.
 * The public site uses the default storage key; the admin dashboard passes its own `storageKey`, so the two preferences are
 * independent (the same component and persistence, not a second theme system). `compact` shows icons only (mobile admin bar).
 */
export default function ThemeToggle({ className = "", storageKey = THEME_KEY, fallbackKey, compact = false }: { className?: string; storageKey?: string; fallbackKey?: string; compact?: boolean }) {
  const read = useCallback(() => readPref(localStorage, storageKey, fallbackKey), [storageKey, fallbackKey]);
  const subscribe = useCallback((cb: () => void) => {
    const onStorage = (e: StorageEvent) => { if (e.key === storageKey || e.key === null) { applyTheme(read()); cb(); } };
    window.addEventListener(CHANGE, cb); window.addEventListener("storage", onStorage);
    return () => { window.removeEventListener(CHANGE, cb); window.removeEventListener("storage", onStorage); };
  }, [storageKey, read]);
  const pref = useSyncExternalStore(subscribe, read, () => "system" as ThemePref);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => { if (read() === "system") applyTheme("system"); };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [read]);
  function choose(p: ThemePref) { writePref(localStorage, p, storageKey); applyTheme(p); window.dispatchEvent(new Event(CHANGE)); }
  return (
    <div className={`theme-toggle${compact ? " theme-toggle--compact" : ""} ${className}`} role="radiogroup" aria-label="Colour theme">
      {OPTIONS.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={pref === o.value} aria-label={compact ? `${o.label} theme` : undefined} title={compact ? `${o.label} theme` : undefined} className={pref === o.value ? "is-on" : ""} onClick={() => choose(o.value)}>
          {compact ? <span aria-hidden="true">{o.icon}</span> : <>{pref === o.value && <span aria-hidden="true">✓ </span>}{o.label}</>}
        </button>
      ))}
    </div>
  );
}
