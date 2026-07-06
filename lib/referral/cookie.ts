/**
 * Referral attribution cookie helpers.
 */
import { createHash } from "crypto";
import type { NextRequest, NextResponse } from "next/server";

export const REFERRAL_COOKIE_NAME = "ripple_ref";

/** SHA-256 hash of client IP for fraud analytics (never store raw IP). */
export function hashIp(ip: string): string {
  return createHash("sha256").update(ip).digest("hex");
}

/** Set the httpOnly referral cookie with the given attribution window. */
export function setReferralCookie(
  response: NextResponse,
  code: string,
  maxAgeDays: number,
): void {
  const normalized = code.trim().toLowerCase();
  response.cookies.set(REFERRAL_COOKIE_NAME, normalized, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: maxAgeDays * 24 * 60 * 60,
  });
}

/** Read the referral code from the incoming request cookie, if present. */
export function readReferralCodeFromRequest(req: NextRequest): string | null {
  const value = req.cookies.get(REFERRAL_COOKIE_NAME)?.value?.trim().toLowerCase();
  return value || null;
}
