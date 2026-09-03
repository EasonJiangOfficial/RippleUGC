/**
 * Partner analytics refresh — copy of the facebook-metrics-refresh seams:
 * env-absent skip, never write 0 on miss, keep the higher view count,
 * isolate a guessed partner fetch, and name the CREATOR on a handle-unknown alert.
 *
 * Callers: vitest. Production: worker/index.ts registers runPartnerAnalyticsRefresh.
 * User: "Build partner scrape refresh + permalink passthrough on writeback."
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const recordAlert = vi.fn();
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...args: unknown[]) => recordAlert(...args),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    postViewSnapshot: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "snap-mock" }),
    },
    platformPost: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
    // Cost-dashboard metering (lib/usage/meter.ts) shares this mocked
    // @/lib/prisma module — present so the partner-fetch meterUsage call
    // resolves cleanly instead of exercising fail-open every test.
    usageMonthly: {
      upsert: vi.fn().mockResolvedValue({}),
    },
  },
}));

const getSiteSettings = vi.fn(async () => ({ viewFreezeDays: 14 }));
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: () => getSiteSettings(),
}));

import { prisma } from "@/lib/prisma";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import {
  PARTNER_HANDLE_MISS_THRESHOLD,
  resetPartnerHandleMissCounts,
  runPartnerAnalyticsRefresh,
} from "../partner-analytics-refresh";
import type { PartnerAnalyticsResponse } from "@/lib/partner-analytics/types";
import {
  PartnerAnalyticsConfigError,
  PartnerAnalyticsRateLimitError,
  PartnerAnalyticsTransientError,
} from "@/lib/partner-analytics/errors";

const findMany = vi.mocked(prisma.platformPost.findMany);
const updateMany = vi.mocked(prisma.platformPost.updateMany);
const usageUpsert = vi.mocked(prisma.usageMonthly.upsert);

interface PostRow {
  id: string;
  platformPostId: string;
  permalinkUrl: string | null;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: Date;
  platform: string;
  connectedAccountId: string;
  connectedAccount: {
    id: string;
    userId: string;
    username: string;
    platform: string;
    platformUserId: string;
    provider: string;
    campaignId: string | null;
    user: { name: string | null; email: string };
    campaign: {
      id: string;
      name: string;
      viewFreezeDays: number | null;
    } | null;
  };
}

/** A timestamp `days` days before now — the freeze window is time-based. */
function daysAgo(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

function makePost(overrides: Partial<PostRow> = {}): PostRow {
  return {
    id: "pp-1",
    platformPostId: "7412345678901234567",
    permalinkUrl: "https://www.tiktok.com/@foo/video/7412345678901234567",
    viewCount: 10,
    likeCount: 1,
    commentCount: 0,
    // Inside the default 14-day window unless a test says otherwise.
    postedAt: daysAgo(2),
    platform: "TIKTOK",
    connectedAccountId: "acc-1",
    connectedAccount: {
      id: "acc-1",
      userId: "user-1",
      username: "foo",
      platform: "TIKTOK",
      platformUserId: "partner:foo",
      provider: "PARTNER",
      campaignId: "camp-1",
      user: { name: "Ada Lovelace", email: "ada@example.com" },
      campaign: { id: "camp-1", name: "Summer Launch", viewFreezeDays: null },
    },
    ...overrides,
  };
}

function okFetch(body: PartnerAnalyticsResponse) {
  return vi.fn(async () => body);
}

beforeEach(() => {
  vi.clearAllMocks();
  resetPartnerHandleMissCounts();
  updateMany.mockResolvedValue({ count: 1 } as never);
  getSiteSettings.mockResolvedValue({ viewFreezeDays: 14 });
  vi.stubEnv("PARTNER_ANALYTICS_API_URL", "https://partner.example/api");
  vi.stubEnv("PARTNER_ANALYTICS_API_TOKEN", "tok");
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetPartnerHandleMissCounts();
});

describe("env-absent skip path", () => {
  it.each(["", "   "])(
    "empty/whitespace token → skipped-no-token, no DB or fetch",
    async (tokenVal) => {
      vi.stubEnv("PARTNER_ANALYTICS_API_TOKEN", tokenVal);
      const fetchAnalytics = vi.fn();
      const res = await runPartnerAnalyticsRefresh({ fetchAnalytics });
      expect(res.status).toBe("skipped-no-token");
      expect(fetchAnalytics).not.toHaveBeenCalled();
      expect(findMany).not.toHaveBeenCalled();
      expect(updateMany).not.toHaveBeenCalled();
    },
  );
});

describe("the deal's view-freeze window (owner, 2026-09-03)", () => {
  // Nothing else stamps `viewsFrozen` for a partner-managed post — the sync
  // paths that do never see a no-API-rail handle — so before this rule a
  // boosted post kept taking view updates forever, past its deal's window.
  const inWindowResponse = okFetch({
    results: [
      {
        handle: "foo",
        platform: "TIKTOK",
        posts: [
          { id: "7412345678901234567", views: 88, likes: 4, comments: 2 },
        ],
      },
    ],
  });

  it("freezes a post past the window instead of refreshing it", async () => {
    findMany.mockResolvedValue([makePost({ postedAt: daysAgo(40) })] as never);

    const res = await runPartnerAnalyticsRefresh({
      fetchAnalytics: inWindowResponse,
    });

    expect(res.postsUpdated).toBe(0);
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pp-1"] }, viewsFrozen: false },
      data: { viewsFrozen: true },
    });
  });

  it("honours an explicit per-deal viewFreezeDays over the 14-day default", async () => {
    const post = makePost({ postedAt: daysAgo(20) });
    post.connectedAccount.campaign = {
      id: "camp-1",
      name: "Summer Launch",
      viewFreezeDays: 30,
    };
    findMany.mockResolvedValue([post] as never);

    const res = await runPartnerAnalyticsRefresh({
      fetchAnalytics: inWindowResponse,
    });

    expect(res.postsUpdated).toBe(1);
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ viewCount: 88 }),
      }),
    );
  });

  it("a deal with a null window inherits the site setting", async () => {
    getSiteSettings.mockResolvedValue({ viewFreezeDays: 21 });
    findMany.mockResolvedValue([makePost({ postedAt: daysAgo(20) })] as never);

    const res = await runPartnerAnalyticsRefresh({
      fetchAnalytics: inWindowResponse,
    });

    expect(res.postsUpdated).toBe(1);
  });

  it("the boundary day is INSIDE the window", async () => {
    // `differenceInDays(now, postedAt) > freezeDays` — 14 days old still counts.
    findMany.mockResolvedValue([makePost({ postedAt: daysAgo(14) })] as never);

    const res = await runPartnerAnalyticsRefresh({
      fetchAnalytics: inWindowResponse,
    });

    expect(res.postsUpdated).toBe(1);
  });
});

