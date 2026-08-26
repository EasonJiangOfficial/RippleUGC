/**
 * POST /api/campaigns/[id]/inspiration/[sourceId]/retry — re-enqueue the
 * scrape for an EXISTING errored inspiration source.
 *
 * Why a dedicated endpoint (inspiration-fix): before this route, the only way
 * to retry a red "Couldn't fetch" chip was delete + re-add — two mutations,
 * burning the 20/hr add cap on POST /api/campaigns/[id]/inspiration. This
 * route re-enqueues the SAME shared PublicCreator through the SAME Railway
 * scrapeQueue path the add flow uses, without touching the link.
 *
 * Semantics:
 *  - 409 when the source has no scrapeError — nothing to retry (the client
 *    re-syncs on that response; it usually means a background scrape already
 *    succeeded between renders).
 *  - Clears scrapeError AND lastScrapedAt before enqueueing, so the source
 *    reads as "mid-scrape" to isCampaignSourceScraping (videos: 0 +
 *    lastScrapedAt: null + no error) — the chip flips to the blue polling
 *    state until the worker stamps the outcome.
 *  - Own modest rate limit (10 retries/hr/user — fail-open, mirroring the
 *    sibling add route's checkRateLimit usage) so a click-loop can't force
 *    unbounded scrapes, without consuming the add cap.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSoftwareFeatureUser } from "@/lib/plan";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { getCampaignInspirationSourceByLinkId } from "@/lib/refresh/inspiration-read";
import { routeHandler } from "@/lib/api/json-boundary";

type Params = { params: Promise<{ id: string; sourceId: string }> };

async function postHandler(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSoftwareFeatureUser();
  if (error) return error;

  const rl = await checkRateLimit(`retry-inspiration-source:${userId}`, {
    maxRequests: 10,
    windowSec: 60 * 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many retries recently. Try again later." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  const { id, sourceId } = await params;

  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
    select: { id: true },
  });
  if (!campaign) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  const link = await prisma.campaignRefreshLink.findFirst({
    where: {
      id: sourceId,
      campaignId: id,
      target: { kind: "PUBLIC_CREATOR", publicCreatorId: { not: null } },
    },
    include: { target: { include: { publicCreator: true } } },
  });
  const publicCreator = link?.target.publicCreator;
  if (!publicCreator) {
    return NextResponse.json({ error: "Source not found" }, { status: 404 });
  }

  if (!publicCreator.scrapeError) {
    // Nothing to retry — most likely a background scrape already recovered
    // this creator between renders. 409 (not 200) so the client re-syncs
    // instead of seeding a spinner that nothing will ever clear.
    return NextResponse.json(
      { error: "This source has no failed fetch to retry" },
      { status: 409 },
    );
  }

  // Clear the error state BEFORE enqueueing (same order as the add route's
  // re-add path). lastScrapedAt is nulled too so the chip reads as mid-scrape
  // (see isCampaignSourceScraping) until the worker stamps a fresh outcome —
  // the worker re-stamps lastScrapedAt on both success and failure.
  await prisma.publicCreator.update({
    where: { id: publicCreator.id },
    data: { scrapeError: null, lastScrapedAt: null },
  });

  // Queue to the Railway worker (Vercel IPs get rate-limited by Instagram) —
  // identical job shape to the add route so worker/scrape.ts handles it
  // unchanged (bulk tier budget-defers rather than re-stamping a red chip).
  const { scrapeQueue } = await import("@/lib/queue");
  await scrapeQueue.add(
    `scrape-${publicCreator.id}`,
    { creatorId: publicCreator.id },
    { jobId: `scrape-${publicCreator.id}-${Date.now()}` },
  );
  console.log(
    `[Inspiration RETRY] Re-queued scrape for ${publicCreator.platform} @${publicCreator.username} (campaign ${id})`,
  );

  const mapped = await getCampaignInspirationSourceByLinkId(sourceId, id);
  if (!mapped) {
    return NextResponse.json(
      { error: "Failed to load inspiration source" },
      { status: 500 },
    );
  }

  return NextResponse.json({ source: mapped });
}

export const POST = routeHandler(
  "campaigns/[id]/inspiration/[sourceId]/retry POST",
  postHandler,
);
