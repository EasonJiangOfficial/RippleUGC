/**
 * `enqueueAutoEnrich` — the PublicCreatorVideo phase-2 producer.
 *
 * Covers the contract every call site depends on: exactly one job per new
 * batch, no job at all for a no-scraper platform, and NEVER throwing or
 * hanging when Redis is unhappy (the producer connection leaves ioredis's
 * offline queue enabled, so a bare `add()` HANGS rather than rejecting).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const addMock = vi.hoisted(() =>
  vi.fn<(name: string, data: unknown, opts: { jobId: string }) => Promise<{ id: string }>>(async () => ({ id: "job" })),
);
vi.mock("@/lib/queue", () => ({
  popularCreatorEnrichQueue: { add: addMock },
}));

import { enqueueAutoEnrich } from "@/lib/inspiration/auto-enrich";

const base = {
  jobName: "unit-enrich",
  logPrefix: "[unit]",
  jobIdPrefix: "unit-enrich-c1",
  platform: "TIKTOK",
};

beforeEach(() => {
  vi.clearAllMocks();
  addMock.mockResolvedValue({ id: "job" });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("enqueueAutoEnrich — happy path", () => {
  it("enqueues EXACTLY ONE job carrying the new video ids", async () => {
    const res = await enqueueAutoEnrich({ ...base, videoIds: ["v1", "v2"] });

    expect(res.enqueued).toBe(true);
    expect(addMock).toHaveBeenCalledTimes(1);
    const [name, data, opts] = addMock.mock.calls[0] as unknown as [
      string,
      { videoIds: string[] },
      { jobId: string },
    ];
    expect(name).toBe("unit-enrich");
    expect(data).toEqual({ videoIds: ["v1", "v2"] });
    expect(opts.jobId).toMatch(/^unit-enrich-c1-\d{4}-\d{2}-\d{2}-[0-9a-f]{12}$/);
  });

  it("uses the SAME jobId when the same rows are re-submitted the same day — BullMQ collapses it to one job", async () => {
    const now = new Date("2026-07-26T09:00:00.000Z");
    await enqueueAutoEnrich({ ...base, videoIds: ["v1"], now });
    await enqueueAutoEnrich({ ...base, videoIds: ["v1"], now });
    await enqueueAutoEnrich({ ...base, videoIds: ["v1"], now });

    const jobIds = addMock.mock.calls.map(
      (c) => (c[2] as unknown as { jobId: string }).jobId,
    );
    expect(jobIds).toHaveLength(3);
    // THREE add() calls, ONE stored job: this is the storm bound.
    expect(new Set(jobIds).size).toBe(1);
  });

  it("uses a DIFFERENT jobId for a different batch the same day — the second batch is not silently dropped", async () => {
    const now = new Date("2026-07-26T09:00:00.000Z");
    await enqueueAutoEnrich({ ...base, videoIds: ["v1"], now });
    await enqueueAutoEnrich({ ...base, videoIds: ["v2"], now });

    const jobIds = addMock.mock.calls.map(
      (c) => (c[2] as unknown as { jobId: string }).jobId,
    );
    expect(new Set(jobIds).size).toBe(2);
  });
});

describe("enqueueAutoEnrich — never queue doomed work", () => {
  it("enqueues NOTHING for FACEBOOK (no source, no enricher, ever)", async () => {
    const res = await enqueueAutoEnrich({
      ...base,
      platform: "FACEBOOK",
      videoIds: ["v1"],
    });

    expect(res.enqueued).toBe(false);
    expect(res.decision).toMatchObject({ reason: "platform-not-enrichable" });
    expect(addMock).not.toHaveBeenCalled();
  });

  it("DOES enqueue for YOUTUBE — it has a source as of 2026-09-02", async () => {
    const res = await enqueueAutoEnrich({
      ...base,
      platform: "YOUTUBE",
      videoIds: ["v1"],
    });
    expect(res.enqueued).toBe(true);
    expect(addMock).toHaveBeenCalledTimes(1);
  });

  it("enqueues NOTHING when no new rows were created (a re-scrape that found nothing)", async () => {
    const res = await enqueueAutoEnrich({ ...base, videoIds: [] });
    expect(res.decision).toMatchObject({ reason: "no-videos" });
    expect(addMock).not.toHaveBeenCalled();
  });

  it("enqueues NOTHING for a row the caller already knows is enriched / terminally dead", async () => {
    await enqueueAutoEnrich({
      ...base,
      videoIds: ["v1"],
      alreadyResolved: true,
    });
    expect(addMock).not.toHaveBeenCalled();
  });

  it("does NOT re-attempt a doomed platform on repeat calls — zero jobs across 100 calls", async () => {
    for (let i = 0; i < 100; i++) {
      await enqueueAutoEnrich({
        ...base,
        platform: "FACEBOOK",
        videoIds: [`v${i}`],
      });
    }
    expect(addMock).toHaveBeenCalledTimes(0);
  });
});

describe("enqueueAutoEnrich — Redis failure never breaks (or stalls) the fast path", () => {
  it("returns false instead of throwing when add() rejects", async () => {
    addMock.mockRejectedValueOnce(new Error("ECONNREFUSED"));

    const res = await enqueueAutoEnrich({ ...base, videoIds: ["v1"] });

    expect(res.enqueued).toBe(false);
    expect(res.enqueueError).toContain("ECONNREFUSED");
  });

  it("returns false instead of throwing when add() throws SYNCHRONOUSLY (closed queue)", async () => {
    addMock.mockImplementationOnce(() => {
      throw new Error("queue is closed");
    });

    const res = await enqueueAutoEnrich({ ...base, videoIds: ["v1"] });

    expect(res.enqueued).toBe(false);
    expect(res.enqueueError).toContain("queue is closed");
  });

  it("gives up after the timeout when add() HANGS (Redis unreachable, offline queue pending)", async () => {
    vi.useFakeTimers();
    // Never settles — exactly what ioredis's offline queue does during an
    // outage. Awaiting this unbounded would stall a user's paste request and
    // the scrape worker's per-creator loop for the whole outage.
    addMock.mockImplementationOnce(() => new Promise(() => {}));

    const pending = enqueueAutoEnrich({ ...base, videoIds: ["v1"] });
    await vi.advanceTimersByTimeAsync(1_500);
    const res = await pending;

    expect(res.enqueued).toBe(false);
    expect(res.enqueueError).toMatch(/timed out/i);
  });

  it("consumes a LATE rejection so it can never surface as an unhandled rejection", async () => {
    // In this repo an unhandled rejection turns a fully-green vitest run into
    // `Errors 1 error` and exit 1, so this is a real regression guard.
    vi.useFakeTimers();
    let reject!: (e: unknown) => void;
    addMock.mockImplementationOnce(
      () => new Promise((_res, rej) => { reject = rej; }),
    );

    const pending = enqueueAutoEnrich({ ...base, videoIds: ["v1"] });
    await vi.advanceTimersByTimeAsync(1_500);
    await pending;

    // The add settles AFTER we stopped waiting.
    reject(new Error("late redis failure"));
    await vi.advanceTimersByTimeAsync(10);
    // No throw, no unhandled rejection — reaching here is the assertion.
    expect(true).toBe(true);
  });
});
