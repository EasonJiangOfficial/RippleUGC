/**
 * Orchestration tests for the Instagram + TikTok Apify metrics worker.
 *
 * prisma is mocked and the actor is INJECTED as a fake, so there is no network
 * and no Apify spend. Covers the seams the pure-logic suite cannot: the
 * off-by-default flag, the token skip, actor-failure isolation (no writes at
 * all), partial payloads, provider-independence, the write-time eligibility
 * guard, and the "never fabricate a zero" rule end to end.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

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
    usageMonthly: { upsert: vi.fn().mockResolvedValue({}) },
  },
}));

import { prisma } from "@/lib/prisma";
import {
  isSocialMetricsEnabled,
  runInstagramMetricsRefresh,
  runTikTokMetricsRefresh,
} from "../social-metrics-refresh";
import type { ApifyRunResult } from "@/lib/apify/client";
import type {
  ApifyInstagramPost,
  ApifyTikTokPost,
} from "@/lib/apify/social-posts";

const findMany = vi.mocked(prisma.platformPost.findMany);
const updateMany = vi.mocked(prisma.platformPost.updateMany);

function actorFake<T>(result: ApifyRunResult<T> | (() => Promise<never>)) {
  return vi.fn(
    (
      _token: string,
      _targets: string[],
      _options: { resultsLimit?: number },
    ): Promise<ApifyRunResult<T>> =>
      typeof result === "function" ? result() : Promise.resolve(result),
  );
}

/** One stale IG row on account acc-1 (@creator), stored by numeric media id. */
function igRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    platformPostId: "3913028191006298064",
    permalinkUrl: "https://www.instagram.com/p/DZN3mhZBQ_Q/",
    connectedAccountId: "acc-1",
    connectedAccount: { id: "acc-1", userId: "user-1", username: "creator" },
    ...overrides,
  };
}

function ttRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-t1",
    platformPostId: "7535448384170331414",
    permalinkUrl: null,
    connectedAccountId: "acc-2",
    connectedAccount: { id: "acc-2", userId: "user-2", username: "@ttcreator" },
    ...overrides,
  };
}

const IG_ITEM: ApifyInstagramPost = {
  id: "3913028191006298064",
  shortCode: "DZN3mhZBQ_Q",
  url: "https://www.instagram.com/p/DZN3mhZBQ_Q/",
  videoPlayCount: 241820,
  videoViewCount: 41365,
  likesCount: 11481,
  commentsCount: 92,
};

const TT_ITEM: ApifyTikTokPost = {
  id: "7535448384170331414",
  webVideoUrl: "https://www.tiktok.com/@ttcreator/video/7535448384170331414",
  playCount: 348100,
  diggCount: 3951,
  commentCount: 111,
  shareCount: 38,
};

const OLD_ENV = { ...process.env };

beforeEach(() => {
  vi.clearAllMocks();
  process.env.APIFY_SOCIAL_METRICS_ENABLED = "true";
  process.env.APIFY_TOKEN = "test-token";
  findMany.mockResolvedValue([] as never);
  updateMany.mockResolvedValue({ count: 1 } as never);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  process.env = { ...OLD_ENV };
  vi.restoreAllMocks();
});

describe("feature gates", () => {
  it("is OFF unless the flag is exactly \"true\"", () => {
    for (const v of [undefined, "", "false", "1", "TRUE", "yes"]) {
      if (v === undefined) delete process.env.APIFY_SOCIAL_METRICS_ENABLED;
      else process.env.APIFY_SOCIAL_METRICS_ENABLED = v;
      expect(isSocialMetricsEnabled()).toBe(false);
    }
    process.env.APIFY_SOCIAL_METRICS_ENABLED = "true";
    expect(isSocialMetricsEnabled()).toBe(true);
  });

  it("skips without touching the DB when the flag is off", async () => {
    delete process.env.APIFY_SOCIAL_METRICS_ENABLED;
    const actor = actorFake<ApifyInstagramPost>({ ok: true, items: [] });
    const res = await runInstagramMetricsRefresh(actor);
    expect(res.status).toBe("skipped-disabled");
    expect(findMany).not.toHaveBeenCalled();
    expect(actor).not.toHaveBeenCalled();
  });

  it("skips when APIFY_TOKEN is unset", async () => {
    delete process.env.APIFY_TOKEN;
    const actor = actorFake<ApifyTikTokPost>({ ok: true, items: [] });
    const res = await runTikTokMetricsRefresh(actor);
    expect(res.status).toBe("skipped-no-token");
    expect(findMany).not.toHaveBeenCalled();
    expect(actor).not.toHaveBeenCalled();
  });
});

