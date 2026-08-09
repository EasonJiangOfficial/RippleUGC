/**
 * Orchestration tests for the Facebook metrics refresh worker job.
 *
 * prisma is mocked (per-method vi.fn) and the Apify actor is INJECTED as a fake
 * — no network, no cost. These cover the seams the pure-logic suite can't:
 * env-absent skip, actor-failure isolation (no-overwrite), per-item isolation,
 * one-run-per-page fan-out, idempotent re-runs, account-scoped + unambiguous
 * matching, and the atomic (updateMany-guarded) write eligibility race.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { stripComments } from "@/__tests__/design/strip-comments";
import { resolve } from "node:path";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    postViewSnapshot: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "snap-mock" }),
    },
    platformPost: {
      findMany: vi.fn(),
      // r2: writes go through updateMany with an eligibility WHERE clause
      // (atomic check-then-act), never a bare id `update`.
      updateMany: vi.fn(),
    },
    // Cost-dashboard metering (lib/usage/meter.ts) shares this mocked
    // @/lib/prisma module — present so the per-attempted-run meterUsage call
    // resolves cleanly instead of exercising fail-open every test.
    usageMonthly: {
      upsert: vi.fn().mockResolvedValue({}),
    },
  },
}));

import { prisma } from "@/lib/prisma";
import { runFacebookMetricsRefresh } from "../facebook-metrics-refresh";
import type {
  ApifyRunResult,
  RunActorOptions,
} from "@/lib/apify/client";
import type { ApifyFacebookPost } from "@/lib/apify/facebook-posts";

const findMany = vi.mocked(prisma.platformPost.findMany);
const updateMany = vi.mocked(prisma.platformPost.updateMany);
const usageUpsert = vi.mocked(prisma.usageMonthly.upsert);

/**
 * Build a typed actor fake with an implementation-inferred signature (so
 * `mock.calls[i][1]` is `string[]`). Pass a result or a thunk (for rejection).
 * Returns the SAME result for every page — fine for single-page tests.
 */
function fakeActor(
  result: ApifyRunResult | (() => Promise<ApifyRunResult>),
) {
  return vi.fn(
    (
      _token: string,
      _pageUrls: string[],
      _options?: RunActorOptions,
    ): Promise<ApifyRunResult> =>
      typeof result === "function" ? result() : Promise.resolve(result),
  );
}

/**
 * Page-aware fake: returns ONLY the items whose account's page url was the one
 * submitted for this run — the realistic actor crawls one page and returns that
 * page's posts. Keyed by account id (the reverse of `pageUrlFor`).
 */
function fakeActorPerPage(itemsByAccount: Record<string, ApifyFacebookPost[]>) {
  return vi.fn(
    (
      _token: string,
      pageUrls: string[],
      _options?: RunActorOptions,
    ): Promise<ApifyRunResult> => {
      const url = pageUrls[0];
      const items = Object.entries(itemsByAccount).flatMap(([accId, its]) =>
        pageUrlFor(accId) === url ? its : [],
      );
      return Promise.resolve({ ok: true, items });
    },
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
    userId: string;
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
      userId: `${accountId}-owner`,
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
    videoPostViewCount?: number | null;
    likes?: number;
    comments?: number;
    shares?: number;
  },
): ApifyFacebookPost {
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
  // Default: an eligible row was written (count 1). Race tests override.
  updateMany.mockResolvedValue({ count: 1 } as never);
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
      expect(updateMany).not.toHaveBeenCalled();
    },
  );

  it("(h) APIFY_TOKEN deleted entirely (key absent) → skipped, no actor or DB calls", async () => {
    delete process.env.APIFY_TOKEN;
    const runActor = vi.fn();
    const res = await runFacebookMetricsRefresh(runActor);
    expect(res.status).toBe("skipped-no-token");
    expect(runActor).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe("happy path", () => {
  it("maps a matched item onto the PlatformPost row via an eligibility-guarded updateMany", async () => {
    findMany.mockResolvedValue([makePost("acc1", "1001")] as never);
    const runActor = fakeActor({
      ok: true,
      items: [
        reelItem("acc1", "1001", {
          viewsCount: 500,
          likes: 10,
          comments: 2,
          shares: 1,
        }),
      ],
    });

    const res = await runFacebookMetricsRefresh(runActor);

    expect(res.status).toBe("ok");
    expect(res.postsUpdated).toBe(1);
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: "acc1-1001-dbid",
        viewsFrozen: false,
        excludeFromEarnings: false,
        markedIrrelevantAt: null,
      },
      data: {
        viewCount: 500,
        likeCount: 10,
        commentCount: 2,
        shareCount: 1,
        viewsSyncedAt: expect.any(Date),
      },
    });
  });

  it("submits exactly one page url + resultsLimit 50 per run", async () => {
    findMany.mockResolvedValue([makePost("acc1", "1001")] as never);
    const runActor = fakeActor({ ok: true, items: [] });

    await runFacebookMetricsRefresh(runActor);

    expect(runActor).toHaveBeenCalledTimes(1);
    expect(runActor.mock.calls[0][1]).toEqual([pageUrlFor("acc1")]);
    expect(runActor.mock.calls[0][2]).toEqual({ resultsLimit: 50 });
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
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "acc1-9999-dbid" }),
      }),
    );
  });
});

