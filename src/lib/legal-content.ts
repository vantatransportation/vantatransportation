/**
 * One source for the Privacy Policy and Terms & Conditions. Pure data and builders (no React), so both pages, tests and any
 * future page share the same wording.
 *
 * RULES FOR THIS FILE
 *  - Only state what the application demonstrably does (which providers it integrates with, what its forms collect, the
 *    waiting / no-show / availability wording already published on the site). Nothing here invents a legal entity name,
 *    address, retention period, refund or cancellation rule, governing law or a compliance claim.
 *  - Anything the business owner must decide is marked with `ownerReview`. While LEGAL_OWNER_APPROVED is false the pages show a
 *    visible "pending owner review" notice and ask search engines not to index them.
 *  - After the owner (and their lawyer) have approved the text and filled in the marked items, set LEGAL_OWNER_APPROVED to true.
 */
export const LEGAL_OWNER_APPROVED = false;
export const LEGAL_LAST_REVIEWED: string | null = null; // e.g. "December 1, 2026", set when the owner approves

export interface LegalSection { id: string; heading: string; paragraphs?: string[]; bullets?: string[]; ownerReview?: string }
export interface LegalContext {
  email: string; phone: string;
  /** Wording already published on the site (home page "service notes"); undefined when unavailable. */
  policies?: { waitingText: string; noShowText: string; assistanceText: string; availabilityText: string };
}
export interface LegalDoc { slug: "privacy-policy" | "terms"; title: string; description: string; intro: string; sections: LegalSection[] }

const contactLine = (c: LegalContext) => [c.email && `email ${c.email}`, c.phone && `phone ${c.phone}`].filter(Boolean).join(" or ");

export function privacyPolicy(c: LegalContext): LegalDoc {
  return {
    slug: "privacy-policy",
    title: "Privacy Policy",
    description: "How Vanta Transportation collects, uses and shares information from booking requests, quote requests, contact messages and fleet applications.",
    intro: "This policy explains what information Vanta Transportation collects through this website, how it is used, and who it may be shared with.",
    sections: [
      { id: "who", heading: "Who we are", paragraphs: ["Vanta Transportation (“Vanta”, “we”, “us”) provides chauffeured transportation. This policy covers this website and the forms on it."],
        ownerReview: "Add Vanta’s registered legal business name and business address if they should appear here." },
      { id: "collect", heading: "Information we collect", paragraphs: ["We collect only what you submit through our forms, plus limited technical information needed to run the site."],
        bullets: [
          "Booking and quote requests: your name, email address and phone number; pickup, stop and destination addresses; travel date and time; number of passengers and luggage; airport and flight details if you provide them; vehicle and service choices; child car seat requests; and any notes or special requests you add. If you book for someone else, the contact details of the traveller and any emergency contact you provide.",
          "Payment information: if you choose to pay or save a card, the card is entered into a secure form provided by Stripe, or you pay through PayPal. We receive confirmation of payment, the amount, and for a saved card its brand and last four digits, not the full card number.",
          "Contact messages: your name, email address, optional phone number and your message.",
          "Fleet applications (Join Our Fleet): your first and last name, phone number, email address, vehicle make and model, city and state, an optional ZIP code and an optional message.",
          "Trip and location information: addresses you type into forms and, where you use address suggestions or the fare estimate, the locations used to calculate a route, distance and price. During an active ride, trip status and messages between you and your driver are recorded so we can run the trip.",
          "Technical information: basic request information such as IP address, which we use to prevent abuse and rate limit forms, and your colour-theme preference, which is stored in your own browser.",
        ] },
      { id: "use", heading: "How we use information", bullets: [
        "To review, price, confirm and carry out booking and quote requests, and to take or verify payment.",
        "To contact you by email or phone about your request, your trip, or a change to it, and to send confirmations and status updates.",
        "To review fleet applications and contact applicants about next steps. Submitting an application does not guarantee acceptance, and an application is not a driver account.",
        "To answer questions you send us, keep our records, and protect the site and our customers from fraud, spam and abuse.",
      ] },
      { id: "sharing", heading: "Who we share information with", paragraphs: ["We use service providers to operate the site. They process information on our behalf only as needed to provide their service:"],
        bullets: [
          "Brevo: sends our transactional emails (for example booking, quote and application confirmations).",
          "Stripe and PayPal: process card and PayPal payments.",
          "Supabase: hosts our database and authentication, where requests, bookings and applications are stored.",
          "Google Maps Platform: address suggestions, routing, distance and map display.",
          "Cloudinary: hosts website images such as vehicle photos.",
          "Assigned drivers and affiliate partners receive the trip details they need to complete your ride.",
        ] },
      { id: "no-sale", heading: "What we do not do", paragraphs: ["We do not sell your personal information. We may disclose information if required by law or to protect rights, safety or property."],
        ownerReview: "Owner/lawyer to confirm this statement matches how Vanta actually handles data (including any analytics or advertising tools added later)." },
      { id: "retention", heading: "How long we keep information", paragraphs: ["We keep information for as long as it is needed for the purposes above, including bookings, payments, accounting and dispute handling, and then delete or anonymize it."],
        ownerReview: "Set actual retention periods (for example for bookings, payment records, contact messages and unsuccessful fleet applications). None have been defined in the system, so none are stated here." },
      { id: "security", heading: "How we protect information", paragraphs: ["Access to bookings, quotes, messages and fleet applications is limited to signed-in Vanta administrators. Applicant and customer records are not publicly accessible, and card details are handled by Stripe and PayPal rather than stored by us. No method of transmission or storage is completely secure, so we cannot guarantee absolute security."] },
      { id: "rights", heading: "Your choices and privacy requests", paragraphs: [`You can ask us to access, correct or delete the personal information we hold about you, or ask a question about this policy, by contacting us${contactLine(c) ? ` by ${contactLine(c)}` : ""}. We will respond after verifying that the request comes from you. Some records, for example completed bookings and payments, may need to be kept for legal or accounting reasons.`],
        ownerReview: "Confirm the response time and any rights that apply to Vanta’s customers by state or country. Do not state compliance with a specific law (for example CCPA or GDPR) unless it has been verified." },
      { id: "children", heading: "Children", paragraphs: ["Our website is intended for adults. A parent or guardian may arrange a ride for a child or relative and provide the traveller’s details; we do not knowingly collect information directly from children."] },
      { id: "changes", heading: "Changes to this policy", paragraphs: ["We may update this policy from time to time. The latest version is always available at this address."] },
      { id: "contact", heading: "Contact us about privacy", paragraphs: [contactLine(c) ? `For privacy questions or requests, contact us by ${contactLine(c)}.` : "For privacy questions or requests, use the contact page on this website."] },
    ],
  };
}

