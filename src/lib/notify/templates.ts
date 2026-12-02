/**
 * Builds notification content. Callers decide which fields to pass; booking alerts deliberately omit
 * phone numbers, passenger instructions and emergency contacts (staff open the admin record for those).
 */
export type NotifyEvent =
  | "booking.created" | "lead.created" | "quote.created" | "quote.responded" | "quote.revised_sent" | "booking.status_changed" | "payment.paid" | "payment.needs_attention"
  | "booking.approved" | "booking.confirmed" | "booking.driver_assigned" | "booking.reassigned" | "booking.rescheduled" | "booking.rejected" | "driver.assigned" | "driver.unassigned"
  | "fleet.applied" | "fleet.accepted" | "fleet.rejected";

export interface EmailMessage {
  audience: "business" | "customer";
  to?: { email: string; name?: string };
  replyTo?: { email: string; name?: string };
  subject: string;
  heading: string;
  intro: string;
  /** Extra paragraphs after the intro. Line breaks inside a paragraph are kept. */
  body?: string[];
  fields: Record<string, string>;
  ctaLabel?: string;
  ctaUrl?: string;
  footnote?: string;
  /** Field label -> absolute URL. The field's value is rendered as a real hyperlink (used for the Tracking ID). */
  links?: Record<string, string>;
}
export interface AdminAlert { title: string; body: string; link: string }
export interface BuiltNotification { admin: AdminAlert | null; emails: EmailMessage[] }
type Data = Record<string, string | undefined>;

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const v = (d: Data, k: string) => d[k] ?? "";
const pick = (d: Data, keys: string[]) => Object.fromEntries(keys.filter((k) => d[k]).map((k) => [k, d[k]!]));
const withTracking = (d: Data): Data => (d._trackingId ? { ...d, "Tracking ID": d._trackingId } : d);
const customerTo = (d: Data) => (d._customerEmail ? { email: d._customerEmail, name: d._customerName } : undefined);
const driverTo = (d: Data) => (d._driverEmail ? { email: d._driverEmail, name: d._driverName } : undefined);
const STATUS_COPY: Record<string, { subject: string; intro: string }> = {
  confirmed: { subject: "Your Vanta booking is confirmed", intro: "Good news: your booking is now confirmed." },
  assigned: { subject: "A driver has been assigned to your booking", intro: "A driver or partner has been assigned to your booking." },
  cancelled: { subject: "Your Vanta booking was cancelled", intro: "Your booking has been cancelled. If you did not expect this, please contact us." },
  no_show: { subject: "Update on your Vanta booking", intro: "Your booking has been marked as a no-show because the passenger did not meet the driver at the confirmed pickup. Our no-show policy may apply. Please contact us if you have questions." },
};

/**
 * Every customer email that shows a Tracking ID gets that ID as a hyperlink straight to that ride, plus a "Track your ride" button when
 * the email has no other primary button (the approval email keeps "Pay online" as its button and links the ID instead).
 */