describe("cost-dashboard metering (lib/usage/meter.ts, apify actor-run)", () => {
  it("meters ONE attempted run against the connected account's owner on success", async () => {
    findMany.mockResolvedValue([makePost("acc1", "1001")] as never);
    const runActor = fakeActor({ ok: true, items: [] });

    await runFacebookMetricsRefresh(runActor);

    expect(usageUpsert).toHaveBeenCalledTimes(1);
    expect(usageUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          attributionKey_month_provider_operation_model_unit: expect.objectContaining({
            attributionKey: "user:acc1-owner",
            provider: "apify",
            operation: "actor-run",
            unit: "run",
          }),
        }),
        create: expect.objectContaining({
          attributionKey: "user:acc1-owner",
          userId: "acc1-owner",
          quantity: BigInt(1),
        }),
      }),
    );
  });

  it("still meters the ATTEMPT when the actor run fails (Apify bills the attempt, not the success)", async () => {
    findMany.mockResolvedValue([makePost("acc1", "1001")] as never);
    const runActor = fakeActor({ ok: false, items: [], status: 429 });

    await runFacebookMetricsRefresh(runActor);

    expect(usageUpsert).toHaveBeenCalledTimes(1);
    expect(usageUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ attributionKey: "user:acc1-owner" }),
      }),
    );
  });

  it("meters ONE run per page, attributed to each page's own owner", async () => {
    findMany.mockResolvedValue([
      makePost("acc1", "1001"),
      makePost("acc2", "2001"),
    ] as never);
    const runActor = fakeActor({ ok: true, items: [] });

    await runFacebookMetricsRefresh(runActor);

    expect(usageUpsert).toHaveBeenCalledTimes(2);
    const attributionKeys = usageUpsert.mock.calls.map(
      (call) => (call[0] as { create: { attributionKey: string } }).create.attributionKey,
    );
    expect(attributionKeys.sort()).toEqual(["user:acc1-owner", "user:acc2-owner"]);
  });

  it("falls back to system:fb-metrics-unknown-owner (never an invented user) when userId is unexpectedly missing", async () => {
    findMany.mockResolvedValue([
      makePost("acc1", "1001", { userId: "" as unknown as string }),
    ] as never);
    const runActor = fakeActor({ ok: true, items: [] });

    await runFacebookMetricsRefresh(runActor);

    expect(usageUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          attributionKey: "system:fb-metrics-unknown-owner",
          userId: null,
        }),
      }),
    );
  });

  it("a metering DB failure does not throw into the refresh loop or block the real write", async () => {
    findMany.mockResolvedValue([makePost("acc1", "1001")] as never);
    usageUpsert.mockRejectedValueOnce(new Error("connection refused"));
    const runActor = fakeActor({
      ok: true,
      items: [reelItem("acc1", "1001", { viewsCount: 42 })],
    });

    const res = await runFacebookMetricsRefresh(runActor);

    expect(res.status).toBe("ok");
    expect(res.postsUpdated).toBe(1);
    expect(updateMany).toHaveBeenCalledTimes(1);
  });
});

