/**
 * THE producer gap, closed: a pasted reference link now auto-enqueues phase-2
 * enrichment.
 *
 * Why this path and not the others: `resolvePublicCreatorVideoFromUrl`
 * find-or-creates a PublicCreator that deliberately NEVER sets `isPopular`
 * (manual references must not pollute the popular/trending surfaces), and the
 * row is not campaign-linked either — so it matches NEITHER arm of the
 * recurring enrich poll's creator scope in worker/popular-creator-enrich.ts.
 * Before this change nothing enqueued it, which meant a pasted video could
 * never be transcribed, embedded or vector-indexed AT ALL.
 *
 * ORDERING PROOF: revert the `enqueueAutoEnrich` call in
 * lib/posts/reference-from-url.ts and the four "enqueues" tests below fail
 * (0 calls instead of 1); revert `fastFields` in the create branch and the
 * fast-path tests fail (hook/format undefined). Both were confirmed red
 * before the implementation was added.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    // findMany backs the postUrl-identity rung of findExistingReference (the
    // Instagram shortcode-vs-pk bridge); default [] = library miss, which is
    // what every test in this file assumes.
    publicCreatorVideo: {
      findFirst: vi.fn(),
      findMany: vi.fn(async () => []),
      upsert: vi.fn(),
    },
    trendVideo: { findUnique: vi.fn(), findMany: vi.fn(async () => []) },
    publicCreator: { upsert: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const enrichAddMock = vi.hoisted(() =>
  vi.fn<(name: string, data: unknown, opts: { jobId: string }) => Promise<{ id: string }>>(async () => ({ id: "job" })),
);
vi.mock("@/lib/queue", () => ({
  popularCreatorEnrichQueue: { add: enrichAddMock },
}));

const { fetchSingleVideoMock } = vi.hoisted(() => ({
  fetchSingleVideoMock: vi.fn(),
}));
vi.mock("@/lib/scrape/fetch-single-video", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/scrape/fetch-single-video")
  >("@/lib/scrape/fetch-single-video");
  return { ...actual, fetchSingleVideo: fetchSingleVideoMock };
});

const { mirrorThumbnailMock } = vi.hoisted(() => ({
  mirrorThumbnailMock: vi.fn(),
}));
vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/thumbnail-mirror")
  >("@/lib/inspiration/thumbnail-mirror");
  return { ...actual, mirrorThumbnails: mirrorThumbnailMock };
});

import { resolvePublicCreatorVideoFromUrl } from "@/lib/posts/reference-from-url";

const TIKTOK_URL = "https://www.tiktok.com/@chefjohn/video/7300000000000000001";
const IG_URL = "https://www.instagram.com/reel/CxyzABC123/";
const YT_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

function metadata(over: Record<string, unknown> = {}) {
  return {
    platform: "TIKTOK",
    platformVideoId: "7300000000000000001",
    caption: "day in my life as a line cook",
    thumbnailUrl: "https://cdn.tiktok.com/t.jpg",
    viewCount: 1000,
    likeCount: 50,
    commentCount: 5,
    postedAt: new Date("2026-07-01T00:00:00.000Z"),
    ...over,
  };
}

/** The create-branch object the production upsert built. */
function createBranch() {
  return prismaMock.publicCreatorVideo.upsert.mock.calls[0][0].create as Record<
    string,
    unknown
  >;
}

