/**
 * Unit tests for the brand Top-Videos query (`aggregateTopVideos`) and its range
 * resolver (`resolveRangeWindow`) in `lib/community/dashboard/content.ts`.
 *
 * Invariants pinned:
 *  - Range presets (day/week/month/all/custom) resolve to the correct `postedAt`
 *    [gte, lte] window (trailing windows off an injectable `now`; custom bounds
 *    inclusive of the end day; invalid custom bounds fall back to no window).
 *  - The query filters PlatformPost by the resolved window AND, when a brand id is
 *    passed, by `connectedAccount.campaign.brandId` (the #244 cross-brand scope) —
 *    never a campaignId. Community (no brand id) omits the campaign filter.
 *  - Videos are de-duped per `creator::unifiedVideo`, ranked by views desc with a
 *    STABLE tie-break, then sliced by [offset, offset+limit).
 *  - Pagination returns the right batch + a `nextOffset` cursor (null when the
 *    range is exhausted) and a de-duped `total` independent of the page.
 *  - Empty members → an empty page without querying.
 *
 * `prisma` + `proxiedThumbUrl` are mocked; the real query/ranking logic runs.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  platformPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/inspiration/thumbnail-proxy", () => ({
  selfHealingThumbUrl: (
    id: string,
    type: string,
    url: string | null | undefined,
  ) => (url ? `heal:${type}:${id}` : null),
}));

import {
  aggregateTopVideos,
  resolveRangeWindow,
  TOP_VIDEOS_MAX_LIMIT,
} from "@/lib/community/dashboard/content";
import type { DashboardPlatform } from "@/lib/community/dashboard-types";

interface PostStub {
  id?: string;
  platform?: DashboardPlatform;
  mediaUrl?: string | null;
  caption?: string | null;
  viewCount?: number | null;
  likeCount?: number | null;
  commentCount?: number | null;
  postedAt?: Date | null;
  userId?: string;
  unifiedVideoId?: string | null;
}
function post(stub: PostStub) {
  return {
    // The PlatformPost PK — keys the self-heal thumbnail url. Distinct column
    // from platformPostId (the provider's id) in prod; the stub reuses one id.
    id: stub.id ?? "pp-1",
    platformPostId: stub.id ?? "pp-1",
    platform: stub.platform ?? "INSTAGRAM",
    mediaUrl: stub.mediaUrl ?? null,
    caption: stub.caption ?? null,
    viewCount: stub.viewCount ?? null,
    likeCount: stub.likeCount ?? null,
    commentCount: stub.commentCount ?? null,
    postedAt: stub.postedAt ?? new Date("2026-01-01T00:00:00Z"),
    connectedAccount: { userId: stub.userId ?? "creator-a" },
    unifiedVideoLink: stub.unifiedVideoId
      ? { unifiedVideoId: stub.unifiedVideoId }
      : null,
  };
}

const IDENTS = [{ creatorId: "solo", name: "Solo" }];

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
});

// ─────────────────────────── resolveRangeWindow ────────────────────────────

describe("resolveRangeWindow", () => {
  const NOW = new Date("2026-06-08T12:00:00Z");
  const DAY = 24 * 60 * 60 * 1000;

  it("day → trailing 24h gte off now, no lte", () => {
    const w = resolveRangeWindow("day", { now: NOW });
    expect(w.gte?.getTime()).toBe(NOW.getTime() - DAY);
    expect(w.lte).toBeUndefined();
  });

  it("week → trailing 7d", () => {
    const w = resolveRangeWindow("week", { now: NOW });
    expect(w.gte?.getTime()).toBe(NOW.getTime() - 7 * DAY);
  });

  it("month → trailing 30d", () => {
    const w = resolveRangeWindow("month", { now: NOW });
    expect(w.gte?.getTime()).toBe(NOW.getTime() - 30 * DAY);
  });

  it("all → no window (gte+lte undefined)", () => {
    const w = resolveRangeWindow("all", { now: NOW });
    expect(w.gte).toBeUndefined();
    expect(w.lte).toBeUndefined();
  });

  it("custom → start gte and end-of-day lte (inclusive of the last day)", () => {
    const w = resolveRangeWindow("custom", {
      start: "2026-01-05",
      end: "2026-01-05",
      now: NOW,
    });
    expect(w.gte?.toISOString()).toBe("2026-01-05T00:00:00.000Z");
    // end extended to the last millisecond of 2026-01-05.
    expect(w.lte?.toISOString()).toBe("2026-01-05T23:59:59.999Z");
  });

  it("custom with invalid/missing bounds → falls back to no window", () => {
    expect(resolveRangeWindow("custom", { start: "not-a-date" }).gte).toBeUndefined();
    expect(resolveRangeWindow("custom", {}).gte).toBeUndefined();
    expect(resolveRangeWindow("custom", {}).lte).toBeUndefined();
  });
});

// ───────────────────────── aggregateTopVideos · query shape ─────────────────

describe("aggregateTopVideos · query shape + scoping", () => {
  it("empty members → empty page, no query", async () => {
    const page = await aggregateTopVideos([], [], { range: "all" });
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    expect(page).toEqual({ videos: [], nextOffset: null, total: 0, range: "all" });
  });

  it("BRAND: scopes PlatformPost to connectedAccount.campaign.brandId (#244)", async () => {
    await aggregateTopVideos(["solo"], IDENTS, { range: "all" }, "brand-z");
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.userId.in).toEqual(["solo"]);
    expect(where.connectedAccount.disconnectedAt).toBeNull();
    expect(where.connectedAccount.campaign).toEqual({ brandId: "brand-z" });
    // Never a campaignId on the post query (BUG A guard).
    expect(where).not.toHaveProperty("campaignId");
  });

  it("COMMUNITY (no brand id): omits the campaign filter", async () => {
    await aggregateTopVideos(["solo"], IDENTS, { range: "all" });
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.campaign).toBeUndefined();
  });

  // Per-creator brand Top Videos (app/api/brand/creators/[id]/top-videos)
  // passes scopeBrandId: undefined (preserving the #244/#1178 DISPLAY lens
  // via accountWhere) and opts into hiding brand-marked-irrelevant posts via
  // the independent 7th `hideMarkedIrrelevant` param.
  it("hideMarkedIrrelevant (no scopeBrandId): hides brand-marked-irrelevant posts", async () => {
    await aggregateTopVideos(
      ["solo"],
      IDENTS,
      { range: "all" },
      undefined,
      undefined,
      true,
    );
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.markedIrrelevantAt).toBeNull();
  });

  // Regression guard (#1178): hideMarkedIrrelevant must NEVER narrow the
  // account set the way scopeBrandId does. A caller relying on accountWhere
  // for the DISPLAY lens (unattached + personal-campaign accounts included)
  // must see that OR clause pass through UNTOUCHED — no extra top-level
  // `campaign.brandId` clause sneaking in via hideMarkedIrrelevant.
  it("hideMarkedIrrelevant does NOT narrow accounts: the display lens' unattached/personal-campaign OR clause passes through untouched", async () => {
    const displayLensAccountWhere = {
      userId: "solo",
      disconnectedAt: null,
      OR: [
        { campaign: { brandId: "brand-z" } },
        { campaignId: null },
        { campaign: { brandId: null } },
      ],
    };
    await aggregateTopVideos(
      ["solo"],
      IDENTS,
      { range: "all" },
      undefined,
      displayLensAccountWhere,
      true,
    );
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    // markedIrrelevantAt hidden (the opt-in worked)...
    expect(where.markedIrrelevantAt).toBeNull();
    // ...but no top-level `campaign` narrowing was added, and the display
    // lens' OR (including the unattached/personal-campaign clauses) is
    // exactly what was passed in.
    expect(where.connectedAccount).not.toHaveProperty("campaign");
    expect(where.connectedAccount.OR).toEqual([
      { campaign: { brandId: "brand-z" } },
      { campaignId: null },
      { campaign: { brandId: null } },
    ]);
  });

  it("applies the resolved postedAt window to the query (week)", async () => {
    const now = new Date("2026-06-08T12:00:00Z");
    await aggregateTopVideos(["solo"], IDENTS, { range: "week", now }, "brand-z");
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt.gte.getTime()).toBe(
      now.getTime() - 7 * 24 * 60 * 60 * 1000,
    );
  });

  it("all-time omits the postedAt filter entirely", async () => {
    await aggregateTopVideos(["solo"], IDENTS, { range: "all" }, "brand-z");
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt).toBeUndefined();
  });

  it("orders the row read deterministically (views desc, postedAt desc, id asc) so paging is stable", async () => {
    // Without a fixed orderBy the de-dup loop's representative pick (it replaces
    // only on STRICTLY greater views) depends on Postgres physical row order,
    // shifting the ranked list between page requests → offset pagination could
    // skip/repeat videos near a "Show more" boundary. Pin the orderBy so the
    // row sequence — and thus the paged order — is reproducible.
    await aggregateTopVideos(["solo"], IDENTS, { range: "all" }, "brand-z");
    const orderBy = mockPrisma.platformPost.findMany.mock.calls[0][0].orderBy;
    expect(orderBy).toEqual([
      { viewCount: "desc" },
      { postedAt: "desc" },
      { id: "asc" },
    ]);
  });
});

// ───────────────────────── aggregateTopVideos · ranking ─────────────────────

describe("aggregateTopVideos · ranking + dedup", () => {
  it("orders by views desc, proxies thumbnails, resolves creator name", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "low", viewCount: 100, mediaUrl: "https://cdn/low.jpg", userId: "solo" }),
      post({ id: "high", viewCount: 9000, mediaUrl: "https://cdn/high.jpg", userId: "solo" }),
    ]);
    const page = await aggregateTopVideos(["solo"], IDENTS, { range: "all" }, "brand-z");
    expect(page.videos.map((v) => v.platformPostId)).toEqual(["high", "low"]);
    expect(page.videos[0].views).toBe(9000);
    expect(page.videos[0].creatorName).toBe("Solo");
    expect(page.videos[0].thumbnailUrl).toBe("heal:PLATFORM_POST:high");
  });

  it("collapses one UnifiedVideo's cross-platform copies to its highest-view slot", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "tt", platform: "TIKTOK", viewCount: 9000, userId: "solo", unifiedVideoId: "uv-1" }),
      post({ id: "ig", platform: "INSTAGRAM", viewCount: 3000, userId: "solo", unifiedVideoId: "uv-1" }),
      post({ id: "yt", platform: "YOUTUBE", viewCount: 1000, userId: "solo", unifiedVideoId: "uv-1" }),
      post({ id: "other", viewCount: 500, userId: "solo", unifiedVideoId: "uv-2" }),
    ]);
    const page = await aggregateTopVideos(["solo"], IDENTS, { range: "all" }, "brand-z");
    // uv-1 collapses to tt (9000); uv-2 stands alone → 2 entries, not 4.
    expect(page.videos.map((v) => v.platformPostId)).toEqual(["tt", "other"]);
    expect(page.total).toBe(2);
  });

  it("each figure is its best platform, never the sum (owner 2026-11-03: TT 505/11/1 + YT 662/4/0)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "tt", platform: "TIKTOK", viewCount: 505, likeCount: 11, commentCount: 1, userId: "solo", unifiedVideoId: "uv-1" }),
      post({ id: "yt", platform: "YOUTUBE", viewCount: 662, likeCount: 4, commentCount: 0, userId: "solo", unifiedVideoId: "uv-1" }),
    ]);
    const page = await aggregateTopVideos(["solo"], IDENTS, { range: "all" }, "brand-z");
    expect(page.videos).toHaveLength(1);
    const v = page.videos[0];
    expect(v.platformPostId).toBe("yt"); // identity = most-viewed copy
    expect([v.views, v.likes, v.comments]).toEqual([662, 11, 1]);
  });

  it("does NOT merge the same UnifiedVideo across different creators", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "p-alice", viewCount: 100, userId: "alice", unifiedVideoId: "uv-x" }),
      post({ id: "p-bob", viewCount: 80, userId: "bob", unifiedVideoId: "uv-x" }),
    ]);
    const page = await aggregateTopVideos(
      ["alice", "bob"],
      [
        { creatorId: "alice", name: "Alice" },
        { creatorId: "bob", name: "Bob" },
      ],
      { range: "all" },
      "brand-z",
    );
    expect(page.videos.map((v) => v.platformPostId).sort()).toEqual([
      "p-alice",
      "p-bob",
    ]);
    expect(page.total).toBe(2);
  });

  it("ranks a FACEBOOK post with its own platform discriminator (icon source)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "fb", platform: "FACEBOOK", viewCount: 5000, userId: "solo" }),
      post({ id: "ig", platform: "INSTAGRAM", viewCount: 1000, userId: "solo" }),
    ]);
    const page = await aggregateTopVideos(["solo"], IDENTS, { range: "all" }, "brand-z");
    // The FB post ranks first AND keeps platform: "FACEBOOK" — the ranked-row
    // PlatformInline keys its icon/label off this value (no YT fall-through).
    expect(page.videos.map((v) => v.platformPostId)).toEqual(["fb", "ig"]);
    expect(page.videos[0].platform).toBe("FACEBOOK");
  });

  it("breaks view ties stably by postedAt desc then id (deterministic for pagination)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "a", viewCount: 100, postedAt: new Date("2026-01-01T00:00:00Z"), userId: "solo" }),
      post({ id: "b", viewCount: 100, postedAt: new Date("2026-03-01T00:00:00Z"), userId: "solo" }),
      post({ id: "c", viewCount: 100, postedAt: new Date("2026-02-01T00:00:00Z"), userId: "solo" }),
    ]);
    const page = await aggregateTopVideos(["solo"], IDENTS, { range: "all" }, "brand-z");
    // All equal views → newest postedAt first: b (Mar), c (Feb), a (Jan).
    expect(page.videos.map((v) => v.platformPostId)).toEqual(["b", "c", "a"]);
  });
});

// ─────────────────────── aggregateTopVideos · pagination ────────────────────

describe("aggregateTopVideos · pagination", () => {
  function manyPosts(n: number) {
    // Descending views so ranking is the simple input order; ids v0..v{n-1}.
    return Array.from({ length: n }, (_, i) =>
      post({ id: `v${i}`, viewCount: n - i, userId: "solo" }),
    );
  }

  it("returns the first `limit` videos and a nextOffset cursor", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue(manyPosts(25));
    const page = await aggregateTopVideos(
      ["solo"],
      IDENTS,
      { range: "all", offset: 0, limit: 10 },
      "brand-z",
    );
    expect(page.videos).toHaveLength(10);
    expect(page.videos.map((v) => v.platformPostId)).toEqual(
      ["v0", "v1", "v2", "v3", "v4", "v5", "v6", "v7", "v8", "v9"],
    );
    expect(page.nextOffset).toBe(10);
    expect(page.total).toBe(25);
  });

  it("returns the NEXT batch from a non-zero offset", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue(manyPosts(25));
    const page = await aggregateTopVideos(
      ["solo"],
      IDENTS,
      { range: "all", offset: 10, limit: 10 },
      "brand-z",
    );
    expect(page.videos.map((v) => v.platformPostId)).toEqual(
      ["v10", "v11", "v12", "v13", "v14", "v15", "v16", "v17", "v18", "v19"],
    );
    expect(page.nextOffset).toBe(20);
    expect(page.total).toBe(25);
  });

  it("the last partial batch exhausts the cursor (nextOffset null)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue(manyPosts(25));
    const page = await aggregateTopVideos(
      ["solo"],
      IDENTS,
      { range: "all", offset: 20, limit: 10 },
      "brand-z",
    );
    expect(page.videos).toHaveLength(5); // v20..v24
    expect(page.nextOffset).toBeNull();
    expect(page.total).toBe(25);
  });

  it("an offset past the end returns an empty page (no crash) with null cursor", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue(manyPosts(5));
    const page = await aggregateTopVideos(
      ["solo"],
      IDENTS,
      { range: "all", offset: 100, limit: 10 },
      "brand-z",
    );
    expect(page.videos).toEqual([]);
    expect(page.nextOffset).toBeNull();
    expect(page.total).toBe(5);
  });

  it("clamps an over-large limit to the max", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue(manyPosts(100));
    const page = await aggregateTopVideos(
      ["solo"],
      IDENTS,
      { range: "all", offset: 0, limit: 9999 },
      "brand-z",
    );
    expect(page.videos).toHaveLength(TOP_VIDEOS_MAX_LIMIT);
    expect(page.nextOffset).toBe(TOP_VIDEOS_MAX_LIMIT);
  });

  it("equal-view ties across a page boundary: page1+page2 cover every video, no skip/repeat", async () => {
    // 6 videos all tied on views. The DB returns them in the deterministic
    // orderBy contract (views desc, postedAt desc, id asc); paging the SAME
    // ranked list must partition it cleanly. Newest postedAt sorts first, so the
    // expected ranked order is v5,v4,v3,v2,v1,v0 (descending postedAt).
    const tied = Array.from({ length: 6 }, (_, i) =>
      post({
        id: `v${i}`,
        viewCount: 500,
        postedAt: new Date(2026, 0, 1 + i), // v0 oldest … v5 newest
        userId: "solo",
      }),
    );
    // The orderBy guarantees this physical order on every call; mirror it here.
    const ordered = [...tied].sort(
      (a, b) => b.postedAt.getTime() - a.postedAt.getTime(),
    );
    mockPrisma.platformPost.findMany.mockResolvedValue(ordered);

    const page1 = await aggregateTopVideos(
      ["solo"],
      IDENTS,
      { range: "all", offset: 0, limit: 3 },
      "brand-z",
    );
    const page2 = await aggregateTopVideos(
      ["solo"],
      IDENTS,
      { range: "all", offset: page1.nextOffset ?? 0, limit: 3 },
      "brand-z",
    );

    expect(page1.videos.map((v) => v.platformPostId)).toEqual(["v5", "v4", "v3"]);
    expect(page2.videos.map((v) => v.platformPostId)).toEqual(["v2", "v1", "v0"]);
    // Union is the full set with no overlap or gap.
    const seen = [...page1.videos, ...page2.videos].map((v) => v.platformPostId);
    expect(new Set(seen).size).toBe(6);
    expect(page2.nextOffset).toBeNull();
  });

  it("pagination is over DE-DUPED videos, not raw rows", async () => {
    // 3 cross-platform copies of uv-1 + 2 standalone = 3 de-duped videos.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "tt", platform: "TIKTOK", viewCount: 900, userId: "solo", unifiedVideoId: "uv-1" }),
      post({ id: "ig", platform: "INSTAGRAM", viewCount: 800, userId: "solo", unifiedVideoId: "uv-1" }),
      post({ id: "yt", platform: "YOUTUBE", viewCount: 700, userId: "solo", unifiedVideoId: "uv-1" }),
      post({ id: "s1", viewCount: 600, userId: "solo" }),
      post({ id: "s2", viewCount: 500, userId: "solo" }),
    ]);
    const page = await aggregateTopVideos(
      ["solo"],
      IDENTS,
      { range: "all", offset: 0, limit: 2 },
      "brand-z",
    );
    expect(page.total).toBe(3); // de-duped, NOT 5
    expect(page.videos.map((v) => v.platformPostId)).toEqual(["tt", "s1"]);
    expect(page.nextOffset).toBe(2);
  });
});

// ───────────────────────── aggregateTopVideos · sort ────────────────────────

describe("aggregateTopVideos · sort", () => {
  it("omitting `sort` keeps the views ranking byte-identical to before", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "old-high", viewCount: 9000, postedAt: new Date("2026-01-01T00:00:00Z"), userId: "solo" }),
      post({ id: "new-low", viewCount: 100, postedAt: new Date("2026-06-01T00:00:00Z"), userId: "solo" }),
    ]);
    const omitted = await aggregateTopVideos(["solo"], IDENTS, { range: "all" }, "brand-z");
    expect(omitted.videos.map((v) => v.platformPostId)).toEqual(["old-high", "new-low"]);

    const explicit = await aggregateTopVideos(
      ["solo"],
      IDENTS,
      { range: "all", sort: "views" },
      "brand-z",
    );
    expect(explicit.videos).toEqual(omitted.videos);
  });

  it("`recent` re-orders the de-duped list by postedAt desc (views ignored)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "old-high", viewCount: 9000, postedAt: new Date("2026-01-01T00:00:00Z"), userId: "solo" }),
      post({ id: "mid", viewCount: 500, postedAt: new Date("2026-03-01T00:00:00Z"), userId: "solo" }),
      post({ id: "new-low", viewCount: 100, postedAt: new Date("2026-06-01T00:00:00Z"), userId: "solo" }),
    ]);
    const page = await aggregateTopVideos(
      ["solo"],
      IDENTS,
      { range: "all", sort: "recent" },
      "brand-z",
    );
    expect(page.videos.map((v) => v.platformPostId)).toEqual(["new-low", "mid", "old-high"]);
    expect(page.total).toBe(3);
  });

  it("`recent` keeps the BEST-VIEWS representative per UnifiedVideo (a newer low-view copy neither wins the group nor bumps it up)", async () => {
    // uv-1: high-views OLD TikTok copy + low-views NEW IG copy. The dedup is
    // identical under both sorts, so the representative stays the high-views
    // copy and the GROUP sorts by ITS postedAt (Jan) — below the standalone
    // March post, even though uv-1's IG copy is from June.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "tt-old-high", platform: "TIKTOK", viewCount: 9000, postedAt: new Date("2026-01-01T00:00:00Z"), userId: "solo", unifiedVideoId: "uv-1" }),
      post({ id: "ig-new-low", platform: "INSTAGRAM", viewCount: 100, postedAt: new Date("2026-06-01T00:00:00Z"), userId: "solo", unifiedVideoId: "uv-1" }),
      post({ id: "standalone", viewCount: 500, postedAt: new Date("2026-03-01T00:00:00Z"), userId: "solo" }),
    ]);
    const page = await aggregateTopVideos(
      ["solo"],
      IDENTS,
      { range: "all", sort: "recent" },
      "brand-z",
    );
    // Standalone (Mar) above uv-1's representative (Jan); the June copy is gone.
    expect(page.videos.map((v) => v.platformPostId)).toEqual(["standalone", "tt-old-high"]);
    expect(page.total).toBe(2); // de-duped total identical to the views sort
  });

  it("`recent` breaks postedAt ties by platformPostId asc (total order)", async () => {
    const when = new Date("2026-02-01T00:00:00Z");
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "b", viewCount: 10, postedAt: when, userId: "solo" }),
      post({ id: "a", viewCount: 20, postedAt: when, userId: "solo" }),
    ]);
    const page = await aggregateTopVideos(
      ["solo"],
      IDENTS,
      { range: "all", sort: "recent" },
      "brand-z",
    );
    expect(page.videos.map((v) => v.platformPostId)).toEqual(["a", "b"]);
  });

  it("`recent` pages partition the list cleanly across a cursor boundary (no skip/repeat)", async () => {
    // 6 posts, views ASCENDING while dates DESCEND — under `recent` the order
    // is v0..v5 (newest first), the REVERSE of the views ranking, so a stale
    // views-ordered cursor would visibly skip/repeat.
    const posts = Array.from({ length: 6 }, (_, i) =>
      post({
        id: `v${i}`,
        viewCount: 100 + i,
        postedAt: new Date(2026, 5, 30 - i), // v0 newest … v5 oldest
        userId: "solo",
      }),
    );
    mockPrisma.platformPost.findMany.mockResolvedValue(posts);

    const page1 = await aggregateTopVideos(
      ["solo"],
      IDENTS,
      { range: "all", sort: "recent", offset: 0, limit: 3 },
      "brand-z",
    );
    const page2 = await aggregateTopVideos(
      ["solo"],
      IDENTS,
      { range: "all", sort: "recent", offset: page1.nextOffset ?? 0, limit: 3 },
      "brand-z",
    );

    expect(page1.videos.map((v) => v.platformPostId)).toEqual(["v0", "v1", "v2"]);
    expect(page2.videos.map((v) => v.platformPostId)).toEqual(["v3", "v4", "v5"]);
    const seen = [...page1.videos, ...page2.videos].map((v) => v.platformPostId);
    expect(new Set(seen).size).toBe(6);
    expect(page2.nextOffset).toBeNull();
  });
});

// ─────────────────────── aggregateTopVideos · empty range ───────────────────

describe("aggregateTopVideos · empty range", () => {
  it("a window with no posts returns an empty page (members exist, query ran)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]); // window excluded all posts
    const page = await aggregateTopVideos(
      ["solo"],
      IDENTS,
      { range: "day", now: new Date("2026-06-08T12:00:00Z") },
      "brand-z",
    );
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalledOnce();
    expect(page.videos).toEqual([]);
    expect(page.nextOffset).toBeNull();
    expect(page.total).toBe(0);
  });
});
