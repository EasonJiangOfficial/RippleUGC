/**
 * `nudgeTrendEnrich` — the TrendVideo phase-2 producer.
 *
 * TrendVideo's enrich worker polls UNSCOPED, so this is a latency fix, not a
 * correctness one. What must be proven is that it cannot become a storm: no
 * matter how often ingest runs, the bucketed jobId means Redis stores at most
 * one nudge per niche per bucket.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const addMock = vi.hoisted(() =>
  vi.fn<(name: string, data: unknown, opts: { jobId: string }) => Promise<{ id: string }>>(async () => ({ id: "job" })),
);
vi.mock("@/lib/queue", () => ({ trendEnrichQueue: { add: addMock } }));

import {
  nudgeTrendEnrich,
  trendEnrichNudgeJobId,
  TREND_NUDGE_BUCKET_MS,
} from "@/lib/inspiration/auto-enrich-trend";

beforeEach(() => {
  vi.clearAllMocks();
  addMock.mockResolvedValue({ id: "job" });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("nudgeTrendEnrich", () => {
  it("nudges once when new rows landed", async () => {
    const ok = await nudgeTrendEnrich({ nicheId: "n1", createdCount: 3 });

    expect(ok).toBe(true);
    expect(addMock).toHaveBeenCalledTimes(1);
    const [name, data] = addMock.mock.calls[0] as unknown as [
      string,
      Record<string, unknown>,
    ];
    expect(name).toBe("trend-ingest-nudge");
    // Empty payload — trendEnrichQueue has no videoIds branch and needs none.
    expect(data).toEqual({});
  });

  it("does NOT nudge when a pass only refreshed engagement counts (nothing created)", async () => {
    expect(await nudgeTrendEnrich({ nicheId: "n1", createdCount: 0 })).toBe(false);
    expect(addMock).not.toHaveBeenCalled();
  });

  it("caps at ONE stored job per niche per bucket no matter how often it is called", async () => {
    const t0 = 1_800_000_000_000;
    for (let i = 0; i < 200; i++) {
      await nudgeTrendEnrich({ nicheId: "n1", createdCount: 1, now: t0 + i });
    }
    const jobIds = addMock.mock.calls.map(
      (c) => (c[2] as unknown as { jobId: string }).jobId,
    );
    expect(jobIds).toHaveLength(200);
    expect(new Set(jobIds).size).toBe(1);
  });

  it("rotates the key at the bucket boundary so the path can never wedge", async () => {
    const t0 = 1_800_000_000_000;
    expect(trendEnrichNudgeJobId("n1", t0)).not.toBe(
      trendEnrichNudgeJobId("n1", t0 + TREND_NUDGE_BUCKET_MS),
    );
  });

  it("bounds a whole day of per-minute ingest runs to 96 stored jobs (24h / 15min)", async () => {
    const t0 = Math.floor(1_800_000_000_000 / TREND_NUDGE_BUCKET_MS) *
      TREND_NUDGE_BUCKET_MS;
    const ids: string[] = [];
    for (let minute = 0; minute < 24 * 60; minute++) {
      ids.push(trendEnrichNudgeJobId("n1", t0 + minute * 60_000));
    }
    expect(ids).toHaveLength(1440);
    expect(new Set(ids).size).toBe(96);
  });

  it("namespaces per niche so two niches ingesting together don't collapse into one nudge", () => {
    const t0 = 1_800_000_000_000;
    expect(trendEnrichNudgeJobId("n1", t0)).not.toBe(
      trendEnrichNudgeJobId("n2", t0),
    );
  });

  it("returns false instead of throwing when Redis rejects", async () => {
    addMock.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    expect(await nudgeTrendEnrich({ nicheId: "n1", createdCount: 1 })).toBe(false);
  });

  it("gives up after the timeout when the enqueue HANGS", async () => {
    vi.useFakeTimers();
    addMock.mockImplementationOnce(() => new Promise(() => {}));

    const pending = nudgeTrendEnrich({ nicheId: "n1", createdCount: 1 });
    await vi.advanceTimersByTimeAsync(1_500);

    expect(await pending).toBe(false);
  });
});
