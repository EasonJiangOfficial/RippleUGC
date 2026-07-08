/**
 * GET /api/va/calendar-url — return the signed calendar-feed URL for the
 * logged-in VA (ultra-workflow-v2.md §4b, Increment 7).
 *
 * This path is `/api/va/calendar-url` — it deliberately does NOT match the
 * middleware exemption `startsWith("/api/va/calendar/")` (different segment, no
 * trailing slash), so it STAYS behind the VA session blanket AND behind
 * `requireVa`. The raw feed token is minted here and returned ONLY to the
 * authenticated VA as JSON — it is NEVER embedded in server-rendered HTML on any
 * other page.
 */
import { NextResponse } from "next/server";
import { requireVa } from "@/lib/va/auth";
import { signCalendarToken } from "@/lib/va/calendar-token";

export async function GET(): Promise<NextResponse> {
  const { vaUserId, error } = await requireVa();
  if (error) return error;

  const token = signCalendarToken(vaUserId);
  const base = (process.env.NEXTAUTH_URL ?? "https://rippleugc.com").replace(
    /\/+$/,
    "",
  );
  const httpsUrl = `${base}/api/va/calendar/${token}`;
  const webcalUrl = httpsUrl.replace(/^https?:\/\//, "webcal://");
  const googleAddUrl = `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(
    webcalUrl,
  )}`;

  return NextResponse.json({ httpsUrl, webcalUrl, googleAddUrl });
}
