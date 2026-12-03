"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * "Enable Browser Notifications" (native Web Push). Permission is requested only when the admin clicks the button.
 * Browsers deliver pushes through their own push service (Google/Mozilla/Apple); this app uses no third-party notification platform.
 */
interface Device { id: string; hash: string; userAgent: string | null; createdAt: string; lastSeenAt: string }
interface Status { configured: boolean; publicKey: string | null; devices: Device[]; setupNeeded?: boolean }

const sha256Hex = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))).map((b) => b.toString(16).padStart(2, "0")).join("");
const keyBytes = (b64u: string) => { const pad = "=".repeat((4 - (b64u.length % 4)) % 4); const raw = atob((b64u + pad).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(raw, (c) => c.charCodeAt(0)); };
const supported = () => typeof window !== "undefined" && window.isSecureContext && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const sameKey = (a: ArrayBuffer | null | undefined, b: Uint8Array) => !!a && new Uint8Array(a).length === b.length && new Uint8Array(a).every((v, i) => v === b[i]);
const post = async (url: string, method: string, body?: unknown) => {
  try { const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }); return { ok: r.ok, data: (await r.json().catch(() => ({}))) as Record<string, unknown> }; }
  catch { return { ok: false, data: { error: "Network error. Check your connection and try again." } as Record<string, unknown> }; }
};

