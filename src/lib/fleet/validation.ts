/**
 * Fleet application: field rules shared by the browser form and the server route. Pure (no React, Next or server-only),
 * so the same limits are enforced in both places and are covered by tests. The server is always the authority.
 */

export const STATUSES = ["new", "reviewing", "contacted", "accepted", "rejected", "archived"] as const;
export type FleetStatus = (typeof STATUSES)[number];
export const isFleetStatus = (v: unknown): v is FleetStatus => typeof v === "string" && (STATUSES as readonly string[]).includes(v);
export const STATUS_LABELS: Record<FleetStatus, string> = { new: "New", reviewing: "Reviewing", contacted: "Contacted", accepted: "Accepted", rejected: "Rejected", archived: "Archived" };

export const LIMITS = { name: 60, phone: 30, email: 254, vehicle: 60, city: 80, state: 50, zip: 12, message: 2000, notes: 4000 } as const;

export const FIELDS = ["firstName", "lastName", "phone", "email", "vehicleMake", "vehicleModel", "city", "state", "zipCode", "message"] as const;
export type FleetField = (typeof FIELDS)[number];
export type FleetInput = Record<FleetField, string>;
export type FleetErrors = Partial<Record<FleetField, string>>;

/** Strips control characters, collapses runs of spaces/tabs and trims. `multiline` keeps line breaks (for the message). */
export function tidy(value: unknown, max: number, multiline = false): string {
  if (typeof value !== "string") return "";
  // eslint-disable-next-line no-control-regex
  let s = value.replace(multiline ? /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g : /[\u0000-\u001F\u007F]/g, multiline ? "" : " ");
  s = multiline ? s.replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n") : s.replace(/\s+/g, " ");
  return s.trim().slice(0, max);
}

export const EMAIL_PATTERN = /^[^\s@,;<>()]+@[^\s@,;<>()]+\.[^\s@,;<>()]{2,}$/;
const NAME_RE = /^[\p{L}\p{M}][\p{L}\p{M} '.\-]*$/u;                  // letters, spaces, apostrophe, dot, hyphen
const PLACE_RE = /^[\p{L}\p{M}][\p{L}\p{M} '.\-]*$/u;
const VEHICLE_RE = /^[\p{L}\p{N}][\p{L}\p{N} '.\-\/&+]*$/u;           // "F-150", "Mercedes-Benz", "S-Class", "Q7"
const PHONE_CHARS_RE = /^[+\d\s().\-]+$/;
const ZIP_RE = /^[A-Za-z0-9][A-Za-z0-9 \-]{1,10}[A-Za-z0-9]$/;

export const phoneDigitCount = (p: string) => p.replace(/\D/g, "").length;

const US_STATES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia",
  FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana",
  ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska",
  NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma",
  OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont",
  VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};
/** Suggestions for the State field (a free-text input with a datalist, so non-US or unusual values are never blocked). */
export const STATE_SUGGESTIONS = Object.entries(US_STATES).map(([code, name]) => ({ code, name }));
const NAME_TO_CODE = new Map(Object.entries(US_STATES).map(([c, n]) => [n.toLowerCase(), c]));

/** "md" / "Maryland" -> "MD"; anything else is kept as typed (trimmed). */
export function normalizeState(raw: string): string {
  const s = raw.trim();
  const up = s.toUpperCase();
  if (US_STATES[up]) return up;
  return NAME_TO_CODE.get(s.toLowerCase()) ?? s;
}

/** Cleans every field the same way on client and server, without validating. */
export function sanitize(raw: Record<string, unknown>): FleetInput {
  return {
    firstName: tidy(raw.firstName, LIMITS.name),
    lastName: tidy(raw.lastName, LIMITS.name),
    phone: tidy(raw.phone, LIMITS.phone),
    email: tidy(raw.email, LIMITS.email).toLowerCase(),
    vehicleMake: tidy(raw.vehicleMake, LIMITS.vehicle),
    vehicleModel: tidy(raw.vehicleModel, LIMITS.vehicle),
    city: tidy(raw.city, LIMITS.city),
    state: normalizeState(tidy(raw.state, LIMITS.state)),
    zipCode: tidy(raw.zipCode, LIMITS.zip).toUpperCase(),
    message: tidy(raw.message, LIMITS.message, true),
  };
}

export function validate(input: FleetInput): FleetErrors {
  const e: FleetErrors = {};
  if (!input.firstName) e.firstName = "Enter your first name.";
  else if (!NAME_RE.test(input.firstName)) e.firstName = "Use letters only (spaces, hyphens and apostrophes are fine).";
  if (!input.lastName) e.lastName = "Enter your last name.";
  else if (!NAME_RE.test(input.lastName)) e.lastName = "Use letters only (spaces, hyphens and apostrophes are fine).";

  if (!input.phone) e.phone = "Enter a phone number we can reach you on.";
  else if (!PHONE_CHARS_RE.test(input.phone) || phoneDigitCount(input.phone) < 10 || phoneDigitCount(input.phone) > 15) e.phone = "Enter a valid phone number (10 to 15 digits).";

  if (!input.email) e.email = "Enter your email address.";
  else if (!EMAIL_PATTERN.test(input.email)) e.email = "Enter a valid email address.";

  if (!input.vehicleMake) e.vehicleMake = "Enter your vehicle make (for example Cadillac).";
  else if (!VEHICLE_RE.test(input.vehicleMake)) e.vehicleMake = "Enter a valid vehicle make.";
  if (!input.vehicleModel) e.vehicleModel = "Enter your vehicle model (for example Escalade).";
  else if (!VEHICLE_RE.test(input.vehicleModel)) e.vehicleModel = "Enter a valid vehicle model.";

  if (!input.city) e.city = "Enter the city you are based in.";
  else if (input.city.length < 2 || !PLACE_RE.test(input.city)) e.city = "Enter a valid city name.";
  if (!input.state) e.state = "Enter your state.";
  else if (input.state.length < 2 || !PLACE_RE.test(input.state)) e.state = "Enter a valid state (for example MD or Maryland).";

  if (input.zipCode && !ZIP_RE.test(input.zipCode)) e.zipCode = "Enter a valid ZIP code or leave it blank.";
  return e;
}

export const hasErrors = (e: FleetErrors) => Object.keys(e).length > 0;

/** Applicant first name for emails: letters only, so nothing odd is ever interpolated into a greeting. */
export const displayName = (i: Pick<FleetInput, "firstName" | "lastName">) => `${i.firstName} ${i.lastName}`.trim();

/** Where an applicant is based, as one readable line. */
export const locationLine = (i: Pick<FleetInput, "city" | "state" | "zipCode">) => `${i.city}, ${i.state}${i.zipCode ? ` ${i.zipCode}` : ""}`;

/** A well-formed submission token: a UUID generated by the browser per form load (or a short random string). */
export const isSubmissionToken = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9-]{16,64}$/.test(v);