describe("happy path", () => {
  it("writes a higher view count onto the matched PlatformPost", async () => {
    findMany.mockResolvedValue([makePost()] as never);
    const res = await runPartnerAnalyticsRefresh({
      fetchAnalytics: okFetch({
        results: [
          {
            handle: "foo",
            platform: "TIKTOK",
            posts: [
              {
                id: "7412345678901234567",
                views: 88,
                likes: 4,
                comments: 2,
              },
            ],
          },
        ],
      }),
    });
    expect(res.status).toBe("ok");
    expect(res.postsUpdated).toBe(1);
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: "pp-1",
        viewsFrozen: false,
        excludeFromEarnings: false,
        markedIrrelevantAt: null,
        viewCount: { lte: 88 },
      },
      data: expect.objectContaining({
        viewCount: 88,
        likeCount: 4,
        commentCount: 2,
        viewsSyncedAt: expect.any(Date),
      }),
    });
  });

  it("matches a partner item by the persisted permalink when id is absent", async () => {
    findMany.mockResolvedValue([makePost()] as never);
    await runPartnerAnalyticsRefresh({
      fetchAnalytics: okFetch({
        results: [
          {
            handle: "foo",
            platform: "TIKTOK",
            posts: [
              {
                url: "https://www.tiktok.com/@foo/video/7412345678901234567",
                views: 50,
              },
            ],
          },
        ],
      }),
    });
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "pp-1" }),
        data: expect.objectContaining({ viewCount: 50 }),
      }),
    );
  });
});

