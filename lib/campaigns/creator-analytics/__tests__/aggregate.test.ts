/**
 * Unit tests for the CREATOR-FACING per-campaign analytics aggregation —
 * specifically the ROSTER-CONSISTENCY invariant between
 * `getCampaignCreatorIdentities` and `buildCampaignAnalytics`:
 *
 *   Every cohort creatorId (from `getCampaignCreatorIds`) must participate in
 *   the creators band. An id with NO matching `User` row (e.g. a deleted user
 *   whose connected account is still live on the campaign) gets a synthesized
 *   null-name/null-image FALLBACK identity instead of being silently dropped —
 *   otherwise `hero.totalCreators` (derived from the id list) and
 *   `aggregateCreatorsHealth`'s activity totals / engagement / momentum /
 *   avg-views rows (derived from the identity list) would disagree.
 *
 * Uses the REAL aggregators (`buildCampaignAnalytics` → the real money-free
 * community helpers + the real viewer-earnings calc) against a mocked Prisma
 * whose PlatformPost mock FILTERS a fixture set by the where clause it receives
 * (campaign scope / user scope / window), mirroring the analytics route test.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  campaign: { findUnique: vi.fn() },
  user: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

import {
  buildCampaignAnalytics,
  getCampaignCreatorIdentities,
} from "@/lib/campaigns/creator-analytics/aggregate";

const CAMPAIGN = "camp-1";
const VIEWER = "creator-viewer";
const ORPHAN = "creator-orphan"; // live account on the campaign, NO User row

// ── Fixture posts + a where-clause-honoring PlatformPost mock ──────────────

interface FixturePost {
  id: string;
  campaignId: string;
  userId: string;
  platform: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: Date | null;
  mediaType: string;
  excludeFromEarnings: boolean;
  manualEarningsOverride: number | null;
  unifiedVideoId: string | null;
}

function mkPost(
  id: string,
  userId: string,
  views: number,
  extra: Partial<FixturePost> = {},
): FixturePost {
  return {
    id,
    campaignId: CAMPAIGN,
    userId,
    platform: "INSTAGRAM",
    viewCount: views,
    likeCount: 0,
    commentCount: 0,
    // Recent (well inside every 30d window) so both creators count as active.
    postedAt: new Date(Date.now() - 2 * 86_400_000),
    mediaType: "VIDEO",
    excludeFromEarnings: false,
    manualEarningsOverride: null,
    unifiedVideoId: null,
    ...extra,
  };
}

/** Project a fixture row through the Prisma `select` the caller passed. */
function project(
  p: FixturePost,
  select: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (select.id) out.id = p.id;
  if (select.platformPostId) out.platformPostId = p.id;
  if (select.platform) out.platform = p.platform;
  if (select.mediaUrl) out.mediaUrl = null;
  if (select.caption) out.caption = null;
  if (select.viewCount) out.viewCount = p.viewCount;
  if (select.likeCount) out.likeCount = p.likeCount;
  if (select.commentCount) out.commentCount = p.commentCount;
  if (select.postedAt) out.postedAt = p.postedAt;
  if (select.connectedAccountId)
    out.connectedAccountId = `acc-${p.userId}-${p.campaignId}`;
  if (select.manualEarningsOverride)
    out.manualEarningsOverride = p.manualEarningsOverride;
  if (select.connectedAccount) {
    const sel =
      (select.connectedAccount as { select?: Record<string, unknown> })
        .select ?? {};
    const acc: Record<string, unknown> = {};
    if (sel.userId) acc.userId = p.userId;
    if (sel.username) acc.username = `${p.userId}-handle`;
    out.connectedAccount = acc;
  }
  if (select.unifiedVideoLink)
    out.unifiedVideoLink = p.unifiedVideoId
      ? { unifiedVideoId: p.unifiedVideoId }
      : null;
  return out;
}

/**
 * Install a PlatformPost mock that FILTERS the fixture set by the where clause
 * it receives (campaign scope, user scope, window, earnings/media-type
 * filters), so every read in the aggregation path sees realistic slices.
 */
