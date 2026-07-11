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

  it("clears needsReauthAt when the reconcile is for the platform actually just connected", async () => {
    mockSingleTikTokAccount();
    const { reconcilePfmAccounts } = await import("../pfm-reconcile");

    await reconcilePfmAccounts({
      userId: "user-1",
      attachCampaignId: null,
      connectedPlatform: "TIKTOK",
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

  it("does NOT clear needsReauthAt for a DIFFERENT platform than the one just connected", async () => {
    mockSingleTikTokAccount();
    const { reconcilePfmAccounts } = await import("../pfm-reconcile");

    // User just connected INSTAGRAM; this pass also reconciles the
    // already-linked TikTok row returned by PFM's account list — that
    // TikTok row must not get swept up in the clear.
    await reconcilePfmAccounts({
      userId: "user-1",
      attachCampaignId: null,
      connectedPlatform: "INSTAGRAM",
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