describe("never write 0 / never overwrite a higher stored value", () => {
  it("a miss (unknown handle) writes nothing", async () => {
    findMany.mockResolvedValue([makePost()] as never);
    const res = await runPartnerAnalyticsRefresh({
      fetchAnalytics: okFetch({
        results: [{ handle: "foo", platform: "TIKTOK", unknown: true, posts: [] }],
      }),
    });
    expect(res.postsUpdated).toBe(0);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("incoming views of 0 are not written", async () => {
    findMany.mockResolvedValue([makePost({ viewCount: 80 })] as never);
    const res = await runPartnerAnalyticsRefresh({
      fetchAnalytics: okFetch({
        results: [
          {
            handle: "foo",
            platform: "TIKTOK",
            posts: [{ id: "7412345678901234567", views: 0, likes: 0 }],
          },
        ],
      }),
    });
    expect(res.postsUpdated).toBe(0);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("keeps the stored view count when the partner read is lower", async () => {
    findMany.mockResolvedValue([makePost({ viewCount: 500 })] as never);
    const res = await runPartnerAnalyticsRefresh({
      fetchAnalytics: okFetch({
        results: [
          {
            handle: "foo",
            platform: "TIKTOK",
            posts: [{ id: "7412345678901234567", views: 12, likes: 9 }],
          },
        ],
      }),
    });
    expect(res.postsUpdated).toBe(1);
    const data = updateMany.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.viewCount).toBeUndefined();
    expect(data.likeCount).toBe(9);
  });
});

describe("failure isolation", () => {
  it("5xx / timeout writes nothing and files a WARN, not a creator-facing alert", async () => {
    findMany.mockResolvedValue([makePost()] as never);
    const res = await runPartnerAnalyticsRefresh({
      fetchAnalytics: vi.fn(async () => {
        throw new PartnerAnalyticsTransientError("503");
      }),
    });
    expect(res.status).toBe("ok");
    expect(updateMany).not.toHaveBeenCalled();
    expect(recordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "WARN",
        source: ALERT_SOURCES.CRON_PARTNER_ANALYTICS,
        code: ALERT_CODES.PARTNER_ANALYTICS_TRANSIENT_FAILED,
      }),
    );
    expect(recordAlert.mock.calls[0][0].message).not.toMatch(/ada@example.com/i);
  });

  it("401/403 is a CONFIG CRITICAL and is never shown as a creator grant fault", async () => {
    findMany.mockResolvedValue([makePost()] as never);
    await runPartnerAnalyticsRefresh({
      fetchAnalytics: vi.fn(async () => {
        throw new PartnerAnalyticsConfigError("401");
      }),
    });
    expect(updateMany).not.toHaveBeenCalled();
    expect(recordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "CRITICAL",
        source: ALERT_SOURCES.CRON_PARTNER_ANALYTICS,
        code: ALERT_CODES.PARTNER_ANALYTICS_CONFIG_FAILED,
      }),
    );
    const alert = recordAlert.mock.calls[0][0] as { message: string };
    expect(alert.message).toMatch(/operator|config|token/i);
    expect(alert.message).not.toMatch(/reconnect/i);
  });

  it("first 429 backs off with no alert", async () => {
    findMany.mockResolvedValue([makePost()] as never);
    await runPartnerAnalyticsRefresh({
      fetchAnalytics: vi.fn(async () => {
        throw new PartnerAnalyticsRateLimitError("429");
      }),
    });
    expect(updateMany).not.toHaveBeenCalled();
    expect(recordAlert).not.toHaveBeenCalled();
  });

  it("partial batch settles the resolved handle and leaves the rest stale", async () => {
    findMany.mockResolvedValue([
      makePost(),
      makePost({
        id: "pp-2",
        platformPostId: "999",
        connectedAccountId: "acc-2",
        connectedAccount: {
          ...makePost().connectedAccount,
          id: "acc-2",
          username: "bar",
          platformUserId: "partner:bar",
          user: { name: "Other Creator", email: "other@example.com" },
        },
      }),
    ] as never);
    const res = await runPartnerAnalyticsRefresh({
      fetchAnalytics: okFetch({
        results: [
          {
            handle: "foo",
            platform: "TIKTOK",
            posts: [{ id: "7412345678901234567", views: 40 }],
          },
          { handle: "bar", platform: "TIKTOK", unknown: true, posts: [] },
        ],
      }),
    });
    expect(res.postsUpdated).toBe(1);
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: "pp-1" }) }),
    );
  });
});

