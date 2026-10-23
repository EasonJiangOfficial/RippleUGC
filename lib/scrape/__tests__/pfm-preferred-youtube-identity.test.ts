/**
 * YouTube identity rules for the PFM-preferred refresh path.
 *
 * WHY THIS FILE EXISTS. 85 PublicCreator rows were minted for YOUTUBE and
 * FACEBOOK that no refresher could ever select, so `refreshPublicCreator` had
 * never once run on any of them (all 85 carried `lastScrapedAt = NULL`, and
 * its unsupported-platform skip stamps that column). Letting them through is
 * only safe under ONE condition, and this file is that condition's proof.
 *
 * The hazard: `PublicCreator.username` on YOUTUBE holds the channel TITLE,
 * not a handle (app/api/oauth/youtube/callback/route.ts stores
 * `snippet.title`). Production measured canonical "maria" worn by 5 distinct
 * channels and "jake" by 4 — 14 accounts silently conflated. Matching by
 * username with `findFirst … orderBy updatedAt desc` therefore picks ONE
 * arbitrarily and attaches one channel's videos to another channel's creator
 * row: silent, plausible-looking corruption of a corpus the product
 * recommends from, strictly worse than the empty rows being fixed.
 *
 * So the rule under test is: resolve a YouTube row ONLY through the
 * `sourcedFromConnectedAccountId` FK — a pointer to exactly one account,
 * which cannot be ambiguous — and when there is no FK, SKIP. Never guess.
 *
 * Every case here also asserts the SCRAPER was not called, not merely that
 * the result looked right: there is no YouTube or Facebook provider in this
 * repo, and RapidAPI is metered (it has already hit a 402).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const findUniqueMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn(async () => ({})));
const findManyVideos = vi.hoisted(() =>
  vi.fn<() => Promise<Array<{ platformVideoId: string }>>>(async () => []),
);
const upsertVideo = vi.hoisted(() =>
  vi.fn(async (args: any) => ({
    id: `row-${args.where.creatorId_platformVideoId.platformVideoId}`,
  })),
);
const connectedAccountFindFirst = vi.hoisted(() => vi.fn());
const connectedAccountFindMany = vi.hoisted(() => vi.fn<() => Promise<Array<{ platformUserId: string }>>>(async () => []));
const platformPostFindFirstMock = vi.hoisted(() => vi.fn());
const platformPostFindManyMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: { findUnique: findUniqueMock, update: updateMock },
    publicCreatorVideo: {
      findMany: findManyVideos,
      upsert: upsertVideo,
      aggregate: vi.fn(async () => ({ _max: { viewCount: null } })),
    },
    connectedAccount: { findFirst: connectedAccountFindFirst, findMany: connectedAccountFindMany },
    platformPost: {
      findFirst: platformPostFindFirstMock,
      findMany: platformPostFindManyMock,
    },
  },
}));

vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => s }));

const igCreatorPostsRapidWithCutoff = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  fetchInstagramCreatorPostsViaRapidApiWithCutoff: igCreatorPostsRapidWithCutoff,
}));

const tiktokScrapeMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: (...args: unknown[]) => tiktokScrapeMock(...args),
}));

vi.mock("@/lib/scrape/public-creator-profile-sync", () => ({
  syncPublicCreatorProfile: vi.fn(async () => null),
}));

vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/thumbnail-mirror")
  >("@/lib/inspiration/thumbnail-mirror");
  return {
    ...actual,
    mirrorThumbnails: async (
      items: ReadonlyArray<{ key: string; url: string | null }>,
    ) => items.map((it) => ({ url: it.url, durable: it.url != null })),
  };
});

vi.mock("@/lib/queue", () => ({
  popularCreatorEnrichQueue: { add: vi.fn(async () => ({ id: "job" })) },
}));
vi.mock("@/lib/inspiration/enrichment-batch-run", () => ({
  upsertEnrichmentBatch: vi.fn(async () => undefined),
}));
vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => ({
    get: async () => null,
    set: async () => "OK",
    incrby: async () => 1,
    expire: async () => 1,
  }),
}));

let refreshPublicCreator: typeof import("@/lib/scrape/refresh-public-creator").refreshPublicCreator;
let pfm: typeof import("@/lib/scrape/pfm-preferred");

beforeEach(async () => {
  vi.clearAllMocks();
  connectedAccountFindMany.mockResolvedValue([]);
  // This suite tests local PFM identity/skip behavior, not YouTube API quota.
  vi.stubEnv("GOOGLE_API_KEY", undefined);
  refreshPublicCreator = (await import("@/lib/scrape/refresh-public-creator"))
    .refreshPublicCreator;
  pfm = await import("@/lib/scrape/pfm-preferred");
  // Belt-and-braces: any RapidAPI call in these paths is a test failure, but
  // an unset key also means a real one could never leave the box.
  delete process.env.RAPIDAPI_KEY;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const NOW = new Date("2026-09-02T12:00:00Z");
const FRESH_SYNC = new Date("2026-09-02T09:00:00Z"); // 3h ago, inside the 6h gate

/** Assert nothing in this repo's paid-provider surface was touched. */
function expectNoProviderCalls() {
  expect(tiktokScrapeMock).not.toHaveBeenCalled();
  expect(igCreatorPostsRapidWithCutoff).not.toHaveBeenCalled();
}

