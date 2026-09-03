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
import { Prisma } from "@prisma/client";
import type { ConnectedAccount } from "@prisma/client";

const ORIGINAL_ENV = process.env;
const mockAxiosGet = vi.fn();
const mockPlatformPostUpsert = vi.fn();
const mockPlatformPostFindMany = vi.fn();
const mockPlatformPostFindUnique = vi.fn();
const mockPlatformPostUpdateMany = vi.fn();
const mockPlatformPostDelete = vi.fn();
const mockPlatformPostDeleteMany = vi.fn();
const mockPlatformPostUpdate = vi.fn();
/**
 * The twin's link write inside the merge transaction. It is an `updateMany`
 * with a `scheduledPostTargetId: null` guard rather than a bare `update` —
 * see PHANTOM_MERGE_RACE_LOST in lib/providers/phantom-duplicate.ts.
 */
const mockTxUpdateMany = vi.fn();
type MergeTx = {
  platformPost: {
    delete: typeof mockPlatformPostDelete;
    deleteMany: typeof mockPlatformPostDeleteMany;
    update: typeof mockPlatformPostUpdate;
    updateMany: typeof mockTxUpdateMany;
  };
};
const mockTransaction = vi.fn(
  async (fn: (tx: MergeTx) => Promise<unknown>) =>
    fn({
      platformPost: {
        delete: mockPlatformPostDelete,
        deleteMany: mockPlatformPostDeleteMany,
        update: mockPlatformPostUpdate,
        updateMany: mockTxUpdateMany,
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
    $transaction: mockTransaction,
    platformPost: {
      upsert: mockPlatformPostUpsert,
      findMany: mockPlatformPostFindMany,
      findUnique: mockPlatformPostFindUnique,
      updateMany: mockPlatformPostUpdateMany,
      delete: mockPlatformPostDelete,
      deleteMany: mockPlatformPostDeleteMany,
      update: mockPlatformPostUpdate,
    },
    connectedAccount: {
      findUnique: async () => ({ campaign: null }),
    },
    // getSiteSettings' only query — the sync reads the site view-freeze
    // window when its caller supplies none (ticket dab2c1e3).
    siteSettings: {
      findUnique: async () => ({ id: "default", viewFreezeDays: 14 }),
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
  viewCount?: number;
  viewsSyncedAt?: Date | null;
  /** The causal id: PostTarget.providerPostId = PFM's social_post_id. */
  scheduledPostTarget?: { providerPostId: string | null } | null;
  cpmRateSnapshot?: number | null;
  cpmTiersSnapshot?: unknown;
  viewBonusesSnapshot?: unknown;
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

/**
 * Base for the DELETING merge pass, which additionally refuses a phantom
 * younger than PHANTOM_MERGE_MIN_AGE_MS (7 days). 8 days is past that gate
 * and still inside the 14-day view-counting window, so these fixtures keep
 * exercising the live branch and not the frozen one.
 */
const AGED_MS = Date.now() - 8 * 24 * 60 * 60 * 1000;
/** ISO timestamp `offsetSeconds` from the shared aged base. */
function agedIso(offsetSeconds = 0): string {
  return new Date(AGED_MS + offsetSeconds * 1000).toISOString();
}
/** A twin the feed has actually read — what the vetted rule requires. */
function readTwin(overrides: Record<string, unknown> = {}) {
  return {
    id: "twin-1",
    scheduledPostTargetId: null,
    viewCount: 1451,
    viewsSyncedAt: new Date(),
    ...overrides,
  };
}

/**
 * No phantom row was removed — by EITHER call shape. The merge deletes with
 * a compare-and-swap `deleteMany`; asserting only on the old bare `delete`
 * would silently stop testing anything the day the call shape changed.
 */
function expectNoPhantomDelete(): void {
  expect(mockPlatformPostDelete).not.toHaveBeenCalled();
  expect(mockPlatformPostDeleteMany).not.toHaveBeenCalled();
}

/** The CAS `where` the merge deleted a phantom with, if it deleted one. */
function phantomDeleteWhere(): Record<string, unknown> | null {
  const call = mockPlatformPostDeleteMany.mock.calls[0];
  return call ? ((call[0] as { where: Record<string, unknown> }).where) : null;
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
      // A phantom is by definition never-read and at 0 views.
      viewCount: 0,
      viewsSyncedAt: null,
      // No causal id by default — the caption + window heuristic is what
      // every pre-existing case here exercises.
      scheduledPostTarget: { providerPostId: null },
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
  mockPlatformPostDeleteMany.mockResolvedValue({ count: 1 });
  mockPlatformPostUpdate.mockResolvedValue({});
  mockTxUpdateMany.mockResolvedValue({ count: 1 });
  mockTransaction.mockImplementation(
    async (fn: (tx: MergeTx) => Promise<unknown>) =>
      fn({
        platformPost: {
          delete: mockPlatformPostDelete,
          deleteMany: mockPlatformPostDeleteMany,
          update: mockPlatformPostUpdate,
          updateMany: mockTxUpdateMany,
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

  it("never promotes a phantom whose CAUSAL id disagrees with the feed item", async () => {
    // Promotion deletes nothing, but it still hands one video another's
    // scheduledPostTargetId and publish-time pay snapshot.
    servePhantoms([
      {
        id: "phantom-tt",
        caption: "gym day",
        postedAt: new Date(RECENT_MS),
        platformPostId: "v_pub_file~v2-1.7674891042742618120",
        scheduledPostTarget: { providerPostId: "sp_ours" },
      },
    ]);
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        {
          platform: "tiktok",
          platform_post_id: "7677475666245340424",
          social_post_id: "sp_someone_elses",
          posted_at: recentIso(30),
          caption: "gym day",
          metrics: { view_count: 1451 },
        },
      ]),
    );
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    expect(promotionClaim()).toBeNull();
    // The feed row is created on its own instead of stealing the phantom's.
    expect(mockPlatformPostUpsert).toHaveBeenCalledTimes(1);
  });

  it("never promotes a row whose id the feed DOES return, even on an identical caption", async () => {
    // Two posts, same caption, seconds apart. `known` is a healthy row the
    // feed still serves; `stuck` holds a publish handle. Only `stuck` may be
    // promoted — promoting `known` would hand its identity to another post.
    //
    // Both sit inside PHANTOM_MERGE_WINDOW_MS (300s). `stuck` used to be an
    // HOUR from its feed item, which only passed while promotion ran on the
    // 24-hour window; the point of the case is candidate ELIGIBILITY, not the
    // window, so the fixture moves inside it rather than the window widening.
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
        postedAt: new Date(RECENT_MS - 120_000),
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
    expectNoPhantomDelete();
  });
});

describe("phantom merge retries when a native-id row already exists", () => {
  it("moves the phantom's scheduledPostTargetId onto the twin and deletes the phantom", async () => {
    servePhantoms([
      {
        id: "phantom-tt",
        caption: "gym day",
        postedAt: new Date(AGED_MS),
        platformPostId: "v_pub_file~v2-1.7674891042742618120",
        scheduledPostTargetId: "target-stuck",
      },
    ]);
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        {
          platform: "tiktok",
          platform_post_id: "7677475666245340424",
          posted_at: agedIso(30),
          caption: "gym day",
          metrics: { view_count: 1451 },
        },
      ]),
    );
    mockPlatformPostFindUnique.mockResolvedValue(readTwin());
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    expect(promotionClaim()).toBeNull();
    expect(mockTransaction).toHaveBeenCalledTimes(1);
    expect(phantomDeleteWhere()).toEqual({
      id: "phantom-tt",
      platformPostId: "v_pub_file~v2-1.7674891042742618120",
      scheduledPostTargetId: "target-stuck",
      viewCount: 0,
      viewsSyncedAt: null,
    });
    // The link write is a compare-and-swap: `updateMany` guarded on the twin
    // still being unlinked, never a bare `update` (PHANTOM_MERGE_RACE_LOST).
    expect(mockTxUpdateMany).toHaveBeenCalledWith({
      where: { id: "twin-1", scheduledPostTargetId: null },
      data: expect.objectContaining({ scheduledPostTargetId: "target-stuck" }),
    });
    expect(mockPlatformPostUpsert).toHaveBeenCalledTimes(1);
  });

  it("REFUSES to delete a phantom that pays ungated base pay at 0 views", async () => {
    servePhantoms([
      {
        id: "phantom-pay",
        caption: "gym day",
        postedAt: new Date(AGED_MS),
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
          posted_at: agedIso(30),
          caption: "gym day",
          metrics: { view_count: 1451 },
        },
      ]),
    );
    mockPlatformPostFindUnique.mockResolvedValue(readTwin());
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    expectNoPhantomDelete();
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
        postedAt: new Date(AGED_MS),
        platformPostId: "v_pub_file~v2-1.7674891042742618120",
        scheduledPostTargetId: "target-stuck",
      },
    ]);
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        {
          platform: "tiktok",
          platform_post_id: "7677475666245340424",
          posted_at: agedIso(30),
          caption: "gym day",
          metrics: { view_count: 1451 },
        },
      ]),
    );
    mockPlatformPostFindUnique.mockResolvedValue(
      readTwin({ scheduledPostTargetId: "target-other" }),
    );
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    expectNoPhantomDelete();
    expect(mockTransaction).not.toHaveBeenCalled();
    expect(mockPlatformPostUpsert).toHaveBeenCalledTimes(1);
  });
});

