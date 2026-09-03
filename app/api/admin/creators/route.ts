/**
 * GET  /api/admin/creators — the WHOLE public-creator corpus for the
 *                            consolidated creators hub on /inspiration.
 * POST /api/admin/creators — enqueue a rescrape for an explicit set of ids.
 *
 * Why a new route rather than widening GET /api/admin/inspiration: that route
 * returns `take: 50` ordered by `lastScrapedAt desc` and is shaped around the
 * admin stats cards. The hub replaces that list and needs the opposite thing —
 * every row, so any creator can be found and refreshed, plus the fields the
 * grouping and tags are derived from. The old route keeps serving the stats
 * cards unchanged.
 *
 * ── Authorization ──
 * Both handlers are `requireAdmin("page:inspiration-content")`. The hub renders on /inspiration, which
 * is a Pro-gated page, so these tools now live on a surface non-admin Pro
 * users can reach. The permission did NOT move with the UI: a non-admin gets
 * 403 here and the section renders nothing at all. Moving an admin capability
 * onto a Pro page must never widen who can invoke it.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { getSiteSettings } from "@/lib/site-settings";
import { scrapeQueue } from "@/lib/queue";
import { isScrapablePlatform } from "@/lib/platform-display";
import { hasLivePfmSourceAccount } from "@/lib/scrape/pfm-preferred";

/**
 * Hard ceiling on the returned corpus. Production held 628 rows on
 * 2026-07-24, so this is ~1.6x headroom rather than a real limit — but an
 * unbounded findMany on a table that only grows is how an admin page starts
 * timing out two years later. When the cap bites, `truncated` says so in the
 * payload instead of the list silently lying about the corpus size.
 */
const MAX_CREATORS = 1000;

// ─── GET — the full corpus ──────────────────────────────────────────────────

export async function GET(_req: NextRequest) {
  const { error } = await requireAdmin("page:inspiration-content");
  if (error) return error;

  const [total, creators] = await Promise.all([
    prisma.publicCreator.count(),
    prisma.publicCreator.findMany({
      // Stalest first — the default refresh-priority order, so the common case
      // needs no client-side re-sort. `nulls: "first"` puts never-scraped rows
      // at the top, matching worker/refresh-orchestrator-tick.ts.
      orderBy: { lastScrapedAt: { sort: "asc", nulls: "first" } },
      take: MAX_CREATORS,
      select: {
        id: true,
        platform: true,
        username: true,
        displayName: true,
        source: true,
        sourcedFromConnectedAccountId: true,
        autoActive: true,
        isPopular: true,
        excludedByAdmin: true,
        // The durable promotion flag — the ONLY thing that makes a creator
        // popular since 2026-07-26. The hub's per-row "Promote" control needs
        // it to know whether the control applies at all (an already-promoted
        // row must not offer it) and to render the right tag.
        promotedByAdmin: true,
        maxVideoViews: true,
        lastScrapedAt: true,
        scrapeError: true,
        popularNiche: { select: { name: true } },
        _count: { select: { videos: true } },
        refreshTargets: {
          select: { _count: { select: { campaignLinks: true } } },
        },
      },
    }),
  ]);

  return NextResponse.json({
    total,
    truncated: total > creators.length,
    creators: creators.map((c) => ({
      id: c.id,
      platform: c.platform,
      username: c.username,
      displayName: c.displayName,
      source: c.source,
      sourcedFromConnectedAccountId: c.sourcedFromConnectedAccountId,
      autoActive: c.autoActive,
      isPopular: c.isPopular,
      excludedByAdmin: c.excludedByAdmin,
      promotedByAdmin: c.promotedByAdmin,
      maxVideoViews: c.maxVideoViews,
      videoCount: c._count.videos,
      usedByCampaigns: c.refreshTargets.reduce(
        (sum, rt) => sum + rt._count.campaignLinks,
        0,
      ),
      lastScrapedAt: c.lastScrapedAt,
      scrapeError: c.scrapeError,
      nicheName: c.popularNiche?.name ?? null,
    })),
  });
}

