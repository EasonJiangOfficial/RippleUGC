/**
 * Regression: the stray-rotation same-day dedup must live on the ROW, not in
 * BullMQ's retention window.
 *
 * `runInspirationRefreshJob` enqueues `daily-<creatorId>-<utcDateKey>` and used
 * to rely on the RETAINED COMPLETED job as the "already scraped today" record.
 * `scrapeQueue` keeps only 200 completed jobs (lib/queue.ts
 * `removeOnComplete: { count: 200 }`), so past 200 completions in a UTC day the
 * oldest ids are EVICTED, `add()` stops being a no-op, and a later tick
 * re-queues creators it already scraped today — doubled metered RapidAPI spend
 * with no signal. Harmless below ~200 creators/day and silently wrong above it.
 *
 * The fix reuses `lastScrapedAt`, which every terminal scrape path already
 * stamps (the rotation's own fairness ordering depends on that same
 * invariant) and which no retention window can evict.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { prismaMock, scrapeQueueMock } = vi.hoisted(() => ({
  prismaMock: {
    publicCreator: { findMany: vi.fn(), count: vi.fn() },
  },
  scrapeQueueMock: {
    add: vi.fn<
      (name: string, data: unknown, opts: { jobId: string }) => Promise<{ id: string }>
    >(async () => ({ id: "j1" })),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/queue", () => ({ scrapeQueue: scrapeQueueMock }));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: vi.fn().mockResolvedValue(undefined),
    resolveAlert: vi.fn().mockResolvedValue(0),
  }),
);

import { runInspirationRefreshJob } from "../refresh-orchestrator-tick";
import type { SiteSettings } from "@prisma/client";

const settings = (cap: number) => ({ inspirationMaxScrapePerRun: cap }) as SiteSettings;

function creator(id: string, lastScrapedAt: Date | null) {
  return { id, username: `user-${id}`, platform: "INSTAGRAM", lastScrapedAt };
}

/** The tick's clock — every case below is "now" on 2026-09-05 UTC. */
const NOW = new Date("2026-09-05T14:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.publicCreator.count.mockResolvedValue(0);
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("runInspirationRefreshJob — same-day dedup survives jobId eviction", () => {
  it("skips a creator already scraped THIS UTC day, even with no retained job to dedup against", async () => {
    // The eviction scenario exactly: BullMQ holds nothing for `evicted`, so
    // the jobId can no longer no-op. The row still knows.
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([
      creator("evicted", new Date("2026-09-05T02:00:00Z")),
    ]);

    const queued = await runInspirationRefreshJob(settings(10));

    expect(scrapeQueueMock.add).not.toHaveBeenCalled();
    expect(queued).toBe(0);
  });

  it("still queues a creator scraped on an EARLIER UTC day", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([
      creator("yesterday", new Date("2026-09-04T23:59:59Z")),
    ]);

    const queued = await runInspirationRefreshJob(settings(10));

    expect(scrapeQueueMock.add).toHaveBeenCalledWith(
      "daily-yesterday",
      { creatorId: "yesterday" },
      { jobId: "daily-yesterday-2026-09-05" },
    );
    expect(queued).toBe(1);
  });

  it("still queues a NEVER-scraped creator (null must not read as 'done today')", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([
      creator("never", null),
    ]);

    const queued = await runInspirationRefreshJob(settings(10));

    expect(scrapeQueueMock.add).toHaveBeenCalledTimes(1);
    expect(queued).toBe(1);
  });

  it("the boundary is UTC MIDNIGHT, not a 24-hour window", async () => {
    // 00:00:00Z today is the same UTC day → skip. 23:59:59Z yesterday is
    // one second earlier and a different day → queue. A rolling 24h cooldown
    // would get both of these the other way round.
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([
      creator("midnight-today", new Date("2026-09-05T00:00:00Z")),
      creator("just-before", new Date("2026-09-04T23:59:59Z")),
    ]);

    await runInspirationRefreshJob(settings(10));

    expect(scrapeQueueMock.add).toHaveBeenCalledTimes(1);
    expect(scrapeQueueMock.add.mock.calls[0][0]).toBe("daily-just-before");
  });

  it("selects the whole cap but queues only the rows that still need work", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([
      creator("a", null),
      creator("b", new Date("2026-09-05T01:00:00Z")),
      creator("c", new Date("2026-09-03T01:00:00Z")),
    ]);

    // The return value is what was ENQUEUED — the heartbeat prints it as
    // "Queued N creators", and a same-day skip is not a queued creator.
    expect(await runInspirationRefreshJob(settings(3))).toBe(2);
    expect(scrapeQueueMock.add).toHaveBeenCalledTimes(2);
  });

  it("reads lastScrapedAt off the row — the column must stay in the select", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([]);
    await runInspirationRefreshJob(settings(5));
    expect(prismaMock.publicCreator.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ lastScrapedAt: true }),
      }),
    );
  });
});
