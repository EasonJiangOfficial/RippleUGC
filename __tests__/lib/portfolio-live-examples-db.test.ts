/**
 * Tests for the candidate-loading DB layer (`lib/portfolio/live-examples-db.ts`).
 *
 * THE REGRESSION UNDER TEST: candidates used to be loaded with ONE
 * globally-capped top-N-by-views query. A smaller brand whose best video
 * ranked below the global cutoff never reached `pickTopLiveExamples`, so
 * the round-robin brand spread silently failed for creators with many
 * high-view posts on another brand. The fix queries each brand bucket
 * (every campaign brand + the organic/unbranded bucket) independently.
 *
 * The prisma mock here is a tiny in-memory query engine: it honors the
 * `where` filters, `orderBy: viewCount desc` and `take` of each
 * `platformPost.findMany` call, so the starvation scenario is exercised
 * for real (a global cap WOULD drop the small brand's rows) instead of
 * just asserting call shapes.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const accountFindManyMock = vi.fn();
const platformPostFindManyMock = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      findMany: (args: unknown) => accountFindManyMock(args),
    },
    platformPost: {
      findMany: (args: unknown) => platformPostFindManyMock(args),
    },
  },
}));

import { fetchLiveExampleCandidates } from "@/lib/portfolio/live-examples-db";
import {
  pickTopLiveExamples,
  LIVE_EXAMPLES_MAX,
} from "@/lib/portfolio/live-examples";

// ─── in-memory PlatformPost table ────────────────────────────────────────────

interface Row {
  id: string;
  platform: string;
  viewCount: number;
  mediaUrl: string | null;
  caption: string | null;
  postedAt: Date;
  connectedAccountId: string;
  markedIrrelevantAt: Date | null;
  unifiedVideoId: string | null;
}

function row(overrides: Partial<Row> & { id: string; connectedAccountId: string }): Row {
  return {
    platform: "INSTAGRAM",
    viewCount: 1000,
    mediaUrl: `https://cdn.example.com/${overrides.id}.jpg`,
    caption: null,
    postedAt: new Date("2026-06-01T00:00:00.000Z"),
    markedIrrelevantAt: null,
    unifiedVideoId: null,
    ...overrides,
  };
}

let table: Row[] = [];

interface PostQueryArgs {
  where: {
    connectedAccountId: { in: string[] };
    platform: { in: string[] };
    viewCount: { gt: number };
    mediaUrl: { not: null };
    markedIrrelevantAt: null;
  };
  orderBy: { viewCount: "desc" };
  take: number;
}

/** Faithful enough query engine for the exact query shape the layer issues. */
function runPostQuery(args: PostQueryArgs) {
  return table
    .filter(
      (r) =>
        args.where.connectedAccountId.in.includes(r.connectedAccountId) &&
        args.where.platform.in.includes(r.platform) &&
        r.viewCount > args.where.viewCount.gt &&
        r.mediaUrl !== null &&
        r.markedIrrelevantAt === null,
    )
    .sort((a, b) => b.viewCount - a.viewCount)
    .slice(0, args.take)
    .map((r) => ({
      id: r.id,
      platform: r.platform,
      viewCount: r.viewCount,
      mediaUrl: r.mediaUrl,
      caption: r.caption,
      postedAt: r.postedAt,
      connectedAccountId: r.connectedAccountId,
      unifiedVideoLink: r.unifiedVideoId
        ? { unifiedVideoId: r.unifiedVideoId }
        : null,
    }));
}

function account(
  id: string,
  brand: { id: string; brandName: string | null } | null,
  campaignName = "Camp",
) {
  return {
    id,
    campaign: brand
      ? { name: campaignName, brandId: brand.id, brand }
      : null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  table = [];
  accountFindManyMock.mockResolvedValue([]);
  platformPostFindManyMock.mockImplementation(async (args: PostQueryArgs) =>
    runPostQuery(args),
  );
});

// ─── scoping & trivial cases ─────────────────────────────────────────────────