describe("handle-unknown alert names the CREATOR", () => {
  it("does not alert on the first miss", async () => {
    findMany.mockResolvedValue([makePost()] as never);
    await runPartnerAnalyticsRefresh({
      fetchAnalytics: okFetch({
        results: [{ handle: "foo", platform: "TIKTOK", unknown: true, posts: [] }],
      }),
    });
    expect(recordAlert).not.toHaveBeenCalled();
  });

  it("after consecutive misses, the alert names creator + handle + campaign", async () => {
    findMany.mockResolvedValue([makePost()] as never);
    const fetchAnalytics = okFetch({
      results: [{ handle: "foo", platform: "TIKTOK", unknown: true, posts: [] }],
    });
    for (let i = 0; i < PARTNER_HANDLE_MISS_THRESHOLD; i++) {
      await runPartnerAnalyticsRefresh({ fetchAnalytics });
    }
    expect(recordAlert).toHaveBeenCalledTimes(1);
    const alert = recordAlert.mock.calls[0][0] as {
      message: string;
      context: Record<string, unknown>;
    };
    expect(alert.message).toContain("Ada Lovelace");
    expect(alert.message).toContain("foo");
    expect(alert.message).toContain("Summer Launch");
    expect(alert.context.creatorName).toBe("Ada Lovelace");
    expect(alert.context.handle).toBe("foo");
    expect(alert.context.campaignName).toBe("Summer Launch");
  });
});

describe("same handle on two platforms does not collide", () => {
  it("writes each platform's own views when IG and TT share a handle", async () => {
    findMany.mockResolvedValue([
      makePost(),
      makePost({
        id: "pp-ig",
        platformPostId: "CabcIG123",
        permalinkUrl: "https://www.instagram.com/reel/CabcIG123/",
        viewCount: 3,
        platform: "INSTAGRAM",
        connectedAccountId: "acc-ig",
        connectedAccount: {
          ...makePost().connectedAccount,
          id: "acc-ig",
          platform: "INSTAGRAM",
          platformUserId: "partner:foo",
        },
      }),
    ] as never);
    const res = await runPartnerAnalyticsRefresh({
      fetchAnalytics: okFetch({
        results: [
          {
            handle: "foo",
            platform: "TIKTOK",
            posts: [{ id: "7412345678901234567", views: 88 }],
          },
          {
            handle: "foo",
            platform: "INSTAGRAM",
            posts: [{ id: "CabcIG123", views: 44 }],
          },
        ],
      }),
    });
    expect(res.postsUpdated).toBe(2);
    expect(updateMany).toHaveBeenCalledTimes(2);
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "pp-1", viewCount: { lte: 88 } }),
        data: expect.objectContaining({ viewCount: 88 }),
      }),
    );
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "pp-ig", viewCount: { lte: 44 } }),
        data: expect.objectContaining({ viewCount: 44 }),
      }),
    );
  });
});

