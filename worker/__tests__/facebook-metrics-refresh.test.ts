/**
 * Orchestration tests for the Facebook metrics refresh worker job.
 *
 * prisma is mocked (per-method vi.fn) and the Apify actor is INJECTED as a fake
 * — no network, no cost. These cover the seams the pure-logic suite can't:
 * env-absent skip, actor-failure isolation (no-overwrite), per-item isolation,
 * batching math, idempotent re-runs, and cross-account match scoping.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    platformPost: {
      findMany: vi.fn(),
      update: vi.fn(),
    },
  },
}));

import { prisma } from "@/lib/prisma";
import { runFacebookMetricsRefresh } from "../facebook-metrics-refresh";
import type { ApifyRunResult, RunActorOptions } from "@/lib/apify/client";

const findMany = vi.mocked(prisma.platformPost.findMany);
const update = vi.mocked(prisma.platformPost.update);

/**
 * Build a typed actor fake with an implementation-inferred signature (so
 * `mock.calls[i][1]` is `string[]`). Pass a result or a thunk (for rejection).
 */
function fakeActor(
  result: ApifyRunResult | (() => Promise<ApifyRunResult>),
) {
  return vi.fn(
    (_token: string, _pageUrls: string[], _options?: RunActorOptions): Promise<ApifyRunResult> =>
      typeof result === "function" ? result() : Promise.resolve(result),
  );
}

/** Page url the job derives for a given account id (platformUserId = `${id}pg`). */
function pageUrlFor(accountId: string): string {
  return `https://www.facebook.com/${accountId}pg`;
}

interface PostRow {
  id: string;
  platformPostId: string;
  connectedAccountId: string;
  connectedAccount: {
    id: string;
    fbPageId: string | null;
    platformUserId: string;
    username: string | null;
  };
}

function makePost(
  accountId: string,
  platformPostId: string,
  overrides: Partial<PostRow["connectedAccount"]> = {},
): PostRow {
  return {
    id: `${accountId}-${platformPostId}-dbid`,
    platformPostId,
    connectedAccountId: accountId,
    connectedAccount: {
      id: accountId,
      fbPageId: null,
      platformUserId: `${accountId}pg`,
      username: null,
      ...overrides,
    },
  };
}

function reelItem(
  accountId: string,
  postId: string,
  metrics: {
    viewsCount?: number | null;
    likes?: number;
    comments?: number;
    shares?: number;
  },
) {
  return {
    postId,
    url: `https://www.facebook.com/reel/${postId}/`,
    topLevelUrl: `https://www.facebook.com/${accountId}pg/posts/${postId}`,
    inputUrl: pageUrlFor(accountId),
    ...metrics,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  update.mockResolvedValue({} as never);
  vi.stubEnv("APIFY_TOKEN", "apify_api_testtoken");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("env-absent skip path (feature flag)", () => {
  it.each(["", "   "])(
    "empty/whitespace APIFY_TOKEN → skipped, no DB or actor calls",
    async (tokenVal) => {
      vi.stubEnv("APIFY_TOKEN", tokenVal);
      const runActor = vi.fn();
      const res = await runFacebookMetricsRefresh(runActor);
      expect(res.status).toBe("skipped-no-token");
      expect(runActor).not.toHaveBeenCalled();
      expect(findMany).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    },
  );
});

describe("happy path", () => {
  it("maps a matched item onto the PlatformPost row and stamps viewsSyncedAt", async () => {
    findMany.mockResolvedValue([makePost("acc1", "1001")] as never);
    const runActor = fakeActor({
      ok: true,
      items: [reelItem("acc1", "1001", { viewsCount: 500, likes: 10, comments: 2, shares: 1 })],
    });

    const res = await runFacebookMetricsRefresh(runActor);

    expect(res.status).toBe("ok");
    expect(res.postsUpdated).toBe(1);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({
      where: { id: "acc1-1001-dbid" },
      data: {
        viewCount: 500,
        likeCount: 10,
        commentCount: 2,
        shareCount: 1,
        viewsSyncedAt: expect.any(Date),
      },
    });
  });

  it("matches when our stored id is the /reel/ slug (different id-space than postId)", async () => {
    // Stored platformPostId equals the reel slug in `url`, NOT the postId.
    findMany.mockResolvedValue([makePost("acc1", "9999")] as never);
    const runActor = fakeActor({
      ok: true,
      items: [
        {
          postId: "1001", // different id-space
          url: "https://www.facebook.com/reel/9999/",
          topLevelUrl: "https://www.facebook.com/acc1pg/posts/1001",
          inputUrl: pageUrlFor("acc1"),
          viewsCount: 700,
        },
      ],
    });

    const res = await runFacebookMetricsRefresh(runActor);
    expect(res.postsUpdated).toBe(1);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "acc1-9999-dbid" } }),
    );
  });
});

