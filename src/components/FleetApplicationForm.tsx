"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { FIELDS, LIMITS, STATE_SUGGESTIONS, hasErrors, sanitize, validate, type FleetErrors, type FleetField, type FleetInput } from "@/lib/fleet/validation";

const EMPTY: FleetInput = { firstName: "", lastName: "", phone: "", email: "", vehicleMake: "", vehicleModel: "", city: "", state: "", zipCode: "", message: "" };
type Status = { kind: "idle" } | { kind: "sending" } | { kind: "ok" } | { kind: "error"; message: string };

const newToken = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`);

export default function FleetApplicationForm() {
  const [values, setValues] = useState<FleetInput>(EMPTY);
  const [errors, setErrors] = useState<FleetErrors>({});
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const token = useRef<string>("");
  const startedAt = useRef<number>(0);
  const sending = useRef(false); // synchronous guard: a state update is too late to stop a fast double click
  const okRef = useRef<HTMLDivElement>(null);

  useEffect(() => { token.current = newToken(); startedAt.current = Date.now(); }, []);
  useEffect(() => { if (status.kind === "ok") okRef.current?.focus(); }, [status.kind]);

  const set = (k: FleetField, v: string) => setValues((s) => ({ ...s, [k]: v }));
  const blur = (k: FleetField) => {
    const e = validate(sanitize(values))[k];
    setErrors((s) => { const n = { ...s }; if (e) n[k] = e; else delete n[k]; return n; });
  };

  async function onSubmit(ev: React.FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    if (sending.current) return;
    const data = sanitize(values as unknown as Record<string, unknown>);
    const found = validate(data);
    setErrors(found);
    if (hasErrors(found)) {
      const first = FIELDS.find((f) => found[f]);
      if (first) document.getElementById(`fa-${first}`)?.focus();
      setStatus({ kind: "error", message: "Please check the highlighted fields." });
      return;
    }
    sending.current = true;
    setStatus({ kind: "sending" });
    const form = ev.currentTarget;
    try {
      const res = await fetch("/api/fleet-applications", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...data, submissionId: token.current, startedAt: startedAt.current, website: (form.elements.namedItem("website") as HTMLInputElement | null)?.value ?? "" }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string; fields?: FleetErrors };
      if (res.ok) { setValues(EMPTY); setErrors({}); setStatus({ kind: "ok" }); return; }
      if (json.fields) setErrors(json.fields);
      // Entered values are kept so the applicant can fix the problem and send again (the same submission id keeps a retry from creating a duplicate).
      setStatus({ kind: "error", message: json.error ?? "Something went wrong. Please try again." });
    } catch {
      setStatus({ kind: "error", message: "Could not reach the server. Check your connection and try again; your details are still here." });
    } finally {
      sending.current = false;
    }
  }

  if (status.kind === "ok") {
    return (
      <div className="notice notice--ok" role="status" tabIndex={-1} ref={okRef}>
        <strong>Application received.</strong> Thank you for your interest in joining the Vanta fleet. Our team will review your application and contact you by phone or email about the next steps. Submitting an application does not guarantee acceptance.
        <p style={{ marginTop: "1rem" }}>
          <button type="button" className="btn btn--ghost" onClick={() => { token.current = newToken(); startedAt.current = Date.now(); setStatus({ kind: "idle" }); }}>Submit another application</button>{" "}
          <Link href="/" className="btn btn--ghost">Back to home</Link>
        </p>
      </div>
    );
  }

  const busy = status.kind === "sending";
  const field = (k: FleetField, label: string, o: { required?: boolean; type?: string; auto?: string; max: number; hint?: string; list?: string; inputMode?: "tel" | "email" | "text" | "numeric"; full?: boolean; placeholder?: string }) => (
    <div className={`field${o.full ? " full" : ""}`}>
      <label htmlFor={`fa-${k}`}>{label}{o.required ? <span aria-hidden="true"> *</span> : <span className="muted"> (optional)</span>}</label>
      <input id={`fa-${k}`} name={k} type={o.type ?? "text"} value={values[k]} maxLength={o.max} autoComplete={o.auto} inputMode={o.inputMode} list={o.list} placeholder={o.placeholder}
        required={o.required} aria-required={o.required || undefined} aria-invalid={errors[k] ? true : undefined} aria-describedby={[errors[k] && `fa-${k}-err`, o.hint && `fa-${k}-hint`].filter(Boolean).join(" ") || undefined}
        onChange={(e) => set(k, e.target.value)} onBlur={() => blur(k)} disabled={busy} />
      {o.hint && <span id={`fa-${k}-hint`} className="muted" style={{ fontSize: ".9rem" }}>{o.hint}</span>}
      {errors[k] && <span id={`fa-${k}-err`} className="field__error">{errors[k]}</span>}
    </div>
  );

  return (
    <form onSubmit={onSubmit} noValidate className="form-grid fleet-form" aria-describedby="fa-status">
      {field("firstName", "First name", { required: true, auto: "given-name", max: LIMITS.name })}
      {field("lastName", "Last name", { required: true, auto: "family-name", max: LIMITS.name })}
      {field("phone", "Phone number", { required: true, type: "tel", auto: "tel", inputMode: "tel", max: LIMITS.phone, placeholder: "(555) 555-5555" })}
      {field("email", "Email address", { required: true, type: "email", auto: "email", inputMode: "email", max: LIMITS.email })}
      {field("vehicleMake", "Vehicle make", { required: true, max: LIMITS.vehicle, placeholder: "e.g. Cadillac" })}
      {field("vehicleModel", "Vehicle model", { required: true, max: LIMITS.vehicle, placeholder: "e.g. Escalade" })}
      {field("city", "City", { required: true, auto: "address-level2", max: LIMITS.city, hint: "Where you are based." })}
      {field("state", "State", { required: true, auto: "address-level1", max: LIMITS.state, list: "fa-states", hint: "For example MD or Maryland." })}
      <datalist id="fa-states">{STATE_SUGGESTIONS.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}</datalist>
      {field("zipCode", "ZIP code", { auto: "postal-code", max: LIMITS.zip })}
      <div className="field full">
        <label htmlFor="fa-message">Additional information<span className="muted"> (optional)</span></label>
        <textarea id="fa-message" name="message" rows={5} maxLength={LIMITS.message} value={values.message} onChange={(e) => set("message", e.target.value)} onBlur={() => blur("message")} disabled={busy} aria-describedby="fa-message-hint" />
        <span id="fa-message-hint" className="muted" style={{ fontSize: ".9rem" }}>Tell us about your experience, your vehicle, or your availability. {values.message.length}/{LIMITS.message}</span>
      </div>
      <div className="hp" aria-hidden="true">
        <label htmlFor="fa-website">Leave this field empty</label>
        <input id="fa-website" name="website" tabIndex={-1} autoComplete="off" />
      </div>
      <p className="muted full" style={{ fontSize: ".95rem" }}>
        By applying you agree that Vanta may contact you about your application, as described in our <Link href="/privacy-policy" style={{ textDecoration: "underline" }}>Privacy Policy</Link> and <Link href="/terms" style={{ textDecoration: "underline" }}>Terms &amp; Conditions</Link>. Submitting an application does not guarantee acceptance.
      </p>
      <div className="full">
        <button className="btn btn--primary" type="submit" disabled={busy} aria-busy={busy}>{busy ? "Sending…" : "Apply to Join Our Fleet"}</button>
        <div id="fa-status" role="status" aria-live="polite">{status.kind === "error" && <div className="notice notice--error" role="alert">{status.message}</div>}</div>
      </div>
    </form>
  );
}
