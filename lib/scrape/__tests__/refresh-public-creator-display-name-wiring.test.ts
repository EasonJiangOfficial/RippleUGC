/**
 * `PublicCreator.displayName` is filled from the FEED scrape — PR #1119's
 * explicitly-deferred follow-up.
 *
 * Measured in production 2026-07-27: 457 of 572 creator rows have
 * `displayName` NULL, 296 of them with at least one video (i.e. live on the
 * inspiration surfaces). The PROFILE endpoint could fill them but is
 * cadence-gated to once every PROFILE_SYNC_INTERVAL_DAYS per creator and
 * BILLED — 92 rows already sit `displayName: null` WITH `profileSyncedAt`
 * stamped, so that path will not revisit them for days. The FEED scrape runs
 * on every rotation turn and already parses the author's name; it was simply
 * being discarded because `InspirationVideoData` carried no field for it.
 *
 * These assert the wiring end-to-end through `refreshPublicCreator`: the feed
 * name reaches the SAME `prisma.publicCreator.update` call, the PROFILE name
 * still wins when it ran, and a name already on the row is never overwritten.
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

function tiktokVideo(
  id: string,
  authorDisplayName: string | null | undefined,
) {
  return {
    platformVideoId: id,
    caption: "caption",
    thumbnailUrl: `https://t/${id}.jpg`,
    mediaUrl: "https://t/clip.mp4",
    postUrl: `https://tiktok.com/@u/video/${id}`,
    viewCount: 100,
    likeCount: 5,
    commentCount: 1,
    postedAt: new Date("2026-06-01T00:00:00.000Z"),
    ...(authorDisplayName === undefined ? {} : { authorDisplayName }),
  };
}

function creator(overrides: Partial<{ displayName: string | null }> = {}) {
  return {
    id: "c1",
    platform: "TIKTOK",
    username: "creator1",
    displayName: null,
    isPopular: false,
    autoActive: false,
    source: "ADMIN" as const,
    excludedByAdmin: false,
    promotedByAdmin: false,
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
  syncProfileMock.mockResolvedValue(null);
  ({ refreshPublicCreator } = await import(
    "@/lib/scrape/refresh-public-creator"
  ));
});

describe("refreshPublicCreator — displayName filled from the feed scrape", () => {
  it("writes the feed author's name when the row has none and the profile sync did not run", async () => {
    // The 92-row production case: profileSyncedAt already stamped, so
    // syncPublicCreatorProfile returns null (not due) — the feed is the ONLY
    // source available, and before this change it was thrown away.
    findUniqueMock.mockResolvedValue(creator({ displayName: null }));
    tiktokScrapeMock.mockResolvedValue([
      tiktokVideo("v1", null),
      tiktokVideo("v2", "Maria Lifts"),
    ]);

    await refreshPublicCreator("c1");

    const data = successUpdateData();
    expect(data.displayName).toBe("Maria Lifts");
    // Merged into the SAME write, not a second update.
    expect(data.lastScrapedAt).toBeInstanceOf(Date);
    expect(data.scrapeError).toBeNull();
    expect(
      updateMock.mock.calls.filter((c) => c[0]?.data?.scrapeError === null),
    ).toHaveLength(1);
  });

  it("NEVER overwrites a displayName the row already has", async () => {
    findUniqueMock.mockResolvedValue(
      creator({ displayName: "Admin Entered Name" }),
    );
    tiktokScrapeMock.mockResolvedValue([tiktokVideo("v1", "Feed Name")]);

    await refreshPublicCreator("c1");

    expect(successUpdateData()).not.toHaveProperty("displayName");
  });

  it("lets the PROFILE endpoint's name WIN over the feed's when both are present", async () => {
    // Precedence (lib/inspiration/creator-display-name.ts): row > profile >
    // feed. The profile endpoint is the authoritative source; the feed only
    // covers the gap while the profile cadence has not come round.
    findUniqueMock.mockResolvedValue(creator({ displayName: null }));
    tiktokScrapeMock.mockResolvedValue([tiktokVideo("v1", "Feed Name")]);
    syncProfileMock.mockResolvedValue({
      displayName: "Profile Name",
      profileSyncedAt: new Date("2026-07-25T00:00:00.000Z"),
    });

    await refreshPublicCreator("c1");

    expect(successUpdateData().displayName).toBe("Profile Name");
  });

  it("writes NO displayName key when no video carries an author name", async () => {
    // Must be an ABSENT key, never `displayName: null` — a scrape with no
    // author object must not blank a name.
    findUniqueMock.mockResolvedValue(creator({ displayName: null }));
    tiktokScrapeMock.mockResolvedValue([
      tiktokVideo("v1", null),
      tiktokVideo("v2", undefined),
    ]);

    await refreshPublicCreator("c1");

    expect(successUpdateData()).not.toHaveProperty("displayName");
  });
});