describe("actor-failure isolation (no-overwrite-on-failure)", () => {
  it("ok:false (e.g. 429) → NO update, run counted failed, metrics preserved", async () => {
    findMany.mockResolvedValue([makePost("acc1", "1001")] as never);
    const runActor = fakeActor({ ok: false, items: [], status: 429, error: "rate limit" });

    const res = await runFacebookMetricsRefresh(runActor);

    expect(res.runsFailed).toBe(1);
    expect(res.postsUpdated).toBe(0);
    expect(update).not.toHaveBeenCalled();
  });

  it("a thrown actor call is caught → NO update, run counted failed", async () => {
    findMany.mockResolvedValue([makePost("acc1", "1001")] as never);
    const runActor = fakeActor(() => Promise.reject(new Error("socket hang up")));

    const res = await runFacebookMetricsRefresh(runActor);

    expect(res.runsFailed).toBe(1);
    expect(res.postsUpdated).toBe(0);
    expect(update).not.toHaveBeenCalled();
  });
});

describe("per-item isolation", () => {
  it("one failing DB update does not sink the rest of the batch", async () => {
    findMany.mockResolvedValue([
      makePost("acc1", "1001"),
      makePost("acc1", "1002"),
    ] as never);
    update
      .mockRejectedValueOnce(new Error("deadlock") as never)
      .mockResolvedValueOnce({} as never);
    const runActor = fakeActor({
      ok: true,
      items: [
        reelItem("acc1", "1001", { viewsCount: 100 }),
        reelItem("acc1", "1002", { viewsCount: 200 }),
      ],
    });

    const res = await runFacebookMetricsRefresh(runActor);

    expect(res.errors).toBe(1);
    expect(res.postsUpdated).toBe(1);
    expect(update).toHaveBeenCalledTimes(2);
  });
});

describe("no-overwrite: unwritable metrics are never written", () => {
  it("zero views + no siblings → matched but NOT updated (no empty write)", async () => {
    findMany.mockResolvedValue([makePost("acc1", "1001")] as never);
    const runActor = fakeActor({
      ok: true,
      items: [reelItem("acc1", "1001", { viewsCount: 0 })],
    });

    const res = await runFacebookMetricsRefresh(runActor);

    expect(res.postsMatched).toBe(1);
    expect(res.postsUpdated).toBe(0);
    expect(update).not.toHaveBeenCalled();
  });
});

describe("batching math", () => {
  it("12 accounts → 3 runs chunked 5/5/2", async () => {
    const posts = Array.from({ length: 12 }, (_, i) => makePost(`acc${i}`, `10${i}`));
    findMany.mockResolvedValue(posts as never);
    const runActor = fakeActor({ ok: true, items: [] });

    const res = await runFacebookMetricsRefresh(runActor);

    expect(res.runs).toBe(3);
    expect(runActor).toHaveBeenCalledTimes(3);
    const batchSizes = runActor.mock.calls.map((c) => c[1].length);
    expect(batchSizes).toEqual([5, 5, 2]);
  });
});

describe("idempotency", () => {
  it("duplicate items in one run update the row only once", async () => {
    findMany.mockResolvedValue([makePost("acc1", "1001")] as never);
    const runActor = fakeActor({
      ok: true,
      items: [
        reelItem("acc1", "1001", { viewsCount: 500 }),
        reelItem("acc1", "1001", { viewsCount: 500 }), // duplicate
      ],
    });

    const res = await runFacebookMetricsRefresh(runActor);

    expect(res.postsUpdated).toBe(1);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("re-running with the same actor output writes the same absolute values (no churn)", async () => {
    findMany.mockResolvedValue([makePost("acc1", "1001")] as never);
    const runActor = fakeActor({
      ok: true,
      items: [reelItem("acc1", "1001", { viewsCount: 500, likes: 10 })],
    });

    await runFacebookMetricsRefresh(runActor);
    await runFacebookMetricsRefresh(runActor);

    const firstData = update.mock.calls[0][0].data as { viewCount?: number; likeCount?: number };
    const secondData = update.mock.calls[1][0].data as { viewCount?: number; likeCount?: number };
    expect(firstData).toMatchObject({ viewCount: 500, likeCount: 10 });
    // Absolute set (not increment): identical view/like values both runs.
    expect(secondData.viewCount).toBe(firstData.viewCount);
    expect(secondData.likeCount).toBe(firstData.likeCount);
  });
});

describe("account without a usable page identifier", () => {
  it("is skipped without crashing and never triggers an actor run", async () => {
    findMany.mockResolvedValue([
      makePost("acc1", "1001", { fbPageId: null, platformUserId: "", username: null }),
    ] as never);
    const runActor = vi.fn();

    const res = await runFacebookMetricsRefresh(runActor);

    expect(res.accountsConsidered).toBe(1);
    expect(res.runs).toBe(0);
    expect(runActor).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});

describe("cross-account match scoping", () => {
  it("same platformPostId under two accounts updates each from its OWN page's item", async () => {
    findMany.mockResolvedValue([
      makePost("acc1", "1001"),
      makePost("acc2", "1001"),
    ] as never);
    const runActor = fakeActor({
      ok: true,
      items: [
        reelItem("acc1", "1001", { viewsCount: 100 }),
        reelItem("acc2", "1001", { viewsCount: 200 }),
      ],
    });

    const res = await runFacebookMetricsRefresh(runActor);

    expect(res.postsUpdated).toBe(2);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "acc1-1001-dbid" },
        data: expect.objectContaining({ viewCount: 100 }),
      }),
    );
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "acc2-1001-dbid" },
        data: expect.objectContaining({ viewCount: 200 }),
      }),
    );
  });
});
