/**
 * The exact wording a customer agrees to. Pure (no server-only imports): the browser shows it, the server stores it with the booking
 * (bookings.charge_consent_text, bookings.card_consent_text) so there is a record of what was agreed, and the tests check it.
 *
 * Two consents exist:
 *  1. AUTO-CHARGE (current): given at card setup, at booking. It authorizes Vanta to charge the saved card ONCE, for the final amount of THIS booking
 *     (including the add-ons the customer selected), automatically when an administrator approves the booking, without the customer returning to the
 *     site. It is a one-time charge per booking, never a subscription. The booking total is shown in the wording; the cancellation and refund terms stay
 *     those published in the Terms of Service (linked, not restated, so this text can never contradict them).
 *  2. CHARGE CONFIRMATION (fallback and recovery): "I confirm this booking and authorize ... to charge my saved card now". Used on the customer's own
 *     booking page for bookings saved before the auto-charge wording existed, and to recover a payment the bank declined or wants authenticated.
 *
 * A booking is charged automatically on approval ONLY if it carries a charge_consent_version equal to AUTO_CHARGE_CONSENT_VERSION.
 */
export const AUTO_CHARGE_CONSENT_VERSION = "auto-charge-v1";
export const TERMS_CANCELLATION_PATH = "/terms#cancellation";

/** The authorization text. `amountLabel` is the booking total as displayed (for example "$185.00"); without it the wording says "the total shown". */
export const autoChargeConsentText = (amountLabel?: string | null) =>
  "I authorize Vanta Transportation to securely save this card with Stripe and, once Vanta approves this booking, to automatically charge it once for the final " +
  `amount of this booking${amountLabel ? ` (${amountLabel})` : " (the total shown)"}, including any add-ons I selected (such as Meet & Greet or child seats), without me needing to return to the website. ` +
  "This is a one-time charge for this booking, not a subscription. Nothing is charged now and no funds are held until Vanta approves. " +
  "If my bank declines the charge or needs me to verify it, Vanta will notify me and I can pay another way. " +
  "The Terms of Service, including the cancellation, change and refund terms, apply.";

/** Legacy wording (cards saved before auto-charge existed). Kept so old records stay readable and so the old confirm-on-the-booking-page flow still has its text. */
export const CARD_SAVE_CONSENT_TEXT =
  "I authorize Vanta Transportation to securely save this card with Stripe for this booking only. Nothing is charged and no funds are held now. " +
  "If Vanta approves my booking, I will be asked to confirm it before the saved card is charged the total shown.";

export const CARD_CHARGE_CONSENT_VERSION = "v1";
export const cardChargeConsentText = (amountLabel: string) =>
  `I confirm this booking and authorize Vanta Transportation to charge my saved card ${amountLabel} now.`;
