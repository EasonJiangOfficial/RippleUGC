/**
 * Test-coverage gap (found while auditing #1059's fix) — EVERY existing
 * `refresh-public-creator-*.test.ts` file mocks `syncPublicCreatorProfile`
 * as `vi.fn(async () => null)`, so no test anywhere asserted that a
 * NON-null result actually reaches the `prisma.publicCreator.update` call's
 * `data` via the `...(profileFields ?? {})` spread at
 * lib/scrape/refresh-public-creator.ts:390. Verified before writing this
 * file: deleting that spread entirely left the full existing suite green
 * (60/60 passing across all 10 sibling files) — proof the wiring had zero
 * test coverage.
 *
 * This file mocks `syncPublicCreatorProfile` to resolve a real
 * `PublicCreatorProfileFields` object and asserts the three profile keys
 * land in the SAME update call ALONGSIDE the pre-existing
 * `lastScrapedAt`/`scrapeError`/`maxVideoViews` fields — the merge is the
 * point, not just the three new keys in isolation.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findUniqueMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() =>
  vi.fn<
    (args: {
      where: { id: string };
      data: Record<string, unknown>;
    }) => Promise<unknown>
  >(async () => ({})),
);
const findManyVideos = vi.hoisted(() =>
  vi.fn<() => Promise<Array<{ platformVideoId: string }>>>(async () => []),
);
const upsertVideo = vi.hoisted(() => vi.fn(async () => ({ id: "row" })));
const aggregateVideos = vi.hoisted(() =>
  vi.fn<
    () => Promise<{ _max: { viewCount: number | null } }>
  >(async () => ({ _max: { viewCount: null } })),
);

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: findUniqueMock,
      update: updateMock,
    },
    publicCreatorVideo: {
      findMany: findManyVideos,
      upsert: upsertVideo,
      aggregate: aggregateVideos,
    },
    connectedAccount: { findFirst: vi.fn(async () => null) },
    platformPost: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
    },
  },
}));

const tiktokScrapeMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: (...args: unknown[]) => tiktokScrapeMock(...args),
}));

// The one thing this suite is actually about: unlike every sibling
// refresh-public-creator-*.test.ts file (which stubs this as `async () =>
// null` and therefore never exercises the merge), resolve a REAL non-null
// PublicCreatorProfileFields payload so the `...(profileFields ?? {})`
// spread at refresh-public-creator.ts:390 has something to merge.
const syncProfileMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/public-creator-profile-sync", () => ({
  syncPublicCreatorProfile: (...args: unknown[]) => syncProfileMock(...args),
}));

vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  fetchInstagramCreatorPostsViaRapidApiWithCutoff: vi.fn(),
}));
vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/thumbnail-mirror")
  >("@/lib/inspiration/thumbnail-mirror");
  return {
    ...actual,
    mirrorThumbnails: async (
      items: ReadonlyArray<{ key: string; url: string | null }>,
    ) =>
      items.map((it) =>
        it.url
          ? { url: it.url, durable: true as const }
          : { url: null, durable: false as const, reason: "no-url" as const },
      ),
  };
});
vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => ({
    get: async () => null,
    set: async () => "OK",
    incrby: async () => 1,
    expire: async () => 1,
  }),
}));
vi.mock("@/lib/queue", () => ({
  popularCreatorEnrichQueue: { add: vi.fn(async () => ({ id: "job" })) },
}));
vi.mock("@/lib/inspiration/enrichment-batch-run", () => ({
  upsertEnrichmentBatch: vi.fn(async () => undefined),
}));

let refreshPublicCreator: typeof import("@/lib/scrape/refresh-public-creator").refreshPublicCreator;

function tiktokVideo(id: string, viewCount: number) {
  return {
    platformVideoId: id,
    caption: "caption",
    thumbnailUrl: `https://t/${id}.jpg`,
    mediaUrl: "https://t/clip.mp4",
    postUrl: `https://tiktok.com/@u/video/${id}`,
    viewCount,
    likeCount: 50,
    commentCount: 5,
    postedAt: new Date("2026-06-01T00:00:00.000Z"),
  };
}

function creator(
  overrides: Partial<{
    source: "ADMIN" | "PLATFORM";
    excludedByAdmin: boolean;
    maxVideoViews: number;
    profileSyncedAt: Date | null;
  }> = {},
) {
  return {
    id: "c1",
    platform: "TIKTOK",
    username: "creator1",
    isPopular: false,
    autoActive: false,
    source: "ADMIN" as const,
    excludedByAdmin: false,
    maxVideoViews: 0,
    igUserId: null,
    graphApiUnavailable: false,
    lastScrapedAt: new Date("2026-07-01T00:00:00.000Z"),
    profileSyncedAt: null,
    ...overrides,
  };
}

/** The `data` payload of the success-path publicCreator.update call. */
function successUpdateData(): Record<string, unknown> {
  const call = updateMock.mock.calls.find(
    (c) => c[0]?.data?.scrapeError === null,
  );
  if (!call) throw new Error("no success-path update recorded");
  return call[0].data;
}

