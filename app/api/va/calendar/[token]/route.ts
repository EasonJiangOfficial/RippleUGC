/**
 * GET /api/va/calendar/[token] — the per-VA subscribable iCal feed
 * (ultra-workflow-v2.md §4b, Increment 7).
 *
 * PUBLIC-BY-UNGUESSABLE-TOKEN: Google/Apple Calendar fetch this URL with NO auth
 * headers, so this is the ONE `/api/va/*` path EXEMPT from the VA session
 * middleware (see middleware.ts `isVaCalendarFeed`). It does its OWN auth by
 * verifying the HMAC token in the path — a bad/forged/stale token → 404 (never
 * 403, no enumeration). The token resolves to a `vaUserId`; the feed is then
 * scoped IDENTICALLY to the runsheet via `resolveVaCreatorIds` (inside
 * `buildWarmupIcs`), so a since-demoted VA also 404s.
 *
 * Node runtime: needs `node:crypto` (token verify) + Prisma (scope + rows).
 */
import { NextResponse } from "next/server";
import { verifyCalendarToken } from "@/lib/va/calendar-token";
import { buildWarmupIcs } from "@/lib/va/calendar";

export const runtime = "nodejs";
// Never cache the token→ICS at the framework layer; the response sets its own
// short private Cache-Control for the calendar client's poll cadence.
export const dynamic = "force-dynamic";

/** A bad/forged/stale token OR a since-demoted VA both 404 — no enumeration. */
function notFound(): NextResponse {
  return new NextResponse("Not Found", { status: 404 });
}

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ token: string }> },
): Promise<NextResponse> {
  const { token } = await ctx.params;

  const vaUserId = verifyCalendarToken(token);
  if (!vaUserId) return notFound();

  const ics = await buildWarmupIcs({ vaUserId });
  // `null` = the token verified but the user is not (or no longer) a VA.
  if (ics === null) return notFound();

  return new NextResponse(ics, {
    status: 200,
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'inline; filename="warmups.ics"',
      // Gentle poll cadence; calendar clients re-poll on their own schedule.
      "Cache-Control": "private, max-age=300",
    },
  });
}
