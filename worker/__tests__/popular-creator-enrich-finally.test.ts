/**
 * Throw-path test for worker/popular-creator-enrich.ts's per-row `finally` —
 * drives the REAL exported `enrichClaimedVideo` (the actual per-row worker
 * function) against the REAL asr-budget module, with only Redis (the budget
 * ZSET), enrichVideo, and the batch-tracking helpers mocked.
 *
 * When enrichVideo throws MID-enrichment, the row's ASR reservation must still
 * be settled in the `finally` — refunded here, since no audio was transcribed —
 * so a throw never leaks a booked reservation and strands the day's budget.
 *
 * MUTATION SMOKE (fix round 1, item c): delete the `finally { if (meter) await
 * meter.settle(); }` in enrichClaimedVideo and this test flips RED — the
 * reservation is then leaked (no `zrem`), so the refund assertion fails.
 */
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from "vitest";

const redisMock = vi.hoisted(() => ({
  zadd: vi.fn(),
  expire: vi.fn(),
  zrange: vi.fn(),
  zrem: vi.fn(),
}));
const getPublisherMock = vi.hoisted(() => vi.fn());

// Real asr-budget; only its Redis publisher is mocked.
vi.mock("@/lib/redis-pubsub", () => ({ getPublisher: getPublisherMock }));
// Stub the worker's module-load side effects (BullMQ Worker + repeatable tick).
vi.mock("bullmq", () => ({
  Worker: class {
    on() {
      return this;
    }
  },
  Job: class {},
}));
vi.mock("@/lib/redis-connection", () => ({ getQueuePrefix: () => "bull-test", getWorkerConnection: () => ({}) }));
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
      updateMany: vi.fn(async () => ({})),
      update: vi.fn(async () => ({})),
      findMany: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));
vi.mock("@/lib/queue", () => ({
  formatDiscoveryQueue: { add: vi.fn() },
  popularCreatorEnrichQueue: {
    getRepeatableJobs: vi.fn(async () => []),
    removeRepeatableByKey: vi.fn(async () => undefined),
    add: vi.fn(async () => ({ id: "tick" })),
  },
}));
vi.mock("@/lib/inspiration/enrich", () => ({
  enrichVideo: vi.fn(),
  writePublicCreatorVideoEmbedding: vi.fn(),
}));
vi.mock("@/lib/inspiration/enrichment-batch-run", () => ({
  markVideoCompleted: vi.fn(async () => {}),
  markVideoTerminal: vi.fn(async () => {}),
  tryTriggerFormatDiscovery: vi.fn(async () => ({ triggered: false })),
}));
vi.mock("@/lib/inspiration/openai", () => ({ hasOpenAIKey: () => true }));
vi.mock("@/lib/inspiration/enrich-error-classifier", () => ({
  classifyEnrichError: vi.fn(() => ({ terminal: false, reason: "" })),
}));

import { enrichClaimedVideo, type ClaimedRow,
  popularCreatorEnrichRepeatableRegistration,
} from "../popular-creator-enrich";
import { enrichVideo } from "@/lib/inspiration/enrich";
import { markVideoTerminal } from "@/lib/inspiration/enrichment-batch-run";
import { asrBudgetKey } from "@/lib/inspiration/asr-budget";

const ENV_KEYS = ["ASR_DAILY_MINUTES_LIMIT", "DEEPGRAM_DAILY_MINUTES_LIMIT"];
const saved: Record<string, string | undefined> = {};

function row(over: Partial<ClaimedRow> = {}): ClaimedRow {
  return {
    id: "pcv-1",
    caption: "a caption",
    mediaUrl: "https://cdn.example.com/x.mp4",
    transcript: null,
    platformVideoId: "pv-1",
    postUrl: "https://www.instagram.com/reel/ABC/",
    platform: "INSTAGRAM",
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  getPublisherMock.mockReturnValue(redisMock);
  redisMock.zadd.mockResolvedValue(1);
  redisMock.expire.mockResolvedValue(1);
  redisMock.zrem.mockResolvedValue(1);
  redisMock.zrange.mockResolvedValue(["m", "1"]); // under the 500-min default
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("popular-creator-enrich — per-row finally settles the ASR reservation on a throw", () => {
  it("settles (refunds) the reservation when enrichVideo throws mid-enrichment — no leaked booking", async () => {
    vi.mocked(enrichVideo).mockRejectedValue(
      new Error("enrichVideo blew up mid-row"),
    );

    const outcome = await enrichClaimedVideo(row());

    // The row threw → nothing counted.
    expect(outcome.enriched).toBe(false);
    expect(outcome.hasTranscript).toBe(false);

    // The reservation was booked (nominal minute) then the finally settled it.
    // enrichVideo threw before any transcript, so onAsrDuration never fired →
    // settle() REFUNDS: zrem the exact member that was reserved. Without the
    // finally this never runs and the reservation leaks.
    expect(redisMock.zadd).toHaveBeenCalled();
    const member = redisMock.zadd.mock.calls[0][2];
    expect(redisMock.zrem).toHaveBeenCalledWith(asrBudgetKey(), member);

    // The batch tracker still records the terminal outcome so today's batch
    // can finalise.
    expect(markVideoTerminal).toHaveBeenCalledWith("pcv-1");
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
