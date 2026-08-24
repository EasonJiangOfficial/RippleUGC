/**
 * The publish-time id is not always a joinable platform id, and the two
 * shapes that are not were invisible to the phantom-promotion path.
 *
 * Measured on production 2026-08-24: 583 duplicate pairs — 426 Facebook, 157
 * TikTok — each one a publish-minted row stuck at 0 views beside a feed-made
 * twin holding the real counts, created seconds later by this same sync.
 *
 *   v_pub_url~…       PFM url-upload publish handle    104 TikTok rows
 *   v_pub_file~…      PFM file-upload publish handle   211 TikTok rows
 *   1052343770488747  a BARE Facebook Reel id          602 Facebook rows
 *
 * Promotion only ever recognised the first. These tests fail if any of the
 * three stops being promotable — and the last one fails if promotion is ever
 * widened far enough to steal the identity of a row the feed DOES know.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

const ORIGINAL_ENV = process.env;
const mockAxiosGet = vi.fn();
const mockPlatformPostUpsert = vi.fn();
const mockPlatformPostFindMany = vi.fn();
const mockPlatformPostFindUnique = vi.fn();
const mockPlatformPostUpdateMany = vi.fn();
const mockPlatformPostDelete = vi.fn();
const mockPlatformPostUpdate = vi.fn();
const mockTransaction = vi.fn(
  async (fn: (tx: {
    platformPost: {
      delete: typeof mockPlatformPostDelete;
      update: typeof mockPlatformPostUpdate;
    };
  }) => Promise<unknown>) =>
    fn({
      platformPost: {
        delete: (...args: unknown[]) => mockPlatformPostDelete(...args),
        update: (...args: unknown[]) => mockPlatformPostUpdate(...args),
      },
    }),
);

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      get: (...args: unknown[]) => mockAxiosGet(...args),
    },
    isAxiosError: actual.isAxiosError,
  };
});

vi.mock("@/lib/prisma", () => ({
  prisma: {
    postViewSnapshot: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "snap-mock" }),
    },
    $transaction: (...args: unknown[]) => mockTransaction(...args),
    platformPost: {
      upsert: (...args: unknown[]) => mockPlatformPostUpsert(...args),
      findMany: (...args: unknown[]) => mockPlatformPostFindMany(...args),
      findUnique: (...args: unknown[]) => mockPlatformPostFindUnique(...args),
      updateMany: (...args: unknown[]) => mockPlatformPostUpdateMany(...args),
      delete: (...args: unknown[]) => mockPlatformPostDelete(...args),
      update: (...args: unknown[]) => mockPlatformPostUpdate(...args),
    },
    connectedAccount: {
      findUnique: async () => ({ campaign: null }),
    },
  },
}));

interface PhantomRow {
  id: string;
  caption: string;
  postedAt: Date;
  platformPostId: string;
  scheduledPostTargetId?: string | null;
  paymentPerVideoSnapshot?: number | null;
  basePayMinViewsSnapshot?: number;
  manualEarningsOverride?: number | null;
}

/**
 * Fixture timestamps are RELATIVE to now, never hardcoded.
 *
 * lib/providers/post-for-me.ts freezes a post once it is past its campaign's
 * view-counting window (default 14 days). A hardcoded `posted_at` therefore
 * drifts out of that window as wall-clock time passes and silently changes
 * which branch these tests exercise. `RECENT_MS` keeps every fixture two days
 * old — comfortably inside any window — so the assertions below stay about
 * what they are actually testing. Freeze behaviour has its own file:
 * lib/providers/__tests__/pfm-view-freeze.test.ts.
 */
const RECENT_MS = Date.now() - 2 * 24 * 60 * 60 * 1000;
/** ISO timestamp `offsetSeconds` from the shared recent base. */
function recentIso(offsetSeconds = 0): string {
  return new Date(RECENT_MS + offsetSeconds * 1000).toISOString();
}

