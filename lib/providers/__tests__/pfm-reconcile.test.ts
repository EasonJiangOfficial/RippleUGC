import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockAxiosGet = vi.fn();
const mockFindUnique = vi.fn();
const mockFindFirst = vi.fn();
const mockUpsert = vi.fn();
const mockUpdateMany = vi.fn();
const mockAfter = vi.fn();

vi.mock("axios", () => ({
  default: {
    get: (...args: unknown[]) => mockAxiosGet(...args),
  },
  // pfm-reconcile.ts's 429-retry wrapper checks `isAxiosError` on any thrown
  // error — the named export must exist even where a given test never rejects.
  isAxiosError: (err: unknown): boolean =>
    Boolean(err && typeof err === "object" && (err as { isAxiosError?: boolean }).isAxiosError === true),
}));

vi.mock("next/server", () => ({
  after: (...args: unknown[]) => mockAfter(...args),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      findUnique: (...args: unknown[]) => mockFindUnique(...args),
      findFirst: (...args: unknown[]) => mockFindFirst(...args),
      upsert: (...args: unknown[]) => mockUpsert(...args),
      updateMany: (...args: unknown[]) => mockUpdateMany(...args),
    },
    platformPost: { findFirst: vi.fn().mockResolvedValue({ id: "pp1" }) },
  },
}));

vi.mock("@/lib/encrypt", () => ({
  encrypt: (value: string) => `encrypted:${value}`,
}));

vi.mock("@/lib/queue", () => ({
  matchJobId: (userId: string) => `match:${userId}`,
  matchQueue: { add: vi.fn() },
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
}));

vi.mock("@/lib/providers/post-for-me", () => ({
  postForMeProvider: { syncPosts: vi.fn() },
}));

vi.mock("@/lib/sync/follower-sync", () => ({
  syncFollowerCount: vi.fn(),
}));

const ORIGINAL_ENV = process.env;

describe("reconcilePfmAccounts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...ORIGINAL_ENV, POST_FOR_ME_API_KEY: "pfm_test" };
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it("narrows campaign attachment to callback accountIds when provided", async () => {
    mockAxiosGet.mockResolvedValueOnce({
      data: {
        data: [
          {
            id: "sa_old",
            platform: "instagram",
            username: "old",
            user_id: "ig-old",
            status: "connected",
          },
          {
            id: "sa_new",
            platform: "instagram",
            username: "new",
            user_id: "ig-new",
            status: "connected",
          },
        ],
      },
    });
    mockFindUnique.mockResolvedValue(null);
    mockFindFirst.mockResolvedValue(null);
    mockUpsert.mockImplementation(async (args) => ({
      id: `local-${args.create.providerAccountId}`,
      platform: args.create.platform,
      username: args.create.username,
    }));
    mockUpdateMany.mockResolvedValue({ count: 0 });

    const { reconcilePfmAccounts } = await import("../pfm-reconcile");
    const result = await reconcilePfmAccounts({
      userId: "user-1",
      attachCampaignId: "campaign-1",
      connectedPlatform: "INSTAGRAM",
      providerAccountIds: ["sa_new"],
    });

    expect(mockUpsert).toHaveBeenCalledTimes(1);
    expect(mockUpsert.mock.calls[0][0].create).toMatchObject({
      providerAccountId: "sa_new",
      campaignId: "campaign-1",
      username: "new",
    });
    expect(result.created).toHaveLength(1);
    expect(result.pfmCount).toBe(2);
  });
});