describe("actor-failure isolation (no-overwrite-on-failure)", () => {
  it("ok:false (e.g. 429) → NO update, run counted failed, metrics preserved", async () => {
    findMany.mockResolvedValue([makePost("acc1", "1001")] as never);
    const runActor = fakeActor({ ok: false, items: [], status: 429, error: "rate limit" });

    const res = await runFacebookMetricsRefresh(runActor);

    expect(res.runsFailed).toBe(1);
    expect(res.postsUpdated).toBe(0);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("a thrown actor call is caught → NO update, run counted failed", async () => {
    findMany.mockResolvedValue([makePost("acc1", "1001")] as never);
    const runActor = fakeActor(() => Promise.reject(new Error("socket hang up")));

    const res = await runFacebookMetricsRefresh(runActor);

    expect(res.runsFailed).toBe(1);
    expect(res.postsUpdated).toBe(0);
    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe("per-item isolation", () => {
  it("one failing DB update does not sink the rest of the run", async () => {
    findMany.mockResolvedValue([
      makePost("acc1", "1001"),
      makePost("acc1", "1002"),
    ] as never);
    updateMany
      .mockRejectedValueOnce(new Error("deadlock") as never)
      .mockResolvedValueOnce({ count: 1 } as never);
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
    expect(updateMany).toHaveBeenCalledTimes(2);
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
    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe("one actor run per page (no batching)", () => {
  it("(e) 12 accounts → 12 runs, each exactly one page URL + resultsLimit 50", async () => {
    const posts = Array.from({ length: 12 }, (_, i) => makePost(`acc${i}`, `10${i}`));
    findMany.mockResolvedValue(posts as never);
    const runActor = fakeActor({ ok: true, items: [] });

    const res = await runFacebookMetricsRefresh(runActor);

    expect(res.runs).toBe(12);
    expect(runActor).toHaveBeenCalledTimes(12);
    for (const call of runActor.mock.calls) {
      expect(call[1]).toHaveLength(1); // exactly one page url per run
      expect(call[2]).toEqual({ resultsLimit: 50 }); // per-run budget
    }
    // Every submitted page url is distinct — one run per account's page.
    const urls = runActor.mock.calls.map((c) => c[1][0]);
    expect(new Set(urls).size).toBe(12);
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
    expect(updateMany).toHaveBeenCalledTimes(1);
  });

  it("re-running with the same actor output writes the same absolute values (no churn)", async () => {
    findMany.mockResolvedValue([makePost("acc1", "1001")] as never);
    const runActor = fakeActor({
      ok: true,
      items: [reelItem("acc1", "1001", { viewsCount: 500, likes: 10 })],
    });

    await runFacebookMetricsRefresh(runActor);
    await runFacebookMetricsRefresh(runActor);

    const firstData = updateMany.mock.calls[0][0].data as {
      viewCount?: number;
      likeCount?: number;
    };
    const secondData = updateMany.mock.calls[1][0].data as {
      viewCount?: number;
      likeCount?: number;
    };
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
    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe("(f) account-scoped + unambiguous matching", () => {
  it("same platformPostId under two accounts updates each from its OWN page's item", async () => {
    findMany.mockResolvedValue([
      makePost("acc1", "1001"),
      makePost("acc2", "1001"),
    ] as never);
    // Page-aware fake: acc1's run returns only acc1's item, acc2's only acc2's.
    const runActor = fakeActorPerPage({
      acc1: [reelItem("acc1", "1001", { viewsCount: 100 })],
      acc2: [reelItem("acc2", "1001", { viewsCount: 200 })],
    });

    const res = await runFacebookMetricsRefresh(runActor);

    expect(res.postsUpdated).toBe(2);
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "acc1-1001-dbid" }),
        data: expect.objectContaining({ viewCount: 100 }),
      }),
    );
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "acc2-1001-dbid" }),
        data: expect.objectContaining({ viewCount: 200 }),
      }),
    );
  });

  it("an item MISSING inputUrl still matches within its own single-page run", async () => {
    findMany.mockResolvedValue([makePost("acc1", "1001")] as never);
    const runActor = fakeActor({
      ok: true,
      items: [
        {
          postId: "1001",
          url: "https://www.facebook.com/reel/1001/",
          topLevelUrl: "https://www.facebook.com/acc1pg/posts/1001",
          // inputUrl intentionally absent — the run IS the page.
          viewsCount: 500,
        },
      ],
    });

    const res = await runFacebookMetricsRefresh(runActor);
    expect(res.postsUpdated).toBe(1);
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "acc1-1001-dbid" }),
      }),
    );
  });

  it("an item's own (misleading) inputUrl pointing at another account's page is never used for matching — the run's account group decides", async () => {
    // acc1 has post 1001, acc2 has post 9999. acc1's page returns an item that
    // carries acc2's page as (misleading) inputUrl but a postId matching acc1's
    // OWN row (1001) — this does NOT exercise a cross-account collision (1001
    // only ever resolves within acc1's own group map); it exercises that
    // `inputUrl` is never consulted for matching, only the run's account group
    // is. See the next test for the actual cross-account negative (a candidate
    // id owned ONLY by another account).
    findMany.mockResolvedValue([
      makePost("acc1", "1001"),
      makePost("acc2", "9999"),
    ] as never);
    const runActor = fakeActorPerPage({
      acc1: [
        {
          postId: "1001",
          url: "https://www.facebook.com/reel/1001/",
          topLevelUrl: "https://www.facebook.com/acc1pg/posts/1001",
          inputUrl: pageUrlFor("acc2"), // unknown/misleading for this run
          viewsCount: 321,
        },
      ],
      acc2: [], // acc2's page returns nothing matching
    });

    const res = await runFacebookMetricsRefresh(runActor);

    expect(res.postsUpdated).toBe(1);
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "acc1-1001-dbid" }),
      }),
    );
    // acc2's row is never written by acc1's run.
    expect(updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "acc2-9999-dbid" }),
      }),
    );
  });

  it("acc1's run returns a candidate id owned ONLY by acc2 — no match within acc1's group, no write, no cross-account leak", async () => {
    // The TRUE cross-account negative: acc1 has post 1001, acc2 has post 9999.
    // acc1's page (run scoped to acc1's OWN group.postIdByPlatformId map)
    // returns an item whose ONLY candidate id (9999) is a REAL platformPostId —
    // but it belongs exclusively to acc2's row, which is never in acc1's group
    // map (collectAccountGroups scopes each group to its own account's posts).
    // The lookup must miss entirely: no match, no write to ANY row (not acc1's
    // 1001 — the id doesn't match that either — and structurally never acc2's
    // 9999, since acc1's run never even consults acc2's map).
    findMany.mockResolvedValue([
      makePost("acc1", "1001"),
      makePost("acc2", "9999"),
    ] as never);
    const runActor = fakeActorPerPage({
      acc1: [
        {
          postId: "9999", // real id, but owned only by acc2 — absent from acc1's map
          url: "https://www.facebook.com/reel/9999/",
          topLevelUrl: "https://www.facebook.com/acc1pg/posts/9999",
          inputUrl: pageUrlFor("acc1"),
          viewsCount: 999,
        },
      ],
      acc2: [], // acc2's own run this cycle returns nothing
    });

    const res = await runFacebookMetricsRefresh(runActor);

    expect(res.postsMatched).toBe(0);
    expect(res.postsUpdated).toBe(0);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("two candidate ids resolving to two distinct rows → ambiguous, skipped + logged", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // acc1 owns BOTH rows 1001 and 2002. A single item's candidate ids resolve
    // to both → we cannot know which one it is → skip (never guess).
    findMany.mockResolvedValue([
      makePost("acc1", "1001"),
      makePost("acc1", "2002"),
    ] as never);
    const runActor = fakeActor({
      ok: true,
      items: [
        {
          postId: "1001", // → row 1001
          url: "https://www.facebook.com/reel/2002/", // → row 2002
          topLevelUrl: "https://www.facebook.com/acc1pg/posts/1001",
          inputUrl: pageUrlFor("acc1"),
          viewsCount: 500,
        },
      ],
    });

    const res = await runFacebookMetricsRefresh(runActor);

    expect(res.postsUpdated).toBe(0);
    expect(updateMany).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("ambiguous match"),
    );
    warn.mockRestore();
  });
});

