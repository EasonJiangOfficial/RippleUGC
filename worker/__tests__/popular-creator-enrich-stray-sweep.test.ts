/**
 * FINDING 1 fix — wiring tests for the low-frequency stray sweep registered
 * from worker/popular-creator-enrich.ts.
 *
 * Follows the established pattern from
 * popular-creator-enrich-poll-widening.test.ts: source-text assertions, not
 * a live BullMQ/Postgres run. The worker registers a real `Worker` +
 * repeatable scheduler at module load (too noisy for a unit test), and the
 * actual sweep behavior (selection + enqueue + platform gate + once-per-
 * video) is fully covered, with live mocked I/O, in
 * lib/inspiration/__tests__/auto-enrich-sweep.test.ts — this file only
 * proves the tick is registered and the job processor actually dispatches
 * to it.
 *
 * ORDERING PROOF: reverting the wiring in worker/popular-creator-enrich.ts
 * (the STRAY_SWEEP_JOB_NAME branch + the second `popularCreatorEnrichQueue
 * .add(...)` registration) turns every test below red — confirmed by the
 * executor before restoring the fix.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SRC = readFileSync(
  resolve(__dirname, "..", "popular-creator-enrich.ts"),
  "utf8",
);

// ─── Mocks so the real module can be imported for its exported constants ──
vi.mock("bullmq", () => ({
  Worker: class {
    on() {
      return this;
    }
  },
  Job: class {},
}));
vi.mock("@/lib/redis-connection", () => ({
  getQueuePrefix: () => "bull-test",
  getWorkerConnection: () => ({}),
}));
vi.mock("@/lib/alerts/wrappers", () => ({
  withWorkerAlerts: (_cfg: unknown, fn: unknown) => fn,
  attachWorkerEventAlerts: vi.fn(),
}));
vi.mock("@/lib/alerts/registry", () => ({
  ALERT_SOURCES: { POPULAR_CREATOR_ENRICH: "worker/popular-creator-enrich" },
  ALERT_CODES: {
    ENRICHMENT_BATCH_FAILED: "ENRICHMENT_BATCH_FAILED",
    ASR_FAILED: "ASR_FAILED",
    OPENAI_FAILED: "OPENAI_FAILED",
  },
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreatorVideo: {
      updateMany: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));
const { queueAddMock } = vi.hoisted(() => ({
  queueAddMock: vi.fn<
    (
      name: string,
      data: unknown,
      opts?: { repeat?: { every: number }; jobId?: string },
    ) => Promise<{ id: string }>
  >(async () => ({ id: "tick" })),
}));
// The boot registration now runs under a Redis cron lock so two replicas
// cannot remove-then-add concurrently (a replica dying mid-swap used to leave
// the queue with ZERO repeatables). No Redis here — run the body inline.
vi.mock("@/lib/cron-lock", () => ({
  withCronLock: async (
    _name: string,
    _ttlMs: number,
    fn: () => Promise<unknown>,
  ) => ({ ran: true, result: await fn() }),
}));

vi.mock("@/lib/queue", () => ({
  formatDiscoveryQueue: { add: vi.fn() },
  popularCreatorEnrichQueue: {
    getRepeatableJobs: vi.fn(async () => []),
    removeRepeatableByKey: vi.fn(async () => undefined),
    add: queueAddMock,
  },
}));
vi.mock("@/lib/inspiration/enrich", () => ({
  enrichVideo: vi.fn(),
  writePublicCreatorVideoEmbedding: vi.fn(),
}));
vi.mock("@/lib/inspiration/enrichment-batch-run", () => ({
  markVideoCompleted: vi.fn(),
  markVideoTerminal: vi.fn(),
  tryTriggerFormatDiscovery: vi.fn(async () => ({ triggered: false })),
}));
vi.mock("@/lib/inspiration/openai", () => ({
  hasOpenAIKey: () => true,
}));
vi.mock("@/lib/inspiration/asr-budget", () => ({
  openAsrMeter: vi.fn(async () => ({
    allowed: true,
    onAsrDuration: () => {},
    settle: async () => {},
  })),
}));
vi.mock("@/lib/inspiration/enrich-error-classifier", () => ({
  classifyEnrichError: vi.fn(() => ({ terminal: false, reason: "" })),
}));
const { sweepMock } = vi.hoisted(() => ({
  sweepMock: vi.fn(async () => ({
    scanned: 0,
    enqueued: 0,
    notEnqueued: 0,
  })),
}));
vi.mock("@/lib/inspiration/auto-enrich-sweep", () => ({
  sweepStrayEnrichment: sweepMock,
}));

import {
  STRAY_SWEEP_JOB_NAME,
  STRAY_SWEEP_INTERVAL_MS,
  ENRICH_INTERVAL_MS,
  popularCreatorEnrichRepeatableRegistration,
} from "../popular-creator-enrich";

describe("popular-creator-enrich worker — stray sweep registration (FINDING 1)", () => {
  it("STRAY_SWEEP_JOB_NAME is a distinct job name from the default batch tick", () => {
    expect(STRAY_SWEEP_JOB_NAME).toBe("auto-enrich-stray-sweep");
  });

  it("STRAY_SWEEP_INTERVAL_MS is LOWER frequency (a longer interval) than the default 15-minute poll", () => {
    expect(STRAY_SWEEP_INTERVAL_MS).toBeGreaterThan(ENRICH_INTERVAL_MS);
    expect(STRAY_SWEEP_INTERVAL_MS).toBe(60 * 60 * 1000);
  });

  it("MUTATION SMOKE: a sweep interval <= the default poll interval would fail the relation assertion above", () => {
    expect(STRAY_SWEEP_INTERVAL_MS).toBeGreaterThan(ENRICH_INTERVAL_MS);
  });

  it("registers the sweep as a SECOND repeatable job on the SAME queue, not a new queue", async () => {
    // The registration IIFE runs at module import time (top-level
    // await-like async IIFE) — give microtasks a tick to flush.
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    const calls = queueAddMock.mock.calls;
    const sweepCall = calls.find((c) => c[0] === STRAY_SWEEP_JOB_NAME);
    expect(sweepCall).toBeDefined();
    const opts = sweepCall?.[2] as { repeat: { every: number }; jobId: string };
    expect(opts.repeat.every).toBe(STRAY_SWEEP_INTERVAL_MS);
    expect(opts.jobId).toBe(STRAY_SWEEP_JOB_NAME);

    const batchCall = calls.find((c) => c[0] === "enrich-batch");
    expect(batchCall).toBeDefined();
  });

  it("the job processor branches on STRAY_SWEEP_JOB_NAME and dispatches to sweepStrayEnrichment BEFORE any popular-creator batch logic", () => {
    expect(SRC).toMatch(/job\.name\s*===\s*STRAY_SWEEP_JOB_NAME/);
    expect(SRC).toContain("sweepStrayEnrichment(new Date())");
    // The branch must appear textually before the batch-size computation,
    // i.e. it short-circuits rather than running alongside the popular-
    // creator batch logic.
    const branchIdx = SRC.indexOf("job.name === STRAY_SWEEP_JOB_NAME");
    const batchSizeIdx = SRC.indexOf("DEFAULT_BATCH_SIZE, 1)");
    expect(branchIdx).toBeGreaterThan(-1);
    expect(batchSizeIdx).toBeGreaterThan(-1);
    expect(branchIdx).toBeLessThan(batchSizeIdx);
  });

  it("does NOT widen the default poll's own creator-scope SQL — the stray sweep is a separate producer, not a scope change (guards against re-regressing FINDING 1's fix into a scope widening)", () => {
    // Re-assert the invariant popular-creator-enrich-poll-widening.test.ts
    // already covers for the DEFAULT poll branch, from this file too, so a
    // future edit that merges the two mechanisms is caught in both places.
    expect(SRC).toMatch(/AND\s*\(\s*pc\."isPopular"\s*=\s*true\s*\n\s*OR EXISTS/);
    expect(SRC).not.toMatch(/AND\s+true\s*$/m);
  });
});

/**
 * ⛳ WAIT FOR THE MODULE'S OWN BOOT WORK BEFORE RUNNING ANYTHING.
 *
 * Importing this worker module starts its repeatable registration, which
 * console.logs when it settles. Unawaited, that log can land while vitest is
 * closing the worker:
 *
 *   EnvironmentTeardownError: [vitest-worker]: Closing rpc while
 *   "onUserConsoleLog" was pending
 *
 * — ZERO failed tests and exit 1, which the push gate correctly refuses. It is
 * a race, so it surfaces on whichever importing file loses it on a busy box;
 * that is why every importer gets this, not just the one that happened to fail.
 *
 * Not a sleep and not a retry: the promise IS the work, so awaiting it is
 * deterministic.
 */
beforeAll(async () => {
  await popularCreatorEnrichRepeatableRegistration;
});
