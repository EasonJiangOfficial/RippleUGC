/**
 * GET /api/portfolio/connected/top-videos?accountIds=a,b,c
 *
 * Session-authed PREVIEW of the live Example-UGC pick. Runs the exact same
 * candidate query + pick rules the worker (build-time snapshot) and the
 * public live endpoint use, so what the creator previews in the form is
 * what the portfolio will show.
 *
 * Ownership: account ids are double-scoped to the session user inside
 * `fetchLiveExampleCandidates` — ids the user doesn't own simply contribute
 * no candidates. Money-free payload (no pay rates, earnings or snapshots).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { fetchLiveExampleCandidates } from "@/lib/portfolio/live-examples-db";
import { pickTopLiveExamples } from "@/lib/portfolio/live-examples";
import { PORTFOLIO_LIMITS } from "@/lib/portfolio/schema";

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const raw = req.nextUrl.searchParams.get("accountIds") ?? "";
  const accountIds = [
    ...new Set(
      raw
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && s.length <= 64),
    ),
  ].slice(0, PORTFOLIO_LIMITS.maxLiveExampleAccounts);
  if (accountIds.length === 0) {
    return NextResponse.json({ items: [] });
  }

  try {
    const candidates = await fetchLiveExampleCandidates({
      userId: userId!,
      accountIds,
    });
    const picks = pickTopLiveExamples(candidates);
    return NextResponse.json({
      items: picks.map((p) => ({
        id: p.postId,
        platform: p.platform,
        brand: p.brand,
        views: p.views,
        viewsDisplay: p.viewsDisplay,
        thumbnailUrl: p.thumbnailUrl,
        caption: p.caption,
        postedAt: p.postedAt,
      })),
    });
  } catch (err) {
    console.error("[portfolio/connected/top-videos] failed:", err);
    return NextResponse.json(
      { error: "Could not load your top videos." },
      { status: 500 },
    );
  }
}
