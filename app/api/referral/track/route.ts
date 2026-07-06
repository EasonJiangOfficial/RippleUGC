/**
 * GET /api/referral/track?ref=CODE
 *
 * Public landing endpoint for referral links. Validates the code, rate-limits
 * by IP, records a CLICKED attribution, sets the httpOnly `ripple_ref` cookie,
 * and redirects to /register (anonymous) or /pricing (signed in) with ?ref=
 * preserved.
 */
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { trackReferralClick } from "@/lib/referral/attribution";
import { hashIp, setReferralCookie } from "@/lib/referral/cookie";
import { normalizeReferralCode, resolveReferralCode } from "@/lib/referral/codes";
import {
  getReferralProgramSettings,
  isReferralProgramActive,
} from "@/lib/referral/settings";

export async function GET(req: NextRequest) {
  const rawRef = req.nextUrl.searchParams.get("ref");
  if (!rawRef?.trim()) {
    return NextResponse.redirect(new URL("/", req.url));
  }

  const code = normalizeReferralCode(rawRef);
  const ip = getClientIp(req);

  const rl = await checkRateLimit(`referral-track:${ip}`, {
    maxRequests: 30,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: `Too many requests. Try again in ${rl.retryAfterSec} seconds.` },
      { status: 429 },
    );
  }

  const session = await getServerSession(authOptions);
  const destPath = session?.user ? "/pricing" : "/register";
  const redirectUrl = new URL(destPath, req.url);
  redirectUrl.searchParams.set("ref", code);

  const active = await isReferralProgramActive();
  const resolved = active ? await resolveReferralCode(code) : null;
  if (!active || !resolved) {
    return NextResponse.redirect(redirectUrl);
  }

  await trackReferralClick(code, hashIp(ip));

  const settings = await getReferralProgramSettings();
  const res = NextResponse.redirect(redirectUrl);
  setReferralCookie(res, code, settings.attributionWindowDays);
  return res;
}