// ─── POST — refresh an explicit set of creators ─────────────────────────────
//
// The hub's sort options exist to drive refreshing: you order the list by
// "least recently refreshed" (or "errors first"), then refresh from the top.
// That only works if the client can name the creators it wants — the existing
// POST /api/admin/inspiration always re-derives its own `lastScrapedAt asc`
// slice and ignores whatever the admin is looking at.
//
// Budget: every id becomes exactly one scrape job, and the batch is capped by
// the SAME `inspirationMaxScrapePerRun` site setting the bulk refresh and the
// hourly rotation use. This route therefore cannot enqueue more work per click
// than the existing "Refresh All Creators" button already could.

export async function POST(req: NextRequest) {
  const { error } = await requireAdmin("page:inspiration-content");
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { creatorIds } = (body ?? {}) as { creatorIds?: unknown };
  if (!Array.isArray(creatorIds) || creatorIds.length === 0) {
    return NextResponse.json(
      { error: "creatorIds must be a non-empty array" },
      { status: 400 },
    );
  }
  if (!creatorIds.every((id): id is string => typeof id === "string" && !!id)) {
    return NextResponse.json(
      { error: "creatorIds must contain non-empty strings" },
      { status: 400 },
    );
  }

  const settings = await getSiteSettings();
  const cap = settings.inspirationMaxScrapePerRun;

  // Dedupe before capping so a repeated id can't burn two slots.
  const requested = Array.from(new Set(creatorIds));

  // Resolve against the corpus: an unknown id is dropped rather than enqueued
  // (the worker would only fail on it), and the platform check happens here
  // rather than trusting a client that could be stale.
  const rows = await prisma.publicCreator.findMany({
    where: { id: { in: requested } },
    select: {
      id: true,
      platform: true,
      // FACEBOOK is the only platform with no source at all. A FACEBOOK row
      // backed by a live Post-for-Me account could still refresh out of
      // already-synced PlatformPost rows at zero provider cost — see
      // hasLivePfmSourceAccount (which, by its own platform arm, in practice
      // never admits FACEBOOK, so this is belt-and-braces).
      sourcedFromConnectedAccount: {
        select: { provider: true, disconnectedAt: true },
      },
    },
  });
  const known = new Map(rows.map((r) => [r.id, r]));

  const eligible: string[] = [];
  const skipped: Array<{ creatorId: string; reason: string }> = [];
  for (const id of requested) {
    const row = known.get(id);
    if (!row) {
      skipped.push({ creatorId: id, reason: "not-found" });
      continue;
    }
    const platform = row.platform as string;
    if (!isScrapablePlatform(platform) && !hasLivePfmSourceAccount(row)) {
      // This platform has no source (FACEBOOK as of 2026-09-02 — YouTube now
      // has the Data API v3 path), and the row has no live PFM account to
      // source from either, so enqueueing would fall through to
      // `unsupported-platform:`. Reported, not silently dropped.
      skipped.push({ creatorId: id, reason: `no-scraper:${platform}` });
      continue;
    }
    if (eligible.length >= cap) {
      skipped.push({ creatorId: id, reason: "over-cap" });
      continue;
    }
    eligible.push(id);
  }

  if (eligible.length === 0) {
    return NextResponse.json({ queued: 0, skipped, cap });
  }

  // Same stable-jobId convention as the other admin enqueues: repeated clicks
  // inside one minute collapse into a single job per creator.
  const bucket = Math.floor(Date.now() / 60_000);
  try {
    await Promise.all(
      eligible.map((creatorId) =>
        scrapeQueue.add(
          `admin-hub-${creatorId}`,
          { creatorId },
          { jobId: `admin-hub-${creatorId}-${bucket}` },
        ),
      ),
    );
  } catch (queueErr) {
    const queueMsg =
      queueErr instanceof Error ? queueErr.message : String(queueErr);
    return NextResponse.json(
      { error: `Couldn't enqueue refresh: ${queueMsg}` },
      { status: 502 },
    );
  }

  console.log(
    `[Admin] Creators hub queued ${eligible.length} scrape job(s) (cap ${cap}, ${skipped.length} skipped)`,
  );

  return NextResponse.json({ queued: eligible.length, skipped, cap });
}
