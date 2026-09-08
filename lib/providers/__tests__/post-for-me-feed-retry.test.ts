/**
 * Feed-drain 429 resilience for the Post for Me feed walker
 * (`fetchSocialAccountFeed` inside `lib/providers/post-for-me.ts`), driven
 * through `postForMeProvider.syncPosts`.
 *
 * The prod PFM key rate-limits constantly (5 req/s + 40 req/min per project
 * key), and a full drain is up to 40 sequential page GETs — before this, ONE
 * 429 anywhere in the drain aborted the entire account sync in both the brand
 * "Refresh views" path and the nightly worker. Rule under test (mirrors the
 * fetchPfmSocialAccountsWithRetry shape in pfm-reconcile.ts):
 *
 *  - a transient per-page error (429 / retryable 5xx) gets EXACTLY ONE bounded
 *    retry if Retry-After fits the 5s inline budget (default1s); otherwise defer;
 *  - a second failure on the SAME page propagates → the account sync aborts
 *    exactly as before (no unbounded loop);
 *  - non-retryable errors (plain 4xx) propagate immediately, no retry;
 *  - no behavior change on the success path.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

const ORIGINAL_ENV = process.env;
const mockAxiosGet = vi.fn();
const mockAxiosPost = vi.fn();
const mockPlatformPostUpsert = vi.fn();
const mockPlatformPostFindMany = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      post: (...args: unknown[]) => mockAxiosPost(...args),
      get: (...args: unknown[]) => mockAxiosGet(...args),
    },
    isAxiosError: actual.isAxiosError,
  };
});

vi.mock("@/lib/prisma", () => ({
  prisma: {
    // getSiteSettings' only query. The sync reads the SITE view-freeze window
    // when its caller supplies none, instead of silently falling through to
    // the hardcoded 14-day default (ticket dab2c1e3).
    siteSettings: {
      findUnique: async () => ({ id: "default", viewFreezeDays: 14 }),
    },
    postViewSnapshot: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "snap-mock" }),
    },
    platformPost: {
      upsert: (...args: unknown[]) => mockPlatformPostUpsert(...args),
      findMany: (...args: unknown[]) => mockPlatformPostFindMany(...args),
      findUnique: async () => null,
    },
    connectedAccount: {
      findUnique: async () => ({ campaign: null }),
    },
  },
}));

function makeAccount(): ConnectedAccount {
  return {
    id: "acc-001",
    userId: "user-001",
    campaignId: null,
    platform: "INSTAGRAM",
    platformUserId: "ig-user",
    username: "alice",
    accessToken: "encrypted",
    refreshToken: null,
    tokenExpiresAt: null,
    displayName: null,
    profilePictureUrl: null,
    followersCount: null,
    followsCount: null,
    mediaCount: null,
    biography: null,
    website: null,
    profileSyncedAt: null,
    fbPageId: null,
    fbPageName: null,
    pageAccessToken: null,
    browserCookies: null,
    cookieLinkedAt: null,
    cookieExpiresAt: null,
    proxyUrl: null,
    fingerprintSeed: null,
    disconnectedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    provider: "POST_FOR_ME",
    providerAccountId: "sa_abc123",
  } as ConnectedAccount;
}

function feedItem(id: string) {
  return {
    platform: "instagram",
    platform_post_id: id,
    posted_at: new Date().toISOString(),
    caption: `post-${id}`,
    media: [{ url: `https://cdn/${id}.mp4`, thumbnail_url: `https://cdn/${id}.jpg` }],
    metrics: { likes: 1, comments: 0, views: 10, shares: 0, saved: 0 },
  };
}

function page(items: unknown[], cursor: string | null, hasMore: boolean) {
  return { data: { data: items, meta: { cursor, has_more: hasMore } } };
}

/** A real-shaped axios error — the walker runs the REAL isPfm429 /
 * isRetryablePfmError, so `isAxiosError` must accept it. `retry-after: "0"`
 * keeps the honored wait at 0ms so tests stay fast on real timers. */