/**
 * ⚠️ REGRESSION GUARD FOR THE ROW-DELETING RULE (#1517 → ticket 36a88bc1).
 *
 * #1517 ran the merge on the 24-HOUR promotion window and dropped four of
 * the vetted script's five row constraints. Measured on production
 * 2026-08-25: 572 phantoms were nominated for deletion by that rule against
 * 270 under the vetted one — 302 rows, over half, that the vetted script
 * would never touch. A creator posting the same caption twice in a day is
 * ordinary UGC behaviour and had a REAL post eligible for deletion.
 *
 * Every case below drives the sync end to end and asserts that NO delete and
 * NO transaction happened. Widening the rule turns them red.
 */
describe("the phantom merge deletes only on the NARROW vetted rule", () => {
  /** Run one sync with a caption-identical feed item `gapSeconds` apart. */
  async function syncWithGap(
    gapSeconds: number,
    phantom: Partial<PhantomRow> = {},
    twin: Record<string, unknown> = {},
    account: Partial<ConnectedAccount> = {},
  ) {
    servePhantoms([
      {
        id: "phantom-tt",
        caption: "gym day",
        postedAt: new Date(AGED_MS),
        platformPostId: "v_pub_file~v2-1.7674891042742618120",
        scheduledPostTargetId: "target-stuck",
        ...phantom,
      },
    ]);
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        {
          platform: "tiktok",
          platform_post_id: "7677475666245340424",
          posted_at: agedIso(gapSeconds),
          caption: "gym day",
          metrics: { view_count: 1451 },
        },
      ]),
    );
    mockPlatformPostFindUnique.mockResolvedValue(readTwin(twin));
    const { postForMeProvider } = await import("../post-for-me");
    await postForMeProvider.syncPosts(makeAccount(account));
  }

  it("merges a pair 300s apart — the vetted boundary, inclusive", async () => {
    await syncWithGap(300);
    expect(phantomDeleteWhere()?.id).toBe("phantom-tt");
  });

  it("REFUSES a pair 301s apart — one second past the boundary", async () => {
    await syncWithGap(301);
    expectNoPhantomDelete();
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("REFUSES a same-caption repost hours later (the 24h-window bug)", async () => {
    await syncWithGap(6 * 60 * 60);
    expectNoPhantomDelete();
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("REFUSES a phantom younger than 7 days", async () => {
    // Both sides move to the RECENT base so only the age gate differs.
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
    mockPlatformPostFindUnique.mockResolvedValue(readTwin());
    const { postForMeProvider } = await import("../post-for-me");
    await postForMeProvider.syncPosts(makeAccount());

    expectNoPhantomDelete();
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("REFUSES a phantom that already holds views", async () => {
    await syncWithGap(30, { viewCount: 12 });
    expectNoPhantomDelete();
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("REFUSES a twin nothing has ever read", async () => {
    await syncWithGap(30, {}, { viewsSyncedAt: null, viewCount: 0 });
    expectNoPhantomDelete();
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("REFUSES a twin read but still at 0 views", async () => {
    await syncWithGap(30, {}, { viewCount: 0 });
    expectNoPhantomDelete();
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("REFUSES a platform that never strands (Instagram)", async () => {
    servePhantoms([
      {
        id: "phantom-ig",
        caption: "gym day",
        postedAt: new Date(AGED_MS),
        platformPostId: "v_pub_file~v2-1.7674891042742618120",
        scheduledPostTargetId: "target-stuck",
      },
    ]);
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        {
          platform: "instagram",
          platform_post_id: "17900000000000000",
          posted_at: agedIso(30),
          caption: "gym day",
          metrics: { view_count: 1451 },
        },
      ]),
    );
    mockPlatformPostFindUnique.mockResolvedValue(readTwin());
    const { postForMeProvider } = await import("../post-for-me");
    await postForMeProvider.syncPosts(makeAccount({ platform: "INSTAGRAM" }));

    expectNoPhantomDelete();
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("REFUSES a feed item with NO posted_at instead of reading it as 'now'", async () => {
    servePhantoms([
      {
        id: "phantom-tt",
        caption: "gym day",
        postedAt: new Date(AGED_MS),
        platformPostId: "v_pub_file~v2-1.7674891042742618120",
        scheduledPostTargetId: "target-stuck",
      },
    ]);
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        {
          platform: "tiktok",
          platform_post_id: "7677475666245340424",
          caption: "gym day",
          metrics: { view_count: 1451 },
        },
      ]),
    );
    mockPlatformPostFindUnique.mockResolvedValue(readTwin());
    const { postForMeProvider } = await import("../post-for-me");
    await postForMeProvider.syncPosts(makeAccount());

    expectNoPhantomDelete();
    expect(mockTransaction).not.toHaveBeenCalled();
  });
});

/**
 * ⚠️ REGRESSION GUARD FOR THE PROMOTION WINDOW (audit finding B).
 *
 * #1554 narrowed the row-DELETING merge to 300s but deliberately left
 * PROMOTION on its own 24-hour window, on the reasoning that promotion
 * deletes nothing. It does not delete — but it RENAMES the phantom onto the
 * feed item's native id and hands that video the phantom's
 * `scheduledPostTargetId` and publish-time pay snapshot. Fold the wrong pair
 * and one video is paid on another's snapshot, while the real Ripple post
 * loses its link and is re-created bare on a later sync.
 *
 * Measured on production 2026-08-25 over the 608 un-promoted Ripple phantoms
 * that have a same-account, same-caption twin: 304 have their NEAREST twin
 * within 300s — one publish, two rows seconds apart, the genuine split-pair
 * shape — and 268 more sit between 300s and 24h, 250 of those over an HOUR
 * apart. A real split pair is never an hour apart. The 24h window put 47% of
 * its own in-window candidates at risk.
 *
 * Promotion now shares PHANTOM_MERGE_WINDOW_MS with the merge, so the two
 * halves can no longer disagree about which pairs are one video.
 */
describe("phantom promotion runs on the SHARED 300s window, not 24 hours", () => {
  /** One sync, phantom and its caption-identical feed item `gap` seconds apart. */
  async function promoteWithGap(gapSeconds: number) {
    servePhantoms([
      {
        id: "phantom-tt",
        caption: "gym day",
        postedAt: new Date(RECENT_MS),
        platformPostId: "v_pub_file~v2-1.7674891042742618120",
      },
    ]);
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        {
          platform: "tiktok",
          platform_post_id: "7677475666245340424",
          posted_at: recentIso(gapSeconds),
          caption: "gym day",
          metrics: { view_count: 1451 },
        },
      ]),
    );
    const { postForMeProvider } = await import("../post-for-me");
    await postForMeProvider.syncPosts(makeAccount());
  }

  it("promotes a pair 300s apart — the shared boundary, inclusive", async () => {
    await promoteWithGap(300);
    expect(promotionClaim()).not.toBeNull();
    expect(mockPlatformPostUpsert).not.toHaveBeenCalled();
  });

  it("REFUSES a pair 301s apart — one second past the boundary", async () => {
    await promoteWithGap(301);
    expect(promotionClaim()).toBeNull();
    // The feed item becomes its own row instead of stealing the phantom's.
    expect(mockPlatformPostUpsert).toHaveBeenCalledTimes(1);
  });

  it("REFUSES a same-caption post an HOUR later (250 production candidates)", async () => {
    await promoteWithGap(60 * 60);
    expect(promotionClaim()).toBeNull();
    expect(mockPlatformPostUpsert).toHaveBeenCalledTimes(1);
  });

  it("REFUSES a same-caption post the NEXT DAY (the old window's outer edge)", async () => {
    await promoteWithGap(23 * 60 * 60);
    expect(promotionClaim()).toBeNull();
    expect(mockPlatformPostUpsert).toHaveBeenCalledTimes(1);
  });
});

/**
 * ⚠️ REGRESSION GUARD FOR THE MERGE TRANSACTION (ticket 1dec51cc).
 *
 * Two defects, both inside `prisma.$transaction` at the end of syncPosts.
 *
 * ONE — the TOCTOU. `twinTargetId` is read when candidates are collected,
 * OUTSIDE the transaction, and all three worker services run this sync
 * concurrently. The delete frees the phantom's UNIQUE `scheduledPostTargetId`
 * FIRST, so a bare `update` on the twin then overwrites any link another
 * process made in that gap — with no unique violation, so the existing P2002
 * catch never fires and the other target's link vanishes silently. Production
 * 2026-08-25: 2,770 rows had their link written in the last 7 days.
 *
 * TWO — the pay-snapshot substitution. The twin's `*Snapshot` columns were
 * stamped at FEED-CREATE time, so a rate or override change between publish
 * and first sync repriced the video. The phantom holds the publish-time basis
 * and is about to be deleted. Production 2026-08-25: 4 of the 273
 * merge-eligible pairs already disagree on `paymentPerVideoSnapshot`.
 *
 * The first case below drives the ACTUAL interleaving: the competing link
 * lands during the delete, and the transaction's `updateMany` honours its
 * `where` clause the way Postgres would.
 */
describe("the merge transaction survives a concurrent linker", () => {
  /** One aged, mergeable pair 30s apart — the shape the vetted rule admits. */
  function aMergeablePair(
    phantom: Partial<PhantomRow> = {},
    item: Record<string, unknown> = {},
  ) {
    servePhantoms([
      {
        id: "phantom-tt",
        caption: "gym day",
        postedAt: new Date(AGED_MS),
        platformPostId: "v_pub_file~v2-1.7674891042742618120",
        scheduledPostTargetId: "target-stuck",
        ...phantom,
      },
    ]);
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        {
          ...item,
          platform: "tiktok",
          platform_post_id: "7677475666245340424",
          posted_at: agedIso(30),
          caption: "gym day",
          metrics: { view_count: 1451 },
        },
      ]),
    );
    mockPlatformPostFindUnique.mockResolvedValue(readTwin());
  }

  /**
   * A stand-in for the twin row's stored `scheduledPostTargetId`, with an
   * `updateMany` that enforces the `where` clause against it — exactly what
   * the database does, and the only way a guard can actually be exercised.
   */
  function twinRow(initialLink: string | null) {
    const state = { link: initialLink };
    // A BARE, unguarded `update` — what the merge used to do. Modelling it is
    // what makes the interleaving assertion meaningful: without this the old
    // code would leave the state untouched and appear to pass.
    mockPlatformPostUpdate.mockImplementation(
      async (args: {
        where: { id: string };
        data: { scheduledPostTargetId: string };
      }) => {
        if (args.where.id === "twin-1") {
          state.link = args.data.scheduledPostTargetId;
        }
        return {};
      },
    );
    mockTxUpdateMany.mockImplementation(
      async (args: {
        where: { id: string; scheduledPostTargetId?: string | null };
        data: { scheduledPostTargetId: string };
      }) => {
        if (args.where.id !== "twin-1") return { count: 0 };
        if (
          "scheduledPostTargetId" in args.where &&
          args.where.scheduledPostTargetId === null &&
          state.link !== null
        ) {
          return { count: 0 }; // WHERE matched nothing — someone got there first
        }
        state.link = args.data.scheduledPostTargetId;
        return { count: 1 };
      },
    );
    return state;
  }

  it("INTERLEAVING: a rival links the twin mid-transaction — its link SURVIVES", async () => {
    aMergeablePair();
    const twin = twinRow(null); // unlinked when the candidate was collected
    // The rival worker commits its link in the gap between our delete and our
    // write. This is the whole race: the delete has already freed the
    // phantom's UNIQUE value, so nothing else stops us clobbering it.
    mockPlatformPostDeleteMany.mockImplementation(async () => {
      twin.link = "target-rival";
      return { count: 1 };
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { postForMeProvider } = await import("../post-for-me");

    const result = await postForMeProvider.syncPosts(makeAccount());

    // The rival's link is intact — NOT replaced by the phantom's.
    expect(twin.link).toBe("target-rival");
    expect(mockTxUpdateMany).toHaveBeenCalledTimes(1);
    // And the loss is visible rather than silent.
    expect(
      warnSpy.mock.calls.some((args) =>
        args.some(
          (a) =>
            typeof a === "string" &&
            a.includes("reason=twin-linked-concurrently"),
        ),
      ),
    ).toBe(true);
    // The sync itself still completes normally — the native row was upserted.
    expect(result).toEqual({ synced: 1, errors: 0 });
    warnSpy.mockRestore();
  });

  it("the losing merge THROWS out of the transaction so the delete rolls back", async () => {
    // Prisma rolls an interactive transaction back on a throw, so the guard
    // has to reject by throwing — returning quietly would commit the delete
    // and destroy the phantom for nothing.
    aMergeablePair();
    const twin = twinRow(null);
    mockPlatformPostDeleteMany.mockImplementation(async () => {
      twin.link = "target-rival";
      return { count: 1 };
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let threw = false;
    mockTransaction.mockImplementation(async (fn: (tx: MergeTx) => Promise<unknown>) => {
      try {
        return await fn({
          platformPost: {
            delete: mockPlatformPostDelete,
            deleteMany: mockPlatformPostDeleteMany,
            update: mockPlatformPostUpdate,
            updateMany: mockTxUpdateMany,
          },
        });
      } catch (err) {
        threw = true; // Prisma would roll back here
        throw err;
      }
    });
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    expect(threw).toBe(true);
  });

  /**
   * A stand-in for the PHANTOM row, with a `deleteMany` that enforces its
   * `where` the way Postgres would, and a bare `delete` that does NOT — so
   * the delete-by-primary-key the merge used to do still "succeeds" here and
   * the assertions below can tell the two apart.
   */
  function phantomRow(init: {
    platformPostId: string;
    targetId: string | null;
    viewCount: number;
    viewsSyncedAt: Date | null;
  }) {
    const state = { ...init, deleted: false };
    mockPlatformPostDelete.mockImplementation(async (args: {
      where: { id: string };
    }) => {
      if (args.where.id === "phantom-tt") state.deleted = true;
      return {};
    });
    mockPlatformPostDeleteMany.mockImplementation(async (args: {
      where: Record<string, unknown>;
    }) => {
      const w = args.where;
      if (w.id !== "phantom-tt") return { count: 0 };
      if ("platformPostId" in w && w.platformPostId !== state.platformPostId) {
        return { count: 0 };
      }
      if (
        "scheduledPostTargetId" in w &&
        w.scheduledPostTargetId !== state.targetId
      ) {
        return { count: 0 };
      }
      if ("viewCount" in w && w.viewCount !== state.viewCount) {
        return { count: 0 };
      }
      if (
        "viewsSyncedAt" in w &&
        (w.viewsSyncedAt === null) !== (state.viewsSyncedAt === null)
      ) {
        return { count: 0 };
      }
      state.deleted = true;
      return { count: 1 };
    });
    return state;
  }

  /**
   * Run the merge with a rival worker committing `mutate` on the PHANTOM in
   * the gap between candidate collection and the merge transaction — the
   * real interleaving, not an assertion about a where-clause.
   */
  async function mergeWithRivalPhantomWrite(
    phantom: ReturnType<typeof phantomRow>,
    mutate: () => void,
  ): Promise<string[]> {
    const warned: string[] = [];
    const warnSpy = vi
      .spyOn(console, "warn")
      .mockImplementation((...args: unknown[]) => {
        warned.push(args.map(String).join(" "));
      });
    const inner = mockTransaction.getMockImplementation()!;
    mockTransaction.mockImplementation(async (fn: (tx: MergeTx) => Promise<unknown>) => {
      mutate();
      return inner(fn);
    });
    const { postForMeProvider } = await import("../post-for-me");
    await postForMeProvider.syncPosts(makeAccount());
    warnSpy.mockRestore();
    void phantom;
    return warned;
  }

  it("INTERLEAVING: a rival RELINKS the phantom mid-flight — the stale target is NOT written onto the twin", async () => {
    aMergeablePair();
    const twin = twinRow(null);
    const phantom = phantomRow({
      platformPostId: "v_pub_file~v2-1.7674891042742618120",
      targetId: "target-stuck",
      viewCount: 0,
      viewsSyncedAt: null,
    });

    const warned = await mergeWithRivalPhantomWrite(phantom, () => {
      phantom.targetId = "target-relinked";
    });

    // The phantom still holds its NEW link — it was not deleted by id.
    expect(phantom.deleted).toBe(false);
    expect(phantom.targetId).toBe("target-relinked");
    // And the twin was never given the stale target.
    expect(twin.link).toBeNull();
    expect(
      warned.some((w) => w.includes("reason=phantom-changed-concurrently")),
    ).toBe(true);
  });

  it("INTERLEAVING: a rival records REAL VIEWS onto the phantom — it is not deleted", async () => {
    aMergeablePair();
    const twin = twinRow(null);
    const phantom = phantomRow({
      platformPostId: "v_pub_file~v2-1.7674891042742618120",
      targetId: "target-stuck",
      viewCount: 0,
      viewsSyncedAt: null,
    });

    await mergeWithRivalPhantomWrite(phantom, () => {
      phantom.viewCount = 8421;
      phantom.viewsSyncedAt = new Date();
    });

    expect(phantom.deleted).toBe(false);
    expect(phantom.viewCount).toBe(8421);
    expect(twin.link).toBeNull();
  });

  it("INTERLEAVING: a rival PROMOTES the phantom onto the native id — it is not deleted", async () => {
    // Promotion rewrites `platformPostId`: the row stops being a phantom and
    // becomes the real post. Deleting it by id destroys the live row.
    aMergeablePair();
    const twin = twinRow(null);
    const phantom = phantomRow({
      platformPostId: "v_pub_file~v2-1.7674891042742618120",
      targetId: "target-stuck",
      viewCount: 0,
      viewsSyncedAt: null,
    });

    await mergeWithRivalPhantomWrite(phantom, () => {
      phantom.platformPostId = "7677475666245340424";
    });

    expect(phantom.deleted).toBe(false);
    expect(twin.link).toBeNull();
  });

  it("an UNCONTESTED merge still links the twin", async () => {
    aMergeablePair();
    const twin = twinRow(null);
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    expect(twin.link).toBe("target-stuck");
    expect(phantomDeleteWhere()?.id).toBe("phantom-tt");
  });

  it("carries a NULL pay component across — CPM switched on AFTER publish does not reprice the video", async () => {
    // The twin's snapshot was stamped at FEED-CREATE time. If CPM was OFF at
    // publish and switched on before the twin was created, dropping the
    // phantom's null left the twin's live CPM rate standing and paid the
    // video under a rate that did not exist when it was published.
    aMergeablePair({
      paymentPerVideoSnapshot: 16.6,
      cpmRateSnapshot: null,
      cpmTiersSnapshot: null,
      viewBonusesSnapshot: null,
    } as Partial<PhantomRow>);
    twinRow(null);
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    const { data } = mockTxUpdateMany.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(data.cpmRateSnapshot).toBeNull();
    expect(data.cpmTiersSnapshot).toBe(Prisma.JsonNull);
    expect(data.viewBonusesSnapshot).toBe(Prisma.JsonNull);
    expect(data.paymentPerVideoSnapshot).toBe(16.6);
  });

  /**
   * ⚠️ THE CAUSAL ID. Caption equality + a 300-second window are BOTH
   * creator-controllable: a creator can manually publish a different video
   * with the same caption inside the window and, once the 7-day age gate
   * expires, have the phantom deleted and its scheduled target plus
   * publish-time pay snapshot handed to that manual post.
   *
   * `PostTarget.providerPostId` is the PFM `social_post_id` recorded when WE
   * published; the feed item that publish produced carries the same id. All
   * 295 merge-eligible phantoms on production carry one (measured
   * 2026-08-26). Used strictly as a REFUSAL — a disagreement proves two
   * different publishes; an absent id on either side changes nothing.
   */
  it("REFUSES a pair whose CAUSAL ids disagree, however well the caption and window match", async () => {
    aMergeablePair(
      { scheduledPostTarget: { providerPostId: "sp_ours" } },
      { social_post_id: "sp_someone_elses" },
    );
    const twin = twinRow(null);
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    expectNoPhantomDelete();
    expect(twin.link).toBeNull();
  });

  it("MERGES when the causal ids AGREE", async () => {
    aMergeablePair(
      { scheduledPostTarget: { providerPostId: "sp_ours" } },
      { social_post_id: "sp_ours" },
    );
    const twin = twinRow(null);
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    expect(twin.link).toBe("target-stuck");
  });

  it("still merges on the heuristic when the feed omits social_post_id", async () => {
    // The refusal must not become a de-facto requirement: PFM may not
    // populate the field, and 295 stranded production pairs still need to
    // heal.
    aMergeablePair({ scheduledPostTarget: { providerPostId: "sp_ours" } });
    const twin = twinRow(null);
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    expect(twin.link).toBe("target-stuck");
  });

  it("REFUSES a phantom carrying a ZERO manual earnings override", async () => {
    // $0 is a human deciding this row pays NOTHING. It is worth $0 so the
    // pays-money guard never fired; the phantom was deleted, the override
    // went with it, and the twin fell back to CALCULATED earnings — paying
    // money a human decided not to pay.
    aMergeablePair({ manualEarningsOverride: 0 } as Partial<PhantomRow>);
    const twin = twinRow(null);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    expectNoPhantomDelete();
    expect(twin.link).toBeNull();
    expect(
      warnSpy.mock.calls.some((args) =>
        args.some(
          (a) => typeof a === "string" && a.includes("reason=phantom-has-override"),
        ),
      ),
    ).toBe(true);
    warnSpy.mockRestore();
  });

  it("REFUSES a phantom carrying a NEGATIVE manual earnings override too", async () => {
    aMergeablePair({ manualEarningsOverride: -5 } as Partial<PhantomRow>);
    twinRow(null);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    expectNoPhantomDelete();
  });

  it("carries the phantom's PUBLISH-TIME pay basis onto the twin", async () => {
    // The twin's own snapshot was stamped at feed-create time, at whatever
    // rate the campaign carried then. The phantom holds the rate the creator
    // was actually promised at publish, and it is about to be deleted.
    aMergeablePair({
      paymentPerVideoSnapshot: 16.6,
      basePayMinViewsSnapshot: 1000,
      cpmRateSnapshot: 4,
      cpmModeSnapshot: "REPLACE",
      viewBonusesSnapshot: [{ views: 10_000, bonus: 5 }],
      // Not held by this phantom — must NOT be written as null over whatever
      // the twin already has.
      cpmTiersSnapshot: null,
    } as Partial<PhantomRow>);
    twinRow(null);
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    const { data } = mockTxUpdateMany.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(data.paymentPerVideoSnapshot).toBe(16.6);
    expect(data.basePayMinViewsSnapshot).toBe(1000);
    expect(data.cpmRateSnapshot).toBe(4);
    expect(data.cpmModeSnapshot).toBe("REPLACE");
    expect(data.viewBonusesSnapshot).toEqual([{ views: 10_000, bonus: 5 }]);
    // NULL on a Ripple-minted phantom means "this pay component was OFF at
    // publish time", not "no snapshot" — `loadCampaignPaySnapshot` writes all
    // eleven columns on every campaign-linked mint, and the merge only runs on
    // a phantom that IS campaign-minted. Omitting it left the twin's LATER
    // value standing and repriced the video at a rate that did not exist when
    // it was published. It is copied across, as the Json null token.
    expect(data.cpmTiersSnapshot).toBe(Prisma.JsonNull);
    // A per-row human decision, not a rate snapshot — deliberately not moved.
    expect("manualEarningsOverride" in data).toBe(false);
  });
});
