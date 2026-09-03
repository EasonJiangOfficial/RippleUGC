/**
 * Tests for worker/popular-creator-metric-refresh.ts — post-mortem #4
 * codex revision.
 *
 * The worker registers a BullMQ Worker at import time, which is noisy under
 * unit tests. We exercise the pure exports (`pickRefreshBatch`,
 * `refreshVideoMetrics`, `runMetricRefreshTick`) directly with Prisma
 * mocks. This mirrors the popular-creator-daily-sync.test.ts pattern.
 *
 * Scenarios covered:
 *   - Tier ordering: tier 1 (≤ 14d) fills the cap first, then tier 2 (≤ 30d),
 *     then tier 3 (≤ 90d).
 *   - Daily cap caps total picks across all tiers.
 *   - lastMetricSyncAt ASC cursor — never-synced rows (NULL) come first.
 *   - refreshVideoMetrics bumps lastMetricSyncAt even on fetch failure so a
 *     persistently-failing video doesn't lock the cursor.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Prisma mock — only the surfaces the worker actually touches ──────────
const prismaMock = vi.hoisted(() => ({
  publicCreatorVideo: {
    findMany: vi.fn(),
    update: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

// fetchSingleVideo is the per-video lightweight scrape — easy to mock.
const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/fetch-single-video", () => ({
  fetchSingleVideo: (...args: unknown[]) => fetchMock(...args),
}));

// Stub BullMQ + Redis so importing the worker module doesn't try to connect.
vi.mock("bullmq", () => ({
  Worker: class {
    on() {
      return this;
    }
  },
  Queue: class {
    add = vi.fn();
    getRepeatableJobs = vi.fn().mockResolvedValue([]);
    removeRepeatableByKey = vi.fn();
  },
}));
vi.mock("@/lib/redis-connection", () => ({
  getQueuePrefix: () => "bull-test",
  getWorkerConnection: () => ({}),
  getRedisConnection: () => ({}),
}));
vi.mock("@/lib/alerts/wrappers", () => ({
  withWorkerAlerts: (_cfg: unknown, fn: unknown) => fn,
  attachWorkerEventAlerts: () => {},
}));
vi.mock("@/lib/queue", () => ({
  popularCreatorMetricRefreshQueue: {
    add: vi.fn(),
    getRepeatableJobs: vi.fn().mockResolvedValue([]),
    removeRepeatableByKey: vi.fn(),
  },
}));

// ─── Import AFTER mocks ──────────────────────────────────────────────────
import {
  pickRefreshBatch,
  refreshVideoMetrics,
  runMetricRefreshTick,
  type MetricRefreshCandidate,
} from "@/worker/popular-creator-metric-refresh";
import {
  POPULAR_OR_LINKED_SELECTION_WHERE,
  SCRAPE_ELIGIBLE_CREATOR_WHERE,
} from "@/lib/popular-creator-sync";
import { PFM_SOURCED_CREATOR_WHERE } from "@/lib/scrape/pfm-preferred";

// ─── Helpers ─────────────────────────────────────────────────────────────

const NOW = new Date("2026-05-27T12:00:00Z");
const DAYS_AGO = (d: number) =>
  new Date(NOW.getTime() - d * 24 * 60 * 60 * 1000);

function video(id: string, overrides: Partial<MetricRefreshCandidate> = {}) {
  return {
    id,
    platformVideoId: `pv-${id}`,
    postUrl: `https://example.com/${id}`,
    creator: { platform: "INSTAGRAM", username: `creator-${id}` },
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  prismaMock.publicCreatorVideo.update.mockResolvedValue({ id: "v" });
});

// ─── pickRefreshBatch — tier ordering + cap ──────────────────────────────

describe("pickRefreshBatch", () => {
  it("fills tier 1 first, then tier 2, then tier 3", async () => {
    // Tier 1 returns 3 rows, tier 2 returns 4 rows, tier 3 returns 5 rows.
    prismaMock.publicCreatorVideo.findMany
      .mockResolvedValueOnce([video("t1a"), video("t1b"), video("t1c")])
      .mockResolvedValueOnce([
        video("t2a"),
        video("t2b"),
        video("t2c"),
        video("t2d"),
      ])
      .mockResolvedValueOnce([
        video("t3a"),
        video("t3b"),
        video("t3c"),
        video("t3d"),
        video("t3e"),
      ]);

    const batches = await pickRefreshBatch(100, NOW);
    expect(batches).toHaveLength(3);
    expect(batches[0].tier).toBe(1);
    expect(batches[0].videos.map((v) => v.id)).toEqual(["t1a", "t1b", "t1c"]);
    expect(batches[1].tier).toBe(2);
    expect(batches[1].videos.map((v) => v.id)).toEqual([
      "t2a",
      "t2b",
      "t2c",
      "t2d",
    ]);
    expect(batches[2].tier).toBe(3);
    expect(batches[2].videos.map((v) => v.id)).toEqual([
      "t3a",
      "t3b",
      "t3c",
      "t3d",
      "t3e",
    ]);
  });

  it("caps the total pick count at the dailyCap argument", async () => {
    // Tier 1 returns 5 rows; cap is 3 → only 3 land in the result.
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([
      video("t1a"),
      video("t1b"),
      video("t1c"),
      video("t1d"),
      video("t1e"),
    ]);

    const batches = await pickRefreshBatch(3, NOW);
    expect(batches[0].tier).toBe(1);
    expect(batches[0].videos).toHaveLength(3);
    // Subsequent tiers must not be queried — `remaining` is 0.
    expect(prismaMock.publicCreatorVideo.findMany).toHaveBeenCalledTimes(1);
  });

  it("dedupes rows that appear in more than one tier (tier 1 wins)", async () => {
    // Same id appears in both tier 1 and tier 2 — only tier 1 keeps it.
    prismaMock.publicCreatorVideo.findMany
      .mockResolvedValueOnce([video("shared"), video("only1")])
      .mockResolvedValueOnce([video("shared"), video("only2")])
      .mockResolvedValueOnce([]);

    const batches = await pickRefreshBatch(100, NOW);
    const t1Ids = batches[0].videos.map((v) => v.id);
    const t2Ids = batches[1].videos.map((v) => v.id);
    expect(t1Ids).toEqual(["shared", "only1"]);
    expect(t2Ids).toEqual(["only2"]); // 'shared' was claimed by tier 1
  });

  it("passes orderBy lastMetricSyncAt ASC so never-synced rows come first", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);

    await pickRefreshBatch(10, NOW);
    // First call's argument carries orderBy lastMetricSyncAt asc.
    expect(prismaMock.publicCreatorVideo.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: expect.arrayContaining([{ lastMetricSyncAt: "asc" }]),
      }),
    );
  });

  it("queries each tier with the correct recency + interval window", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
    await pickRefreshBatch(10, NOW);

    const calls = prismaMock.publicCreatorVideo.findMany.mock.calls;
    expect(calls).toHaveLength(3);

    // Tier 1 — postedAt ≥ now-14d, lastMetricSyncAt null OR < now-1d
    const t1Where = calls[0][0].where;
    expect(t1Where.postedAt.gte.getTime()).toBe(DAYS_AGO(14).getTime());
    expect(t1Where.OR[1].lastMetricSyncAt.lt.getTime()).toBe(
      DAYS_AGO(1).getTime(),
    );

    // Tier 2 — postedAt ≥ now-30d, lastMetricSyncAt < now-3d
    const t2Where = calls[1][0].where;
    expect(t2Where.postedAt.gte.getTime()).toBe(DAYS_AGO(30).getTime());
    expect(t2Where.OR[1].lastMetricSyncAt.lt.getTime()).toBe(
      DAYS_AGO(3).getTime(),
    );

    // Tier 3 — postedAt ≥ now-90d, lastMetricSyncAt < now-7d
    const t3Where = calls[2][0].where;
    expect(t3Where.postedAt.gte.getTime()).toBe(DAYS_AGO(90).getTime());
    expect(t3Where.OR[1].lastMetricSyncAt.lt.getTime()).toBe(
      DAYS_AGO(7).getTime(),
    );
  });

  it("PR-A item 5: creator scope is the popular-OR-linked predicate, not isPopular alone", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
    await pickRefreshBatch(10, NOW);
    const calls = prismaMock.publicCreatorVideo.findMany.mock.calls;
    // Reuses POPULAR_OR_LINKED_SELECTION_WHERE by REFERENCE (not a
    // structurally-equal hand-rolled copy) — identity check catches a
    // future edit that silently re-types the predicate instead of
    // importing the shared one.
    for (const call of calls) {
      expect(call[0].where.creator).toBe(POPULAR_OR_LINKED_SELECTION_WHERE);
    }
  });

  it("PR-A item 5: the reused predicate covers isPopular AND campaign-linked, excludes stray platforms", () => {
    // Structural assertions on the shared predicate itself — a stray
    // creator (neither isPopular nor campaign-linked) can never match the
    // OR, and YOUTUBE/FACEBOOK are excluded at the platform level.
    // Dead handles are also excluded (RapidAPI cost control).
    expect(POPULAR_OR_LINKED_SELECTION_WHERE.handleDeadAt).toBeNull();
    expect(POPULAR_OR_LINKED_SELECTION_WHERE.AND).toEqual([
      SCRAPE_ELIGIBLE_CREATOR_WHERE,
    ]);
    // YOUTUBE/FACEBOOK are still excluded by the FIRST arm; the SECOND arm
    // is the narrow readmission: a row that carries a live Post-for-Me source
    // account can refresh out of already-synced PlatformPost rows at zero
    // provider cost. FACEBOOK can never take that arm — its own platform
    // filter lists only the platforms PFM supports.
    expect(SCRAPE_ELIGIBLE_CREATOR_WHERE.OR).toEqual([
      { platform: { notIn: ["YOUTUBE", "FACEBOOK"] } },
      PFM_SOURCED_CREATOR_WHERE,
    ]);
    expect(
      (PFM_SOURCED_CREATOR_WHERE.platform as { in: string[] }).in,
    ).not.toContain("FACEBOOK");
    expect(POPULAR_OR_LINKED_SELECTION_WHERE.OR).toEqual([
      { isPopular: true },
      {
        refreshTargets: {
          some: {
            campaignLinks: {
              some: { campaign: { archivedAt: null, isMaster: false } },
            },
          },
        },
      },
      // Connected-account auto-sourcing (owner ruling 2026-07-23) — a
      // PLATFORM-sourced, still-active row must stay in the refresh scope
      // even while isPopular is still false, or it could never accumulate
      // the views needed to auto-promote. See AUTO_SOURCED_ACTIVE_WHERE in
      // lib/popular-creator-sync.ts.
      { source: "PLATFORM", autoActive: true },
    ]);
  });

  it("MUTATION SMOKE: reverting to { isPopular: true } alone would fail the identity check above", () => {
    const oldShape = { isPopular: true };
    expect(POPULAR_OR_LINKED_SELECTION_WHERE).not.toBe(oldShape);
    expect(POPULAR_OR_LINKED_SELECTION_WHERE).not.toEqual(oldShape);
  });

  it("excludes soft-retired videos (retiredAt: null) so the age-out shrinks the refresh set", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
    await pickRefreshBatch(10, NOW);
    const calls = prismaMock.publicCreatorVideo.findMany.mock.calls;
    // Every tier query must constrain retiredAt: null — retired rows fell out
    // of the 7-day retention window and must not be re-polled.
    for (const call of calls) {
      expect(call[0].where.retiredAt).toBeNull();
    }
  });
});

// ─── refreshVideoMetrics — happy + failure paths ─────────────────────────

describe("refreshVideoMetrics", () => {
  it("PR-A item 5: passes tier: 'bulk' to fetchSingleVideo — this is a deferrable cron, not a user-triggered fetch", async () => {
    fetchMock.mockResolvedValueOnce({ viewCount: 1, likeCount: 0, commentCount: 0 });
    await refreshVideoMetrics(video("v-bulk"));
    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ tier: "bulk" }),
    );
  });

  it("MUTATION SMOKE: omitting the tier option would fail the assertion above (fetchSingleVideo would default to interactive)", async () => {
    fetchMock.mockResolvedValueOnce({ viewCount: 1, likeCount: 0, commentCount: 0 });
    await refreshVideoMetrics(video("v-mutant-check"));
    const [, options] = fetchMock.mock.calls[0];
    expect(options).not.toBeUndefined();
    expect((options as { tier?: string }).tier).not.toBe("interactive");
  });

  it("updates counts + lastMetricSyncAt on a successful fetch", async () => {
    fetchMock.mockResolvedValueOnce({
      viewCount: 9999,
      likeCount: 50,
      commentCount: 3,
    });

    const ok = await refreshVideoMetrics(video("v1"));
    expect(ok).toBe(true);
    expect(prismaMock.publicCreatorVideo.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "v1" },
        data: expect.objectContaining({
          viewCount: 9999,
          likeCount: 50,
          commentCount: 3,
          lastMetricSyncAt: expect.any(Date),
        }),
      }),
    );
  });

  it("bumps lastMetricSyncAt even when the fetch returns null (so the cursor doesn't lock)", async () => {
    fetchMock.mockResolvedValueOnce(null);

    const ok = await refreshVideoMetrics(video("v2"));
    expect(ok).toBe(false);
    expect(prismaMock.publicCreatorVideo.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "v2" },
        data: { lastMetricSyncAt: expect.any(Date) },
      }),
    );
  });

  it("bumps lastMetricSyncAt even when fetch throws (defensive cursor advance)", async () => {
    fetchMock.mockRejectedValueOnce(new Error("rate limited"));

    const ok = await refreshVideoMetrics(video("v3"));
    expect(ok).toBe(false);
    expect(prismaMock.publicCreatorVideo.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "v3" },
        data: { lastMetricSyncAt: expect.any(Date) },
      }),
    );
  });
});

// ─── runMetricRefreshTick — end-to-end aggregation ───────────────────────

describe("runMetricRefreshTick", () => {
  it("aggregates per-tier success counts", async () => {
    // Tier 1: 2 videos → both succeed.
    // Tier 2: 1 video → fails.
    prismaMock.publicCreatorVideo.findMany
      .mockResolvedValueOnce([video("a"), video("b")])
      .mockResolvedValueOnce([video("c")])
      .mockResolvedValueOnce([]);
    fetchMock
      .mockResolvedValueOnce({ viewCount: 1, likeCount: 0, commentCount: 0 })
      .mockResolvedValueOnce({ viewCount: 2, likeCount: 0, commentCount: 0 })
      .mockResolvedValueOnce(null); // tier 2 video fails

    const result = await runMetricRefreshTick({
      dailyCap: 100,
      now: NOW,
      perVideoDelayMs: 0, // no pacing in tests
    });

    expect(result.refreshed).toBe(2);
    expect(result.failed).toBe(1);
    expect(result.byTier[1]).toBe(2);
    expect(result.byTier[2]).toBe(0); // failed → not counted in tier success
    expect(result.byTier[3]).toBe(0);
  });

  it("respects the dailyCap argument", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce(
      // Tier 1 returns 10, but cap is 2 → only 2 fetches occur.
      Array.from({ length: 10 }, (_, i) => video(`v${i}`)),
    );
    fetchMock.mockResolvedValue({
      viewCount: 1,
      likeCount: 0,
      commentCount: 0,
    });

    const result = await runMetricRefreshTick({
      dailyCap: 2,
      now: NOW,
      perVideoDelayMs: 0,
    });

    expect(result.refreshed).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