function setPosts(posts: FixturePost[]): void {
  mockPrisma.platformPost.findMany.mockImplementation(
    (args: {
      where?: Record<string, unknown>;
      select?: Record<string, unknown>;
    }) => {
      const where = args?.where ?? {};
      const acc = (where.connectedAccount ?? {}) as Record<string, unknown>;
      let rows = posts;

      if (typeof acc.campaignId === "string") {
        rows = rows.filter((p) => p.campaignId === acc.campaignId);
      }
      if (typeof acc.userId === "string") {
        rows = rows.filter((p) => p.userId === acc.userId);
      } else if (acc.userId && typeof acc.userId === "object") {
        const ids = (acc.userId as { in?: string[] }).in ?? [];
        rows = rows.filter((p) => ids.includes(p.userId));
      }
      const postedAt = where.postedAt as { gte?: Date } | undefined;
      if (postedAt?.gte) {
        rows = rows.filter(
          (p) => p.postedAt != null && p.postedAt >= postedAt.gte!,
        );
      }
      if (where.excludeFromEarnings === false) {
        rows = rows.filter((p) => !p.excludeFromEarnings);
      }
      const mediaType = where.mediaType as { in?: string[] } | undefined;
      if (mediaType?.in) {
        rows = rows.filter((p) => mediaType.in!.includes(p.mediaType));
      }

      return Promise.resolve(rows.map((p) => project(p, args?.select ?? {})));
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  // Viewer-earnings campaign read: no pay rate configured → $0 (not the focus).
  mockPrisma.campaign.findUnique.mockResolvedValue(null);
});

describe("getCampaignCreatorIdentities", () => {
  it("synthesizes a fallback identity for an id with no User row (input order preserved)", async () => {
    // Only VIEWER has a User row; ORPHAN does not.
    mockPrisma.user.findMany.mockResolvedValue([
      { id: VIEWER, name: "Me", image: "img-me" },
    ]);

    const identities = await getCampaignCreatorIdentities([VIEWER, ORPHAN]);

    expect(identities).toEqual([
      { creatorId: VIEWER, name: "Me", image: "img-me" },
      { creatorId: ORPHAN, name: null, image: null },
    ]);
  });

  it("returns one identity per id even when NO id has a User row", async () => {
    mockPrisma.user.findMany.mockResolvedValue([]);

    const identities = await getCampaignCreatorIdentities([ORPHAN, VIEWER]);

    expect(identities.map((i) => i.creatorId)).toEqual([ORPHAN, VIEWER]);
    expect(identities.every((i) => i.name === null && i.image === null)).toBe(
      true,
    );
  });

  it("returns [] for an empty cohort without querying", async () => {
    await expect(getCampaignCreatorIdentities([])).resolves.toEqual([]);
    expect(mockPrisma.user.findMany).not.toHaveBeenCalled();
  });
});

describe("buildCampaignAnalytics — orphan-id roster consistency", () => {
  it("keeps hero.totalCreators and the creators band counting the SAME cohort when an id has no User row", async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: VIEWER, name: "Me", image: null },
    ]);
    setPosts([
      mkPost("p-viewer", VIEWER, 100),
      mkPost("p-orphan", ORPHAN, 50, { likeCount: 5 }),
    ]);

    const ids = [VIEWER, ORPHAN];
    const identities = await getCampaignCreatorIdentities(ids);
    const analytics = await buildCampaignAnalytics(
      CAMPAIGN,
      ids,
      identities,
      VIEWER,
      "30d",
    );

    // Hero headcount = the full id list…
    expect(analytics.hero.totalCreators).toBe(2);
    // …and the creators band aggregates the SAME cohort (the invariant the
    // orphan id used to break: it was dropped from the identity list, so the
    // band totalled 1 while the hero said 2).
    expect(analytics.creators.activity.total).toBe(
      analytics.hero.totalCreators,
    );
    // Both creators posted recently → both active.
    expect(analytics.creators.activity.active).toBe(2);
    expect(analytics.creators.activity.dormant).toBe(0);

    // The orphan renders in every per-creator band (null name → UI fallback).
    for (const rows of [
      analytics.creators.engagement,
      analytics.creators.momentum,
      analytics.creators.avgViews,
    ]) {
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.creatorId)).toContain(ORPHAN);
    }
    const orphanEngagement = analytics.creators.engagement.find(
      (r) => r.creatorId === ORPHAN,
    );
    expect(orphanEngagement).toMatchObject({
      name: null,
      views: 50,
      interactions: 5,
    });

    // The orphan's content also participates in the hero reach totals.
    expect(analytics.hero.totalViews).toBe(150);
    expect(analytics.hero.totalVideos).toBe(2);
  });
});
