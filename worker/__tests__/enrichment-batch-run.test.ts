/**
 * EnrichmentBatchRun trigger semantics — post-mortem #8 codex revision.
 *
 * The chain trigger pattern: a daily batch row keyed by YYYY-MM-DD tracks
 * expected vs completed/terminal video IDs. The format-discovery worker
 * fires ONCE per day, exactly when every expected enrichment has resolved
 * (success or terminal failure), gated by a single atomic flip on
 * `formatDiscoveryTriggered: false → true`.
 *
 * The tests below mock Prisma — they cover the semantics of the four
 * helpers without depending on a live database:
 *
 *   1. completion-triggers-discovery — all expected videos resolve →
 *      trigger fires exactly once.
 *   2. only-fires-once — calling tryTriggerFormatDiscovery twice when
 *      the batch is complete and not yet triggered: first call flips,
 *      second call sees `already-triggered` and returns false.
 *   3. partial completion doesn't fire — when expected.length > resolved,
 *      trigger returns incomplete.
 *   4. terminal failures count toward resolution — terminal + completed
 *      reaching expected fires the trigger.
 *   5. upsert merges multiple ticks in the same day.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const prismaMock = vi.hoisted(() => ({
  enrichmentBatchRun: {
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  $transaction: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  markVideoCompleted,
  markVideoTerminal,
  todayDateKey,
  tryTriggerFormatDiscovery,
  upsertEnrichmentBatch,
} from "@/lib/inspiration/enrichment-batch-run";

const NOW = new Date("2026-05-27T08:00:00Z"); // UTC

beforeEach(() => {
  vi.resetAllMocks();
  // $transaction default — pass-through to the callback with the same `tx`
  // shape as Prisma's interactive transaction client. The mock simulates
  // serial execution.
  prismaMock.$transaction.mockImplementation(
    async (cb: (tx: typeof prismaMock) => unknown) => cb(prismaMock),
  );
});

describe("todayDateKey", () => {
  it("returns YYYY-MM-DD in UTC", () => {
    expect(todayDateKey(NOW)).toBe("2026-05-27");
  });

  it("handles midnight rollover correctly", () => {
    expect(todayDateKey(new Date("2026-05-27T23:59:59Z"))).toBe("2026-05-27");
    expect(todayDateKey(new Date("2026-05-28T00:00:00Z"))).toBe("2026-05-28");
  });
});

describe("upsertEnrichmentBatch", () => {
  it("creates a row on the first call", async () => {
    prismaMock.enrichmentBatchRun.findUnique.mockResolvedValueOnce(null);
    prismaMock.enrichmentBatchRun.create.mockResolvedValueOnce({
      expectedVideoIds: ["v1", "v2", "v3"],
    });

    const result = await upsertEnrichmentBatch(["v1", "v2", "v3"], NOW);
    expect(result).toEqual({ date: "2026-05-27", expectedCount: 3 });
    expect(prismaMock.enrichmentBatchRun.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          date: "2026-05-27",
          expectedVideoIds: ["v1", "v2", "v3"],
        }),
      }),
    );
  });

  it("merges new IDs into an existing row's expectedVideoIds", async () => {
    prismaMock.enrichmentBatchRun.findUnique.mockResolvedValueOnce({
      expectedVideoIds: ["v1", "v2"],
    });
    prismaMock.enrichmentBatchRun.update.mockResolvedValueOnce({
      expectedVideoIds: ["v1", "v2", "v3"],
    });

    const result = await upsertEnrichmentBatch(["v2", "v3"], NOW);
    expect(result.expectedCount).toBe(3);
    // The merged set should not contain duplicates.
    const updateCall = prismaMock.enrichmentBatchRun.update.mock.calls[0][0];
    expect(new Set(updateCall.data.expectedVideoIds)).toEqual(
      new Set(["v1", "v2", "v3"]),
    );
  });

  it("creates an empty row even when called with [] (so downstream marks find a row)", async () => {
    prismaMock.enrichmentBatchRun.findUnique.mockResolvedValueOnce(null);
    prismaMock.enrichmentBatchRun.create.mockResolvedValueOnce({
      expectedVideoIds: [],
    });

    const result = await upsertEnrichmentBatch([], NOW);
    expect(result).toEqual({ date: "2026-05-27", expectedCount: 0 });
    expect(prismaMock.enrichmentBatchRun.create).toHaveBeenCalled();
  });
});

describe("markVideoCompleted / markVideoTerminal", () => {
  it("appends a completed video id to today's row", async () => {
    prismaMock.enrichmentBatchRun.findUnique.mockResolvedValueOnce({
      completedVideoIds: ["v1"],
    });
    prismaMock.enrichmentBatchRun.update.mockResolvedValueOnce({});

    await markVideoCompleted("v2", NOW);
    const update = prismaMock.enrichmentBatchRun.update.mock.calls[0][0];
    expect(update.data.completedVideoIds).toEqual(["v1", "v2"]);
  });

  it("appends a terminal video id to today's row", async () => {
    prismaMock.enrichmentBatchRun.findUnique.mockResolvedValueOnce({
      terminalVideoIds: [],
    });
    prismaMock.enrichmentBatchRun.update.mockResolvedValueOnce({});

    await markVideoTerminal("v9", NOW);
    const update = prismaMock.enrichmentBatchRun.update.mock.calls[0][0];
    expect(update.data.terminalVideoIds).toEqual(["v9"]);
  });

  it("is idempotent — re-marking the same id is a no-op", async () => {
    prismaMock.enrichmentBatchRun.findUnique.mockResolvedValueOnce({
      completedVideoIds: ["v1", "v2"],
    });
    await markVideoCompleted("v1", NOW);
    expect(prismaMock.enrichmentBatchRun.update).not.toHaveBeenCalled();
  });

  it("silently no-ops when there is no batch row for today", async () => {
    prismaMock.enrichmentBatchRun.findUnique.mockResolvedValueOnce(null);
    await markVideoCompleted("v1", NOW);
    expect(prismaMock.enrichmentBatchRun.update).not.toHaveBeenCalled();
  });
});

describe("tryTriggerFormatDiscovery", () => {
  it("triggers when completed.length === expected.length and not yet triggered", async () => {
    prismaMock.enrichmentBatchRun.findUnique.mockResolvedValueOnce({
      expectedVideoIds: ["v1", "v2", "v3"],
      completedVideoIds: ["v1", "v2", "v3"],
      terminalVideoIds: [],
      formatDiscoveryTriggered: false,
    });
    prismaMock.enrichmentBatchRun.updateMany.mockResolvedValueOnce({
      count: 1,
    });

    const result = await tryTriggerFormatDiscovery(NOW);
    expect(result).toEqual({
      triggered: true,
      date: "2026-05-27",
      expected: 3,
      resolved: 3,
    });
    // The atomic flip MUST be guarded by formatDiscoveryTriggered: false.
    expect(prismaMock.enrichmentBatchRun.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          formatDiscoveryTriggered: false,
        }),
      }),
    );
  });

  it("only-fires-once — a second call sees already-triggered and returns false", async () => {
    // First call: triggers.
    prismaMock.enrichmentBatchRun.findUnique.mockResolvedValueOnce({
      expectedVideoIds: ["v1"],
      completedVideoIds: ["v1"],
      terminalVideoIds: [],
      formatDiscoveryTriggered: false,
    });
    prismaMock.enrichmentBatchRun.updateMany.mockResolvedValueOnce({
      count: 1,
    });

    const first = await tryTriggerFormatDiscovery(NOW);
    expect(first.triggered).toBe(true);

    // Second call: the row now reads formatDiscoveryTriggered=true.
    prismaMock.enrichmentBatchRun.findUnique.mockResolvedValueOnce({
      expectedVideoIds: ["v1"],
      completedVideoIds: ["v1"],
      terminalVideoIds: [],
      formatDiscoveryTriggered: true,
    });

    const second = await tryTriggerFormatDiscovery(NOW);
    expect(second.triggered).toBe(false);
    expect(second).toMatchObject({ reason: "already-triggered" });
  });

  it("loses the race — updateMany returns 0 when another replica won", async () => {
    // Simulate two replicas: the first read sees triggered=false, but
    // by the time updateMany runs, the other replica has flipped it.
    prismaMock.enrichmentBatchRun.findUnique.mockResolvedValueOnce({
      expectedVideoIds: ["v1"],
      completedVideoIds: ["v1"],
      terminalVideoIds: [],
      formatDiscoveryTriggered: false,
    });
    prismaMock.enrichmentBatchRun.updateMany.mockResolvedValueOnce({
      count: 0, // race lost
    });

    const result = await tryTriggerFormatDiscovery(NOW);
    expect(result.triggered).toBe(false);
    expect(result).toMatchObject({ reason: "already-triggered" });
  });

  it("partial completion doesn't fire — 2 of 3 resolved → incomplete", async () => {
    prismaMock.enrichmentBatchRun.findUnique.mockResolvedValueOnce({
      expectedVideoIds: ["v1", "v2", "v3"],
      completedVideoIds: ["v1", "v2"],
      terminalVideoIds: [],
      formatDiscoveryTriggered: false,
    });

    const result = await tryTriggerFormatDiscovery(NOW);
    expect(result.triggered).toBe(false);
    expect(result).toMatchObject({
      reason: "incomplete",
      expected: 3,
      resolved: 2,
    });
    expect(prismaMock.enrichmentBatchRun.updateMany).not.toHaveBeenCalled();
  });

  it("terminal failures count toward resolution", async () => {
    // 1 completed + 2 terminal = 3 resolved (matches expected.length).
    prismaMock.enrichmentBatchRun.findUnique.mockResolvedValueOnce({
      expectedVideoIds: ["v1", "v2", "v3"],
      completedVideoIds: ["v1"],
      terminalVideoIds: ["v2", "v3"],
      formatDiscoveryTriggered: false,
    });
    prismaMock.enrichmentBatchRun.updateMany.mockResolvedValueOnce({
      count: 1,
    });

    const result = await tryTriggerFormatDiscovery(NOW);
    expect(result.triggered).toBe(true);
    if (result.triggered) {
      expect(result.resolved).toBe(3);
      expect(result.expected).toBe(3);
    }
  });

  it("returns no-batch when today's row doesn't exist yet", async () => {
    prismaMock.enrichmentBatchRun.findUnique.mockResolvedValueOnce(null);
    const result = await tryTriggerFormatDiscovery(NOW);
    expect(result.triggered).toBe(false);
    expect(result).toMatchObject({ reason: "no-batch" });
  });

  it("does not trigger on a zero-expected batch", async () => {
    // Edge case: an empty batch (no videos enqueued today) shouldn't fire
    // the chain. Otherwise we'd dispatch format-discovery on every empty
    // tick where the daily-sync produced no new rows.
    prismaMock.enrichmentBatchRun.findUnique.mockResolvedValueOnce({
      expectedVideoIds: [],
      completedVideoIds: [],
      terminalVideoIds: [],
      formatDiscoveryTriggered: false,
    });

    const result = await tryTriggerFormatDiscovery(NOW);
    expect(result.triggered).toBe(false);
    expect(result).toMatchObject({ reason: "incomplete", expected: 0 });
  });
});