describe("selection", () => {
  it("selects on staleness and the pay guards, NEVER on the publishing provider", async () => {
    await runInstagramMetricsRefresh(actorFake({ ok: true, items: [] }));
    const where = findMany.mock.calls[0][0]!.where as Record<string, unknown>;
    expect(where).toMatchObject({
      platform: "INSTAGRAM",
      viewsFrozen: false,
      markedIrrelevantAt: null,
      excludeFromEarnings: false,
    });
    expect(JSON.stringify(where)).not.toContain("provider");
  });

  it("skips an account whose handle is unusable rather than running the actor", async () => {
    findMany.mockResolvedValue([
      igRow({
        connectedAccount: { id: "acc-1", userId: "u", username: "Not A Handle" },
      }),
    ] as never);
    const actor = actorFake<ApifyInstagramPost>({ ok: true, items: [] });
    const res = await runInstagramMetricsRefresh(actor);
    expect(actor).not.toHaveBeenCalled();
    expect(res.runs).toBe(0);
    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe("writes", () => {
  it("writes the full metric set for a matched Instagram reel", async () => {
    findMany.mockResolvedValue([igRow()] as never);
    const res = await runInstagramMetricsRefresh(
      actorFake<ApifyInstagramPost>({ ok: true, items: [IG_ITEM] }),
    );
    expect(res.postsUpdated).toBe(1);
    const call = updateMany.mock.calls[0][0]!;
    expect(call.where).toMatchObject({
      id: "post-1",
      viewsFrozen: false,
      excludeFromEarnings: false,
      markedIrrelevantAt: null,
    });
    expect(call.data).toMatchObject({
      viewCount: 241820,
      likeCount: 11481,
      commentCount: 92,
    });
    expect((call.data as { viewsSyncedAt?: Date }).viewsSyncedAt).toBeInstanceOf(
      Date,
    );
  });

  it("matches by permalink shortcode when platformPostId is in the other id-space", async () => {
    // Simulates a provider-published row (PFM/Outstand) whose stored id is NOT
    // the Graph numeric media id, but whose permalink is.
    findMany.mockResolvedValue([
      igRow({ platformPostId: "provider-opaque-id" }),
    ] as never);
    const res = await runInstagramMetricsRefresh(
      actorFake<ApifyInstagramPost>({ ok: true, items: [IG_ITEM] }),
    );
    expect(res.postsUpdated).toBe(1);
    expect(updateMany.mock.calls[0][0]!.where).toMatchObject({ id: "post-1" });
  });

  it("writes TikTok metrics and strips the stored @ from the handle", async () => {
    findMany.mockResolvedValue([ttRow()] as never);
    const actor = actorFake<ApifyTikTokPost>({ ok: true, items: [TT_ITEM] });
    const res = await runTikTokMetricsRefresh(actor);
    expect(actor.mock.calls[0][1]).toEqual(["ttcreator"]);
    expect(res.postsUpdated).toBe(1);
    expect(updateMany.mock.calls[0][0]!.data).toMatchObject({
      viewCount: 348100,
      likeCount: 3951,
      commentCount: 111,
      shareCount: 38,
    });
  });

  it("counts a write as successful ONLY when the guarded updateMany touched a row", async () => {
    findMany.mockResolvedValue([igRow()] as never);
    updateMany.mockResolvedValue({ count: 0 } as never); // frozen in the gap
    const res = await runInstagramMetricsRefresh(
      actorFake<ApifyInstagramPost>({ ok: true, items: [IG_ITEM] }),
    );
    expect(res.postsMatched).toBe(1);
    expect(res.postsUpdated).toBe(0);
  });
});

describe("never fabricate a zero", () => {
  it("writes NOTHING when the actor run fails", async () => {
    findMany.mockResolvedValue([igRow()] as never);
    const res = await runInstagramMetricsRefresh(
      actorFake<ApifyInstagramPost>({
        ok: false,
        items: [],
        status: 429,
        error: "rate limited",
      }),
    );
    expect(res.runsFailed).toBe(1);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("writes NOTHING when the actor throws", async () => {
    findMany.mockResolvedValue([igRow()] as never);
    const res = await runInstagramMetricsRefresh(
      actorFake<ApifyInstagramPost>(() => Promise.reject(new Error("boom"))),
    );
    expect(res.runsFailed).toBe(1);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("writes NOTHING for an item whose metrics are all zero or absent", async () => {
    findMany.mockResolvedValue([igRow()] as never);
    const res = await runInstagramMetricsRefresh(
      actorFake<ApifyInstagramPost>({
        ok: true,
        items: [
          {
            id: "3913028191006298064",
            videoPlayCount: 0,
            videoViewCount: null,
            likesCount: 0,
            commentsCount: 0,
          },
        ],
      }),
    );
    expect(res.postsMatched).toBe(1);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("writes only the fields it has, leaving the rest of the row untouched", async () => {
    findMany.mockResolvedValue([igRow()] as never);
    await runInstagramMetricsRefresh(
      actorFake<ApifyInstagramPost>({
        ok: true,
        // Views + likes only: the actor returned no comment count.
        items: [
          {
            id: "3913028191006298064",
            videoPlayCount: 900,
            likesCount: 12,
          },
        ],
      }),
    );
    const data = updateMany.mock.calls[0][0]!.data as Record<string, unknown>;
    expect(data).toMatchObject({ viewCount: 900, likeCount: 12 });
    expect("commentCount" in data).toBe(false);
    expect("shareCount" in data).toBe(false);
    expect(Object.values(data)).not.toContain(0);
  });

  it("does not write an unmatched item onto some other row", async () => {
    findMany.mockResolvedValue([igRow()] as never);
    const res = await runInstagramMetricsRefresh(
      actorFake<ApifyInstagramPost>({
        ok: true,
        items: [{ id: "9999999", shortCode: "ZZZZZZZ", videoPlayCount: 5 }],
      }),
    );
    expect(res.postsMatched).toBe(0);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("refuses an ambiguous id shared by two rows of the same account", async () => {
    findMany.mockResolvedValue([
      igRow(),
      igRow({ id: "post-2", platformPostId: "DZN3mhZBQ_Q" }),
    ] as never);
    const res = await runInstagramMetricsRefresh(
      actorFake<ApifyInstagramPost>({ ok: true, items: [IG_ITEM] }),
    );
    expect(res.postsMatched).toBe(0);
    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe("isolation", () => {
  it("one bad item does not sink the rest of the run", async () => {
    findMany.mockResolvedValue([igRow()] as never);
    updateMany
      .mockRejectedValueOnce(new Error("db blip") as never)
      .mockResolvedValue({ count: 1 } as never);
    const res = await runInstagramMetricsRefresh(
      actorFake<ApifyInstagramPost>({
        ok: true,
        items: [IG_ITEM, { ...IG_ITEM, videoPlayCount: 500 }],
      }),
    );
    expect(res.errors).toBe(1);
    // The second item resolves to the same row and is retried, not dropped.
    expect(res.postsUpdated).toBe(1);
  });

  it("runs ONE actor call per account", async () => {
    findMany.mockResolvedValue([
      igRow(),
      igRow({
        id: "post-9",
        platformPostId: "42",
        permalinkUrl: null,
        connectedAccountId: "acc-3",
        connectedAccount: { id: "acc-3", userId: "u3", username: "other" },
      }),
    ] as never);
    const actor = actorFake<ApifyInstagramPost>({ ok: true, items: [] });
    const res = await runInstagramMetricsRefresh(actor);
    expect(actor).toHaveBeenCalledTimes(2);
    expect(actor.mock.calls[0][1]).toEqual([
      "https://www.instagram.com/creator/",
    ]);
    expect(res.accountsConsidered).toBe(2);
  });
});