describe("reconcilePfmAccounts — needsReauthAt clearing (health-sweep #40)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...ORIGINAL_ENV, POST_FOR_ME_API_KEY: "pfm_test" };
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  function mockSingleTikTokAccount() {
    mockAxiosGet.mockResolvedValueOnce({
      data: {
        data: [
          {
            id: "sa_tt",
            platform: "tiktok",
            username: "creator",
            user_id: "tt-1",
            status: "connected",
          },
        ],
      },
    });
    // Existing, previously-flagged row.
    mockFindUnique.mockResolvedValue({
      id: "local-tt",
      username: "creator",
      campaignId: null,
      needsReauthAt: new Date("2026-07-01T00:00:00Z"),
    });
    mockFindFirst.mockResolvedValue(null);
    mockUpsert.mockImplementation(async (args) => ({
      id: "local-tt",
      platform: args.create.platform,
      username: args.create.username,
    }));
    mockUpdateMany.mockResolvedValue({ count: 0 });
  }

  // Two accounts on the SAME platform: sa_tt_dead stays flagged (still no
  // valid refresh token); sa_tt_healthy is the one the user just walked
  // through OAuth for again (real PFM behavior: reconnecting a cancelled/dead
  // account does not remove the OTHER account from PFM's connected list).
  function mockTwoTikTokAccounts() {
    mockAxiosGet.mockResolvedValueOnce({
      data: {
        data: [
          {
            id: "sa_tt_dead",
            platform: "tiktok",
            username: "dead-creator",
            user_id: "tt-dead",
            status: "connected",
          },
          {
            id: "sa_tt_healthy",
            platform: "tiktok",
            username: "healthy-creator",
            user_id: "tt-healthy",
            status: "connected",
          },
        ],
      },
    });
    mockFindUnique.mockImplementation(async (args) => {
      const platformUserId = args.where.userId_platform_platformUserId
        .platformUserId as string;
      if (platformUserId === "tt-dead") {
        return {
          id: "local-tt-dead",
          username: "dead-creator",
          campaignId: null,
          needsReauthAt: new Date("2026-07-01T00:00:00Z"),
        };
      }
      return {
        id: "local-tt-healthy",
        username: "healthy-creator",
        campaignId: null,
        needsReauthAt: null,
      };
    });
    mockFindFirst.mockResolvedValue(null);
    mockUpsert.mockImplementation(async (args) => ({
      id: `local-${args.create.providerAccountId}`,
      platform: args.create.platform,
      username: args.create.username,
    }));
    mockUpdateMany.mockResolvedValue({ count: 0 });
  }

  it("does NOT clear needsReauthAt on a connect-poll reconcile (platform set, no providerAccountIds) — the cancelled/closed-popup repro", async () => {
    // sync-from-pfm (called by the page's popup-closed watchdog on EVERY
    // connect attempt, including a cancelled one) never has PFM account-id
    // evidence — only the clicked platform. That must not be enough to clear.
    mockSingleTikTokAccount();
    const { reconcilePfmAccounts } = await import("../pfm-reconcile");

    await reconcilePfmAccounts({
      userId: "user-1",
      attachCampaignId: null,
      connectedPlatform: "TIKTOK",
    });

    expect(mockUpsert.mock.calls[0][0].update).not.toHaveProperty(
      "needsReauthAt",
    );
  });

  it("clears needsReauthAt ONLY for the specific account named in providerAccountIds — a genuine reconnect", async () => {
    mockSingleTikTokAccount();
    const { reconcilePfmAccounts } = await import("../pfm-reconcile");

    await reconcilePfmAccounts({
      userId: "user-1",
      attachCampaignId: null,
      connectedPlatform: "TIKTOK",
      providerAccountIds: ["sa_tt"],
    });

    expect(mockUpsert.mock.calls[0][0].update).toMatchObject({
      needsReauthAt: null,
    });
  });

  it("clears the just-reconnected account but leaves a DIFFERENT still-dead account on the SAME platform flagged", async () => {
    mockTwoTikTokAccounts();
    const { reconcilePfmAccounts } = await import("../pfm-reconcile");

    // The user reconnected sa_tt_healthy specifically (the OAuth callback
    // named exactly that PFM account id); sa_tt_dead never even enters the
    // upsert loop because providerAccountIds filters it out.
    await reconcilePfmAccounts({
      userId: "user-1",
      attachCampaignId: null,
      connectedPlatform: "TIKTOK",
      providerAccountIds: ["sa_tt_healthy"],
    });

    expect(mockUpsert).toHaveBeenCalledTimes(1);
    expect(mockUpsert.mock.calls[0][0].where).toMatchObject({
      userId_platform_platformUserId: { platformUserId: "tt-healthy" },
    });
    expect(mockUpsert.mock.calls[0][0].update).toMatchObject({
      needsReauthAt: null,
    });
  });

  it("does NOT clear needsReauthAt on a passive reconcile (connectedPlatform: null) — merely loading /accounts must not silently un-flag a still-broken account", async () => {
    mockSingleTikTokAccount();
    const { reconcilePfmAccounts } = await import("../pfm-reconcile");

    await reconcilePfmAccounts({
      userId: "user-1",
      attachCampaignId: null,
      connectedPlatform: null,
    });

    expect(mockUpsert.mock.calls[0][0].update).not.toHaveProperty(
      "needsReauthAt",
    );
  });

  it("does NOT clear needsReauthAt for a DIFFERENT platform than the one just connected, even with providerAccountIds set", async () => {
    mockSingleTikTokAccount();
    const { reconcilePfmAccounts } = await import("../pfm-reconcile");

    // User just connected INSTAGRAM; this pass also reconciles the
    // already-linked TikTok row returned by PFM's account list — that
    // TikTok row must not get swept up in the clear even if (implausibly)
    // its id ended up in providerAccountIds.
    await reconcilePfmAccounts({
      userId: "user-1",
      attachCampaignId: null,
      connectedPlatform: "INSTAGRAM",
      providerAccountIds: ["sa_tt"],
    });

    expect(mockUpsert.mock.calls[0][0].update).not.toHaveProperty(
      "needsReauthAt",
    );
  });
});

