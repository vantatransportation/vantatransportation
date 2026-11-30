// Admin theme: its own persisted preference that never touches the public site's preference.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { ADMIN_THEME_INIT_SCRIPT, ADMIN_THEME_KEY, THEME_INIT_SCRIPT, THEME_KEY, readPref, writePref } from "../src/lib/theme.ts";

const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }; };

test("the admin preference is stored under its own key and never changes the public one", () => {
  const s = store();
  writePref(s, "dark", THEME_KEY);
  assert.equal(writePref(s, "light", ADMIN_THEME_KEY), true);
  assert.equal(readPref(s, ADMIN_THEME_KEY), "light"); assert.equal(readPref(s), "dark");
  assert.notEqual(ADMIN_THEME_KEY, THEME_KEY);
});

test("first admin visit follows the public choice; after choosing, the admin choice wins and persists", () => {
  const s = store(); writePref(s, "dark", THEME_KEY);
  assert.equal(readPref(s, ADMIN_THEME_KEY, THEME_KEY), "dark");
  writePref(s, "system", ADMIN_THEME_KEY);
  assert.equal(readPref(s, ADMIN_THEME_KEY, THEME_KEY), "system", "an explicit System choice is honoured");
  writePref(s, "light", ADMIN_THEME_KEY);
  assert.equal(readPref(s, ADMIN_THEME_KEY, THEME_KEY), "light");
  assert.equal(readPref(s), "dark", "public preference untouched");
  assert.equal(readPref({ getItem() { throw new Error("blocked"); } }, ADMIN_THEME_KEY, THEME_KEY), "system");
});

function run(script: string, saved: Record<string, string>, osDark: boolean) {
  const attrs: Record<string, string> = {};
  const ctx = { localStorage: { getItem: (k: string) => saved[k] ?? null }, window: { matchMedia: () => ({ matches: osDark }) }, document: { documentElement: { setAttribute: (k: string, v: string) => (attrs[k] = v), style: {} as Record<string, string> } } };
  vm.runInNewContext(script, ctx); return attrs;
}

test("the pre-paint scripts apply the right theme without a flash, each from its own key", () => {
  assert.equal(run(ADMIN_THEME_INIT_SCRIPT, { [ADMIN_THEME_KEY]: "light", [THEME_KEY]: "dark" }, true)["data-theme"], "light");
  assert.equal(run(ADMIN_THEME_INIT_SCRIPT, { [THEME_KEY]: "dark" }, false)["data-theme"], "dark", "falls back to the public choice once");
  assert.equal(run(ADMIN_THEME_INIT_SCRIPT, {}, true)["data-theme"], "dark", "System follows the OS");
  assert.equal(run(THEME_INIT_SCRIPT, { [ADMIN_THEME_KEY]: "light", [THEME_KEY]: "dark" }, false)["data-theme"], "dark", "the public script ignores the admin key");
});

test("wiring: admin layout injects the admin script, the scope restores the public theme on leave, toggles use the admin key", () => {
  const layout = readFileSync("src/app/admin/layout.tsx", "utf8");
  assert.match(layout, /ADMIN_THEME_INIT_SCRIPT/); assert.match(layout, /AdminThemeScope/);
  const scope = readFileSync("src/components/admin/AdminThemeScope.tsx", "utf8");
  assert.match(scope, /return \(\) => applyTheme\(readPref\(localStorage, THEME_KEY\)\)/);
  const side = readFileSync("src/components/admin/AdminSidebar.tsx", "utf8");
  assert.equal((side.match(/storageKey=\{ADMIN_THEME_KEY\}/g) ?? []).length, 2, "desktop sidebar and mobile top bar both control the admin theme");
  assert.match(side, /compact/);
});
