"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import ConfirmDialog from "./ConfirmDialog";
import { fmtDate, postJson } from "./util";
import { statusPill } from "./FleetApplicationsList";
import { STATUSES, STATUS_LABELS, type FleetStatus } from "@/lib/fleet/validation";

export interface FleetDetail {
  id: string; first_name: string; last_name: string; phone: string; email: string; vehicle_make: string; vehicle_model: string; city: string; state: string;
  zip_code: string | null; message: string | null; status: FleetStatus; admin_notes: string | null; created_at: string; updated_at: string; status_changed_at: string | null;
}
export interface EmailLog { id: string; event: string; status: string; attempts: number; error: string | null; last_attempt_at: string | null; to: string | null }

const EVENT_LABEL: Record<string, string> = { "fleet.applied": "Notification", "fleet.accepted": "Acceptance email", "fleet.rejected": "Rejection email" };

async function copy(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch {
    try { const t = document.createElement("textarea"); t.value = text; t.setAttribute("readonly", ""); t.style.position = "fixed"; t.style.opacity = "0"; document.body.appendChild(t); t.select(); const ok = document.execCommand("copy"); t.remove(); return ok; } catch { return false; }
  }
}

export default function FleetApplicationDetail({ app, logs, tz }: { app: FleetDetail; logs: EmailLog[]; tz: string }) {
  const router = useRouter();
  const [status, setStatus] = useState<FleetStatus>(app.status);
  const [notes, setNotes] = useState(app.admin_notes ?? "");
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<FleetStatus | null>(null);
  const [copied, setCopied] = useState("");

  const name = `${app.first_name} ${app.last_name}`;
  const emailsOnChange = (s: FleetStatus) => s === "accepted" || s === "rejected";

  async function applyStatus(next: FleetStatus) {
    setBusy("status"); setMsg(null);
    const { ok, data } = await postJson("/api/admin/fleet-applications", { id: app.id, status: next });
    setBusy(null); setConfirm(null);
    if (!ok) { setMsg({ kind: "error", text: String(data.error ?? "Could not change the status.") }); return; }
    setStatus(next);
    setMsg({ kind: "ok", text: data.changed === false ? "Status unchanged." : data.emailEvent ? `Status saved. The ${next} email was sent or queued; check Email delivery below.` : "Status saved." });
    router.refresh();
  }
  function onChangeStatus() {
    if (status === app.status) return;
    if (emailsOnChange(status) || status === "archived") setConfirm(status); else void applyStatus(status);
  }
  async function saveNotes() {
    setBusy("notes"); setMsg(null);
    const { ok, data } = await postJson("/api/admin/fleet-applications", { id: app.id, notes });
    setBusy(null);
    setMsg(ok ? { kind: "ok", text: "Notes saved." } : { kind: "error", text: String(data.error ?? "Could not save the notes.") });
    if (ok) router.refresh();
  }
  async function retry(id: string) {
    setBusy(id); setMsg(null);
    const { data } = await postJson("/api/admin/notifications/retry", { id });
    setBusy(null);
    setMsg({ kind: data.ok ? "ok" : "error", text: String(data.message ?? "") });
    router.refresh();
  }
  async function doCopy(label: string, text: string) {
    const ok = await copy(text);
    setCopied(ok ? `${label} copied` : "Copy failed: select the text and copy it manually");
    setTimeout(() => setCopied(""), 2500);
  }

  const location = `${app.city}, ${app.state}${app.zip_code ? ` ${app.zip_code}` : ""}`;
  const all = `${name}\n${app.phone}\n${app.email}\n${app.vehicle_make} ${app.vehicle_model}\n${location}`;

  return (
    <>
      <div className="twocol">
        <div className="panel">
          <h3>Application <span className={`pill ${statusPill(app.status)}`} style={{ marginLeft: ".5rem" }}>{STATUS_LABELS[app.status]}</span></h3>
          <dl className="kv">
            <dt>Name</dt><dd>{name}</dd>
            <dt>Phone</dt><dd><a href={`tel:${app.phone.replace(/[^\d+]/g, "")}`}>{app.phone}</a></dd>
            <dt>Email</dt><dd><a href={`mailto:${app.email}`}>{app.email}</a></dd>
            <dt>Vehicle make</dt><dd>{app.vehicle_make}</dd>
            <dt>Vehicle model</dt><dd>{app.vehicle_model}</dd>
            <dt>City</dt><dd>{app.city}</dd>
            <dt>State</dt><dd>{app.state}</dd>
            <dt>ZIP code</dt><dd>{app.zip_code || <span className="muted">Not provided</span>}</dd>
            <dt>Submitted</dt><dd>{fmtDate(app.created_at, tz)}</dd>
            {app.status_changed_at && <><dt>Status changed</dt><dd>{fmtDate(app.status_changed_at, tz)}</dd></>}
          </dl>
          <h3 style={{ marginTop: "1.25rem" }}>Message from the applicant</h3>
          <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{app.message || <span className="muted">No additional information provided.</span>}</p>
          <div className="toolbar" style={{ marginTop: "1rem" }}>
            <a className="btn btn--primary btn-sm" href={`tel:${app.phone.replace(/[^\d+]/g, "")}`}>Call</a>
            <a className="btn btn--ghost btn-sm" href={`mailto:${app.email}`}>Email</a>
            <button type="button" className="btn btn--ghost btn-sm" onClick={() => doCopy("Phone", app.phone)}>Copy phone</button>
            <button type="button" className="btn btn--ghost btn-sm" onClick={() => doCopy("Email", app.email)}>Copy email</button>
            <button type="button" className="btn btn--ghost btn-sm" onClick={() => doCopy("Contact details", all)}>Copy all</button>
            <span className="muted" role="status" aria-live="polite">{copied}</span>
          </div>
        </div>

        <div>
          <div className="panel">
            <h3>Status</h3>
            <div className="toolbar">
              <select aria-label="Application status" value={status} onChange={(e) => setStatus(e.target.value as FleetStatus)}>
                {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
              </select>
              <button type="button" className="btn btn--primary btn-sm" disabled={busy === "status" || status === app.status} onClick={onChangeStatus}>{busy === "status" ? "Saving…" : "Update status"}</button>
              {app.status !== "archived" && <button type="button" className="btn btn--ghost btn-sm" disabled={busy !== null} onClick={() => setConfirm("archived")}>Archive</button>}
              {app.status === "archived" && <button type="button" className="btn btn--ghost btn-sm" disabled={busy !== null} onClick={() => void applyStatus("new")}>Restore</button>}
            </div>
            <p className="help muted" style={{ fontSize: ".9rem" }}>Accepting or rejecting emails the applicant once. Accepting does not create a driver account, assign rides or give dashboard access; onboarding is a separate step under Drivers.</p>
            {msg && <div className={`notice notice--${msg.kind}`} role={msg.kind === "error" ? "alert" : "status"}>{msg.text}</div>}
          </div>

          <div className="panel">
            <h3>Internal notes</h3>
            <label className="sr-only" htmlFor="fa-notes">Internal admin notes</label>
            <textarea id="fa-notes" value={notes} maxLength={4000} rows={5} onChange={(e) => setNotes(e.target.value)} style={{ width: "100%", background: "var(--black)", color: "var(--white)", border: "1px solid var(--dark-grey)", padding: ".6rem .8rem", font: "inherit" }} />
            <p className="help muted" style={{ fontSize: ".9rem" }}>Only administrators can see these notes. They are never shown to the applicant.</p>
            <button type="button" className="btn btn--primary btn-sm" disabled={busy === "notes" || notes === (app.admin_notes ?? "")} onClick={saveNotes}>{busy === "notes" ? "Saving…" : "Save notes"}</button>
          </div>

          <div className="panel">
            <h3>Email delivery</h3>
            {logs.length === 0 ? <p className="muted">No email records for this application.</p> : (
              <ul className="fa-logs">
                {logs.map((l) => (
                  <li key={l.id}>
                    <div><strong>{EVENT_LABEL[l.event] ?? l.event}</strong> <span className="muted">to {l.to ?? "Vanta admin address"}</span></div>
                    <div><span className={`pill ${l.status === "sent" ? "pill--ok" : l.status === "failed" ? "pill--bad" : "pill--warn"}`}>{l.status}</span> <span className="muted">{l.attempts} attempt{l.attempts === 1 ? "" : "s"}{l.last_attempt_at ? ` · ${fmtDate(l.last_attempt_at, tz)}` : ""}</span></div>
                    {l.error && <div className="muted" style={{ overflowWrap: "anywhere" }}>{l.error}</div>}
                    {l.status !== "sent" && <button type="button" className="btn btn--ghost btn-sm" disabled={busy === l.id} onClick={() => retry(l.id)}>{busy === l.id ? "Retrying…" : "Retry"}</button>}
                  </li>
                ))}
              </ul>
            )}
            <p className="help muted" style={{ fontSize: ".9rem" }}>A failed or skipped email never affects the saved application. Skipped means email is not configured.</p>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirm !== null} busy={busy === "status"} danger={confirm === "rejected" || confirm === "archived"} title={confirm === "archived" ? "Archive this application?" : confirm === "accepted" ? "Accept this application?" : "Reject this application?"}
        confirmLabel={confirm === "archived" ? "Archive" : confirm === "accepted" ? "Accept and email applicant" : "Reject and email applicant"}
        onCancel={() => { setConfirm(null); setStatus(app.status); }} onConfirm={() => confirm && void applyStatus(confirm)}
      >
        {confirm === "archived" ? <p>{name}&rsquo;s application will be hidden from the default list. Nothing is deleted and you can restore it later.</p>
          : <p>{confirm === "accepted" ? "An acceptance" : "A rejection"} email will be sent to {app.email}. It is sent once per application, so changing the status back and forth will not email again. This does not create a driver account or assign any rides.</p>}
      </ConfirmDialog>
    </>
  );
}