describe("fetchLiveExampleCandidates — scoping", () => {
  it("returns [] for an empty selection without touching the DB", async () => {
    const out = await fetchLiveExampleCandidates({ userId: "u1", accountIds: [] });
    expect(out).toEqual([]);
    expect(accountFindManyMock).not.toHaveBeenCalled();
    expect(platformPostFindManyMock).not.toHaveBeenCalled();
  });

  it("double-scopes accounts to the owner and live IG/TikTok connections", async () => {
    await fetchLiveExampleCandidates({ userId: "u1", accountIds: ["a1", "a2"] });
    expect(accountFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: { in: ["a1", "a2"] },
          userId: "u1",
          disconnectedAt: null,
          platform: { in: ["INSTAGRAM", "TIKTOK"] },
        },
      }),
    );
  });

  it("returns [] (no post queries) when no selected account survives scoping", async () => {
    accountFindManyMock.mockResolvedValue([]);
    const out = await fetchLiveExampleCandidates({
      userId: "u1",
      accountIds: ["stolen-or-stale"],
    });
    expect(out).toEqual([]);
    expect(platformPostFindManyMock).not.toHaveBeenCalled();
  });
});

// ─── per-bucket querying (the fix) ───────────────────────────────────────────

describe("fetchLiveExampleCandidates — per-brand-bucket candidate pool", () => {
  it("issues one capped query PER brand bucket, organic accounts sharing one", async () => {
    accountFindManyMock.mockResolvedValue([
      account("acc-big", { id: "B1", brandName: "BigCo" }),
      account("acc-org-1", null), // no campaign → organic
      account("acc-small", { id: "B2", brandName: "SmallCo" }),
      // Creator-only campaign (no brandId) → organic too.
      {
        id: "acc-org-2",
        campaign: { name: "Solo", brandId: null, brand: null },
      },
    ]);

    await fetchLiveExampleCandidates({
      userId: "u1",
      accountIds: ["acc-big", "acc-org-1", "acc-small", "acc-org-2"],
    });

    expect(platformPostFindManyMock).toHaveBeenCalledTimes(3);
    const queried = platformPostFindManyMock.mock.calls.map(
      (call) => (call[0] as PostQueryArgs).where.connectedAccountId.in,
    );
    expect(queried).toContainEqual(["acc-big"]);
    expect(queried).toContainEqual(["acc-small"]);
    expect(queried).toContainEqual(["acc-org-1", "acc-org-2"]);

    // Every bucket query carries the full eligibility filter + bucket cap.
    for (const [args] of platformPostFindManyMock.mock.calls as [PostQueryArgs][]) {
      expect(args.where.platform).toEqual({ in: ["INSTAGRAM", "TIKTOK"] });
      expect(args.where.viewCount).toEqual({ gt: 0 });
      expect(args.where.mediaUrl).toEqual({ not: null });
      expect(args.where.markedIrrelevantAt).toBeNull();
      expect(args.orderBy).toEqual({ viewCount: "desc" });
      expect(args.take).toBe(LIVE_EXAMPLES_MAX * 4);
    }
  });

  it("REGRESSION: a small brand below the big brand's cutoff still enters the pool and the pick", async () => {
    // HAND-CHECKED. BigCo has 320 posts (10M down to ~9.7M views) — more
    // than any sane global cap. SmallCo's single best video has 500 views,
    // i.e. below BigCo's 8th video AND below a 300-row global cutoff. The
    // old single-query layer returned only BigCo rows, so the round-robin
    // never saw SmallCo. Per-bucket queries must surface it.
    accountFindManyMock.mockResolvedValue([
      account("acc-big", { id: "B1", brandName: "BigCo" }),
      account("acc-small", { id: "B2", brandName: "SmallCo" }),
    ]);
    table = [
      ...Array.from({ length: 320 }, (_, i) =>
        row({
          id: `big-${String(i + 1).padStart(3, "0")}`,
          connectedAccountId: "acc-big",
          viewCount: 10_000_000 - i * 1000,
        }),
      ),
      row({ id: "small-1", connectedAccountId: "acc-small", viewCount: 500 }),
    ];

    const candidates = await fetchLiveExampleCandidates({
      userId: "u1",
      accountIds: ["acc-big", "acc-small"],
    });

    // The pool itself contains the small brand's video…
    const small = candidates.find((c) => c.postId === "small-1");
    expect(small).toMatchObject({
      brandKey: "B2",
      brandName: "SmallCo",
      viewCount: 500,
    });

    // …and the round-robin gives SmallCo a tile. Hand-check: buckets
    // BigCo(10M) → SmallCo(500). Round 0: big-001, small-1; rounds 1-6:
    // big-002 … big-007 (8 picks). Display order = views desc.
    const picks = pickTopLiveExamples(candidates);
    expect(picks).toHaveLength(LIVE_EXAMPLES_MAX);
    expect(picks.map((p) => p.postId)).toEqual([
      "big-001",
      "big-002",
      "big-003",
      "big-004",
      "big-005",
      "big-006",
      "big-007",
      "small-1",
    ]);
    expect(picks[7].brand).toBe("SmallCo");
  });

  it("dedups a cross-brand unified group ACROSS buckets — one tile, best post wins", async () => {
    // HAND-CHECKED. The same clip lives on BigCo's IG (90 views) and
    // SmallCo's TikTok (120 views) → union carries BOTH rows, but the
    // picker's unified-group dedup keeps only the TikTok post (more views),
    // attributed to SmallCo. BigCo still leads with its own top post.
    accountFindManyMock.mockResolvedValue([
      account("acc-big", { id: "B1", brandName: "BigCo" }),
      account("acc-small", { id: "B2", brandName: "SmallCo" }),
    ]);
    table = [
      row({ id: "big-top", connectedAccountId: "acc-big", viewCount: 1000 }),
      row({
        id: "dup-big",
        connectedAccountId: "acc-big",
        viewCount: 90,
        unifiedVideoId: "uv1",
      }),
      row({
        id: "dup-small",
        connectedAccountId: "acc-small",
        platform: "TIKTOK",
        viewCount: 120,
        unifiedVideoId: "uv1",
      }),
    ];

    const candidates = await fetchLiveExampleCandidates({
      userId: "u1",
      accountIds: ["acc-big", "acc-small"],
    });
    // The union really contains the group twice (once per bucket)…
    expect(
      candidates.filter((c) => c.unifiedVideoId === "uv1").map((c) => c.postId).sort(),
    ).toEqual(["dup-big", "dup-small"]);

    // …and the pick renders it once.
    const picks = pickTopLiveExamples(candidates);
    expect(picks.map((p) => p.postId)).toEqual(["big-top", "dup-small"]);
    expect(picks[1]).toMatchObject({
      platform: "TIKTOK",
      views: 120,
      brand: "SmallCo",
    });
  });

  it("keeps the organic bucket unaffected: brand-less attribution rides through", async () => {
    // HAND-CHECKED. One branded account, two organic ones. Organic posts
    // share a bucket, keep null brand fields, and compete as one bucket in
    // the spread: buckets X(100k) → organic(90k); round 0: x1, o1;
    // round 1: x2, o2. Display order: x1, x2, o1, o2.
    accountFindManyMock.mockResolvedValue([
      account("acc-x", { id: "X", brandName: "Xan" }),
      account("acc-org-1", null),
      {
        id: "acc-org-2",
        campaign: { name: "Solo", brandId: null, brand: null },
      },
    ]);
    table = [
      row({ id: "x1", connectedAccountId: "acc-x", viewCount: 100_000 }),
      row({ id: "x2", connectedAccountId: "acc-x", viewCount: 95_000 }),
      row({ id: "o1", connectedAccountId: "acc-org-1", viewCount: 90_000 }),
      row({ id: "o2", connectedAccountId: "acc-org-2", viewCount: 80_000 }),
    ];

    const candidates = await fetchLiveExampleCandidates({
      userId: "u1",
      accountIds: ["acc-x", "acc-org-1", "acc-org-2"],
    });
    for (const id of ["o1", "o2"]) {
      expect(candidates.find((c) => c.postId === id)).toMatchObject({
        brandKey: null,
        brandName: null,
      });
    }

    const picks = pickTopLiveExamples(candidates);
    expect(picks.map((p) => p.postId)).toEqual(["x1", "x2", "o1", "o2"]);
    expect(picks[2].brand).toBeNull();
    expect(picks[3].brand).toBeNull();
  });

  it("ineligible rows never enter any bucket (filtered in the query)", async () => {
    accountFindManyMock.mockResolvedValue([
      account("acc-x", { id: "X", brandName: "Xan" }),
    ]);
    table = [
      row({ id: "ok", connectedAccountId: "acc-x", viewCount: 10 }),
      row({ id: "zero", connectedAccountId: "acc-x", viewCount: 0 }),
      row({ id: "nothumb", connectedAccountId: "acc-x", mediaUrl: null }),
      row({
        id: "disowned",
        connectedAccountId: "acc-x",
        markedIrrelevantAt: new Date(),
      }),
      row({ id: "yt", connectedAccountId: "acc-x", platform: "YOUTUBE" }),
    ];
    const candidates = await fetchLiveExampleCandidates({
      userId: "u1",
      accountIds: ["acc-x"],
    });
    expect(candidates.map((c) => c.postId)).toEqual(["ok"]);
    expect(candidates[0].markedIrrelevant).toBe(false);
  });
});
