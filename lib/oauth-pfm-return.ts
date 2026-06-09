/**
 * PFM connect — return-destination cookie.
 *
 * Post for Me is a "Quickstart" project, which means PFM REJECTS the
 * per-request `redirect_url_override` (HTTP 400) — it only ever redirects
 * to the single static "Project Redirect URL" set on the PFM dashboard.
 *
 * That static URL points at /api/oauth/post-for-me/callback and carries
 * NO query params, so the callback can't tell which platform was
 * connected or which campaign the user started from.
 *
 * Fix: at OAuth-start time we drop a short-lived cookie recording the
 * platform + campaign. The cookie is SameSite=Lax so it survives the
 * top-level redirect back from app.postforme.dev, and the callback reads
 * it to (a) attach the account to the right campaign and (b) send the
 * user back where they started.
 */
import type { NextRequest, NextResponse } from "next/server";

const COOKIE = "pfm_return";
const MAX_AGE_SECONDS = 900; // 15 min — ample for an OAuth round-trip

export interface PfmReturn {
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";
  /** Campaign the connect was started from, or null for the /accounts page. */
  campaignId: string | null;
}

const VALID_PFM_RETURN_PLATFORMS: ReadonlyArray<PfmReturn["platform"]> = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "FACEBOOK",
];

export function setPfmReturnCookie(res: NextResponse, data: PfmReturn): void {
  res.cookies.set(COOKIE, JSON.stringify(data), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE_SECONDS,
  });
}

export function readPfmReturnCookie(req: NextRequest): PfmReturn | null {
  const raw = req.cookies.get(COOKIE)?.value;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PfmReturn>;
    if (
      parsed.platform !== undefined &&
      VALID_PFM_RETURN_PLATFORMS.includes(parsed.platform) &&
      (parsed.campaignId === null || typeof parsed.campaignId === "string")
    ) {
      return { platform: parsed.platform, campaignId: parsed.campaignId };
    }
  } catch {
    /* malformed cookie — ignore */
  }
  return null;
}
