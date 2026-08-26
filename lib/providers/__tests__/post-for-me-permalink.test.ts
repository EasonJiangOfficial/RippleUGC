/**
 * B3 — POST_FOR_ME syncPosts must store the feed item's `platform_url`
 * (PFM PlatformPostDto: "URL to the post on the platform" — REQUIRED in
 * their OpenAPI spec, verified 2026-06-11) as PlatformPost.permalinkUrl:
 *  - CREATE stores it (null when PFM somehow omitted/blanked it);
 *  - UPDATE refreshes it when present and never writes the key otherwise
 *    (a degraded payload must not null out a stored permalink);
 *  - the Ripple-phantom PROMOTION path fills it too (the phantom was minted
 *    at publish time, before PFM revealed the native URL).
 *
 * Mock pattern mirrors lib/providers/__tests__/post-for-me.test.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

const ORIGINAL_ENV = process.env;
const mockAxiosGet = vi.fn();
const mockPlatformPostUpsert = vi.fn();
const mockPlatformPostFindMany = vi.fn();
const mockPlatformPostFindUnique = vi.fn();
const mockPlatformPostUpdateMany = vi.fn();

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
      findUnique: (...args: unknown[]) => mockPlatformPostFindUnique(...args),
      updateMany: (...args: unknown[]) => mockPlatformPostUpdateMany(...args),
    },
    connectedAccount: {
      findUnique: async () => ({ campaign: null }),
    },
  },
}));

function makeAccount(
  overrides: Partial<ConnectedAccount> = {},
): ConnectedAccount {
  return {
    id: "acc-001",
    userId: "user-001",
    campaignId: null,
    platform: "INSTAGRAM",
    platformUserId: "ig-user-123",
    username: "alice",
    accessToken: "encrypted-placeholder",
    refreshToken: null,
    tokenExpiresAt: null,
    provider: "POST_FOR_ME",
    providerAccountId: "sa_abc123",
    disconnectedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as unknown as ConnectedAccount;
}

const IG_PERMALINK = "https://www.instagram.com/reel/DAbCd123xYz/";

function feedResponse(items: Array<Record<string, unknown>>) {
  return { data: { data: items, meta: { cursor: null, has_more: false } } };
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
});

afterEach(() => {
  process.env = ORIGINAL_ENV;
});

describe("POST_FOR_ME syncPosts — permalink capture (B3)", () => {
  it("stores platform_url on CREATE and refreshes it on UPDATE", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        {
          platform: "instagram",
          platform_post_id: "18354684430209500",
          posted_at: "2026-06-01T10:00:00Z",
          caption: "hi",
          platform_url: IG_PERMALINK,
          metrics: { views: 10 },
        },
      ]),
    );
    const { postForMeProvider } = await import("../post-for-me");

    const result = await postForMeProvider.syncPosts(makeAccount());
    expect(result).toEqual({ synced: 1, errors: 0 });

    const { create, update } = mockPlatformPostUpsert.mock.calls[0][0] as {
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    };
    expect(create.permalinkUrl).toBe(IG_PERMALINK);
    expect(update.permalinkUrl).toBe(IG_PERMALINK);
  });

  it("missing/blank platform_url → CREATE stores null, UPDATE never writes the key", async () => {
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        {
          platform: "instagram",
          platform_post_id: "ig_1",
          posted_at: "2026-06-01T10:00:00Z",
          caption: "no url",
          metrics: { views: 1 },
        },
        {
          platform: "instagram",
          platform_post_id: "ig_2",
          posted_at: "2026-06-01T10:00:00Z",
          caption: "blank url",
          platform_url: "   ",
          metrics: { views: 1 },
        },
      ]),
    );
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount());

    for (const call of mockPlatformPostUpsert.mock.calls) {
      const { create, update } = call[0] as {
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      };
      expect(create.permalinkUrl).toBeNull();
      expect("permalinkUrl" in update).toBe(false);
    }
  });

  it("phantom PROMOTION fills the permalink the publish path could not know", async () => {
    // One Ripple phantom (a PFM publish handle) with a caption matching the
    // feed item. The phantom read is now identified by scheduledPostTargetId
    // + viewsSyncedAt rather than an id prefix — see the promotion comment in
    // post-for-me.ts.
    mockPlatformPostFindMany.mockImplementation(async (args: unknown) => {
      const where = (args as { where?: { scheduledPostTargetId?: unknown } })
        .where;
      if (where && where.scheduledPostTargetId) {
        return [
          {
            id: "phantom-1",
            caption: "hi",
            postedAt: new Date("2026-06-01T10:00:00Z"),
            platformPostId: "v_pub_url~v2-1.765263672222120552",
          },
        ];
      }
      return []; // incremental-sync known-ids read
    });
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        {
          platform: "instagram",
          platform_post_id: "18354684430209500",
          // 4 minutes after the phantom — inside PHANTOM_MERGE_WINDOW_MS, the
          // shared 300s window promotion now runs on. It used to be 30 minutes,
          // which only promoted while promotion ran on its own 24-hour window.
          // This case is about the PERMALINK, not the window, so the fixture
          // moves inside it rather than the window widening.
          posted_at: "2026-06-01T10:04:00Z",
          caption: "hi",
          platform_url: IG_PERMALINK,
          metrics: { views: 10 },
        },
      ]),
    );
    const { postForMeProvider } = await import("../post-for-me");

    const result = await postForMeProvider.syncPosts(makeAccount());
    expect(result).toEqual({ synced: 1, errors: 0 });

    // The promotion claim (updateMany) carried the permalink; no upsert ran.
    expect(mockPlatformPostUpdateMany).toHaveBeenCalledTimes(1);
    const { data } = mockPlatformPostUpdateMany.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(data.permalinkUrl).toBe(IG_PERMALINK);
    expect(mockPlatformPostUpsert).not.toHaveBeenCalled();
  });
});