describe("keep-higher is race-safe at write time", () => {
  it("refuses to overwrite when a concurrent higher count is already stored", async () => {
    findMany.mockResolvedValue([makePost({ viewCount: 100 })] as never);
    updateMany.mockResolvedValue({ count: 0 } as never);
    const res = await runPartnerAnalyticsRefresh({
      fetchAnalytics: okFetch({
        results: [
          {
            handle: "foo",
            platform: "TIKTOK",
            posts: [{ id: "7412345678901234567", views: 200 }],
          },
        ],
      }),
    });
    expect(res.postsMatched).toBe(1);
    expect(res.postsUpdated).toBe(0);
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: "pp-1",
        viewsFrozen: false,
        excludeFromEarnings: false,
        markedIrrelevantAt: null,
        viewCount: { lte: 200 },
      },
      data: expect.objectContaining({ viewCount: 200 }),
    });
  });
});

describe("miss / 5xx still never writes 0", () => {
  it("a 5xx after rows were selected still never writes viewCount 0", async () => {
    findMany.mockResolvedValue([makePost({ viewCount: 80 })] as never);
    const res = await runPartnerAnalyticsRefresh({
      fetchAnalytics: vi.fn(async () => {
        throw new PartnerAnalyticsTransientError("503");
      }),
    });
    expect(res.status).toBe("ok");
    expect(updateMany).not.toHaveBeenCalled();
    expect(recordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ALERT_CODES.PARTNER_ANALYTICS_TRANSIENT_FAILED,
      }),
    );
  });
});

describe("cost-dashboard metering (lib/usage/meter.ts, partner scrape)", () => {
  it("meters ONE attempted partner call on success", async () => {
    findMany.mockResolvedValue([makePost()] as never);
    await runPartnerAnalyticsRefresh({
      fetchAnalytics: okFetch({
        results: [
          {
            handle: "foo",
            platform: "TIKTOK",
            posts: [{ id: "7412345678901234567", views: 88 }],
          },
        ],
      }),
    });
    expect(usageUpsert).toHaveBeenCalledTimes(1);
    expect(usageUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          attributionKey_month_provider_operation_model_unit: expect.objectContaining({
            attributionKey: "system:partner-analytics",
            provider: "partner-analytics",
            operation: "scrape",
            unit: "call",
          }),
        }),
        create: expect.objectContaining({
          attributionKey: "system:partner-analytics",
          userId: null,
          quantity: BigInt(1),
        }),
      }),
    );
  });

  it("still meters the ATTEMPT when the partner call fails (5xx)", async () => {
    findMany.mockResolvedValue([makePost()] as never);
    await runPartnerAnalyticsRefresh({
      fetchAnalytics: vi.fn(async () => {
        throw new PartnerAnalyticsTransientError("503");
      }),
    });
    expect(usageUpsert).toHaveBeenCalledTimes(1);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("does not meter when the env token is absent (no fetch)", async () => {
    vi.stubEnv("PARTNER_ANALYTICS_API_TOKEN", "");
    await runPartnerAnalyticsRefresh({ fetchAnalytics: vi.fn() });
    expect(usageUpsert).not.toHaveBeenCalled();
  });
});

describe("cron wiring — static source contract", () => {
  const src = readFileSync(resolve(__dirname, "..", "index.ts"), "utf8");

  it("registers partner-analytics-refresh on a 6-hourly cron behind the enrich role gate", () => {
    const marker = "// ─── Partner analytics refresh";
    const idx = src.indexOf(marker);
    expect(idx).toBeGreaterThan(-1);
    const block = src.slice(idx, idx + 900);
    expect(block).toContain('if (roles.has("enrich")) cron.schedule("0 */6 * * *"');
    expect(block).toContain('safeWithCronLock("partner-analytics-refresh"');
    expect(block).toContain("runPartnerAnalyticsRefresh()");
  });
});