function axiosError(status: number, retryAfter?: string) {
  return Object.assign(new Error(`HTTP ${status}`), {
    isAxiosError: true as const,
    name: "AxiosError",
    response: {
      status,
      headers: retryAfter === undefined ? {} : { "retry-after": retryAfter },
      data: {},
    },
    toJSON: () => ({}),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAxiosGet.mockReset();
  vi.resetModules();
  process.env = { ...ORIGINAL_ENV };
  process.env.POST_FOR_ME_API_KEY = "pfm_test_key";
  process.env.NEXTAUTH_URL = "https://app.example.com";
  mockPlatformPostFindMany.mockResolvedValue([]);
  mockPlatformPostUpsert.mockResolvedValue({});
});

afterEach(() => {
  process.env = ORIGINAL_ENV;
});

describe("POST_FOR_ME syncPosts — per-page 429 retry", () => {
  it("refuses all writes when shutdown arrives before sync starts", async () => {
    mockAxiosGet.mockResolvedValueOnce(page([feedItem("cancelled")], null, false));
    const { postForMeProvider } = await import("../post-for-me");
    const controller = new AbortController(); controller.abort();
    await expect(postForMeProvider.syncPosts(makeAccount(), { signal: controller.signal })).rejects.toThrow("before metrics");
    expect(mockAxiosGet).not.toHaveBeenCalled();
    expect(mockPlatformPostUpsert).not.toHaveBeenCalled();
  });
  it("requires the durable write fence before any post mutation", async () => {
    mockAxiosGet.mockResolvedValueOnce(page([feedItem("fenced")], null, false));
    const { postForMeProvider } = await import("../post-for-me");
    const beforeMetricsWrite = vi.fn().mockRejectedValue(new Error("account changed"));
    await expect(postForMeProvider.syncPosts(makeAccount(), { beforeMetricsWrite })).rejects.toThrow("account changed");
    expect(beforeMetricsWrite).toHaveBeenCalledTimes(1);
    expect(mockPlatformPostUpsert).not.toHaveBeenCalled();
  });
  it("cancels an in-flight feed and never writes when the old response arrives later", async () => {
    let respond!: (value: unknown) => void;
    mockAxiosGet.mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
    const { postForMeProvider } = await import("../post-for-me");
    const controller = new AbortController();
    const pending = postForMeProvider.syncPosts(makeAccount(), { signal: controller.signal });
    await vi.waitFor(() => expect(mockAxiosGet).toHaveBeenCalledTimes(1));
    controller.abort();
    await expect(pending).rejects.toThrow("before metrics");
    respond(page([feedItem("late")], null, false));
    await Promise.resolve(); await Promise.resolve();
    expect(mockPlatformPostUpsert).not.toHaveBeenCalled();
  });
  it("persists only bounded public recovery fields and never refetches a prepared feed", async () => {
    mockAxiosGet.mockResolvedValueOnce(page([{ ...feedItem("safe"),
      access_token: "do-not-persist", platform_url: "https://youtube.com/watch?v=abc123&signature=secret",
      media: [{ url: "https://cdn.invalid/video?signature=secret", thumbnail_url: "https://cdn.invalid/thumb?signature=secret" }],
    }], null, false));
    const { postForMeProvider } = await import("../post-for-me");
    const savePrepared = vi.fn(); const runItem = vi.fn();
    await postForMeProvider.syncPosts(makeAccount(), { recovery: { savePrepared, runItem } });
    const prepared = savePrepared.mock.calls[0][0] as string;
    expect(prepared).not.toContain("secret"); expect(prepared).not.toContain("do-not-persist");
    expect(prepared).not.toContain("cdn.invalid");
    expect(JSON.parse(prepared).feed[0].platform_url).toBe("https://youtube.com/watch?v=abc123");
    mockAxiosGet.mockClear(); savePrepared.mockClear();
    await postForMeProvider.syncPosts(makeAccount(), { recovery: { prepared, savePrepared, runItem } });
    expect(mockAxiosGet).not.toHaveBeenCalled(); expect(savePrepared).not.toHaveBeenCalled();
  });
  it("refuses an oversized prepared feed before checkpoint or metric writes", async () => {
    mockAxiosGet.mockResolvedValueOnce(page([{ ...feedItem("large"), caption: "x".repeat(2 * 1024 * 1024) }], null, false));
    const { postForMeProvider } = await import("../post-for-me");
    const savePrepared = vi.fn(); const runItem = vi.fn();
    await expect(postForMeProvider.syncPosts(makeAccount(), { recovery: { savePrepared, runItem } })).rejects.toThrow("payload bound");
    expect(savePrepared).not.toHaveBeenCalled(); expect(runItem).not.toHaveBeenCalled();
    expect(mockPlatformPostUpsert).not.toHaveBeenCalled();
  });
  it("429-once-then-success on a page completes the drain (retry is per page, honoring Retry-After)", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockAxiosGet
      .mockResolvedValueOnce(page([feedItem("p1-a")], "p2", true))
      // Page 2, attempt 1: the transient prod-shaped 429…
      .mockRejectedValueOnce(axiosError(429, "0"))
      // …attempt 2 (the ONE bounded retry) succeeds and the drain finishes.
      .mockResolvedValueOnce(page([feedItem("p2-a")], null, false));
    const { postForMeProvider } = await import("../post-for-me");

    const result = await postForMeProvider.syncPosts(makeAccount());

    expect(result.synced).toBe(2);
    expect(mockAxiosGet).toHaveBeenCalledTimes(3); // p1, p2 (429), p2 retry
    const upsertedIds = mockPlatformPostUpsert.mock.calls.map(
      (c) =>
        (c[0] as { create: { platformPostId: string } }).create.platformPostId,
    );
    expect(upsertedIds).toEqual(["p1-a", "p2-a"]);
    // The retry is diagnosable in logs, not silent.
    expect(
      warnSpy.mock.calls.some((args) =>
        args.some(
          (a) => typeof a === "string" && a.includes("one bounded retry"),
        ),
      ),
    ).toBe(true);
    warnSpy.mockRestore();
  });

  it("a SECOND 429 on the same page aborts the account sync exactly as before (single retry, no loop)", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockAxiosGet
      .mockRejectedValueOnce(axiosError(429, "0"))
      .mockRejectedValueOnce(axiosError(429, "0"));
    const { postForMeProvider } = await import("../post-for-me");

    await expect(
      postForMeProvider.syncPosts(makeAccount()),
    ).rejects.toMatchObject({ notBefore: expect.any(Number) });

    // Exactly two attempts for the one page — never a third.
    expect(mockAxiosGet).toHaveBeenCalledTimes(2);
    expect(mockPlatformPostUpsert).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("defers a huge Retry-After without making an early second request", async () => {
    // No hour-long request sleep, and no request before the server's deadline.
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockAxiosGet.mockRejectedValueOnce(axiosError(429, "3600"));
    const { postForMeProvider } = await import("../post-for-me");
    try {
      const pending = postForMeProvider.syncPosts(makeAccount()).catch(error => error);
      await vi.advanceTimersByTimeAsync(5_000);
      const result = await pending;
      expect(result).toMatchObject({ notBefore: expect.any(Number) });
      expect(result.notBefore).toBeGreaterThan(Date.now() + 3_500_000);
      expect(mockAxiosGet).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("a non-retryable 4xx propagates immediately with NO retry", async () => {
    mockAxiosGet.mockRejectedValueOnce(axiosError(401));
    const { postForMeProvider } = await import("../post-for-me");

    await expect(
      postForMeProvider.syncPosts(makeAccount()),
    ).rejects.toMatchObject({ response: { status: 401 } });

    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
    expect(mockPlatformPostUpsert).not.toHaveBeenCalled();
  });

  it("no behavior change on the success path — one GET per page, no extra calls", async () => {
    mockAxiosGet
      .mockResolvedValueOnce(page([feedItem("a")], "p2", true))
      .mockResolvedValueOnce(page([feedItem("b")], null, false));
    const { postForMeProvider } = await import("../post-for-me");

    const result = await postForMeProvider.syncPosts(makeAccount());

    expect(result.synced).toBe(2);
    expect(mockAxiosGet).toHaveBeenCalledTimes(2);
  });
});
