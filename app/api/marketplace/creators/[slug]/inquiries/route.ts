/**
 * POST /api/marketplace/creators/[slug]/inquiries — PUBLIC inquiry submission.
 *
 * The marketplace's only public write. Defenses, in order:
 *   1. Honeypot — a hidden `website` field; if a bot fills it we return a fake
 *      202 success and persist nothing.
 *   2. Rate limits — per IP (10/h), per IP+creator (3/h), per email+creator
 *      (3/day). Any trip → 429.
 *   3. Zod validation of the real fields.
 * The IP is stored only as an HMAC (in submitInquiry); the response never echoes
 * the submitted message.
 */
import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import {
  inquiryInputSchema,
  submitInquiry,
  hmac,
} from "@/lib/marketplace/inquiry";

type Params = { params: Promise<{ slug: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const { slug } = await params;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  // 1. Honeypot — bots fill the hidden field; humans never see it. Pretend OK.
  if (typeof body.website === "string" && body.website.trim().length > 0) {
    return NextResponse.json({ ok: true }, { status: 202 });
  }

  // 2. Rate limits (fail open on Redis error — inquiries are reviewable + can be
  //    marked SPAM; the honeypot + validation remain the always-on defenses).
  const ip = getClientIp(req);
  const emailRaw =
    typeof body.fromEmail === "string" ? body.fromEmail.trim().toLowerCase() : "";
  const emailKey = emailRaw ? hmac(emailRaw) : "anon";
  const limits = await Promise.all([
    checkRateLimit(`inq:ip:${ip}`, { maxRequests: 10, windowSec: 3600 }),
    checkRateLimit(`inq:ipslug:${ip}:${slug}`, { maxRequests: 3, windowSec: 3600 }),
    checkRateLimit(`inq:email:${emailKey}:${slug}`, { maxRequests: 3, windowSec: 86_400 }),
  ]);
  const tripped = limits.find((l) => !l.allowed);
  if (tripped) {
    return NextResponse.json(
      { error: "Too many inquiries — please try again later." },
      { status: 429, headers: { "Retry-After": String(tripped.retryAfterSec) } },
    );
  }

  // 3. Validate.
  const parsed = inquiryInputSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Please check the form.", issues: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const result = await submitInquiry(slug, parsed.data, ip);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  // Never echo the message back.
  return NextResponse.json({ ok: true }, { status: 201 });
}
