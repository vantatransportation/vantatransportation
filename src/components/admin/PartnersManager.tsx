"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import ConfirmDialog from "./ConfirmDialog";
import { fmtDate, postJson } from "./util";
import { hasPartnerErrors, PARTNER_LIMITS, sanitizePartner, validatePartner, nameKey, type PartnerErrors, type PartnerRow } from "@/lib/partners";

type Filter = "all" | "active" | "inactive";
type Msg = { kind: "ok" | "error"; text: string } | null;

/** Add / edit / activate / deactivate partners. Every change is a checked server operation (/api/admin/partners); this component only calls it. */
export default function PartnersManager({ rows, counts, tz, error }: { rows: PartnerRow[]; counts: Record<string, number>; tz: string; error?: string | null }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [editing, setEditing] = useState<PartnerRow | "new" | null>(null);
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const [errors, setErrors] = useState<PartnerErrors>({});
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false); // blocks a second submit before React re-renders (double click / Enter twice)
  const [confirmOff, setConfirmOff] = useState<PartnerRow | null>(null);

  const shown = useMemo(() => {
    const term = q.trim().toLowerCase();
    return rows.filter((r) => (filter === "all" || (filter === "active") === r.is_active) && (!term || r.name.toLowerCase().includes(term) || (r.notes ?? "").toLowerCase().includes(term)));
  }, [rows, q, filter]);

  if (error) return <div className="notice notice--error" role="alert">{error}</div>;

  function open(target: PartnerRow | "new") {
    setEditing(target); setErrors({}); setMsg(null);
    setName(target === "new" ? "" : target.name); setNotes(target === "new" ? "" : target.notes ?? "");
  }
  const close = () => { setEditing(null); setErrors({}); };

  async function call(body: Record<string, unknown>) {
    if (inFlight.current) return null;
    inFlight.current = true; setBusy(true); setMsg(null);
    const res = await postJson("/api/admin/partners", body);
    inFlight.current = false; setBusy(false);
    return res;
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const input = sanitizePartner({ name, notes });
    const local = validatePartner(input);
    // Friendly early duplicate hint; the server (and a unique index) is the authority.
    const dup = rows.some((r) => (editing === "new" || r.id !== (editing as PartnerRow)?.id) && nameKey(r.name) === nameKey(input.name));
    if (dup) local.name = "A partner with that name already exists.";
    setErrors(local);
    if (hasPartnerErrors(local)) return;
    const res = await call(editing === "new" ? { action: "create", ...input } : { action: "update", id: (editing as PartnerRow).id, ...input });
    if (!res) return;
    if (!res.ok) {
      const f = res.data.fields as PartnerErrors | undefined;
      if (f) setErrors(f); else if (res.data.field === "name") setErrors({ name: String(res.data.error) });
      return setMsg({ kind: "error", text: String(res.data.error ?? "Could not save the partner.") });
    }
    setMsg({ kind: "ok", text: editing === "new" ? `${input.name} was added and is active.` : `${input.name} was updated.` });
    close(); router.refresh();
  }

  async function setActive(r: PartnerRow, active: boolean) {
    const res = await call({ action: "set_active", id: r.id, active });
    setConfirmOff(null);
    if (!res) return;
    if (!res.ok) return setMsg({ kind: "error", text: String(res.data.error ?? "Could not change the status.") });
    setMsg({ kind: "ok", text: active ? `${r.name} is active again and can be assigned to bookings.` : `${r.name} was deactivated. It stays on its past bookings but can no longer be assigned.` });
    router.refresh();
  }

  const pill = (r: PartnerRow) => <span className={`pill ${r.is_active ? "pill--ok" : ""}`}>{r.is_active ? "Active" : "Inactive"}</span>;
  const actions = (r: PartnerRow) => (
    <div className="row-actions">
      <button type="button" className="btn btn--ghost btn-sm" disabled={busy} onClick={() => open(r)} aria-label={`Edit ${r.name}`}>Edit</button>
      {r.is_active
        ? <button type="button" className="btn btn--ghost btn-sm" disabled={busy} onClick={() => setConfirmOff(r)} aria-label={`Deactivate ${r.name}`}>Deactivate</button>
        : <button type="button" className="btn btn--ghost btn-sm" disabled={busy} onClick={() => setActive(r, true)} aria-label={`Activate ${r.name}`}>Activate</button>}
    </div>
  );
  const bookings = (r: PartnerRow) => counts[r.id] ?? 0;

  return (
    <div>
      <div role="status" aria-live="polite">{msg && <div className={`notice notice--${msg.kind}`}>{msg.text}</div>}</div>

      {editing && (
        <form className="panel" onSubmit={save} noValidate aria-label={editing === "new" ? "Add partner" : "Edit partner"} style={{ marginTop: "1rem" }}>
          <h3>{editing === "new" ? "Add affiliate / partner" : `Edit ${editing.name}`}</h3>
          <div className="form-grid">
            <div className="field full">
              <label htmlFor="pt-name">Partner / affiliate name <span aria-hidden="true">*</span></label>
              <input id="pt-name" value={name} maxLength={PARTNER_LIMITS.nameMax} required aria-required="true" aria-invalid={errors.name ? true : undefined} aria-describedby={errors.name ? "pt-name-err" : undefined} onChange={(e) => { setName(e.target.value); setErrors((x) => ({ ...x, name: undefined })); }} autoFocus />
              {errors.name && <span id="pt-name-err" className="field__error" role="alert">{errors.name}</span>}
            </div>
            <div className="field full">
              <label htmlFor="pt-notes">Internal notes (optional)</label>
              <textarea id="pt-notes" value={notes} maxLength={PARTNER_LIMITS.notes} rows={4} aria-invalid={errors.notes ? true : undefined} onChange={(e) => setNotes(e.target.value)} />
              <span className="help muted">Only staff see this. It is never shown to customers or drivers.</span>
              {errors.notes && <span className="field__error" role="alert">{errors.notes}</span>}
            </div>
            <div className="full" style={{ display: "flex", gap: ".75rem", flexWrap: "wrap" }}>
              <button type="submit" className="btn btn--primary btn-sm" disabled={busy}>{busy ? "Saving…" : editing === "new" ? "Add partner" : "Save changes"}</button>
              <button type="button" className="btn btn--ghost btn-sm" disabled={busy} onClick={close}>Cancel</button>
            </div>
          </div>
        </form>
      )}

      <div className="toolbar" style={{ marginTop: "1rem" }}>
        <input className="grow" type="search" aria-label="Search partners by name or notes" placeholder="Search partners" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="Filter by status" value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
          <option value="all">All partners</option><option value="active">Active only</option><option value="inactive">Inactive only</option>
        </select>
        <span className="muted" role="status">{shown.length} of {rows.length}</span>
        <button type="button" className="btn btn--primary btn-sm" disabled={busy || editing === "new"} onClick={() => open("new")}>Add partner</button>
      </div>

      {shown.length === 0 ? (
        <div className="panel" role="status">{rows.length === 0 ? "No affiliates or partners yet. Add your first approved partner so it can be chosen when a booking is fulfilled by a partner." : "No partners match your search or filter."}</div>
      ) : (
        <>
          <div className="tbl-wrap fa-table">
            <table className="tbl">
              <thead><tr><th>Name</th><th>Status</th><th>Notes</th><th>Bookings</th><th>Updated</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id}>
                    <td><strong>{r.name}</strong></td>
                    <td>{pill(r)}</td>
                    <td style={{ maxWidth: 360, overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>{r.notes ? (r.notes.length > 140 ? `${r.notes.slice(0, 140)}…` : r.notes) : <span className="muted">—</span>}</td>
                    <td>{bookings(r)}</td>
                    <td>{fmtDate(r.updated_at, tz)}</td>
                    <td>{actions(r)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="fa-cards" aria-label="Affiliates and partners">
            {shown.map((r) => (
              <li key={r.id} className="panel">
                <div className="fa-cards__top"><strong>{r.name}</strong>{pill(r)}</div>
                <dl className="kv">
                  {r.notes && <><dt>Notes</dt><dd style={{ whiteSpace: "pre-wrap" }}>{r.notes}</dd></>}
                  <dt>Bookings</dt><dd>{bookings(r)}</dd>
                  <dt>Updated</dt><dd>{fmtDate(r.updated_at, tz)}</dd>
                </dl>
                {actions(r)}
              </li>
            ))}
          </ul>
        </>
      )}

      <ConfirmDialog open={confirmOff !== null} title={`Deactivate ${confirmOff?.name ?? "partner"}?`} confirmLabel="Deactivate" danger busy={busy} onCancel={() => setConfirmOff(null)} onConfirm={() => confirmOff && setActive(confirmOff, false)}>
        <p>It will no longer appear in the fulfilment dropdown for new assignments.{confirmOff && bookings(confirmOff) > 0 ? ` The ${bookings(confirmOff)} booking${bookings(confirmOff) === 1 ? "" : "s"} already assigned to it keep ${bookings(confirmOff) === 1 ? "its" : "their"} partner and name.` : " Existing bookings are not affected."} You can activate it again at any time.</p>
      </ConfirmDialog>
    </div>
  );
}
