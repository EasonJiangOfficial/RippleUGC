/**
 * GET /api/brand/creators
 * Lists all creators who are members of the brand's UGC program, with
 * aggregated per-creator stats (views, videos, earnings, platforms).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import { resolveDisplayImage } from "@/lib/resolve-image";
import { aggregateMemberViewStats } from "@/lib/brand-view-stats";
import { getPublicProfileUrls } from "@/lib/marketplace/public-url";
import {
  TRACKER_PHASE_INCLUDE,
  trackerFieldsFromRow,
  type TrackerFieldsPayload,
} from "@/lib/org/tracker";
import {
  latestEntryPerCreatorQuery,
  truncateBodyPreview,
  type LatestProgressLogEntryPayload,
} from "@/lib/org/progress-log";

/**
 * The membership `include` for the roster read: the creator basics, the
 * org-assigned status relation, and the org progress-tracker phase relation —
 * all riding ONE query (no N+1). Exported so a query-shape test can validate it
 * against the REAL generated Prisma client (an `include` accepts relations
 * only; a scalar key here throws PrismaClientValidationError at runtime, which
 * tsc + fully-mocked route tests both miss). The tracker uses the RELATION-only
 * include fragment — the tracker* scalar columns come back automatically with
 * `include`, so trackerFieldsFromRow still receives them.
 */
export const BRAND_ROSTER_MEMBERSHIP_INCLUDE = {
  creator: {
    select: { id: true, name: true, email: true, image: true },
  },
  // Org-assigned member status — same membership read (no N+1).
  status: { select: { id: true, label: true, color: true } },
  // Org progress-tracker phase relation — same membership read (no N+1);
  // the tracker* scalar columns come free with `include`.
  ...TRACKER_PHASE_INCLUDE,
} as const;

interface CreatorSummary {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  username: string | null;
  totalViews: number;
  videoCount: number;
  connectedAccountCount: number;
  platforms: string[];
  totalPaid: number;
  joinedAt: string;
  /** Public marketplace profile link, or null when the creator isn't listed. */
  publicProfileUrl: string | null;
  /** Org-assigned member status (BrandMembership.statusId), or null. */
  status: { id: string; label: string; color: string } | null;
  /** Org progress-tracker fields (traffic light, dates, milestone, notes, phase). */
  tracker: TrackerFieldsPayload;
  /** Most recent progress-log entry (member self-report or leader note), or
   *  null when the member has never posted. Powers the card freshness chip. */
  latestEntry: LatestProgressLogEntryPayload | null;
}

export async function GET(_req: NextRequest) {
  // READ: any team member (owner OR manager) of the brand may list the
  // roster. Every query scopes on the resolved brandId — NOT the caller's
  // userId (a team member's own id matches zero memberships/payments).
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;
  const brandId = brand.brandId;

  // Load memberships with creator basic info
  const memberships = await prisma.brandMembership.findMany({
    where: { brandId },
    orderBy: { joinedAt: "desc" },
    include: BRAND_ROSTER_MEMBERSHIP_INCLUDE,
  });

  if (memberships.length === 0) {
    return NextResponse.json({ creators: [] });
  }

  const creatorIds = memberships.map((m) => m.creatorId);

  // Fetch per-creator aggregates in parallel
  const [connectedAccounts, viewStats, paidAggs, latestEntries] = await Promise.all([
      prisma.connectedAccount.findMany({
        where: {
          userId: { in: creatorIds },
          campaign: { brandId },
          disconnectedAt: null,
        },
        select: { userId: true, platform: true, username: true },
      }),
      // Per-creator views/videos from PlatformPost (the real metrics store),
      // across each member's connected accounts — NOT PostTarget.viewCount
      // (vestigial, near-always zero).
      aggregateMemberViewStats(creatorIds, undefined, brandId),
      prisma.payment.groupBy({
        by: ["creatorId"],
        _sum: { amount: true },
        where: {
          brandId,
          creatorId: { in: creatorIds },
          status: { in: ["SENT", "CONFIRMED"] },
        },
      }),
      // Latest progress-log entry PER creator (no unbounded fetch of the
      // whole append-only history) — shared query-shape builder, see
      // lib/org/progress-log.ts's own doc comment.
      prisma.progressLogEntry.findMany(
        latestEntryPerCreatorQuery(brandId, creatorIds),
      ),
    ]);

  // Build lookup maps
  const accountsByCreator = new Map<
    string,
    { platforms: Set<string>; count: number; firstUsername: string | null }
  >();
  for (const acc of connectedAccounts) {
    const existing = accountsByCreator.get(acc.userId) ?? {
      platforms: new Set<string>(),
      count: 0,
      firstUsername: null,
    };
    existing.platforms.add(acc.platform);
    existing.count += 1;
    if (!existing.firstUsername) existing.firstUsername = acc.username;
    accountsByCreator.set(acc.userId, existing);
  }

  const videoStatsByCreator = new Map<
    string,
    { videoCount: number; totalViews: number }
  >();
  for (const [creatorId, s] of viewStats.byCreator) {
    videoStatsByCreator.set(creatorId, {
      videoCount: s.videosPosted,
      totalViews: s.totalViews,
    });
  }

  const paidByCreator = new Map<string, number>();
  for (const entry of paidAggs) {
    // A detached payment (creator deleted → creatorId SET NULL) is not
    // attributable to any live creator — skip it.
    if (!entry.creatorId) continue;
    paidByCreator.set(entry.creatorId, toNum(entry._sum.amount));
  }

  const latestEntryByCreator = new Map<string, LatestProgressLogEntryPayload>();
  for (const e of latestEntries) {
    latestEntryByCreator.set(e.creatorId, {
      authorRole: e.authorRole,
      entryDate: e.entryDate.toISOString(),
      bodyPreview: truncateBodyPreview(e.body),
    });
  }

  const [resolvedImages, profileUrls] = await Promise.all([
    Promise.all(memberships.map((m) => resolveDisplayImage(m.creator.image))),
    getPublicProfileUrls(creatorIds),
  ]);

  const creators: CreatorSummary[] = memberships.map((m, i) => {
    const acc = accountsByCreator.get(m.creatorId);
    const stats = videoStatsByCreator.get(m.creatorId);
    return {
      id: m.creator.id,
      name: m.creator.name,
      email: m.creator.email,
      image: resolvedImages[i],
      username: acc?.firstUsername ?? null,
      totalViews: stats?.totalViews ?? 0,
      videoCount: stats?.videoCount ?? 0,
      connectedAccountCount: acc?.count ?? 0,
      platforms: acc ? Array.from(acc.platforms).sort() : [],
      totalPaid: paidByCreator.get(m.creatorId) ?? 0,
      joinedAt: m.joinedAt.toISOString(),
      publicProfileUrl: profileUrls.get(m.creatorId) ?? null,
      status: m.status ?? null,
      tracker: trackerFieldsFromRow(m),
      latestEntry: latestEntryByCreator.get(m.creatorId) ?? null,
    };
  });

  return NextResponse.json({ creators });
}