export function terms(c: LegalContext): LegalDoc {
  const p = c.policies;
  return {
    slug: "terms",
    title: "Terms & Conditions",
    description: "The terms that apply to booking requests, payments, cancellations, waiting time, no-shows and driver fleet applications with Vanta Transportation.",
    intro: "These terms apply when you use this website, request a quote or booking, or apply to join the Vanta fleet. By submitting a request you agree to them.",
    sections: [
      { id: "requests", heading: "Booking requests and confirmations", paragraphs: [
        "A booking or quote request is not a confirmed booking. A booking is confirmed only when Vanta confirms it with you, and where online payment applies, once that payment has been verified.",
        "Where you request extras such as airport Meet & Greet or child car seats, they are requests and are not guaranteed until we confirm them with you.",
        "Quotes and prices are based on the trip details you give us. If those details change, the price and our ability to serve the trip may change.",
      ] },
      { id: "payment", heading: "Payment and charges", paragraphs: [
        "Where online payment is offered, payments are processed by Stripe or PayPal. We show the total before you save your card. If you tick the authorization when saving your card, Vanta charges that card once, automatically, for the final amount of your booking (including any add-ons you selected) after Vanta approves the booking, without you needing to return to the website. This is a one-time charge for that booking, not a subscription, and nothing is charged or held before approval. A bank can decline a charge or ask you to verify it; if that happens your booking is not confirmed, we tell you, and you can complete payment on your booking page or pay another way. A booking is confirmed only after the payment is verified. If you saved a card without that authorization, it is charged only after you review and confirm your approved booking.",
        "Additional charges may apply as described in these terms, for example for waiting time beyond the included time or for a no-show.",
      ], ownerReview: "Confirm wording on deposits, tolls, gratuity, taxes and fees, and how disputed or failed payments are handled." },
      { id: "cancellation", heading: "Cancellations, changes and refunds", paragraphs: ["To change or cancel a booking, contact Vanta as early as possible."],
        ownerReview: "Vanta has not published a cancellation window, cancellation fee or refund policy in the system, so none is stated. Owner to provide these before publication." },
      { id: "waiting", heading: "Waiting time", paragraphs: [p?.waitingText ?? "Waiting time beyond the time included with your booking may incur waiting charges."] },
      { id: "no-show", heading: "No-shows", paragraphs: [p?.noShowText ?? "If a passenger does not show up for the confirmed pickup, the applicable trip price may be charged in accordance with our no-show policy."] },
      { id: "responsibilities", heading: "Customer responsibilities", bullets: [
        "Give accurate trip, contact and passenger information, and tell us promptly if anything changes.",
        "Be at the pickup point at the confirmed time and keep your phone available.",
        "Keep your tracking ID private: anyone who has it can see your booking’s progress.",
      ] },
      { id: "limits", heading: "Service availability and limitations", paragraphs: [p?.availabilityText ?? "Availability and final confirmation depend on location, driver or affiliate availability and applicable booking rules.", p?.assistanceText ?? ""].filter(Boolean),
        ownerReview: "Add any limits of liability, insurance, luggage, child-seat or accessibility terms Vanta wants to state. None have been supplied, so none are claimed." },
      { id: "fleet", heading: "Driver fleet applications", paragraphs: [
        "You may ask to join the Vanta fleet through the Join Our Fleet form. Submitting an application is only an expression of interest. It does not guarantee acceptance, does not create a driver account, and does not entitle you to any rides or work.",
        "Vanta may review, contact, accept, decline or archive applications at its discretion. Applicants who are accepted are onboarded separately by Vanta, and further requirements may apply.",
      ] },
      { id: "disputes", heading: "Questions and disputes", paragraphs: [`If you have a question or concern about a booking, payment or these terms, contact us first${contactLine(c) ? ` by ${contactLine(c)}` : ""} and we will try to resolve it.`],
        ownerReview: "Add the governing law, venue and any dispute-resolution process (a lawyer should supply this). Nothing has been assumed." },
      { id: "changes", heading: "Changes to these terms", paragraphs: ["We may update these terms from time to time. The version on this page when you submit a request applies to that request."] },
      { id: "contact", heading: "Contact", paragraphs: [contactLine(c) ? `Vanta Transportation: ${contactLine(c)}.` : "Use the contact page on this website."],
        ownerReview: "Add Vanta’s registered business name and address if they should appear here." },
    ],
  };
}

/** Owner-review notes of one document (for the banner and for tests). */
export const reviewItems = (d: LegalDoc) => d.sections.filter((s) => s.ownerReview).map((s) => ({ id: s.id, heading: s.heading, note: s.ownerReview! }));