describe("(g) atomic write eligibility race", () => {
  it("updateMany matches 0 rows (frozen/excluded/irrelevant between read and write) → postsUpdated stays 0", async () => {
    findMany.mockResolvedValue([makePost("acc1", "1001")] as never);
    updateMany.mockResolvedValue({ count: 0 } as never);
    const runActor = fakeActor({
      ok: true,
      items: [reelItem("acc1", "1001", { viewsCount: 500 })],
    });

    const res = await runFacebookMetricsRefresh(runActor);

    expect(res.postsMatched).toBe(1); // it matched an item to a row…
    expect(res.postsUpdated).toBe(0); // …but the guarded write touched nothing
    expect(updateMany).toHaveBeenCalledTimes(1);
  });
});

describe("(j) cron wiring — static source contract", () => {
  // COMMENT-STRIPPED. This assertion used to slice a fixed 900 characters
  // forward from the section's `// ───` banner, so it broke the moment the
  // rationale comment above the registration grew — a guard that fails on
  // PROSE is a guard nobody trusts. Anchor on the lock name in real code and
  // read BACKWARDS to the `cron.schedule` that owns it instead.
  const src = stripComments(readFileSync(resolve(__dirname, "..", "index.ts"), "utf8"));

  it("registers facebook-metrics-refresh on a 6-hourly cron behind the enrich role gate", () => {
    const idx = src.indexOf('safeWithCronLock("facebook-metrics-refresh"');
    expect(idx).toBeGreaterThan(-1);
    const registration = src.slice(Math.max(0, idx - 300), idx + 300);
    expect(registration).toContain(
      'if (roles.has("enrich")) cron.schedule("0 */6 * * *"',
    );
    expect(registration).toContain("runFacebookMetricsRefresh()");
  });
});
