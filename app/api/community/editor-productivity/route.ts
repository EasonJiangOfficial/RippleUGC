/**
 * GET /api/community/editor-productivity — per-editor "videos edited" + "avg
 * edit time" for the leader dashboard's Editor productivity section.
 *
 * Gated by `requireOrgLeader`: admits ONLY the org OWNER + MANAGERS (of a
 * COMMUNITY or BRAND org). Creators and editors themselves resolve to a 403 —
 * an editor has no team-leader membership, and a creator has no org session.
 * The result is org-scoped inside `getEditorProductivity` (this org's editors,
 * this org's members' posts).
 *
 * MONEY-FREE: the payload carries only counts + durations, never earnings.
 *
 * Query: `?days=<n>` optionally windows the count/avg to edits finished in the
 * last n days (default: all-time).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgLeader } from "@/lib/community/auth";
import { getEditorProductivity } from "@/lib/editor/analytics";

export async function GET(req: NextRequest) {
  const { orgId, error } = await requireOrgLeader();
  if (error) return error;

  const daysRaw = req.nextUrl.searchParams.get("days");
  let since: Date | undefined;
  if (daysRaw) {
    const days = Number(daysRaw);
    if (Number.isFinite(days) && days > 0) {
      since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    }
  }

  const editors = await getEditorProductivity(orgId!, { since });
  return NextResponse.json({ editors });
}