function makeAccount(
  overrides: Partial<ConnectedAccount> = {},
): ConnectedAccount {
  return {
    id: "acc-001",
    userId: "user-001",
    campaignId: null,
    platform: "TIKTOK",
    platformUserId: "tt-user-123",
    username: "alice",
    accessToken: "encrypted-placeholder",
    refreshToken: null,
    tokenExpiresAt: null,
    provider: "POST_FOR_ME",
    providerAccountId: "sa_abc123",
    disconnectedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as unknown as ConnectedAccount;
}

function feedResponse(items: Array<Record<string, unknown>>) {
  return { data: { data: items, meta: { cursor: null, has_more: false } } };
}

/** Serve `rows` to the phantom read; every other findMany reads empty. */
function servePhantoms(rows: PhantomRow[]) {
  mockPlatformPostFindMany.mockImplementation(async (args: unknown) => {
    const where = (args as { where?: { scheduledPostTargetId?: unknown } })
      .where;
    if (!where || !where.scheduledPostTargetId) return [];
    return rows.map((r) => ({
      scheduledPostTargetId: "target-1",
      paymentPerVideoSnapshot: 20,
      // Gated by default — merge is allowed. Paying fixtures override this.
      basePayMinViewsSnapshot: 1000,
      manualEarningsOverride: null,
      ...r,
    }));
  });
}

/** The promotion claim, if one was made: the updateMany that rewrites an id. */
function promotionClaim(): {
  where: Record<string, unknown>;
  data: Record<string, unknown>;
} | null {
  for (const call of mockPlatformPostUpdateMany.mock.calls) {
    const arg = call[0] as {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    };
    if (typeof arg.where.id === "string" && "platformPostId" in arg.data) {
      return arg;
    }
  }
  return null;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
  process.env = { ...ORIGINAL_ENV };
  process.env.POST_FOR_ME_API_KEY = "pfm_test_key";
  mockPlatformPostUpsert.mockResolvedValue({});
  mockPlatformPostFindMany.mockResolvedValue([]);
  mockPlatformPostFindUnique.mockResolvedValue(null);
  mockPlatformPostUpdateMany.mockResolvedValue({ count: 1 });
  mockPlatformPostDelete.mockResolvedValue({});
  mockPlatformPostUpdate.mockResolvedValue({});
  mockTransaction.mockImplementation(
    async (fn: (tx: {
      platformPost: {
        delete: typeof mockPlatformPostDelete;
        update: typeof mockPlatformPostUpdate;
      };
    }) => Promise<unknown>) =>
      fn({
        platformPost: {
          delete: (...args: unknown[]) => mockPlatformPostDelete(...args),
          update: (...args: unknown[]) => mockPlatformPostUpdate(...args),
        },
      }),
  );
});

afterEach(() => {
  process.env = ORIGINAL_ENV;
});

describe("phantom promotion covers every publish-time id shape", () => {
  it("promotes a v_pub_file~ handle instead of creating a second TikTok row", async () => {
    const handle = "v_pub_file~v2-1.7674891042742618120";
    servePhantoms([
      {
        id: "phantom-tt",
        caption: "gym day",
        postedAt: new Date(RECENT_MS),
        platformPostId: handle,
      },
    ]);
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        {
          platform: "tiktok",
          platform_post_id: "7677475666245340424",
          posted_at: recentIso(30),
          caption: "gym day",
          metrics: { view_count: 1451 },
        },
      ]),
    );
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    const claim = promotionClaim();
    expect(claim).not.toBeNull();
    expect(claim!.where.id).toBe("phantom-tt");
    // Compare-and-swap on the id we read, not a prefix test.
    expect(claim!.where.platformPostId).toBe(handle);
    expect(claim!.data.platformPostId).toBe("7677475666245340424");
    expect(claim!.data.viewCount).toBe(1451);
    expect(mockPlatformPostUpsert).not.toHaveBeenCalled();
  });

  it("promotes a BARE Facebook Reel id onto the feed's Page-post id", async () => {
    // The two ids are unrelated numbers in different id spaces — this is the
    // case no string test can spot, and the one worth 602 production rows.
    const bareReelId = "1052343770488747";
    servePhantoms([
      {
        id: "phantom-fb",
        caption: "leg day",
        postedAt: new Date(RECENT_MS),
        platformPostId: bareReelId,
      },
    ]);
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        {
          platform: "facebook",
          platform_post_id: "1096966313507620_122114550081321076",
          posted_at: recentIso(60),
          caption: "leg day",
          metrics: { video_views: 1451 },
        },
      ]),
    );
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(
      makeAccount({
        platform: "FACEBOOK",
        platformUserId: "1096966313507620",
      } as Partial<ConnectedAccount>),
    );

    const claim = promotionClaim();
    expect(claim).not.toBeNull();
    expect(claim!.where.id).toBe("phantom-fb");
    expect(claim!.where.platformPostId).toBe(bareReelId);
    expect(claim!.data.platformPostId).toBe("122114550081321076");
    expect(claim!.data.viewCount).toBe(1451);
    expect(mockPlatformPostUpsert).not.toHaveBeenCalled();
  });

  it("never promotes a row whose id the feed DOES return, even on an identical caption", async () => {
    // Two posts, same caption, minutes apart. `known` is a healthy row the
    // feed still serves; `stuck` holds a publish handle. Only `stuck` may be
    // promoted — promoting `known` would hand its identity to another post.
    servePhantoms([
      {
        id: "known",
        caption: "same caption",
        postedAt: new Date(RECENT_MS + 10_000),
        platformPostId: "7677475666245340424",
      },
      {
        id: "stuck",
        caption: "same caption",
        postedAt: new Date(RECENT_MS - 3_600_000),
        platformPostId: "v_pub_file~v2-1.7674891042742618120",
      },
    ]);
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        {
          platform: "tiktok",
          platform_post_id: "7677475666245340424",
          posted_at: recentIso(10),
          caption: "same caption",
          metrics: { view_count: 900 },
        },
        {
          platform: "tiktok",
          platform_post_id: "7688888888888888888",
          posted_at: recentIso(),
          caption: "same caption",
          metrics: { view_count: 1200 },
        },
      ]),
    );
    // The healthy row really does exist under its native id, so the feed
    // item for it takes the existing-row path and never reaches promotion.
    mockPlatformPostFindUnique.mockImplementation(async (args: unknown) => {
      const w = (args as {
        where: { connectedAccountId_platformPostId: { platformPostId: string } };
      }).where.connectedAccountId_platformPostId;
      return w.platformPostId === "7677475666245340424" ? { id: "known" } : null;
    });
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    const claim = promotionClaim();
    expect(claim).not.toBeNull();
    // `known` was nearer in time, but it is not a candidate at all.
    expect(claim!.where.id).toBe("stuck");
    expect(claim!.data.platformPostId).toBe("7688888888888888888");
    // Promotion consumed the phantom; do not also merge it onto `known`.
    expect(mockPlatformPostDelete).not.toHaveBeenCalled();
  });
});