export default function PushSettings() {
  const [status, setStatus] = useState<Status | null>(null);
  const [perm, setPerm] = useState<NotificationPermission | "unsupported">("default");
  const [thisHash, setThisHash] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    setPerm(supported() ? Notification.permission : "unsupported");
    try {
      const r = await fetch("/api/admin/push/status", { cache: "no-store" });
      if (r.status === 401) { setMsg("Your session expired. Sign in again."); return; }
      setStatus((await r.json()) as Status);
    } catch { setMsg("Could not check the status. Check your connection."); }
    if (supported()) {
      try { const reg = await navigator.serviceWorker.getRegistration("/"); const sub = await reg?.pushManager.getSubscription(); setThisHash(sub ? await sha256Hex(sub.endpoint) : null); } catch { setThisHash(null); }
    }
  }, []);
  useEffect(() => { const t = setTimeout(() => void load(), 0); return () => clearTimeout(t); }, [load]);

  const registered = !!thisHash && !!status?.devices.some((d) => d.hash === thisHash);

  async function enable() {
    if (!status?.publicKey) return;
    setBusy(true); setMsg("");
    try {
      const permission = await Notification.requestPermission(); // only ever called from this click
      setPerm(permission);
      if (permission !== "granted") { setMsg(permission === "denied" ? "Notifications are blocked for this site. Allow them in your browser's site settings (the lock icon beside the address), then try again." : "Permission was not granted."); return; }
      await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
      const reg = await navigator.serviceWorker.ready;
      const key = keyBytes(status.publicKey);
      let sub = await reg.pushManager.getSubscription();
      if (sub && !sameKey(sub.options.applicationServerKey, key)) { await sub.unsubscribe(); sub = null; } // server key changed: resubscribe
      sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key as BufferSource });
      const res = await post("/api/admin/push/subscribe", "POST", { subscription: sub.toJSON(), userAgent: navigator.userAgent });
      if (!res.ok) { setMsg(String(res.data.error ?? "Could not save the subscription.")); return; }
      setMsg("Browser notifications are on for this device.");
    } catch { setMsg("This browser could not create a push subscription. Try another browser, or check that the site is opened over https."); }
    finally { setBusy(false); await load(); }
  }

  async function disable() {
    setBusy(true); setMsg("");
    try {
      const reg = await navigator.serviceWorker.getRegistration("/"); const sub = await reg?.pushManager.getSubscription();
      if (sub) { const endpoint = sub.endpoint; await sub.unsubscribe(); await post("/api/admin/push/subscribe", "DELETE", { endpoint }); }
      setMsg("Browser notifications are off for this device.");
    } catch { setMsg("Could not turn notifications off here."); }
    finally { setBusy(false); await load(); }
  }

  async function refresh() { // re-saves this device's subscription (use after the browser or the server key changed)
    setBusy(true); setMsg("");
    try {
      const reg = await navigator.serviceWorker.getRegistration("/"); const sub = await reg?.pushManager.getSubscription();
      if (!sub) { setMsg("This device is not subscribed."); return; }
      const res = await post("/api/admin/push/subscribe", "POST", { subscription: sub.toJSON(), userAgent: navigator.userAgent });
      setMsg(res.ok ? "Subscription refreshed." : String(res.data.error ?? "Could not refresh."));
    } catch { setMsg("Could not refresh."); }
    finally { setBusy(false); await load(); }
  }

  async function sendTest() {
    setBusy(true); setMsg("");
    const res = await post("/api/admin/push/test", "POST");
    setMsg(res.ok ? "Test sent. It should appear within a few seconds." : String(res.data.error ?? (Number(res.data.failed) ? "The push service did not accept the test. Try Refresh, or turn it off and on again." : "No test was delivered.")));
    setBusy(false); await load();
  }

  async function removeDevice(id: string) { setBusy(true); await post("/api/admin/push/subscribe", "DELETE", { id }); setBusy(false); await load(); }

  let state: string;
  if (perm === "unsupported") state = "This browser or connection does not support push notifications. Use a current Chrome, Edge, Firefox or Safari over https. On iPhone/iPad, add the site to the Home Screen first.";
  else if (!status) state = "Checking status…";
  else if (!status.configured) state = "Push is not configured on the server yet (the three VAPID environment variables are missing or do not match).";
  else if (status.setupNeeded) state = "The push_subscriptions table is missing. Apply migration 0021 in Supabase.";
  else if (perm === "denied") state = "Blocked: notifications are denied for this site in this browser. Allow them in the browser's site settings, then press Enable.";
  else if (registered) state = "On for this device.";
  else state = "Off for this device.";

  return (
    <section aria-labelledby="push-h">
      <h2 id="push-h">Browser notifications</h2>
      <p className="adm-sub">Get a desktop or phone notification for every new booking request, website inquiry and quote request, even when the dashboard is closed. Messages are generic (no customer details) and open the right admin page when tapped. Your browser delivers them through its own push service, so the device must be on and online (messages wait up to 24 hours otherwise).</p>
      <p role="status"><strong>Status:</strong> {state}</p>
      {msg && <div className="banner" role="status">{msg}</div>}
      <div style={{ display: "flex", gap: ".6rem", flexWrap: "wrap", margin: ".75rem 0" }}>
        {!registered && <button type="button" className="btn btn--primary btn-sm" disabled={busy || perm === "unsupported" || !status?.configured || !!status?.setupNeeded} onClick={enable}>Enable Browser Notifications</button>}
        {registered && <><button type="button" className="btn btn--ghost btn-sm" disabled={busy} onClick={sendTest}>Send test notification</button><button type="button" className="btn btn--ghost btn-sm" disabled={busy} onClick={refresh}>Refresh subscription</button><button type="button" className="btn btn--ghost btn-sm" disabled={busy} onClick={disable}>Turn off on this device</button></>}
      </div>
      {!!status?.devices.length && (
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Your devices</th><th>Added</th><th /></tr></thead><tbody>
          {status.devices.map((d) => (
            <tr key={d.id}><td>{(d.userAgent ?? "Unknown browser").slice(0, 70)}{d.hash === thisHash ? " (this device)" : ""}</td><td>{new Date(d.createdAt).toLocaleDateString()}</td><td><button type="button" className="btn btn--ghost btn-sm" disabled={busy} onClick={() => removeDevice(d.id)}>Remove</button></td></tr>
          ))}
        </tbody></table></div>
      )}
    </section>
  );
}