beforeEach(async () => {
  vi.clearAllMocks();
  aggregateVideos.mockResolvedValue({ _max: { viewCount: null } });
  findManyVideos.mockResolvedValue([]);
  upsertVideo.mockResolvedValue({ id: "row" });
  ({ refreshPublicCreator } = await import(
    "@/lib/scrape/refresh-public-creator"
  ));
});

describe("refreshPublicCreator — profile-sync fields reach the update call (wiring gap)", () => {
  it("merges followerCount/profilePicUrl/profileSyncedAt INTO the same update call as lastScrapedAt/scrapeError/maxVideoViews", async () => {
    findUniqueMock.mockResolvedValue(creator({ maxVideoViews: 10 }));
    tiktokScrapeMock.mockResolvedValue([tiktokVideo("v1", 500)]);
    aggregateVideos.mockResolvedValue({ _max: { viewCount: 500 } });

    const profileSyncedAt = new Date("2026-07-25T00:00:00.000Z");
    syncProfileMock.mockResolvedValue({
      followerCount: 12345,
      profilePicUrl: "https://media.rippleugc.com/avatars/creator1.jpg",
      profileSyncedAt,
    });

    const result = await refreshPublicCreator("c1");

    expect(result.error).toBeUndefined();
    const data = successUpdateData();

    // The three NEW keys this test exists to cover.
    expect(data.followerCount).toBe(12345);
    expect(data.profilePicUrl).toBe(
      "https://media.rippleugc.com/avatars/creator1.jpg",
    );
    expect(data.profileSyncedAt).toBe(profileSyncedAt);

    // The merge is the point: the pre-existing fields must land in the
    // SAME call, not be clobbered or split across a second update.
    expect(data.lastScrapedAt).toBeInstanceOf(Date);
    expect(data.scrapeError).toBeNull();
    expect(data.maxVideoViews).toBe(500);

    // Exactly one success-path update call — not two separate writes.
    const successCalls = updateMock.mock.calls.filter(
      (c) => c[0]?.data?.scrapeError === null,
    );
    expect(successCalls).toHaveLength(1);
  });

  it("omits profilePicUrl/followerCount (but still writes profileSyncedAt) when the provider snapshot has neither", async () => {
    // Mirrors syncPublicCreatorProfile's own contract (PublicCreatorProfileFields:
    // followerCount/profilePicUrl are OPTIONAL, profileSyncedAt is required) —
    // a partial snapshot must still merge cleanly, never write `undefined`
    // over a previously-good stored value.
    findUniqueMock.mockResolvedValue(creator());
    tiktokScrapeMock.mockResolvedValue([tiktokVideo("v1", 1)]);
    aggregateVideos.mockResolvedValue({ _max: { viewCount: 1 } });

    const profileSyncedAt = new Date("2026-07-25T00:00:00.000Z");
    syncProfileMock.mockResolvedValue({ profileSyncedAt });

    await refreshPublicCreator("c1");

    const data = successUpdateData();
    expect(data.profileSyncedAt).toBe(profileSyncedAt);
    expect(data).not.toHaveProperty("followerCount");
    expect(data).not.toHaveProperty("profilePicUrl");
    expect(data.lastScrapedAt).toBeInstanceOf(Date);
    expect(data.scrapeError).toBeNull();
  });

  it("writes NO profile keys when syncPublicCreatorProfile resolves null (cadence/budget gate not due) — the pre-existing sibling-test behavior", async () => {
    findUniqueMock.mockResolvedValue(creator());
    tiktokScrapeMock.mockResolvedValue([tiktokVideo("v1", 1)]);
    aggregateVideos.mockResolvedValue({ _max: { viewCount: 1 } });
    syncProfileMock.mockResolvedValue(null);

    await refreshPublicCreator("c1");

    const data = successUpdateData();
    expect(data).not.toHaveProperty("followerCount");
    expect(data).not.toHaveProperty("profilePicUrl");
    expect(data).not.toHaveProperty("profileSyncedAt");
    expect(data.lastScrapedAt).toBeInstanceOf(Date);
    expect(data.scrapeError).toBeNull();
  });
});
