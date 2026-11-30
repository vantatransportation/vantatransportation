import { json, sameOrigin, clientIp, readJson } from "@/lib/http";
import { getAdminClient } from "@/lib/supabase/admin";
import { rateLimit } from "@/lib/rate-limit";
import { hasErrors, isSubmissionToken, sanitize, validate } from "@/lib/fleet/validation";
import { submitApplication } from "@/lib/fleet/applications";

export const runtime = "nodejs";

/** A person cannot fill in this form faster than this; bots usually post instantly. */
const MIN_FILL_MS = 1500;

/**
 * Public "Join Our Fleet" submission. Validated here (the browser checks are a convenience only), rate limited, honeypot protected,
 * and written with the service-role key. It never creates a driver, an auth user or any dashboard access.
 */
export async function POST(request: Request) {
  if (!sameOrigin(request)) return json({ error: "Forbidden" }, 403);
  const ip = clientIp(request);
  if (!rateLimit(`fleet:${ip}`, 5, 10 * 60 * 1000)) return json({ error: "Too many requests. Please try again in a few minutes." }, 429);

  const body = await readJson(request);
  if (!body) return json({ error: "Invalid request." }, 400);

  // Honeypot: real visitors never see or fill this field. Pretend success so bots learn nothing.
  if (typeof body.website === "string" && body.website.length > 0) return json({ ok: true });

  const startedAt = Number(body.startedAt);
  if (Number.isFinite(startedAt) && Date.now() - startedAt < MIN_FILL_MS) return json({ error: "That was very quick. Please check your details and submit again." }, 429);

  const input = sanitize(body);
  const errors = validate(input);
  if (hasErrors(errors)) return json({ error: "Please check the highlighted fields.", fields: errors }, 422);

  const db = getAdminClient();
  if (!db) {
    console.error("[fleet] Supabase service role is not configured; application not stored.");
    return json({ error: "Applications are temporarily unavailable. Please try again later." }, 503);
  }

  const token = isSubmissionToken(body.submissionId) ? body.submissionId : null;
  const r = await submitApplication(db, input, token);
  if (r.ok) return json({ ok: true });
  if (r.reason === "flood") return json({ error: "We are receiving a lot of applications right now. Please try again in a few minutes." }, 429);
  if (r.reason === "unavailable") return json({ error: "Applications are temporarily unavailable. Please try again later." }, 503);
  return json({ error: "We could not save your application. Please try again." }, 500);
}
