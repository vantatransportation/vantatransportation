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

// ---------- Light / Dark / System across the whole admin area ----------
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { parsePref, resolveTheme } from "../src/lib/theme.ts";

const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : [p]; });

test("the existing switcher offers exactly Dark, Light and System and is the only theme control (no duplicate was added)", () => {
  const toggle = readFileSync("src/components/ThemeToggle.tsx", "utf8");
  assert.deepEqual([...toggle.matchAll(/value: "(\w+)", label: "(\w+)"/g)].map((m) => `${m[1]}:${m[2]}`), ["dark:Dark", "light:Light", "system:System"]);
  const controls = walk("src").filter((f) => /\.tsx$/.test(f) && /role="radiogroup"[^>]*Colour theme/.test(readFileSync(f, "utf8")));
  assert.deepEqual(controls, [join("src", "components", "ThemeToggle.tsx")], "one theme control component in the whole project");
});

test("every admin route (login and all panel pages) inherits the one admin layout that applies the admin theme", () => {
  const pages = walk("src/app/admin").filter((f) => /page\.tsx$/.test(f));
  assert.ok(pages.length >= 15 && pages.some((f) => f.includes("login")) && pages.some((f) => f.includes("partners")), `${pages.length} admin pages found`);
  for (const f of pages) assert.ok(f.startsWith(join("src", "app", "admin")), f); // anything under app/admin renders inside app/admin/layout.tsx
  const layout = readFileSync("src/app/admin/layout.tsx", "utf8");
  assert.match(layout, /ADMIN_THEME_INIT_SCRIPT/); assert.match(layout, /<AdminThemeScope \/>/); assert.match(layout, /\{children\}/);
  assert.match(readFileSync("src/app/admin/(panel)/layout.tsx", "utf8"), /<AdminSidebar/, "the control lives in the sidebar for every panel page");
});

test("choosing Light, Dark or System persists across navigation and reloads; System follows the device, both ways", () => {
  const s = store();
  for (const pref of ["light", "dark", "system"] as const) {
    writePref(s, pref, ADMIN_THEME_KEY);
    for (const osDark of [true, false]) {
      // each 'route load' runs the pre-paint script against what was saved
      const a = run(ADMIN_THEME_INIT_SCRIPT, { [ADMIN_THEME_KEY]: s.getItem(ADMIN_THEME_KEY) ?? "" }, osDark);
      assert.equal(a["data-theme"], resolveTheme(parsePref(pref), osDark), `${pref} / OS dark=${osDark}`);
      assert.equal(a["data-theme-pref"], pref);
    }
  }
  const toggle = readFileSync("src/components/ThemeToggle.tsx", "utf8");
  assert.match(toggle, /addEventListener\("change", onChange\)/, "System re-applies live when the device switches");
  assert.match(toggle, /addEventListener\("storage"/, "another tab's choice is picked up");
});

test("the admin theme never leaks into the public site, and only admin code reads the admin key", () => {
  const users = walk("src").filter((f) => /\.(ts|tsx)$/.test(f) && readFileSync(f, "utf8").includes("ADMIN_THEME_KEY")).map((f) => f.replaceAll("\\", "/")).sort();
  assert.deepEqual(users, ["src/components/admin/AdminSidebar.tsx", "src/components/admin/AdminThemeScope.tsx", "src/lib/theme.ts"]);
  assert.doesNotMatch(readFileSync("src/app/layout.tsx", "utf8"), /ADMIN_THEME/, "the root layout (public site) uses the public key only");
  assert.doesNotMatch(readFileSync("src/app/(site)/layout.tsx", "utf8"), /ADMIN_THEME/);
});

test("admin screens are readable in both themes: colours come from theme tokens, never hard-coded", () => {
  const tsx = walk("src/components/admin").concat(walk("src/app/admin")).filter((f) => f.endsWith(".tsx"));
  for (const f of tsx) {
    const hits = [...readFileSync(f, "utf8").matchAll(/["'`]#[0-9a-fA-F]{3,8}\b|var\(--[\w-]+,\s*#/g)].map((m) => m[0]);
    assert.deepEqual(hits, [], `${f} hard-codes a colour (use a var(--token) so Light and Dark both work)`);
  }
  const css = readFileSync("src/app/admin/admin.css", "utf8");
  const hex = new Set([...css.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0].toLowerCase()));
  assert.deepEqual([...hex], ["#fff"], "only white text on a solid red hover / on photos remains");
  assert.doesNotMatch(readFileSync("src/components/admin/BarChart.tsx", "utf8"), /fill="#/, "chart bars follow the theme");
  const partners = readFileSync("src/components/admin/PartnersManager.tsx", "utf8") + readFileSync("src/components/admin/BookingOps.tsx", "utf8");
  assert.doesNotMatch(partners, /#[0-9a-fA-F]{3,6}\b|rgba?\(/, "the new partner UI uses tokens and existing classes only");
});
