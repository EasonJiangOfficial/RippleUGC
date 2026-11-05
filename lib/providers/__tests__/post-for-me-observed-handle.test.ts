/**
 * POST_FOR_ME syncPosts keeps a TikTok account's @handle current from the
 * newest post's permalink (owner: "studywithbrent is outdated" - the real
 * handle is now buildwith_brent). Runs the REAL applyObservedHandle against a
 * mocked prisma, so these assert the write itself.
 *
 * Mock pattern mirrors post-for-me-permalink.test.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

const ORIGINAL_ENV = process.env;
const mockAxiosGet = vi.fn();
const mockAccountFindUnique = vi.fn();
const mockAccountUpdateMany = vi.fn();
const mockRetire = vi.fn();
const mockPostFindMany = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: { ...actual.default, get: (...args: unknown[]) => mockAxiosGet(...args) },
    isAxiosError: actual.isAxiosError,
  };
});

vi.mock("@/lib/connected-account/public-handle-upgrade", () => ({
  retireMatchingPublicHandleAfterConnect: (...args: unknown[]) => mockRetire(...args),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    siteSettings: { findUnique: async () => ({ id: "default", viewFreezeDays: 14 }) },
    postViewSnapshot: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "snap-mock" }),
    },
    platformPost: {
      upsert: vi.fn().mockResolvedValue({}),
      findMany: (...args: unknown[]) => mockPostFindMany(...args),
      findUnique: vi.fn().mockResolvedValue(null),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    connectedAccount: {
      findUnique: (...args: unknown[]) => mockAccountFindUnique(...args),
      updateMany: (...args: unknown[]) => mockAccountUpdateMany(...args),
    },
  },
}));

const BRENT_ID = "spc_4j2KAi1mn7h7";

function makeAccount(overrides: Partial<ConnectedAccount> = {}): ConnectedAccount {
  return {
    id: "acc-brent",
    userId: "user-brent",
    campaignId: null,
    platform: "TIKTOK",
    platformUserId: "tt-user-1",
    username: BRENT_ID,
    accessToken: "encrypted-placeholder",
    refreshToken: null,
    tokenExpiresAt: null,
    provider: "POST_FOR_ME",
    providerAccountId: "spc_provider",
    disconnectedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as unknown as ConnectedAccount;
}

function item(id: string, postedAt: string, url: string | null, platform = "tiktok") {
  return {
    platform,
    platform_post_id: id,
    posted_at: postedAt,
    caption: `video ${id}`,
    platform_url: url,
    metrics: { views: 10 },
  };
}

function feed(items: Array<Record<string, unknown>>) {
  mockAxiosGet.mockResolvedValueOnce({ data: { data: items, meta: { cursor: null, has_more: false } } });
}

/** The stored row the helper reads (its select names `provider`). */
function storedRow(username: string, platform = "TIKTOK") {
  return { userId: "user-brent", platform, provider: "POST_FOR_ME", disconnectedAt: null, username };
}

/** Stored PlatformPost permalinks the sync reads (its select names `permalinkUrl`). */
function storedPosts(rows: Array<{ permalinkUrl: string | null; postedAt: Date }>) {
  mockPostFindMany.mockImplementation(async (args: { select?: Record<string, unknown> }) =>
    args.select?.permalinkUrl ? rows : [],
  );
}

function handleWrites() {
  return mockAccountUpdateMany.mock.calls.map(
    (c) => (c[0] as { data: { username?: string } }).data.username,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
  process.env = { ...ORIGINAL_ENV, POST_FOR_ME_API_KEY: "pfm_test_key" };
  // loadCampaignPaySnapshot reads the account with `campaign`; the helper with `provider`.
  mockAccountFindUnique.mockImplementation(async (args: { select?: Record<string, unknown> }) =>
    args.select?.provider ? storedRow(BRENT_ID) : { campaign: null },
  );
  mockAccountUpdateMany.mockResolvedValue({ count: 1 });
  storedPosts([]);
  mockRetire.mockResolvedValue({ retiredAccountIds: [], movedCampaignId: null, failed: false });
});

afterEach(() => {
  process.env = ORIGINAL_ENV;
});