describe("phantom merge retries when a native-id row already exists", () => {
  it("moves the phantom's scheduledPostTargetId onto the twin and deletes the phantom", async () => {
    servePhantoms([
      {
        id: "phantom-tt",
        caption: "gym day",
        postedAt: new Date(RECENT_MS),
        platformPostId: "v_pub_file~v2-1.7674891042742618120",
        scheduledPostTargetId: "target-stuck",
      },
    ]);
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        {
          platform: "tiktok",
          platform_post_id: "7677475666245340424",
          posted_at: recentIso(30),
          caption: "gym day",
          metrics: { view_count: 1451 },
        },
      ]),
    );
    mockPlatformPostFindUnique.mockResolvedValue({
      id: "twin-1",
      scheduledPostTargetId: null,
    });
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    expect(promotionClaim()).toBeNull();
    expect(mockTransaction).toHaveBeenCalledTimes(1);
    expect(mockPlatformPostDelete).toHaveBeenCalledWith({
      where: { id: "phantom-tt" },
    });
    expect(mockPlatformPostUpdate).toHaveBeenCalledWith({
      where: { id: "twin-1" },
      data: { scheduledPostTargetId: "target-stuck" },
    });
    expect(mockPlatformPostUpsert).toHaveBeenCalledTimes(1);
  });

  it("REFUSES to delete a phantom that pays ungated base pay at 0 views", async () => {
    servePhantoms([
      {
        id: "phantom-pay",
        caption: "gym day",
        postedAt: new Date(RECENT_MS),
        platformPostId: "v_pub_file~v2-1.7674891042742618120",
        scheduledPostTargetId: "target-pay",
        basePayMinViewsSnapshot: 0,
        paymentPerVideoSnapshot: 16.6,
      },
    ]);
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        {
          platform: "tiktok",
          platform_post_id: "7677475666245340424",
          posted_at: recentIso(30),
          caption: "gym day",
          metrics: { view_count: 1451 },
        },
      ]),
    );
    mockPlatformPostFindUnique.mockResolvedValue({
      id: "twin-1",
      scheduledPostTargetId: null,
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    expect(mockPlatformPostDelete).not.toHaveBeenCalled();
    expect(mockTransaction).not.toHaveBeenCalled();
    expect(mockPlatformPostUpsert).toHaveBeenCalledTimes(1);
    expect(
      warnSpy.mock.calls.some((args) =>
        args.some(
          (a) =>
            typeof a === "string" && a.includes("reason=phantom-is-paying"),
        ),
      ),
    ).toBe(true);
    warnSpy.mockRestore();
  });

  it("REFUSES to overwrite a twin that already carries a different target link", async () => {
    servePhantoms([
      {
        id: "phantom-tt",
        caption: "gym day",
        postedAt: new Date(RECENT_MS),
        platformPostId: "v_pub_file~v2-1.7674891042742618120",
        scheduledPostTargetId: "target-stuck",
      },
    ]);
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        {
          platform: "tiktok",
          platform_post_id: "7677475666245340424",
          posted_at: recentIso(30),
          caption: "gym day",
          metrics: { view_count: 1451 },
        },
      ]),
    );
    mockPlatformPostFindUnique.mockResolvedValue({
      id: "twin-1",
      scheduledPostTargetId: "target-other",
    });
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    expect(mockPlatformPostDelete).not.toHaveBeenCalled();
    expect(mockTransaction).not.toHaveBeenCalled();
    expect(mockPlatformPostUpsert).toHaveBeenCalledTimes(1);
  });
});
