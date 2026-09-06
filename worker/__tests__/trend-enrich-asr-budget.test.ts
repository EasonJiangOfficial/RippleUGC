/**
 * Behavioral test for worker/trend-enrich.ts's ASR-budget gate — drives the
 * REAL exported `enrichOneTrendVideo` (the actual per-row worker function, not a
 * re-implementation) against the REAL asr-budget module, with only Redis (the
 * budget ZSET), enrichTrendVideo, and the transcriber mocked.
 *
 * Covers the three gate behaviours:
 *   - over-budget day → transcription SKIPPED (skipTranscription true, the
 *     transcriber never runs, onAsrDuration never fires);
 *   - under-budget → reserves the NOMINAL minute up front and reconciles the
 *     booking to Groq's real reported duration on success;
 *   - a transcription/enrich failure → the reservation is RELEASED (refunded).
 *
 * MUTATION SMOKE (fix round 1, item b): remove the gate — hardcode
 * `skipTranscription: false` in enrichOneTrendVideo — and the over-budget test
 * flips RED (enrichTrendVideo is then called with skipTranscription:false).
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
  ALERT_SOURCES: { TREND_ENRICH: "worker/trend-enrich" },
  ALERT_CODES: {
    ENRICHMENT_BATCH_FAILED: "ENRICHMENT_BATCH_FAILED",
    ASR_FAILED: "ASR_FAILED",
    OPENAI_FAILED: "OPENAI_FAILED",
  },
}));
vi.mock("@/lib/queue", () => ({
  trendEnrichQueue: {
    getRepeatableJobs: vi.fn(async () => []),
    removeRepeatableByKey: vi.fn(async () => undefined),
    add: vi.fn(async () => ({ id: "tick" })),
  },
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { trendVideo: { findMany: vi.fn() } },
}));
vi.mock("@/lib/inspiration/openai", () => ({ hasOpenAIKey: () => true }));
vi.mock("@/lib/inspiration/enrich", () => ({ enrichTrendVideo: vi.fn() }));
vi.mock("@/lib/inspiration/transcribe", () => ({
  transcribeFromUrlWithOutcome: vi.fn(),
}));

import { enrichOneTrendVideo,
  trendEnrichRepeatableRegistration,
} from "../trend-enrich";
import { enrichTrendVideo } from "@/lib/inspiration/enrich";
import { transcribeFromUrlWithOutcome } from "@/lib/inspiration/transcribe";
import { asrBudgetKey } from "@/lib/inspiration/asr-budget";

const ENV_KEYS = ["ASR_DAILY_MINUTES_LIMIT", "DEEPGRAM_DAILY_MINUTES_LIMIT"];
const saved: Record<string, string | undefined> = {};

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

describe("trend-enrich — ASR-budget gate (real enrichOneTrendVideo)", () => {
  it("DEFERS the row on an over-budget day (skipTranscription + budgetDeferred true, transcriber never runs, not counted enriched)", async () => {
    // Peers already burned 600 min > the 500-min default → this row's nominal
    // reservation is rolled back and the meter is not allowed.
    redisMock.zrange.mockResolvedValue(["peer", "600", "mine", "1"]);
    // F4 CONTRACT CORRECTION: a budget-skipped row is a DEFERRAL, not terminal
    // success — enrichVideo (driven here via the mock) returns `enriched:false`
    // with skippedReason "budget-deferred" (it stamped asrDeferredUntil, NOT
    // enrichedAt), so the row is re-selected and transcribed once the budget
    // resets. The old mock returned `enriched:true`, blessing the wrong "budget
    // skip = done forever" contract.
    vi.mocked(enrichTrendVideo).mockResolvedValue({
      enriched: false,
      skippedReason: "budget-deferred",
      hasTranscript: false,
      hasEmbedding: false,
    });

    const outcome = await enrichOneTrendVideo({ id: "tv-over" });

    // The worker must signal the deferral intent to enrichVideo: BOTH
    // skipTranscription (don't transcribe now) AND budgetDeferred (the skip is
    // the exhausted budget, so defer rather than finalize).
    expect(enrichTrendVideo).toHaveBeenCalledWith(
      "tv-over",
      expect.objectContaining({ skipTranscription: true, budgetDeferred: true }),
    );
    // The gate is closed → the transcriber is never reached.
    expect(transcribeFromUrlWithOutcome).not.toHaveBeenCalled();
    // The over-budget reservation was rolled back (never accrued).
    expect(redisMock.zrem).toHaveBeenCalledTimes(1);
    // A deferred row is NOT counted as enriched — it will be re-picked, not
    // stamped done. (The old contract counted it enriched → permanent strand.)
    expect(outcome.enriched).toBe(false);
  });

  it("under budget: reserves the NOMINAL minute up front and reconciles to Groq's reported duration", async () => {
    vi.mocked(transcribeFromUrlWithOutcome).mockResolvedValue({
      status: "ok",
      transcript: "T",
      durationSec: 75,
    });
    // enrichTrendVideo actually drives the injected transcriber, exactly as the
    // real enrichVideo would when transcription is not skipped.
    vi.mocked(enrichTrendVideo).mockImplementation(async (_id, opts) => {
      const t = await opts?.transcribe?.({
        id: "tv-2",
        caption: null,
        mediaUrl: "https://cdn.example.com/x.mp4",
      });
      return { enriched: true, hasTranscript: t != null, hasEmbedding: false };
    });

    await enrichOneTrendVideo({ id: "tv-2" });

    expect(enrichTrendVideo).toHaveBeenCalledWith(
      "tv-2",
      expect.objectContaining({ skipTranscription: false }),
    );
    expect(transcribeFromUrlWithOutcome).toHaveBeenCalledWith(
      "https://cdn.example.com/x.mp4",
    );

    // Reserved the nominal minute (score 1) up front, then reconciled the SAME
    // member to Groq's 75s = 1.25 min — a NON-ZERO real booking.
    const reserveCall = redisMock.zadd.mock.calls[0];
    expect(reserveCall[1]).toBe(1);
    const member = reserveCall[2];
    const reconcileCall = redisMock.zadd.mock.calls.find(
      (c, i) => i > 0 && c[2] === member,
    );
    expect(reconcileCall).toBeDefined();
    expect(reconcileCall![1]).toBeCloseTo(75 / 60);
    expect(reconcileCall![1]).toBeGreaterThan(0);
    // A reconciled (retained) reservation is NOT refunded.
    expect(redisMock.zrem).not.toHaveBeenCalled();
  });

  it("F3: a no-speech (empty) clip BOOKS its processed minutes — reconciles, does NOT refund", async () => {
    // Groq fetched + processed the audio; it just had no speech, and reports 40s.
    vi.mocked(transcribeFromUrlWithOutcome).mockResolvedValue({
      status: "empty",
      durationSec: 40,
    });
    vi.mocked(enrichTrendVideo).mockImplementation(async (_id, opts) => {
      const t = await opts?.transcribe?.({
        id: "tv-empty",
        caption: null,
        mediaUrl: "https://cdn.example.com/silent.mp4",
      });
      // Empty → the closure returns null (no transcript) but must have fired
      // onAsrDuration so the reservation is reconciled, not refunded.
      return { enriched: true, hasTranscript: t != null, hasEmbedding: false };
    });

    await enrichOneTrendVideo({ id: "tv-empty" });

    const reserveCall = redisMock.zadd.mock.calls[0];
    expect(reserveCall[1]).toBe(1); // nominal minute reserved up front
    const member = reserveCall[2];
    const reconcileCall = redisMock.zadd.mock.calls.find(
      (c, i) => i > 0 && c[2] === member,
    );
    // Reconciled to the real 40s = 0.667 min — the processed minutes are booked.
    expect(reconcileCall).toBeDefined();
    expect(reconcileCall![1]).toBeCloseTo(40 / 60);
    // A silent-but-processed clip is NOT a refund.
    expect(redisMock.zrem).not.toHaveBeenCalled();
  });

  it("RELEASES the reservation when enrichment throws (refund, not a leak)", async () => {
    vi.mocked(enrichTrendVideo).mockRejectedValue(new Error("boom mid-enrich"));

    await enrichOneTrendVideo({ id: "tv-3" });

    const member = redisMock.zadd.mock.calls[0][2];
    // finally → settle → onAsrDuration never fired → refund the nominal hold.
    expect(redisMock.zrem).toHaveBeenCalledWith(asrBudgetKey(), member);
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
  await trendEnrichRepeatableRegistration;
});