function linkTracking(built: BuiltNotification, d: Data): BuiltNotification {
  const url = d._trackUrl;
  if (!url || !/^https?:\/\//i.test(url)) return built;
  return {
    ...built,
    emails: built.emails.map((m) => {
      if (m.audience !== "customer" || !m.fields["Tracking ID"]) return m;
      return { ...m, links: { ...m.links, "Tracking ID": url }, ...(m.ctaUrl ? {} : { ctaLabel: "Track your ride", ctaUrl: url }) };
    }),
  };
}

export function buildNotification(event: NotifyEvent, d: Data): BuiltNotification {
  return linkTracking(buildNotificationBase(event, d), d);
}

function buildNotificationBase(event: NotifyEvent, d: Data): BuiltNotification {
  const id = d._id ?? "";
  switch (event) {
    case "booking.created": {
      const fields = pick(d, ["Reference", "Customer", "Email", "Pickup", "Stops", "Destination", "When", "Passengers", "Vehicle", "Trip type", "Trip fare", "Meet & Greet", "Child car seats", "Total", "Tier", "Fixed tier price (internal)", "Trip estimate (internal)", "Service region", "Needs staff review", "Requested extras", "Booking for", "Card on file"]);
      const cust: EmailMessage[] = d._customerEmail ? [{
        audience: "customer", to: customerTo(d), subject: `We received your booking request ${v(d, "Reference")}`,
        heading: "Booking request received",
        intro: "Thank you. This is a request, not a confirmed booking. Your card was saved securely and your request is now awaiting admin approval. Nothing has been charged and no funds are on hold. If we approve it, we will email you to review and confirm the booking; your saved card is charged only after you confirm, and your booking is confirmed once that payment is verified.",
        fields: pick(withTracking(d), ["Reference", "Tracking ID", "When", "Pickup", "Stops", "Destination", "Vehicle", "Passengers", "Tier", "Trip fare", "Meet & Greet", "Child car seats", "Total"]), // customer email: combined Trip fare, optional services, Total. Never the tier fee or any rate.
        footnote: "Keep your tracking ID private: anyone who has it can see this booking's progress. Requested services (such as airport Meet & Greet or child car seats) are not confirmed until we confirm them with you. This is a request, not a confirmed booking.",
        ...(d._trackUrl ? { ctaLabel: "Track your ride", ctaUrl: d._trackUrl } : {}),
      }] : [];
      return {
        admin: { title: "New booking request", body: `${v(d, "Reference")} was received. Open the dashboard to review.`, link: `/admin/bookings/${id}` },
        emails: [{ audience: "business", subject: `New booking request ${v(d, "Reference")}`, heading: "New booking request", intro: "A booking request was saved. Open the admin record for contact, passenger and emergency-contact details.", fields, ctaLabel: "Open booking", ctaUrl: d._adminUrl }, ...cust],
      };
    }
    case "lead.created":
      return {
        admin: { title: "New website inquiry", body: "A new contact inquiry was received. Open the dashboard to read it.", link: `/admin/leads/${id}` },
        emails: [{
          audience: "business", subject: `New inquiry from ${v(d, "Customer")}`, heading: "New website inquiry", intro: "Reply directly to this email to answer the customer.",
          fields: pick(d, ["Customer", "Email", "Phone", "Subject", "Message"]), replyTo: d.Email ? { email: d.Email, name: d.Customer } : undefined, ctaLabel: "Open inquiry", ctaUrl: d._adminUrl,
        }],
      };
    case "quote.created":
      return {
        admin: { title: "New quote request", body: "A customer asked for a custom quote. Open the dashboard to review.", link: `/admin/quotes/${id}` },
        emails: [{
          audience: "business", subject: `Quote request from ${v(d, "Customer")}`, heading: "New quote request", intro: "A quote request is not a confirmed booking.",
          fields: pick(d, ["Customer", "Email", "Phone", "Vehicle", "Pickup", "Destination", "When", "Service region", "Original quote", "Desired budget", "Message"]),
          replyTo: d.Email ? { email: d.Email, name: d.Customer } : undefined, ctaLabel: "Open quote request", ctaUrl: d._adminUrl,
        }],
      };
    case "quote.responded":
      return {
        admin: { title: `Quote ${v(d, "Response").toLowerCase()}`, body: "A customer responded to a revised quote. Open the dashboard to continue.", link: `/admin/quotes/${id}` },
        emails: [{ audience: "business", subject: `Customer ${v(d, "Response").toLowerCase()} the revised quote`, heading: `Quote ${v(d, "Response").toLowerCase()}`, intro: "The customer responded using their private quote link.", fields: pick(d, ["Customer", "Response", "Revised price"]), ctaLabel: "Open quote request", ctaUrl: d._adminUrl }],
      };
    case "quote.revised_sent":
      return {
        admin: null,
        emails: d._customerEmail ? [{
          audience: "customer", to: customerTo(d), subject: "Your custom quote from Vanta Transportation", heading: "Your custom quote is ready",
          intro: "We have prepared a custom quote for your trip. Review it and accept or decline using the secure link below. A quote is not a confirmed booking until we confirm it with you.",
          fields: pick(d, ["Revised price"]), ctaLabel: "Review your quote", ctaUrl: d.Link,
        }] : [],
      };
    case "payment.paid":
      return {
        admin: { title: d.Confirmed === "No" ? "Payment received: needs review" : "Payment received, booking confirmed", body: d.Confirmed === "No" ? `${v(d, "Reference")}: a verified payment arrived but the booking could not be confirmed automatically. Open the dashboard.` : `${v(d, "Reference")}: payment was verified by ${v(d, "Payment provider") || "the payment provider"} and the booking is confirmed.`, link: `/admin/bookings/${id}` },
        emails: [
          { audience: "business", subject: `Payment received ${v(d, "Reference")}`, heading: "Payment received", intro: d.Confirmed === "No" ? "The payment provider verified a payment, but this booking was not confirmed automatically (for example it was cancelled or declined in the meantime). Review it now. Nothing was refunded automatically." : "The payment provider verified this payment, so the booking is now confirmed and the customer has been sent a confirmation email.", fields: pick(d, ["Reference", "Payment provider", "Amount paid", "Payment type", "Tier", "Fixed tier price", "Trip estimate (internal)", "Meet & Greet", "Child car seats", "Payment status"]), ctaLabel: "Open booking", ctaUrl: d._adminUrl },
        ],
      };
    case "payment.needs_attention": {
      // An AUTOMATIC charge after approval did not go through. Says only what is true: it did not complete, nothing was charged, the booking is not confirmed yet,
      // and how to finish. It never claims the charge will succeed. The booking page is the customer's own private page (their tracking link).
      const ctaUrl = d["Booking page"];
      const auth = d._kind === "authentication_required";
      return {
        admin: null, // the admin in-app alert is written where the failure is recorded (saved-card.ts), once per attempt
        emails: d._customerEmail ? [{
          audience: "customer", to: customerTo(d), subject: `Action needed: payment for your Vanta booking (${v(d, "Reference")})`, heading: "Your payment needs your attention",
          intro: auth
            ? "Your booking was approved, but your bank needs you to verify the payment and cannot do that without you, so we could not complete it automatically. You have not been charged and your booking is not confirmed yet. Please open your booking page to complete the verification."
            : "Your booking was approved, but your card issuer did not accept the payment, so we could not complete it. You have not been charged and your booking is not confirmed yet. Please open your booking page to try again or use a different card.",
          fields: pick(withTracking(d), ["Reference", "Tracking ID", "Amount", "Card", "What happened"]),
          footnote: "Keep your tracking ID private: anyone who has it can open this booking. We never ask you to pay through a link in an email. If you need help, contact Vanta support.",
          ...(ctaUrl ? { ctaLabel: "Open your booking", ctaUrl } : {}),
        }] : [],
      };
    }
    case "booking.confirmed":
      return {
        admin: null,
        emails: d._customerEmail ? [{
          audience: "customer", to: customerTo(d), subject: `Your Vanta booking is confirmed (${v(d, "Reference")})`, heading: "Your booking is confirmed",
          // Sent only after Stripe/PayPal VERIFIED the payment (see recordPaid). The automatic-charge wording says exactly what happened: approved, then charged as authorized.
          intro: d._autoCharge
            ? "Thank you. Your booking was approved, your saved card was charged the amount below as you authorized when you booked, and Stripe has confirmed the payment, so your booking is now confirmed. We will email you your driver's details as soon as a driver is assigned. You can follow your ride with the tracking ID below."
            : "Thank you. You confirmed your booking, your payment was received and verified, and your booking is now confirmed. We will email you your driver's details as soon as a driver is assigned. You can follow your ride with the tracking ID below.",
          fields: pick(withTracking(d), ["Reference", "Tracking ID", "Driver", "Driver vehicle", "License plate", "Pickup", "Stops", "Destination", "When", "Vehicle", "Tier", "Amount paid", "Card charged", "Payment status", "Remaining online balance", "Vanta support phone"]),
          footnote: "Keep your tracking ID private: anyone who has it can see this booking's progress. For help with your ride, call Vanta support. We do not share driver or customer phone numbers; you can message your driver from the tracking page.",
          ...(d._trackUrl ? { ctaLabel: "Track your ride", ctaUrl: d._trackUrl } : {}),
        }] : [],
      };
    case "booking.approved": {
      // No payment link. The customer is sent to THEIR booking page (the tracker) to review the approved booking and explicitly confirm it.
      const ctaUrl = d["Booking page"];
      return {
        admin: null,
        emails: d._customerEmail ? [{
          audience: "customer", to: customerTo(d), subject: d._autoCharge ? `Your Vanta booking is approved (${v(d, "Reference")})` : `Your Vanta booking is approved: please confirm (${v(d, "Reference")})`, heading: "Your booking is approved",
          intro: d._autoCharge
            ? "Good news: your booking has been approved. As you authorized when you booked, we are now charging your saved card once for the final amount of this booking, including any add-ons you selected. You do not need to do anything. We will email you a payment confirmation once Stripe confirms the payment. If your bank declines the charge or needs you to verify it, we will tell you straight away, and your booking is not confirmed until the payment is confirmed."
            : "Good news: your booking has been approved. Nothing has been charged yet. Open your booking page to review the details and the total, then choose Confirm Booking & Authorize Charge. Your saved card is charged only when you confirm, and your booking is confirmed once that payment is verified.",
          fields: pick(withTracking(d), ["Reference", "Tracking ID", "When", "Pickup", "Destination", "Total", "Card on file"]),
          footnote: "Keep your tracking ID private: anyone who has it can open this booking. We never ask you to pay through a link in an email.",
          ...(ctaUrl ? { ctaLabel: d._autoCharge ? "View your booking" : "Review and confirm your booking", ctaUrl } : {}),
        }] : [],
      };
    }
    case "booking.driver_assigned":
      return {
        admin: null,
        emails: d._customerEmail ? [{
          audience: "customer", to: customerTo(d), subject: `Your driver has been assigned (${v(d, "Reference")})`, heading: "A driver has been assigned to your booking",
          intro: "Your booking is confirmed and a driver has now been assigned. Your driver's details are below; you can also follow your ride with the tracking ID.",
          fields: pick(withTracking(d), ["Reference", "Tracking ID", "When", "Pickup", "Destination", "Driver", "Driver vehicle", "License plate"]),
          footnote: "We do not share driver or customer phone numbers; you can message your driver from the tracking page.",
        }] : [],
      };
    case "booking.reassigned":
      return {
        admin: null,
        emails: d._customerEmail ? [{
          audience: "customer", to: customerTo(d), subject: `Your driver has changed (${v(d, "Reference")})`, heading: "Your driver has changed",
          intro: "A different driver has been assigned to your confirmed booking. Your pickup details have not changed.",
          fields: pick(d, ["Reference", "When", "Pickup", "Destination", "Driver", "Driver vehicle", "License plate"]),
        }] : [],
      };
    case "booking.rejected":
      return {
        admin: null,
        emails: d._customerEmail ? [{
          audience: "customer", to: customerTo(d), subject: `Update on your Vanta booking request (${v(d, "Reference")})`, heading: "We could not accept your booking request",
          intro: "Unfortunately we are unable to accept this booking request. Your card was not charged and no funds were held.",
          fields: pick(d, ["Reference", "When", "Pickup", "Destination", "Reason"]),
        }] : [],
      };
    case "booking.rescheduled": {
      const fields = pick(d, ["Reference", "Previous pickup time", "New pickup time", "Pickup", "Destination"]);
      return {
        admin: null,
        emails: [
          ...(d._customerEmail ? [{
            audience: "customer" as const, to: customerTo(d), subject: `Your pickup time has changed (${v(d, "Reference")})`, heading: "Your pickup time has changed",
            intro: "Your pickup time was changed and approved by our team. Your new pickup time is below.",
            fields: pick(withTracking(d), ["Reference", "Tracking ID", "Previous pickup time", "New pickup time", "Pickup", "Destination"]),
          }] : []),
          ...(d._driverEmail ? [{
            audience: "customer" as const, to: driverTo(d), subject: `Pickup time changed (${v(d, "Reference")})`, heading: "A pickup time was changed",
            intro: "An administrator approved a new pickup time for a trip assigned to you.",
            fields,
            ...(d._driverUrl ? { ctaLabel: "Open driver page", ctaUrl: d._driverUrl } : {}),
          }] : []),
        ],
      };
    }
    case "driver.assigned":
      return {
        admin: null,
        emails: d._driverEmail ? [{
          audience: "customer", to: driverTo(d), subject: `New trip assigned (${v(d, "Reference")})`, heading: "A trip has been assigned to you",
          intro: "You have been assigned to the trip below. Open the booking record for any further details.",
          fields: pick(d, ["Reference", "When", "Pickup", "Destination", "Passengers", "Luggage"]),
          ...(d._driverUrl ? { ctaLabel: "Open driver page", ctaUrl: d._driverUrl } : {}),
        }] : [],
      };
    case "driver.unassigned":
      return {
        admin: null,
        emails: d._driverEmail ? [{
          audience: "customer", to: driverTo(d), subject: `Trip no longer assigned to you (${v(d, "Reference")})`, heading: "A trip was removed from you",
          intro: "You are no longer assigned to the trip below. No action is needed.",
          fields: pick(d, ["Reference", "When"]),
        }] : [],
      };
    case "fleet.applied": {
      const first = d._firstName || "there";
      const name = v(d, "Applicant");
      return {
        // No applicant details in the alert: browser notifications can appear on a locked screen. Staff open the record.
        admin: { title: "New fleet application", body: "A new driver fleet application was received. Open the dashboard to review it.", link: `/admin/fleet-applications/${id}` },
        emails: [
          {
            audience: "business", subject: `New Vanta Fleet Application \u2014 ${name}`, heading: "New fleet application",
            intro: d._adminUrl ? "A driver fleet application was saved. Open it in the admin dashboard (sign-in required) to review it, add notes and change its status." : "A driver fleet application was saved. Sign in to the admin dashboard and open Fleet Applications to review it.",
            fields: pick(d, ["Applicant", "Phone", "Email", "Vehicle", "Location", "ZIP code", "Submitted"]),
            replyTo: d.Email ? { email: d.Email, name } : undefined, ctaLabel: "Open application", ctaUrl: d._adminUrl,
          },
          ...(d._customerEmail ? [{
            audience: "customer" as const, to: customerTo(d), subject: "We\u2019ve Received Your Vanta Fleet Application", heading: "We\u2019ve received your application",
            intro: `Hi ${first},`,
            body: [
              "Thank you for your interest in joining the Vanta Transportation fleet.",
              "We\u2019ve received your application, and our team will review the information you provided. We\u2019ll contact you by phone or email regarding the next steps.",
              "Please note that submitting an application does not guarantee acceptance into the Vanta fleet.",
              "Thank you for your interest in Vanta Transportation.",
              "Best regards,\nVanta Transportation Team",
            ],
            fields: {},
          }] : []),
        ],
      };
    }
    case "fleet.accepted":
    case "fleet.rejected": {
      const first = d._firstName || "there";
      if (!d._customerEmail) return { admin: null, emails: [] };
      const accepted = event === "fleet.accepted";
      return {
        admin: null,
        emails: [{
          audience: "customer", to: customerTo(d), subject: accepted ? "An update on your Vanta Fleet application" : "Your Vanta Fleet application", heading: accepted ? "Your application has been accepted" : "An update on your application",
          intro: `Hi ${first},`,
          body: accepted ? [
            "Thank you for applying to join the Vanta Transportation fleet. After reviewing your application, we are pleased to let you know that it has been accepted.",
            "Our team will contact you by phone or email about the next steps. Please note that acceptance of your application is not an activated driver account, and no rides are assigned until onboarding is completed with our team.",
            "Best regards,\nVanta Transportation Team",
          ] : [
            "Thank you for your interest in joining the Vanta Transportation fleet, and for the time you took to apply.",
            "After reviewing your application, we are unable to move forward with it at this time. We appreciate your interest in Vanta Transportation.",
            "Best regards,\nVanta Transportation Team",
          ],
          fields: {},
        }],
      };
    }
    case "booking.status_changed": {
      const copy = STATUS_COPY[d._status ?? ""] ?? { subject: `Your booking is now ${v(d, "Status")}`, intro: `The status of your booking is now: ${v(d, "Status")}.` };
      return {
        admin: null,
        emails: d._customerEmail ? [{ audience: "customer", to: customerTo(d), subject: `${copy.subject} (${v(d, "Reference")})`, heading: copy.subject, intro: copy.intro, fields: pick(d, ["Reference", "Status", "When", "Pickup", "Destination"]) }] : [],
      };
    }
  }
}

export function renderEmail(m: EmailMessage): { html: string; text: string } {
  const linkFor = (k: string) => { const u = m.links?.[k]; return u && /^https?:\/\//i.test(u) ? u : null; };
  const rows = Object.entries(m.fields).map(([k, val]) => { const u = linkFor(k); return `<tr><td style="padding:6px 12px 6px 0;color:#8a8f98;vertical-align:top;white-space:nowrap">${escapeHtml(k)}</td><td style="padding:6px 0;color:#14161a;white-space:pre-wrap">${u ? `<a href="${escapeHtml(u)}" style="color:#14161a;font-weight:bold;text-decoration:underline">${escapeHtml(val)}</a>` : escapeHtml(val)}</td></tr>`; }).join("");
  const safeUrl = m.ctaUrl && /^https?:\/\//i.test(m.ctaUrl) ? m.ctaUrl : null;
  const cta = safeUrl && m.ctaLabel ? `<p style="margin:24px 0"><a href="${escapeHtml(safeUrl)}" style="background:#14161a;color:#fff;padding:12px 22px;text-decoration:none;border-radius:4px;display:inline-block">${escapeHtml(m.ctaLabel)}</a></p>` : "";
  const html = `<!doctype html><html><body style="margin:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif"><div style="max-width:560px;margin:0 auto;padding:24px"><div style="background:#14161a;color:#fff;padding:18px 24px;letter-spacing:.2em;font-size:13px">VANTA TRANSPORTATION</div><div style="background:#fff;padding:24px"><h1 style="font-size:20px;margin:0 0 12px;color:#14161a">${escapeHtml(m.heading)}</h1><p style="color:#333;line-height:1.5">${escapeHtml(m.intro)}</p>${(m.body ?? []).map((p) => `<p style="color:#333;line-height:1.5;white-space:pre-line">${escapeHtml(p)}</p>`).join("")}${rows ? `<table style="border-collapse:collapse;font-size:14px;margin-top:8px">${rows}</table>` : ""}${cta}${m.footnote ? `<p style="color:#666;font-size:13px;line-height:1.5">${escapeHtml(m.footnote)}</p>` : ""}</div></div></body></html>`;
  const text = [m.heading, "", m.intro, ...(m.body ?? []).flatMap((p) => ["", p]), "", ...Object.entries(m.fields).map(([k, val]) => { const u = linkFor(k); return u && u !== safeUrl ? `${k}: ${val} (${u})` : `${k}: ${val}`; }), safeUrl && m.ctaLabel ? `\n${m.ctaLabel}: ${safeUrl}` : "", m.footnote ? `\n${m.footnote}` : ""].join("\n");
  return { html, text };
}
