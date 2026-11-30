"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { fmtDate } from "./util";
import { STATUSES, STATUS_LABELS, type FleetStatus } from "@/lib/fleet/validation";

export interface FleetRow { id: string; first_name: string; last_name: string; phone: string; email: string; vehicle_make: string; vehicle_model: string; city: string; state: string; status: FleetStatus; created_at: string }

export const statusPill = (s: string) => (s === "accepted" ? "pill--ok" : s === "rejected" ? "pill--bad" : s === "new" || s === "reviewing" ? "pill--warn" : "");

const digits = (s: string) => s.replace(/\D/g, "");

export default function FleetApplicationsList({ rows, tz, error }: { rows: FleetRow[]; tz: string; error?: string | null }) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"" | "active" | FleetStatus>("active");
  const [newestFirst, setNewestFirst] = useState(true);

  const shown = useMemo(() => {
    const term = q.trim().toLowerCase();
    const td = digits(term);
    const out = rows.filter((r) => {
      if (status === "active" ? r.status === "archived" : status && r.status !== status) return false;
      if (!term) return true;
      return `${r.first_name} ${r.last_name}`.toLowerCase().includes(term) || r.email.toLowerCase().includes(term) || (td.length >= 3 && digits(r.phone).includes(td));
    });
    return out.sort((a, b) => (newestFirst ? -1 : 1) * (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
  }, [rows, q, status, newestFirst]);

  if (error) return <div className="notice notice--error" role="alert">{error}</div>;

  return (
    <div>
      <div className="toolbar">
        <input className="grow" type="search" aria-label="Search applications by name, email or phone" placeholder="Search name, email or phone" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
          <option value="active">All except archived</option>
          <option value="">All, including archived</option>
          {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
        </select>
        <select aria-label="Sort order" value={newestFirst ? "new" : "old"} onChange={(e) => setNewestFirst(e.target.value === "new")}>
          <option value="new">Newest first</option><option value="old">Oldest first</option>
        </select>
        <span className="muted" role="status">{shown.length} of {rows.length}</span>
      </div>

      {shown.length === 0 ? (
        <div className="panel" role="status">{rows.length === 0 ? "No fleet applications yet. They appear here as soon as someone applies from the Join Our Fleet page." : "No applications match your search or filter."}</div>
      ) : (
        <>
          <div className="tbl-wrap fa-table">
            <table className="tbl">
              <thead><tr><th>Applicant</th><th>Phone</th><th>Email</th><th>Vehicle</th><th>Location</th><th>Status</th><th>Submitted</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id}>
                    <td><strong>{r.first_name} {r.last_name}</strong></td>
                    <td><a href={`tel:${r.phone.replace(/[^\d+]/g, "")}`}>{r.phone}</a></td>
                    <td style={{ wordBreak: "break-all" }}><a href={`mailto:${r.email}`}>{r.email}</a></td>
                    <td>{r.vehicle_make} {r.vehicle_model}</td>
                    <td>{r.city}, {r.state}</td>
                    <td><span className={`pill ${statusPill(r.status)}`}>{STATUS_LABELS[r.status] ?? r.status}</span></td>
                    <td>{fmtDate(r.created_at, tz)}</td>
                    <td><Link className="btn btn--ghost btn-sm" href={`/admin/fleet-applications/${r.id}`} aria-label={`Open application from ${r.first_name} ${r.last_name}`}>Open</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="fa-cards" aria-label="Fleet applications">
            {shown.map((r) => (
              <li key={r.id} className="panel">
                <div className="fa-cards__top"><strong>{r.first_name} {r.last_name}</strong><span className={`pill ${statusPill(r.status)}`}>{STATUS_LABELS[r.status] ?? r.status}</span></div>
                <dl className="kv">
                  <dt>Vehicle</dt><dd>{r.vehicle_make} {r.vehicle_model}</dd>
                  <dt>Location</dt><dd>{r.city}, {r.state}</dd>
                  <dt>Phone</dt><dd><a href={`tel:${r.phone.replace(/[^\d+]/g, "")}`}>{r.phone}</a></dd>
                  <dt>Email</dt><dd><a href={`mailto:${r.email}`}>{r.email}</a></dd>
                  <dt>Submitted</dt><dd>{fmtDate(r.created_at, tz)}</dd>
                </dl>
                <Link className="btn btn--ghost btn-sm" href={`/admin/fleet-applications/${r.id}`}>Open application</Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
