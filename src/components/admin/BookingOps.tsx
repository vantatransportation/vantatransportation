"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { postJson } from "./util";
import type { PartnerOption } from "@/lib/partners";

interface Props {
  id: string;
  status: string;
  fulfilmentMode: string;
  /** Stable id of the partner saved on this booking (null when none, or for older bookings that only have a typed name). */
  partnerId: string | null;
  /** The free-text name older bookings were saved with, before partners were records. Shown only when there is no partnerId. */
  partnerName: string | null;
  /** Active partners, plus this booking's own partner if it was deactivated since (flagged inactive). */
  partnerOptions: PartnerOption[];
  hasMeetGreet: boolean;
  meetGreetStatus: string | null;
  waitingIncluded: number;
  waitingRateApproved: boolean;
}
const PAY = ["none", "pending", "invoiced", "paid", "waived"];

export default function BookingOps(p: Props) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState("");
  const [mode, setMode] = useState(p.fulfilmentMode);
  const [partnerId, setPartnerId] = useState(p.partnerId ?? "");
  const [partnerError, setPartnerError] = useState("");
  const chosen = p.partnerOptions.find((o) => o.id === partnerId);
  const legacyOnly = !p.partnerId && p.fulfilmentMode === "partner" && Boolean(p.partnerName);

  /** Fulfilment is sent as controlled state (not FormData) so the partner id is always exactly what the dropdown shows. The server re-validates everything. */
  async function saveFulfilment(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setMsg(null);
    if (mode === "partner" && !partnerId) { setPartnerError("Select an affiliate / partner before saving."); return; }
    setPartnerError(""); setBusy("fulfilment");
    const { ok, data } = await postJson("/api/admin/bookings/ops", { id: p.id, action: "fulfilment", mode, ...(mode === "partner" ? { partnerId } : {}) });
    setBusy("");
    if (!ok) {
      if (data.field === "partnerId") setPartnerError(String(data.error ?? "Choose a valid partner."));
      return setMsg({ kind: "error", text: String(data.error ?? "Could not save.") });
    }
    setMsg({ kind: "ok", text: "Saved." });
    router.refresh();
  }

  async function run(action: string, e: React.FormEvent<HTMLFormElement>, confirmText?: string) {
    e.preventDefault();
    if (confirmText && !window.confirm(confirmText)) return;
    const fd = Object.fromEntries(new FormData(e.currentTarget).entries());
    setBusy(action); setMsg(null);
    const { ok, data } = await postJson("/api/admin/bookings/ops", { id: p.id, action, ...fd });
    setBusy("");
    setMsg(ok ? { kind: "ok", text: "Saved." } : { kind: "error", text: String(data.error ?? "Could not save.") });
    if (ok) router.refresh();
  }

  return (
    <div className="panel">
      <h3>Operations</h3>
      <p className="muted">These record amounts and statuses only. Nothing here charges a payment method.</p>
      <div role="status" aria-live="polite">{msg && <div className={`notice notice--${msg.kind}`}>{msg.text}</div>}</div>

      <form onSubmit={saveFulfilment} className="form-grid" aria-label="Fulfilment">
        <h4 className="full">Fulfilment</h4>
        <div className="field"><label htmlFor="f-mode">Who is fulfilling this trip</label>
          <select id="f-mode" name="mode" value={mode} onChange={(e) => { setMode(e.target.value); setPartnerError(""); }}><option value="review">Needs staff review</option><option value="vanta">Vanta</option><option value="partner">Approved partner / affiliate</option></select></div>
        {mode === "partner" && (
          <div className="field">
            <label htmlFor="f-partner">Select Affiliate / Partner <span aria-hidden="true">*</span></label>
            <select id="f-partner" name="partnerId" value={partnerId} required aria-required="true" aria-invalid={partnerError ? true : undefined} aria-describedby="f-partner-help" onChange={(e) => { setPartnerId(e.target.value); setPartnerError(""); }}>
              <option value="">{p.partnerOptions.length ? "Choose a partner…" : "No active partners"}</option>
              {p.partnerOptions.map((o) => <option key={o.id} value={o.id}>{o.name}{o.active ? "" : " (inactive)"}</option>)}
            </select>
            {partnerError && <span className="field__error" role="alert">{partnerError}</span>}
            <span id="f-partner-help" className="help muted">
              {p.partnerOptions.length === 0 ? <>No active partners yet. Add one under <Link href="/admin/partners" style={{ textDecoration: "underline" }}>Affiliates &amp; Partners</Link>.</>
                : chosen && !chosen.active ? `${chosen.name} is inactive: it stays on this booking's history but cannot be assigned to other bookings.`
                : legacyOnly ? `This booking was saved with the typed name "${p.partnerName}" before partners were records. Choose the matching partner to link it.`
                : "Only active partners are listed."}
            </span>
          </div>
        )}
        <div className="full"><button className="btn btn--ghost btn-sm" disabled={busy === "fulfilment"}>{busy === "fulfilment" ? "Saving…" : "Save fulfilment"}</button></div>
      </form>

      {p.hasMeetGreet && (
        <form onSubmit={(e) => run("meet_greet", e)} className="form-grid" aria-label="Meet and Greet">
          <h4 className="full">Airport Meet &amp; Greet</h4>
          <div className="field"><label htmlFor="mg-status">Status</label>
            <select id="mg-status" name="status" defaultValue={p.meetGreetStatus ?? "requested"}><option value="requested">Requested (not confirmed)</option><option value="confirmed">Confirmed by Vanta</option><option value="declined">Declined</option></select></div>
          <div className="full"><button className="btn btn--ghost btn-sm" disabled={busy === "meet_greet"}>Save Meet &amp; Greet</button></div>
        </form>
      )}

      <form onSubmit={(e) => run("waiting", e)} className="form-grid" aria-label="Waiting time">
        <h4 className="full">Waiting time</h4>
        <div className="field"><label htmlFor="w-min">Minutes the driver waited</label><input id="w-min" name="minutesWaited" type="number" min={0} required /><span className="help muted">{p.waitingIncluded} minutes are included.{p.waitingRateApproved ? "" : " No waiting rate is approved yet, so enter any charge manually."}</span></div>
        <div className="field"><label htmlFor="w-charge">Charge override ($, optional)</label><input id="w-charge" name="chargeDollars" type="number" min={0} step="0.01" /></div>
        <div className="field"><label htmlFor="w-pay">Payment status</label><select id="w-pay" name="chargeStatus" defaultValue="">{[""].concat(PAY).map((s) => <option key={s} value={s}>{s || "Automatic"}</option>)}</select></div>
        <div className="full"><button className="btn btn--ghost btn-sm" disabled={busy === "waiting"}>Record waiting time</button></div>
      </form>

      {p.status !== "no_show" && (
        <form onSubmit={(e) => run("no_show", e, "Mark this booking as a no-show? The customer will be emailed.")} className="form-grid" aria-label="No-show">
          <h4 className="full">Mark as no-show</h4>
          <div className="field full"><label htmlFor="n-reason">Reason (required)</label><textarea id="n-reason" name="reason" required /></div>
          <div className="field"><label htmlFor="n-charge">Charge ($, optional)</label><input id="n-charge" name="chargeDollars" type="number" min={0} step="0.01" /></div>
          <div className="field"><label htmlFor="n-pay">Payment status</label><select id="n-pay" name="chargeStatus" defaultValue="none">{PAY.map((s) => <option key={s}>{s}</option>)}</select></div>
          <div className="full"><button className="btn btn--ghost btn-sm" disabled={busy === "no_show"}>Mark as no-show</button></div>
        </form>
      )}
    </div>
  );
}
