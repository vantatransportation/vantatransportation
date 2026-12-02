/**
 * Affiliates & Partners: field rules shared by the admin form and the server route. Pure (no React, Next or server-only), so the same
 * limits are enforced in both places and are covered by tests. The server is always the authority.
 */

export const PARTNER_LIMITS = { nameMin: 2, nameMax: 120, notes: 2000 } as const;

export interface PartnerRow { id: string; name: string; notes: string | null; is_active: boolean; created_at: string; updated_at: string }
/** What the fulfilment dropdown needs for one partner. `active` is false only for the booking's CURRENT partner after it was deactivated. */
export interface PartnerOption { id: string; name: string; active: boolean }

/** Strips control characters, collapses runs of whitespace and trims (names are single-line). */
export function tidyName(v: unknown): string {
  if (typeof v !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, PARTNER_LIMITS.nameMax);
}

/** Notes keep line breaks; control characters are removed. */
export function tidyNotes(v: unknown): string {
  if (typeof v !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").replace(/\r\n?/g, "\n").trim().slice(0, PARTNER_LIMITS.notes);
}

/** The duplicate key: case-insensitive, whitespace-collapsed. Mirrors the unique index partners_name_unique in migration 0019. */
export const nameKey = (name: string): string => name.replace(/\s+/g, " ").trim().toLowerCase();

export interface PartnerInput { name: string; notes: string | null }
export type PartnerErrors = Partial<Record<"name" | "notes", string>>;

export function sanitizePartner(raw: Record<string, unknown>): PartnerInput {
  const notes = tidyNotes(raw.notes);
  return { name: tidyName(raw.name), notes: notes || null };
}

export function validatePartner(i: PartnerInput): PartnerErrors {
  const e: PartnerErrors = {};
  if (!i.name) e.name = "Enter the partner or affiliate name.";
  else if (i.name.length < PARTNER_LIMITS.nameMin) e.name = `The name must be at least ${PARTNER_LIMITS.nameMin} characters.`;
  else if (!/[\p{L}\p{N}]/u.test(i.name)) e.name = "The name must contain letters or numbers.";
  if (i.notes && i.notes.length > PARTNER_LIMITS.notes) e.notes = `Notes can be at most ${PARTNER_LIMITS.notes} characters.`;
  return e;
}
export const hasPartnerErrors = (e: PartnerErrors) => Object.keys(e).length > 0;

export const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/**
 * May this partner be put on a booking? Only an active partner may be newly assigned. The one exception is a booking that ALREADY
 * points at this partner: re-saving it must not fail just because the partner was deactivated later (history is preserved).
 */
export function canAssignPartner(partner: { id: string; is_active: boolean } | null | undefined, currentPartnerId: string | null | undefined): boolean {
  if (!partner) return false;
  return partner.is_active || partner.id === currentPartnerId;
}

/**
 * Options for the "Select Affiliate / Partner" dropdown: every ACTIVE partner (alphabetical), plus the booking's current partner when it
 * has since been deactivated, flagged inactive so it stays visible and selected but is never offered to any other booking.
 */
export function partnerOptions(all: { id: string; name: string; is_active: boolean }[], currentPartnerId: string | null): PartnerOption[] {
  const byName = (a: PartnerOption, b: PartnerOption) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  const out = all.filter((p) => p.is_active).map((p) => ({ id: p.id, name: p.name, active: true })).sort(byName);
  const current = currentPartnerId ? all.find((p) => p.id === currentPartnerId) : undefined;
  if (current && !current.is_active) out.push({ id: current.id, name: current.name, active: false });
  return out;
}

/** How a booking's fulfilment is shown in the admin: Vanta / Needs staff review / Approved partner with the partner's name. */
export function fulfilmentSummary(b: { fulfilment_mode?: string | null; partner_name?: string | null }, partner: { name: string; is_active: boolean } | null): { text: string; inactive: boolean; legacy: boolean } {
  if (b.fulfilment_mode === "vanta") return { text: "Vanta", inactive: false, legacy: false };
  if (b.fulfilment_mode !== "partner") return { text: "Needs staff review", inactive: false, legacy: false };
  if (partner) return { text: `Approved partner: ${partner.name}`, inactive: !partner.is_active, legacy: false };
  // Booked as a partner trip before partners were records: only the typed name exists.
  return { text: b.partner_name ? `Approved partner: ${b.partner_name}` : "Approved partner", inactive: false, legacy: Boolean(b.partner_name) };
}