describe("YouTube row with exactly one PFM twin (resolved by FK)", () => {
  it("refreshes from PlatformPost and spends zero provider calls", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);

    findUniqueMock.mockResolvedValueOnce({
      id: "c-yt",
      platform: "YOUTUBE",
      username: "maria", // a channel TITLE — five real channels share it
      sourcedFromConnectedAccountId: "ca-the-right-one",
    });
    findManyVideos.mockResolvedValueOnce([]);
    connectedAccountFindFirst.mockResolvedValueOnce({
      id: "ca-the-right-one",
      username: "maria",
      platform: "YOUTUBE",
      provider: "POST_FOR_ME",
      disconnectedAt: null,
    });
    platformPostFindFirstMock.mockResolvedValueOnce({
      viewsSyncedAt: FRESH_SYNC,
    });
    platformPostFindManyMock.mockResolvedValueOnce([
      {
        platformPostId: "dQw4w9WgXcQ",
        caption: "a real video",
        mediaUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
        permalinkUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        viewCount: 4321,
        likeCount: 21,
        commentCount: 3,
        postedAt: new Date("2026-08-30T00:00:00Z"),
      },
    ]);

    const result = await refreshPublicCreator("c-yt");

    expect(result.error).toBeUndefined();
    expect(result.sourcedFrom).toBe("pfm");
    expect(result.videosFound).toBe(1);
    expect(upsertVideo).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          platformVideoId: "dQw4w9WgXcQ",
          viewCount: 4321,
        }),
      }),
    );
    expectNoProviderCalls();

    // The FK is what resolved it — an id lookup, not a title match.
    expect(connectedAccountFindFirst).toHaveBeenCalledTimes(1);
    expect(connectedAccountFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "ca-the-right-one",
          provider: "POST_FOR_ME",
          disconnectedAt: null,
        }),
      }),
    );
  });
});

describe("YouTube row whose title matches TWO connected accounts", () => {
  it("is SKIPPED — no arbitrary account pick by username, no videos written, no scrape", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);

    // No FK: this row was never minted from a specific account, so its only
    // available signal is the title "maria" — which five real channels wear.
    findUniqueMock.mockResolvedValueOnce({
      id: "c-yt-ambiguous",
      platform: "YOUTUBE",
      username: "maria",
      sourcedFromConnectedAccountId: null,
    });
    findManyVideos.mockResolvedValueOnce([]);
    connectedAccountFindMany.mockResolvedValue([
      { platformUserId: "UC-maria-channel-A" },
      { platformUserId: "UC-maria-channel-B" },
    ]);
    // If production ever DID reach for a username match it would get one of
    // these two arbitrarily. The assertions below prove it never asks.
    connectedAccountFindFirst.mockResolvedValue({
      id: "ca-maria-channel-A",
      username: "maria",
      platform: "YOUTUBE",
      provider: "POST_FOR_ME",
      disconnectedAt: null,
    });
    platformPostFindFirstMock.mockResolvedValue({ viewsSyncedAt: FRESH_SYNC });
    platformPostFindManyMock.mockResolvedValue([
      {
        platformPostId: "WRONG-CHANNEL-VIDEO",
        caption: "belongs to a different maria",
        mediaUrl: null,
        permalinkUrl: "https://www.youtube.com/watch?v=WRONG-CHANNEL-VIDEO",
        viewCount: 999999,
        likeCount: 1,
        commentCount: 1,
        postedAt: new Date("2026-08-30T00:00:00Z"),
      },
    ]);

    const result = await refreshPublicCreator("c-yt-ambiguous");

    // Clean skip, not an error — the row simply has no safe source.
    expect(result.error).toBeUndefined();
    expect(result.videosFound).toBe(0);
    // NOTHING WRITTEN. This is the assertion that matters: another channel's
    // video must never land on this row.
    expect(upsertVideo).not.toHaveBeenCalled();
    // And the username lookup was never even attempted for a title-only
    // platform, so there was no arbitrary pick to get wrong.
    expect(connectedAccountFindFirst).not.toHaveBeenCalled();
    expectNoProviderCalls();
  });

  it("findConnectedPfmAccount refuses a YouTube title match directly", async () => {
    // Same rule at the unit level, without the refresh wiring.
    connectedAccountFindFirst.mockResolvedValue({
      id: "ca-some-maria",
      username: "maria",
      platform: "YOUTUBE",
      provider: "POST_FOR_ME",
      disconnectedAt: null,
    });
    platformPostFindFirstMock.mockResolvedValue(null);

    const account = await pfm.findConnectedPfmAccount(
      { id: "c1", platform: "YOUTUBE", username: "maria" },
      new Set(),
    );

    expect(account).toBeNull();
    expect(connectedAccountFindFirst).not.toHaveBeenCalled();
  });

  it("still matches Instagram by username — the refusal is title-only platforms, not everything", async () => {
    connectedAccountFindFirst.mockResolvedValueOnce({
      id: "ca-ig",
      username: "RealHandle",
      platform: "INSTAGRAM",
      provider: "POST_FOR_ME",
      disconnectedAt: null,
    });
    const account = await pfm.findConnectedPfmAccount(
      { id: "c1", platform: "INSTAGRAM", username: "realhandle" },
      new Set(),
    );
    expect(account?.id).toBe("ca-ig");
  });

  it("ignores a FK pointing at a DISCONNECTED account rather than falling back to the title", async () => {
    // The FK lookup filters `disconnectedAt: null`, so a stale FK returns
    // null — and YouTube must NOT then reach for the title as a consolation.
    connectedAccountFindFirst.mockResolvedValueOnce(null);
    platformPostFindFirstMock.mockResolvedValue(null);

    const account = await pfm.findConnectedPfmAccount(
      {
        id: "c1",
        platform: "YOUTUBE",
        username: "maria",
        sourcedFromConnectedAccountId: "ca-gone",
      },
      new Set(),
    );

    expect(account).toBeNull();
    // Exactly one query: the FK lookup. No second, title-based attempt.
    expect(connectedAccountFindFirst).toHaveBeenCalledTimes(1);
  });
});

