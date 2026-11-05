/**
 * Unit tests for the brand Top-Creators aggregation (`aggregateTopCreators`) in
 * `lib/community/dashboard/top-creators.ts`.
 *
 * Pinned invariants:
 *  - Creators are ranked by in-range VIEWS desc (tie → de-duped videos desc →
 *    creatorId asc), a TOTAL/deterministic order for stable offset pagination.
 *  - Views de-dup per UnifiedVideo per creator: a cross-posted video's reach
 *    counts ONCE (best platform), so a cross-poster isn't double-credited.
 *  - The same UnifiedVideo on two DIFFERENT creators is NOT merged.
 *  - The query filters PlatformPost by the resolved range window AND, when a
 *    brand id is passed, by `connectedAccount.campaign.brandId` (#244) — never a
 *    campaignId.
 *  - Trailing-window ranges resolve off an injectable `now`; custom is inclusive
 *    of the end day; pagination returns the right batch + cursor over DE-DUPED
 *    creators; empty members → empty page without querying.
 *
 * `prisma` + `resolveDisplayImage` are mocked; the real rollup/ranking runs.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  platformPost: { findMany: vi.fn() },
  // Account-handle lookup for the page slice (TopCreator.accounts). Default
  // (empty) set in beforeEach; per-test overrides exercise the handle mapping.
  connectedAccount: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (img: string | null) =>
    Promise.resolve(img ? `resolved:${img}` : null),
}));

import {
  aggregateTopCreators,
  TOP_CREATORS_MAX_LIMIT,
} from "@/lib/community/dashboard/top-creators";

interface PostStub {
  views?: number | null;
  userId?: string;
  uv?: string | null;
  postedAt?: Date | null;
  platform?: string;
  platformPostId?: string;
}
let postSeq = 0;
function post(stub: PostStub) {
  const id = `pp-${++postSeq}`;
  return {
    id,
    platform: stub.platform ?? "INSTAGRAM",
    platformPostId: stub.platformPostId ?? id,
    viewCount: stub.views ?? null,
    postedAt: stub.postedAt ?? new Date("2026-01-01T00:00:00Z"),
    connectedAccount: { userId: stub.userId ?? "creator-a" },
    unifiedVideoLink: stub.uv ? { unifiedVideoId: stub.uv } : null,
  };
}

const IDENTS = [
  { creatorId: "alice", name: "Alice", image: "a.jpg" },
  { creatorId: "bob", name: "Bob", image: null },
  { creatorId: "carol", name: "Carol", image: null },
  { creatorId: "solo", name: "Solo", image: null },
];

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
});

describe("aggregateTopCreators · the shared creator rule", () => {
  it.each([false, true])("a twin-connected account counts its video once in either row order (reverse=%s)", async (reverse) => {
    // Quadri's case: one TikTok post synced on two live rows; only one row
    // carries the UnifiedVideo link that also joins the IG copy.
    const rows = [
      post({ userId: "alice", views: 300, platform: "TIKTOK", platformPostId: "tt-1", uv: "uv-1" }),
      post({ userId: "alice", views: 300, platform: "TIKTOK", platformPostId: "tt-1" }),
      post({ userId: "alice", views: 100, platform: "INSTAGRAM", uv: "uv-1" }),
    ];
    if (reverse) rows.reverse();
    mockPrisma.platformPost.findMany.mockResolvedValue(rows);
    const page = await aggregateTopCreators(["alice"], IDENTS, { range: "all" });
    expect(page.creators[0]).toMatchObject({ creatorId: "alice", views: 300, videos: 1 });
  });

  it("a collab media id on two creators' accounts counts for EACH creator", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ userId: "alice", views: 900, platformPostId: "ig-collab" }),
      post({ userId: "bob", views: 900, platformPostId: "ig-collab" }),
    ]);
    const page = await aggregateTopCreators(["alice", "bob"], IDENTS, { range: "all" });
    expect(page.creators.map((c) => [c.creatorId, c.views, c.videos])).toEqual([
      ["alice", 900, 1],
      ["bob", 900, 1],
    ]);
  });
});

describe("aggregateTopCreators · query shape + scoping", () => {
  it("empty members → empty page, no query", async () => {
    const page = await aggregateTopCreators([], [], { range: "all" });
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    expect(page).toEqual({
      creators: [],
      nextOffset: null,
      total: 0,
      range: "all",
    });
  });

  it("BRAND: scopes PlatformPost to connectedAccount.campaign.brandId (#244)", async () => {
    await aggregateTopCreators(["alice"], IDENTS, { range: "all" }, "brand-z");
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.userId.in).toEqual(["alice"]);
    expect(where.connectedAccount.disconnectedAt).toBeNull();
    expect(where.connectedAccount.campaign).toEqual({ brandId: "brand-z" });
    expect(where).not.toHaveProperty("campaignId");
  });

  it("COMMUNITY (no brand id): omits the campaign filter", async () => {
    await aggregateTopCreators(["alice"], IDENTS, { range: "all" });
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.campaign).toBeUndefined();
  });

  it("applies the resolved postedAt window (week, off injectable now)", async () => {
    const now = new Date("2026-06-08T12:00:00Z");
    await aggregateTopCreators(["alice"], IDENTS, { range: "week", now }, "b");
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt.gte.getTime()).toBe(
      now.getTime() - 7 * 24 * 60 * 60 * 1000,
    );
  });

  it("all-time omits the postedAt filter entirely", async () => {
    await aggregateTopCreators(["alice"], IDENTS, { range: "all" }, "b");
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt).toBeUndefined();
  });

  it("custom range applies an end-of-day-inclusive window", async () => {
    await aggregateTopCreators(
      ["alice"],
      IDENTS,
      { range: "custom", start: "2026-01-01", end: "2026-01-31" },
      "b",
    );
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt.gte.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(where.postedAt.lte.toISOString()).toBe("2026-01-31T23:59:59.999Z");
  });
});

describe("aggregateTopCreators · ranking + dedup", () => {
  it("ranks creators by total in-range views desc", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ userId: "alice", views: 100 }),
      post({ userId: "bob", views: 900 }),
      post({ userId: "carol", views: 400 }),
    ]);
    const page = await aggregateTopCreators(
      ["alice", "bob", "carol"],
      IDENTS,
      { range: "all" },
      "b",
    );
    expect(page.creators.map((c) => c.creatorId)).toEqual([
      "bob",
      "carol",
      "alice",
    ]);
    expect(page.creators[0].views).toBe(900);
    expect(page.creators[0].name).toBe("Bob");
    expect(page.total).toBe(3);
  });

  it("sums multiple standalone posts per creator", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ userId: "alice", views: 100 }),
      post({ userId: "alice", views: 250 }),
      post({ userId: "bob", views: 300 }),
    ]);
    const page = await aggregateTopCreators(
      ["alice", "bob"],
      IDENTS,
      { range: "all" },
      "b",
    );
    // alice = 350 > bob = 300.
    expect(page.creators.map((c) => c.creatorId)).toEqual(["alice", "bob"]);
    expect(page.creators[0].views).toBe(350);
    expect(page.creators[0].videos).toBe(2);
  });

  it("de-dups a cross-posted video's reach to the best platform (counts once)", async () => {
    // Alice cross-posts one video to 3 platforms (9000/3000/1000 views) → counts
    // as 1 video, 9000 views (best). Bob has a single 5000-view standalone.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ userId: "alice", views: 9000, uv: "uv-1" }),
      post({ userId: "alice", views: 3000, uv: "uv-1" }),
      post({ userId: "alice", views: 1000, uv: "uv-1" }),
      post({ userId: "bob", views: 5000 }),
    ]);
    const page = await aggregateTopCreators(
      ["alice", "bob"],
      IDENTS,
      { range: "all" },
      "b",
    );
    expect(page.creators.map((c) => c.creatorId)).toEqual(["alice", "bob"]);
    expect(page.creators[0].views).toBe(9000); // NOT 13000
    expect(page.creators[0].videos).toBe(1); // de-duped video
    expect(page.creators[1].views).toBe(5000);
  });

  it("counts distinct UnifiedVideos + standalone posts as separate videos", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ userId: "alice", views: 100, uv: "uv-1" }),
      post({ userId: "alice", views: 200, uv: "uv-2" }),
      post({ userId: "alice", views: 50 }), // standalone
    ]);
    const page = await aggregateTopCreators(
      ["alice"],
      IDENTS,
      { range: "all" },
      "b",
    );
    expect(page.creators[0].videos).toBe(3);
    expect(page.creators[0].views).toBe(350);
  });

  it("does NOT merge the same UnifiedVideo across different creators", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ userId: "alice", views: 100, uv: "uv-x" }),
      post({ userId: "bob", views: 80, uv: "uv-x" }),
    ]);
    const page = await aggregateTopCreators(
      ["alice", "bob"],
      IDENTS,
      { range: "all" },
      "b",
    );
    expect(page.total).toBe(2);
    expect(page.creators.find((c) => c.creatorId === "alice")?.views).toBe(100);
    expect(page.creators.find((c) => c.creatorId === "bob")?.views).toBe(80);
  });

  it("breaks a view tie by de-duped video count desc, then creatorId asc", async () => {
    // alice + bob both 500 views; alice has 2 videos, bob 1 → alice first.
    // carol also 500 views, 2 videos → tie with alice on videos → creatorId asc
    // ('alice' < 'carol') → alice, carol, bob.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ userId: "alice", views: 300 }),
      post({ userId: "alice", views: 200 }),
      post({ userId: "bob", views: 500 }),
      post({ userId: "carol", views: 300 }),
      post({ userId: "carol", views: 200 }),
    ]);
    const page = await aggregateTopCreators(
      ["alice", "bob", "carol"],
      IDENTS,
      { range: "all" },
      "b",
    );
    expect(page.creators.map((c) => c.creatorId)).toEqual([
      "alice",
      "carol",
      "bob",
    ]);
  });

  it("coalesces null views to 0", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ userId: "alice", views: null }),
      post({ userId: "bob", views: 10 }),
    ]);
    const page = await aggregateTopCreators(
      ["alice", "bob"],
      IDENTS,
      { range: "all" },
      "b",
    );
    expect(page.creators[0].creatorId).toBe("bob");
    expect(page.creators.find((c) => c.creatorId === "alice")?.views).toBe(0);
  });

  it("resolves the display image for the page rows", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ userId: "alice", views: 100 }),
    ]);
    const page = await aggregateTopCreators(
      ["alice"],
      IDENTS,
      { range: "all" },
      "b",
    );
    expect(page.creators[0].image).toBe("resolved:a.jpg");
  });

  it("passes through the identity email (null when the caller omits it)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ userId: "alice", views: 100 }),
      post({ userId: "bob", views: 50 }),
    ]);
    const page = await aggregateTopCreators(
      ["alice", "bob"],
      [
        { creatorId: "alice", name: "Alice", email: "alice@ex.com", image: null },
        { creatorId: "bob", name: "Bob", image: null }, // no email passed
      ],
      { range: "all" },
      "b",
    );
    expect(page.creators[0].email).toBe("alice@ex.com");
    expect(page.creators[1].email).toBeNull();
  });

  it("maps connected-account handles per page creator, deduped, brand-scoped", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ userId: "alice", views: 100 }),
    ]);
    mockPrisma.connectedAccount.findMany.mockResolvedValueOnce([
      { id: "ig1", userId: "alice", platform: "INSTAGRAM", username: "alice_ig", platformUserId: null },
      // Duplicate handle on the same platform (e.g. reconnect) → deduped.
      { id: "ig2", userId: "alice", platform: "INSTAGRAM", username: "Alice_IG", platformUserId: null },
      { id: "tt1", userId: "alice", platform: "TIKTOK", username: "alice_tt", platformUserId: null },
      // Handle-less legacy row → skipped.
      { id: "yt1", userId: "alice", platform: "YOUTUBE", username: null, platformUserId: null },
    ]);
    const page = await aggregateTopCreators(
      ["alice"],
      IDENTS,
      { range: "all" },
      "brand-1",
    );
    expect(page.creators[0].accounts).toEqual([
      {
        platform: "INSTAGRAM",
        username: "alice_ig",
        profileUrl: "https://www.instagram.com/alice_ig/",
      },
      {
        platform: "TIKTOK",
        username: "alice_tt",
        profileUrl: "https://www.tiktok.com/@alice_tt",
      },
    ]);
    // The account lookup is pinned to the brand's campaign accounts (#244) and
    // excludes disconnected accounts.
    const args = mockPrisma.connectedAccount.findMany.mock.calls[0][0];
    expect(args.where).toMatchObject({
      userId: { in: ["alice"] },
      disconnectedAt: null,
      campaign: { brandId: "brand-1" },
    });
  });

  it("returns empty accounts (and runs NO account query) for an empty page", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    const page = await aggregateTopCreators(
      ["alice"],
      IDENTS,
      { range: "all" },
      "b",
    );
    expect(page.creators).toEqual([]);
    expect(mockPrisma.connectedAccount.findMany).not.toHaveBeenCalled();
  });
});

describe("aggregateTopCreators · pagination", () => {
  function manyCreators(n: number) {
    // creator i has views = n - i, so c0 ranks first.
    return Array.from({ length: n }, (_, i) =>
      post({ userId: `c${String(i).padStart(3, "0")}`, views: n - i }),
    );
  }
  const bigIdents = Array.from({ length: 100 }, (_, i) => ({
    creatorId: `c${String(i).padStart(3, "0")}`,
    name: `C${i}`,
    image: null,
  }));
  const bigIds = bigIdents.map((m) => m.creatorId);

  it("returns the first `limit` creators + a nextOffset cursor", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue(manyCreators(25));
    const page = await aggregateTopCreators(
      bigIds,
      bigIdents,
      { range: "all", offset: 0, limit: 10 },
      "b",
    );
    expect(page.creators).toHaveLength(10);
    expect(page.creators[0].creatorId).toBe("c000");
    expect(page.nextOffset).toBe(10);
    expect(page.total).toBe(25);
  });

  it("returns the NEXT batch from a non-zero offset (no skip/repeat)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue(manyCreators(25));
    const page1 = await aggregateTopCreators(
      bigIds,
      bigIdents,
      { range: "all", offset: 0, limit: 10 },
      "b",
    );
    const page2 = await aggregateTopCreators(
      bigIds,
      bigIdents,
      { range: "all", offset: page1.nextOffset ?? 0, limit: 10 },
      "b",
    );
    const seen = [...page1.creators, ...page2.creators].map((c) => c.creatorId);
    expect(new Set(seen).size).toBe(20); // no overlap
    expect(page2.creators[0].creatorId).toBe("c010");
    expect(page2.nextOffset).toBe(20);
  });

  it("the last partial batch exhausts the cursor (nextOffset null)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue(manyCreators(25));
    const page = await aggregateTopCreators(
      bigIds,
      bigIdents,
      { range: "all", offset: 20, limit: 10 },
      "b",
    );
    expect(page.creators).toHaveLength(5);
    expect(page.nextOffset).toBeNull();
  });

  it("an offset past the end returns an empty page (no crash) with null cursor", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue(manyCreators(5));
    const page = await aggregateTopCreators(
      bigIds,
      bigIdents,
      { range: "all", offset: 100, limit: 10 },
      "b",
    );
    expect(page.creators).toEqual([]);
    expect(page.nextOffset).toBeNull();
    expect(page.total).toBe(5);
  });

  it("clamps an over-large limit to the max", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue(manyCreators(100));
    const page = await aggregateTopCreators(
      bigIds,
      bigIdents,
      { range: "all", offset: 0, limit: 9999 },
      "b",
    );
    expect(page.creators).toHaveLength(TOP_CREATORS_MAX_LIMIT);
    expect(page.nextOffset).toBe(TOP_CREATORS_MAX_LIMIT);
  });

  it("pagination is over DE-DUPED creators, not raw posts", async () => {
    // 5 posts but only 2 creators → total 2 regardless of post count.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ userId: "alice", views: 100 }),
      post({ userId: "alice", views: 100 }),
      post({ userId: "alice", views: 100 }),
      post({ userId: "bob", views: 50 }),
      post({ userId: "bob", views: 50 }),
    ]);
    const page = await aggregateTopCreators(
      ["alice", "bob"],
      IDENTS,
      { range: "all", offset: 0, limit: 1 },
      "b",
    );
    expect(page.total).toBe(2);
    expect(page.creators.map((c) => c.creatorId)).toEqual(["alice"]);
    expect(page.nextOffset).toBe(1);
  });
});

describe("aggregateTopCreators · empty range", () => {
  it("a window with no posts returns an empty page (members exist, query ran)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    const page = await aggregateTopCreators(
      ["alice"],
      IDENTS,
      { range: "day", now: new Date("2026-06-08T12:00:00Z") },
      "b",
    );
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalledOnce();
    expect(page.creators).toEqual([]);
    expect(page.nextOffset).toBeNull();
    expect(page.total).toBe(0);
  });
});
