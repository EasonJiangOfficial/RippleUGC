/**
 * GET /api/portfolio/live/[publicId]
 *
 * PUBLIC live-data endpoint for deployed portfolio sites. Returns the
 * CURRENT top-viewed connected-account videos for the portfolio's saved
 * selection — the deployed (static) ExampleUGC section hydrates from this
 * so refreshed view counts appear WITHOUT a rebuild.
 *
 * Why an endpoint instead of rebuild-on-sync: every PFM reconcile/webhook
 * refreshes view counts across thousands of posts; rebuilding a portfolio is
 * a 10-15 min Claude CLI run + npm build + Vercel deploy. Rebuild-on-sync
 * would storm the worker on every refresh; one CDN-cached JSON GET costs
 * effectively nothing and the static snapshot remains the fallback.
 *
 * Security / privacy contract:
 *   - Authorized solely by the unguessable 32-hex `publicId` (crypto-random,
 *     unique, never derived from the cuid id).
 *   - MONEY-FREE payload: post id, platform, brand name, views, thumbnail,
 *     caption, postedAt. No pay rates, earnings, snapshots, account ids,
 *     emails or tokens.
 *   - Selection queries are double-scoped to the user who saved them
 *     (`liveExampleUserId`) — a tampered account id changes nothing.
 *   - TAKEN_DOWN / DELETED portfolios → 404 (the site is gone; its data
 *     feed must die with it).
 *
 * Caching: ~10 min at the CDN (`s-maxage=600`) + SWR, 5 min in the browser.
 * CORS `*` — the data is public by design and the deployed sites live on
 * their own (sub)domains.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getClientIp, checkRateLimit } from "@/lib/rate-limit";
import { fetchLiveExampleCandidates } from "@/lib/portfolio/live-examples-db";
import { pickTopLiveExamples } from "@/lib/portfolio/live-examples";

const RESPONSE_HEADERS = {
  "Cache-Control":
    "public, max-age=300, s-maxage=600, stale-while-revalidate=600",
  "Access-Control-Allow-Origin": "*",
} as const;

/** publicId is always 32 lowercase hex chars (crypto.randomBytes(16)). */
const PUBLIC_ID_RE = /^[0-9a-f]{32}$/;

function notFound(): NextResponse {
  // Generic + uncached — enumeration-safe and never pinned at the CDN.
  return NextResponse.json(
    { error: "Not found" },
    { status: 404, headers: { "Access-Control-Allow-Origin": "*" } },
  );
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ publicId: string }> },
) {
  const { publicId } = await params;

  const rl = await checkRateLimit(`pf:live:${getClientIp(req)}`, {
    maxRequests: 60,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  if (!PUBLIC_ID_RE.test(publicId)) return notFound();

  try {
    const portfolio = await prisma.portfolio.findFirst({
      where: {
        publicId,
        liveExamplesEnabled: true,
        status: { notIn: ["TAKEN_DOWN", "DELETED"] },
      },
      select: {
        liveExamplesEnabled: true,
        liveExampleAccountIds: true,
        liveExampleUserId: true,
      },
    });
    if (
      !portfolio?.liveExampleUserId ||
      portfolio.liveExampleAccountIds.length === 0
    ) {
      return notFound();
    }

    const candidates = await fetchLiveExampleCandidates({
      userId: portfolio.liveExampleUserId,
      accountIds: portfolio.liveExampleAccountIds,
    });
    const picks = pickTopLiveExamples(candidates);

    // Money-free by construction — every field is explicitly enumerated.
    return NextResponse.json(
      {
        refreshedAt: new Date().toISOString(),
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
      },
      { headers: RESPONSE_HEADERS },
    );
  } catch (err) {
    console.error("[portfolio/live] failed:", err);
    return NextResponse.json(
      { error: "Could not load live examples" },
      { status: 500, headers: { "Access-Control-Allow-Origin": "*" } },
    );
  }
}