describe("YouTube row matching no connected account at all", () => {
  it("stays inert: clean skip, no error, no scrape, nothing written", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);

    findUniqueMock.mockResolvedValueOnce({
      id: "c-yt-orphan",
      platform: "YOUTUBE",
      username: "some abandoned channel",
      sourcedFromConnectedAccountId: null,
    });
    findManyVideos.mockResolvedValueOnce([]);
    connectedAccountFindFirst.mockResolvedValue(null);
    platformPostFindFirstMock.mockResolvedValue(null);

    const result = await refreshPublicCreator("c-yt-orphan");

    expect(result.error).toBeUndefined();
    expect(result.videosFound).toBe(0);
    expect(upsertVideo).not.toHaveBeenCalled();
    expectNoProviderCalls();
    // The unsupported-platform skip still stamps lastScrapedAt (and nothing
    // else), so the row rotates out instead of sorting oldest-first forever.
    const updateCalls = updateMock.mock.calls as unknown as Array<
      [{ data: Record<string, unknown> }]
    >;
    const stamped = updateCalls.at(-1)?.[0];
    expect(Object.keys(stamped?.data ?? {})).toEqual(["lastScrapedAt"]);
  });
});

describe("Facebook is untouched", () => {
  it("can never satisfy the PFM-sourced selector, whatever its data looks like", () => {
    // Structural, not data-dependent: the platform arm of the where-clause
    // lists only the platforms PFM itself supports, and FACEBOOK is not one.
    const platformArm = (
      pfm.PFM_SOURCED_CREATOR_WHERE as {
        platform: { in: string[] };
      }
    ).platform.in;
    expect(platformArm).not.toContain("FACEBOOK");
    expect(platformArm.slice().sort()).toEqual([
      "INSTAGRAM",
      "TIKTOK",
      "YOUTUBE",
    ]);
  });

  it("hasLivePfmSourceAccount is false for FACEBOOK even with a live PFM source account", () => {
    const liveSource = {
      provider: "POST_FOR_ME",
      disconnectedAt: null,
    };
    expect(
      pfm.hasLivePfmSourceAccount({
        platform: "FACEBOOK",
        sourcedFromConnectedAccount: liveSource,
      }),
    ).toBe(false);
    // …and true for the YouTube row it was added for, so the assertion above
    // is a real exclusion rather than a function that always says no.
    expect(
      pfm.hasLivePfmSourceAccount({
        platform: "YOUTUBE",
        sourcedFromConnectedAccount: liveSource,
      }),
    ).toBe(true);
    expect(
      pfm.hasLivePfmSourceAccount({
        platform: "YOUTUBE",
        sourcedFromConnectedAccount: {
          provider: "POST_FOR_ME",
          disconnectedAt: new Date(),
        },
      }),
    ).toBe(false);
    expect(
      pfm.hasLivePfmSourceAccount({
        platform: "YOUTUBE",
        sourcedFromConnectedAccount: null,
      }),
    ).toBe(false);
  });

  it("tryPfmPreferredRefresh refuses FACEBOOK before any query", async () => {
    const attempt = await pfm.tryPfmPreferredRefresh(
      {
        id: "c-fb",
        platform: "FACEBOOK" as never,
        username: "brandpage",
        sourcedFromConnectedAccountId: "ca-live",
      },
      new Set(),
    );
    expect(attempt.usedPfm).toBe(false);
    expect(attempt.reason).toBe("unsupported-platform");
    expect(connectedAccountFindFirst).not.toHaveBeenCalled();
  });
});