describe("PFM TikTok profile normalization", () => {
  it("uses handle-shaped TikTok metadata and stores display_name separately", async () => {
    const {
      resolvePfmStoredDisplayName,
      resolvePfmStoredUsername,
    } = await import("../pfm-reconcile");
    const account = {
      id: "sa_tt",
      username: "Creator Display Name",
      metadata: { user: { unique_id: "real.creator" } },
    };

    expect(resolvePfmStoredUsername(account, "TIKTOK")).toBe("real.creator");
    expect(resolvePfmStoredDisplayName(account, "TIKTOK")).toBe(
      "Creator Display Name",
    );
  });

  it("preserves a manual TikTok handle when PFM only provides display_name", async () => {
    const { resolvePfmStoredUsername } = await import("../pfm-reconcile");

    expect(
      resolvePfmStoredUsername(
        { id: "sa_tt", username: "Creator Display Name" },
        "TIKTOK",
        "manual.handle",
      ),
    ).toBe("manual.handle");
  });

  it("does not preserve display-name-shaped existing usernames", async () => {
    const { resolvePfmStoredUsername } = await import("../pfm-reconcile");

    expect(
      resolvePfmStoredUsername(
        { id: "sa_tt", username: "Creator Display Name" },
        "TIKTOK",
        "Not A Handle!!!",
      ),
    ).toBe("sa_tt");
  });
});

/* ------------------------------------------------------------------ *
 * H3 — 429 hardening for the blocking GET /v1/social-accounts call.
 *
 * This call sits directly in the OAuth callback's request path
 * (reconcilePfmAccounts is awaited by app/api/oauth/post-for-me/callback/
 * route.ts). Prod showed this key 429ing constantly on feed syncs, and an
 * un-retried 429 threw straight into the callback's catch branch — an
 * opaque "post_for_me_failed" toast for what is really a transient quota
 * blip. One bounded retry (honoring Retry-After, capped ~5s) lets that blip
 * degrade to today's existing webhook-recovery path instead.
 * ------------------------------------------------------------------ */
