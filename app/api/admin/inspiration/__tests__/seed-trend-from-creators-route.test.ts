/**
 * Tests for POST /api/admin/inspiration/seed-trend-from-creators.
 *
 * Verifies:
 *   - non-admin gets 403
 *   - missing nicheId returns 400
 *   - unknown nicheId returns 404
 *   - rate limit returns 429
 *   - happy path upserts each popular-creator video into TrendVideo and
 *     reports the seeded / skipped counts
 *   - re-running is idempotent (upserts return the same seeded count and the
 *     downstream DB isn't double-rowed thanks to the unique constraint
 *     emulated by the in-memory store)
 *   - nudges the trend-enrich queue when at least one row seeded
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Auth mock ──────────────────────────────────────────────────────────────
const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

// ─── Rate-limit mock ────────────────────────────────────────────────────────
const checkRateLimitMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
}));

// ─── Queue mock ─────────────────────────────────────────────────────────────
const trendEnrichAddMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/queue", () => ({
  trendEnrichQueue: { add: trendEnrichAddMock },
}));

// ─── Prisma mock (in-memory store with a fake unique constraint) ────────────
const store = vi.hoisted(() => ({
  niches: new Map<string, { id: string; name: string }>(),
  publicCreatorVideos: [] as Array<{
    platformVideoId: string;
    caption: string | null;
    thumbnailUrl: string | null;
    mediaUrl: string | null;
    postUrl: string;
    viewCount: number;
    likeCount: number;
    commentCount: number;
    postedAt: Date;
    creator: {
      platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
      username: string;
      popularNicheId: string | null;
      isPopular: boolean;
    };
  }>,
  trendVideos: new Map<string, {
    id: string;
    nicheId: string;
    platform: string;
    platformVideoId: string;
    creatorHandle: string;
    caption: string | null;
    thumbnailUrl: string | null;
  }>(),
  seq: 0,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    niche: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        return store.niches.get(where.id) ?? null;
      }),
    },
    publicCreatorVideo: {
      findMany: vi.fn(
        async ({
          where,
        }: {
          where: { creator: { isPopular: boolean; popularNicheId: string } };
        }) => {
          const wantedNiche = where.creator.popularNicheId;
          return store.publicCreatorVideos
            .filter(
              (v) =>
                v.creator.isPopular &&
                v.creator.popularNicheId === wantedNiche,
            )
            .map((v) => ({
              platformVideoId: v.platformVideoId,
              caption: v.caption,
              thumbnailUrl: v.thumbnailUrl,
              mediaUrl: v.mediaUrl,
              postUrl: v.postUrl,
              viewCount: v.viewCount,
              likeCount: v.likeCount,
              commentCount: v.commentCount,
              postedAt: v.postedAt,
              creator: {
                platform: v.creator.platform,
                username: v.creator.username,
                popularNicheId: v.creator.popularNicheId,
              },
            }));
        },
      ),
    },
    trendVideo: {
      upsert: vi.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: {
            platform_platformVideoId: {
              platform: string;
              platformVideoId: string;
            };
          };
          create: {
            nicheId: string;
            platform: string;
            platformVideoId: string;
            creatorHandle: string;
            caption: string | null;
            thumbnailUrl: string | null;
          };
          update: { nicheId: string };
        }) => {
          const key = `${where.platform_platformVideoId.platform}::${where.platform_platformVideoId.platformVideoId}`;
          const existing = store.trendVideos.get(key);
          if (existing) {
            existing.nicheId = update.nicheId;
            return existing;
          }
          const row = {
            id: `tv-${++store.seq}`,
            nicheId: create.nicheId,
            platform: create.platform,
            platformVideoId: create.platformVideoId,
            creatorHandle: create.creatorHandle,
            caption: create.caption,
            thumbnailUrl: create.thumbnailUrl,
          };
          store.trendVideos.set(key, row);
          return row;
        },
      ),
    },
  },
}));

// ─── Thumbnail-mirror mock ──────────────────────────────────────────────────
// The route imports the BATCH helper `mirrorThumbnails`; mock it but keep
// `isDurableThumbnailUrl` real so the idempotency guard (already-durable
// urls skip mirroring with zero network) is exercised end-to-end.
const mirrorThumbnailsMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/thumbnail-mirror")
  >("@/lib/inspiration/thumbnail-mirror");
  return { ...actual, mirrorThumbnails: mirrorThumbnailsMock };
});

// Import AFTER mocks.
import { POST } from "@/app/api/admin/inspiration/seed-trend-from-creators/route";

function makeReq(query = ""): NextRequest {
  return new NextRequest(
    `http://localhost/api/admin/inspiration/seed-trend-from-creators${query}`,
    { method: "POST" },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  store.niches.clear();
  store.publicCreatorVideos = [];
  store.trendVideos.clear();
  store.seq = 0;
  requireAdminMock.mockResolvedValue({ userId: "u-admin", error: null });
  checkRateLimitMock.mockResolvedValue({ allowed: true });
  trendEnrichAddMock.mockResolvedValue({ id: "job-1" });
  // Default: mirror succeeds, returning a durable media.rippleugc.com url.
  mirrorThumbnailsMock.mockImplementation(
    async (items: ReadonlyArray<{ key: string; url: string | null }>) =>
      items.map((it) =>
        it.url
          ? {
              url: `https://media.rippleugc.com/inspiration/example-videos/${it.key}.jpg`,
              durable: true,
            }
          : { url: null, durable: false, reason: "no-url" as const },
      ),
  );
});

function seedCreator(nicheId: string | null, count: number, prefix = "vid") {
  for (let i = 0; i < count; i++) {
    store.publicCreatorVideos.push({
      platformVideoId: `${prefix}-${i}`,
      caption: `caption ${i}`,
      thumbnailUrl: `https://thumb/${i}`,
      mediaUrl: `https://media/${i}`,
      postUrl: `https://post/${i}`,
      viewCount: 100 + i,
      likeCount: 10 + i,
      commentCount: 1 + i,
      postedAt: new Date("2026-01-01T00:00:00Z"),
      creator: {
        platform: "TIKTOK",
        username: "demo",
        popularNicheId: nicheId,
        isPopular: true,
      },
    });
  }
}

describe("POST /api/admin/inspiration/seed-trend-from-creators", () => {
  it("returns 403 when caller is not an admin", async () => {
    const forbidden = new Response(JSON.stringify({ error: "Forbidden" }), {
      status: 403,
    });
    requireAdminMock.mockResolvedValueOnce({ userId: null, error: forbidden });

    const res = await POST(makeReq("?nicheId=fitness-niche"));
    expect(res.status).toBe(403);
  });

  it("returns 400 when nicheId is missing", async () => {
    const res = await POST(makeReq());
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/nicheId/);
  });

  it("returns 404 when the niche does not exist", async () => {
    const res = await POST(makeReq("?nicheId=ghost"));
    expect(res.status).toBe(404);
  });

  it("returns 429 when the rate limit is exhausted", async () => {
    store.niches.set("fitness-niche", { id: "fitness-niche", name: "Fitness" });
    checkRateLimitMock.mockResolvedValueOnce({ allowed: false });

    const res = await POST(makeReq("?nicheId=fitness-niche"));
    expect(res.status).toBe(429);
  });

  it("seeds every popular-creator video for the niche into TrendVideo", async () => {
    store.niches.set("fitness-niche", { id: "fitness-niche", name: "Fitness" });
    seedCreator("fitness-niche", 3);

    const res = await POST(makeReq("?nicheId=fitness-niche"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      seeded: 3,
      skipped: 0,
      nicheId: "fitness-niche",
    });
    expect(store.trendVideos.size).toBe(3);
    expect(trendEnrichAddMock).toHaveBeenCalledTimes(1);
  });

  it("scopes correctly — videos in other niches are not seeded", async () => {
    store.niches.set("fitness-niche", { id: "fitness-niche", name: "Fitness" });
    store.niches.set("beauty-niche", { id: "beauty-niche", name: "Beauty" });
    seedCreator("fitness-niche", 2, "fit");
    seedCreator("beauty-niche", 5, "bty");

    const res = await POST(makeReq("?nicheId=fitness-niche"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.seeded).toBe(2);
    expect(store.trendVideos.size).toBe(2);
    for (const row of store.trendVideos.values()) {
      expect(row.nicheId).toBe("fitness-niche");
    }
  });

  it("idempotent — re-running upserts the same rows without duplicating", async () => {
    store.niches.set("fitness-niche", { id: "fitness-niche", name: "Fitness" });
    seedCreator("fitness-niche", 4);

    const res1 = await POST(makeReq("?nicheId=fitness-niche"));
    expect((await res1.json()).seeded).toBe(4);
    expect(store.trendVideos.size).toBe(4);

    // Skip the rate-limit gate on the repeat call.
    checkRateLimitMock.mockResolvedValueOnce({ allowed: true });
    const res2 = await POST(makeReq("?nicheId=fitness-niche"));
    expect((await res2.json()).seeded).toBe(4);
    // Still 4 — upserts hit the existing rows.
    expect(store.trendVideos.size).toBe(4);
  });

  it("mirrors each source thumbnail to durable storage BEFORE the upsert — the TrendVideo row is born durable", async () => {
    store.niches.set("fitness-niche", { id: "fitness-niche", name: "Fitness" });
    seedCreator("fitness-niche", 2);

    const res = await POST(makeReq("?nicheId=fitness-niche"));
    expect(res.status).toBe(200);

    expect(mirrorThumbnailsMock).toHaveBeenCalledTimes(1);
    const items = mirrorThumbnailsMock.mock.calls[0][0];
    expect(items).toEqual([
      { key: "trend-TIKTOK-vid-0", url: "https://thumb/0" },
      { key: "trend-TIKTOK-vid-1", url: "https://thumb/1" },
    ]);

    for (const row of store.trendVideos.values()) {
      expect(row.thumbnailUrl).toMatch(/^https:\/\/media\.rippleugc\.com\//);
    }
  });

  it("does NOT throw and falls back to the original (still-ephemeral) url when mirroring fails (fail-open)", async () => {
    mirrorThumbnailsMock.mockImplementation(
      async (items: ReadonlyArray<{ key: string; url: string | null }>) =>
        items.map((it) => ({
          url: it.url,
          durable: false,
          reason: "upstream-not-ok" as const,
        })),
    );
    store.niches.set("fitness-niche", { id: "fitness-niche", name: "Fitness" });
    seedCreator("fitness-niche", 1);

    const res = await POST(makeReq("?nicheId=fitness-niche"));

    expect(res.status).toBe(200);
    expect((await res.json()).seeded).toBe(1);
    const [row] = [...store.trendVideos.values()];
    expect(row.thumbnailUrl).toBe("https://thumb/0");
  });

  it("does NOT nudge the enrich queue when nothing seeded", async () => {
    store.niches.set("fitness-niche", { id: "fitness-niche", name: "Fitness" });

    const res = await POST(makeReq("?nicheId=fitness-niche"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.seeded).toBe(0);
    expect(trendEnrichAddMock).not.toHaveBeenCalled();
  });
});