/** All jobIds handed to the enrich queue, in call order. */
function jobIds(): string[] {
  return enrichAddMock.mock.calls.map(
    (c) => (c[2] as unknown as { jobId: string }).jobId,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.publicCreatorVideo.findFirst.mockResolvedValue(null);
  prismaMock.trendVideo.findUnique.mockResolvedValue(null);
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  prismaMock.trendVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreator.upsert.mockResolvedValue({ id: "creator-1" });
  prismaMock.publicCreatorVideo.upsert.mockResolvedValue({
    id: "pcv-new",
    enrichedAt: null,
    unEnrichable: false,
  });
  fetchSingleVideoMock.mockResolvedValue(metadata());
  mirrorThumbnailMock.mockImplementation(
    async (items: ReadonlyArray<{ key: string; url: string | null }>) =>
      items.map((it) =>
        it.url
          ? { url: `https://media.rippleugc.com/x/${it.key}.jpg`, durable: true }
          : { url: null, durable: false, reason: "no-url" as const },
      ),
  );
  enrichAddMock.mockResolvedValue({ id: "job" });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("resolvePublicCreatorVideoFromUrl — automatic enrichment enqueue", () => {
  it("enqueues EXACTLY ONE enrichment job for a newly-created row", async () => {
    await resolvePublicCreatorVideoFromUrl(TIKTOK_URL);

    expect(enrichAddMock).toHaveBeenCalledTimes(1);
    const [, data] = enrichAddMock.mock.calls[0] as unknown as [
      string,
      { videoIds: string[] },
    ];
    expect(data).toEqual({ videoIds: ["pcv-new"] });
  });

  it("also enqueues for Instagram", async () => {
    fetchSingleVideoMock.mockResolvedValue(
      metadata({ platform: "INSTAGRAM", platformVideoId: "CxyzABC123" }),
    );
    await resolvePublicCreatorVideoFromUrl(IG_URL);
    expect(enrichAddMock).toHaveBeenCalledTimes(1);
  });

  it("enqueues NOTHING for a YouTube paste — YouTube has no scraper/enricher, ever", async () => {
    fetchSingleVideoMock.mockResolvedValue(
      metadata({ platform: "YOUTUBE", platformVideoId: "dQw4w9WgXcQ" }),
    );

    const res = await resolvePublicCreatorVideoFromUrl(YT_URL);

    // The reference itself still resolves — the fast path is unaffected.
    expect(res.referenceVideoId).toBe("pcv-new");
    expect(prismaMock.publicCreatorVideo.upsert).toHaveBeenCalledTimes(1);
    // …but no doomed job is queued.
    expect(enrichAddMock).not.toHaveBeenCalled();
  });

  it("enqueues NOTHING when the paste hits the library and reuses an existing row", async () => {
    prismaMock.publicCreatorVideo.findFirst.mockResolvedValue({ id: "pcv-old" });

    await resolvePublicCreatorVideoFromUrl(TIKTOK_URL);

    expect(prismaMock.publicCreatorVideo.upsert).not.toHaveBeenCalled();
    expect(enrichAddMock).not.toHaveBeenCalled();
  });

  it("enqueues NOTHING when the upserted row is already enriched", async () => {
    prismaMock.publicCreatorVideo.upsert.mockResolvedValue({
      id: "pcv-done",
      enrichedAt: new Date("2026-07-20T00:00:00.000Z"),
      unEnrichable: false,
    });

    await resolvePublicCreatorVideoFromUrl(TIKTOK_URL);

    expect(enrichAddMock).not.toHaveBeenCalled();
  });

  it("enqueues NOTHING when the row is terminally unEnrichable — a permanent failure stops retrying", async () => {
    prismaMock.publicCreatorVideo.upsert.mockResolvedValue({
      id: "pcv-dead",
      enrichedAt: null,
      unEnrichable: true,
    });

    await resolvePublicCreatorVideoFromUrl(TIKTOK_URL);

    expect(enrichAddMock).not.toHaveBeenCalled();
  });

  it("re-pasting the SAME un-enriched video the same day reuses ONE job key — no storm", async () => {
    // Simulates the short-link branch where the library check is skipped and
    // the upsert is reached again for a row that already exists.
    await resolvePublicCreatorVideoFromUrl(TIKTOK_URL);
    await resolvePublicCreatorVideoFromUrl(TIKTOK_URL);
    await resolvePublicCreatorVideoFromUrl(TIKTOK_URL);

    expect(enrichAddMock).toHaveBeenCalledTimes(3);
    // BullMQ stores ONE job for a repeated jobId, so distinct keys is the
    // real request volume.
    expect(new Set(jobIds()).size).toBe(1);
  });

  it("still resolves the reference when the enqueue fails — a Redis outage cannot break a paste", async () => {
    enrichAddMock.mockRejectedValue(new Error("ECONNREFUSED"));

    const res = await resolvePublicCreatorVideoFromUrl(TIKTOK_URL);

    expect(res).toEqual({
      type: "PUBLIC_CREATOR_VIDEO",
      referenceVideoId: "pcv-new",
      created: true,
    });
  });

  it("selects enrichedAt + unEnrichable back so the guard has real state to read", async () => {
    await resolvePublicCreatorVideoFromUrl(TIKTOK_URL);
    const select = prismaMock.publicCreatorVideo.upsert.mock.calls[0][0]
      .select as Record<string, boolean>;
    expect(select).toMatchObject({
      id: true,
      enrichedAt: true,
      unEnrichable: true,
    });
  });
});

describe("resolvePublicCreatorVideoFromUrl — phase-1 fast fields", () => {
  it("writes hook + format in the SAME statement as the row (no 15-minute wait)", async () => {
    await resolvePublicCreatorVideoFromUrl(TIKTOK_URL);

    const create = createBranch();
    expect(create.hook).toBe("day in my life as a line cook");
    expect(create.format).toBe("Day in the life");
  });

  it("does NOT stamp enrichedAt — the row must stay claimable for transcript + embedding", async () => {
    await resolvePublicCreatorVideoFromUrl(TIKTOK_URL);
    expect(createBranch()).not.toHaveProperty("enrichedAt");
  });

  it("does NOT put hook/format in the UPDATE branch — a re-paste must not clobber a transcript-derived hook", async () => {
    await resolvePublicCreatorVideoFromUrl(TIKTOK_URL);
    const update = prismaMock.publicCreatorVideo.upsert.mock.calls[0][0]
      .update as Record<string, unknown>;
    expect(update).not.toHaveProperty("hook");
    expect(update).not.toHaveProperty("format");
  });

  it("degrades to nulls when the scraper returned no caption", async () => {
    fetchSingleVideoMock.mockResolvedValue(metadata({ caption: null }));
    await resolvePublicCreatorVideoFromUrl(TIKTOK_URL);
    const create = createBranch();
    expect(create.hook).toBeNull();
    expect(create.format).toBeNull();
  });
});