describe("reconcilePfmAccounts — 429 retry hardening (H3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...ORIGINAL_ENV, POST_FOR_ME_API_KEY: "pfm_test" };
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  function axiosError(status: number, retryAfter?: string) {
    return {
      isAxiosError: true,
      message: `Request failed with status code ${status}`,
      response: {
        status,
        headers: retryAfter ? { "retry-after": retryAfter } : {},
        data: { error: "rate limited" },
      },
    };
  }

  it("429 ONCE then success: one bounded retry completes the reconcile (no error surfaced)", async () => {
    mockAxiosGet
      .mockRejectedValueOnce(axiosError(429, "0"))
      .mockResolvedValueOnce({
        data: {
          data: [
            {
              id: "sa_new",
              platform: "instagram",
              username: "new",
              user_id: "ig-new",
              status: "connected",
            },
          ],
        },
      });
    mockFindUnique.mockResolvedValue(null);
    mockFindFirst.mockResolvedValue(null);
    mockUpsert.mockImplementation(async (args) => ({
      id: `local-${args.create.providerAccountId}`,
      platform: args.create.platform,
      username: args.create.username,
    }));
    mockUpdateMany.mockResolvedValue({ count: 0 });

    const { reconcilePfmAccounts } = await import("../pfm-reconcile");
    const result = await reconcilePfmAccounts({
      userId: "user-1",
      attachCampaignId: null,
      connectedPlatform: "INSTAGRAM",
      providerAccountIds: ["sa_new"],
    });

    expect(mockAxiosGet).toHaveBeenCalledTimes(2);
    expect(result.created).toHaveLength(1);
  });

  it("429 TWICE: the retry itself fails too — degrades EXACTLY as today (propagates to the caller, no third attempt, no swallow)", async () => {
    mockAxiosGet
      .mockRejectedValueOnce(axiosError(429, "0"))
      .mockRejectedValueOnce(axiosError(429, "0"));

    const { reconcilePfmAccounts } = await import("../pfm-reconcile");
    await expect(
      reconcilePfmAccounts({
        userId: "user-1",
        attachCampaignId: null,
        connectedPlatform: "INSTAGRAM",
        providerAccountIds: ["sa_new"],
      }),
    ).rejects.toMatchObject({ response: { status: 429 } });

    expect(mockAxiosGet).toHaveBeenCalledTimes(2);
  });

  it("honors Retry-After but caps the wait at ~5s rather than the server-advised 30s", async () => {
    vi.useFakeTimers();
    try {
      mockAxiosGet
        .mockRejectedValueOnce(axiosError(429, "30")) // 30s advised — must be CAPPED
        .mockResolvedValueOnce({ data: { data: [] } });

      const { reconcilePfmAccounts } = await import("../pfm-reconcile");
      const promise = reconcilePfmAccounts({
        userId: "user-1",
        attachCampaignId: null,
        connectedPlatform: null,
      });
      // Swallow a would-be unhandled rejection if the assertions below ever
      // fail before `promise` is awaited (keeps the failure message clean).
      promise.catch(() => {});

      // Well past any reasonable un-capped default, still short of the
      // (uncapped) 30s the server advised — the retry must NOT have fired yet.
      await vi.advanceTimersByTimeAsync(4_500);
      expect(mockAxiosGet).toHaveBeenCalledTimes(1);

      // Cross the ~5s cap — the retry fires and the call completes.
      await vi.advanceTimersByTimeAsync(1_000);
      await promise;
      expect(mockAxiosGet).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a non-retryable error (e.g. 401) is NOT retried — propagates immediately, no added latency", async () => {
    mockAxiosGet.mockRejectedValueOnce(axiosError(401));

    const { reconcilePfmAccounts } = await import("../pfm-reconcile");
    await expect(
      reconcilePfmAccounts({
        userId: "user-1",
        attachCampaignId: null,
        connectedPlatform: null,
      }),
    ).rejects.toMatchObject({ response: { status: 401 } });

    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
  });
});