describe("POST_FOR_ME syncPosts - observed TikTok handle", () => {
  it("Brent: a provider-id username becomes the permalink handle", async () => {
    feed([item("1", "2026-11-01T10:00:00Z", "https://www.tiktok.com/@buildwith_brent/video/1?x=y")]);
    const { postForMeProvider } = await import("../post-for-me");

    const result = await postForMeProvider.syncPosts(makeAccount());

    expect(result).toEqual({ synced: 1, errors: 0 });
    expect(mockAccountUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "acc-brent",
        username: BRENT_ID,
        disconnectedAt: null,
        provider: { not: "PUBLIC_HANDLE" },
      },
      data: { username: "buildwith_brent" },
    });
    expect(mockRetire).toHaveBeenCalledWith(
      expect.objectContaining({ username: "buildwith_brent", loginAccountId: "acc-brent" }),
    );
  });

  it("the newest post wins over older handles, whatever the feed order", async () => {
    feed([
      item("1", "2026-10-01T10:00:00Z", "https://www.tiktok.com/@studywithbrent/video/1"),
      item("3", "2026-11-03T10:00:00Z", "https://www.tiktok.com/@buildwith_brent/video/3"),
      item("2", "2026-10-15T10:00:00Z", "https://www.tiktok.com/@middle_name/video/2"),
    ]);
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    expect(handleWrites()).toEqual(["buildwith_brent"]);
  });

  it("an inactive renamed account is fixed from its stored posts when the feed drops them all", async () => {
    // The incremental drain filtered every known >30-day post: the feed is empty.
    feed([]);
    storedPosts([
      { permalinkUrl: "https://www.tiktok.com/@buildwith_brent/video/9", postedAt: new Date("2026-08-01T10:00:00Z") },
      { permalinkUrl: "https://www.tiktok.com/@studywithbrent/video/8", postedAt: new Date("2026-07-01T10:00:00Z") },
    ]);
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    expect(handleWrites()).toEqual(["buildwith_brent"]);
    expect(mockPostFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ connectedAccountId: "acc-brent", platform: "TIKTOK" }),
        orderBy: { postedAt: "desc" },
      }),
    );
  });

  it("a newer stored post beats an older unknown feed item", async () => {
    feed([item("old-unknown", "2026-06-01T10:00:00Z", "https://www.tiktok.com/@studywithbrent/video/1")]);
    storedPosts([
      { permalinkUrl: "https://www.tiktok.com/@buildwith_brent/video/9", postedAt: new Date("2026-08-01T10:00:00Z") },
    ]);
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    expect(handleWrites()).toEqual(["buildwith_brent"]);
  });

  it("a newer feed item beats an older stored post", async () => {
    feed([item("new", "2026-11-01T10:00:00Z", "https://www.tiktok.com/@newest_name/video/1")]);
    storedPosts([
      { permalinkUrl: "https://www.tiktok.com/@buildwith_brent/video/9", postedAt: new Date("2026-08-01T10:00:00Z") },
    ]);
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    expect(handleWrites()).toEqual(["newest_name"]);
  });

  it("an already-current handle writes nothing", async () => {
    mockAccountFindUnique.mockImplementation(async (args: { select?: Record<string, unknown> }) =>
      args.select?.provider ? storedRow("buildwith_brent") : { campaign: null },
    );
    feed([item("1", "2026-11-01T10:00:00Z", "https://www.tiktok.com/@buildwith_brent/video/1")]);
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount({ username: "buildwith_brent" }));

    expect(mockAccountUpdateMany).not.toHaveBeenCalled();
  });

  it("a provider-id handle on the newest post changes nothing, even with an older real one", async () => {
    feed([
      item("1", "2026-10-01T10:00:00Z", "https://www.tiktok.com/@buildwith_brent/video/1"),
      item("2", "2026-11-01T10:00:00Z", "https://www.tiktok.com/@spc_AbCdEf123456/video/2"),
    ]);
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    expect(mockAccountUpdateMany).not.toHaveBeenCalled();
  });

  it("no handle in any permalink changes nothing", async () => {
    feed([
      item("1", "2026-11-01T10:00:00Z", "https://www.tiktok.com/video/1"),
      item("2", "2026-11-02T10:00:00Z", null),
    ]);
    const { postForMeProvider } = await import("../post-for-me");

    const result = await postForMeProvider.syncPosts(makeAccount());

    expect(result).toEqual({ synced: 2, errors: 0 });
    expect(mockAccountFindUnique).not.toHaveBeenCalledWith(
      expect.objectContaining({ select: expect.objectContaining({ provider: true }) }),
    );
    expect(mockAccountUpdateMany).not.toHaveBeenCalled();
  });

  it("a helper throw never fails the sync", async () => {
    mockAccountUpdateMany.mockRejectedValue(new Error("db down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    feed([item("1", "2026-11-01T10:00:00Z", "https://www.tiktok.com/@buildwith_brent/video/1")]);
    const { postForMeProvider } = await import("../post-for-me");

    const result = await postForMeProvider.syncPosts(makeAccount());

    expect(result).toEqual({ synced: 1, errors: 0 });
    expect(mockAccountUpdateMany).toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("observed handle failed"),
      "db down",
    );
    warn.mockRestore();
  });

  it("a non-TikTok account is never touched, even with a TikTok-shaped URL", async () => {
    mockAccountFindUnique.mockImplementation(async (args: { select?: Record<string, unknown> }) =>
      args.select?.provider ? storedRow("old_ig", "INSTAGRAM") : { campaign: null },
    );
    feed([item("1", "2026-11-01T10:00:00Z", "https://www.tiktok.com/@buildwith_brent/video/1", "instagram")]);
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount({ platform: "INSTAGRAM", username: "old_ig" }));

    expect(mockAccountFindUnique).not.toHaveBeenCalledWith(
      expect.objectContaining({ select: expect.objectContaining({ provider: true }) }),
    );
    expect(mockAccountUpdateMany).not.toHaveBeenCalled();
  });

  it("the recovery replay path also applies the handle", async () => {
    const prepared = JSON.stringify({
      version: 1,
      observedAt: "2026-11-04T00:00:00.000Z",
      feed: [item("1", "2026-11-01T10:00:00Z", "https://www.tiktok.com/@buildwith_brent/video/1")],
      seenPostIds: ["1"],
      paySnapshot: {},
      viewFreezeDays: 14,
      thumbnails: [],
    });
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount(), {
      recovery: {
        prepared,
        savePrepared: async () => {},
        runItem: async () => {},
        runFinal: async () => {},
      },
    });

    expect(mockAxiosGet).not.toHaveBeenCalled();
    expect(handleWrites()).toEqual(["buildwith_brent"]);
  });
});
