/**
 * Failure semantics of the automatic-enrichment pipeline, at the row level.
 *
 * Two failure modes that MUST NOT be confused (this is the task-#46 bug class
 * restated: a budget denial is RETRYABLE, a 404 is not):
 *
 *   BUDGET EXHAUSTED  → `asrDeferredUntil` stamped, row stays claimable,
 *                       `unEnrichable` untouched, NO alert. The row is not
 *                       broken; today's Groq minutes are spent.
 *   TERMINAL FAILURE  → `unEnrichable = true` + reason, row leaves every
 *                       selector forever, and ONE aggregated SystemAlert is
 *                       filed so it doesn't vanish silently.
 *
 * The alert is filed WITHOUT entityType/entityId on purpose: computeFingerprint
 * folds those into the dedup hash, so an entity-scoped alert would mint one
 * SystemAlert ROW PER DEAD VIDEO. One deleted creator can strand a whole batch.
 *
 * ORDERING PROOF: remove the `recordAlert(...)` call from the terminal branch
 * of worker/popular-creator-enrich.ts and the four alert tests fail (0 calls);
 * move it OUT of the `if (verdict.terminal)` block and the
 * "transient"/"budget" tests fail (alert fired when it must not). Both
 * confirmed red before the implementation landed.
 */
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from "vitest";

const redisMock = vi.hoisted(() => ({
  zadd: vi.fn(),
  expire: vi.fn(),
  zrange: vi.fn(),
  zrem: vi.fn(),
}));
const getPublisherMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/redis-pubsub", () => ({ getPublisher: getPublisherMock }));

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

const recordAlertMock = vi.hoisted(() =>
  vi.fn<(input: Record<string, unknown>) => Promise<void>>(async () => {}),
);
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: recordAlertMock,
  }),
);

const updateMock = vi.hoisted(() =>
  vi.fn<(args: { data: Record<string, unknown> }) => Promise<unknown>>(
    async () => ({}),
  ),
);
vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreatorVideo: {
      updateMany: vi.fn(async () => ({})),
      update: updateMock,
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

const classifyMock = vi.hoisted(() =>
  vi.fn(() => ({ terminal: false }) as { terminal: boolean; reason?: string }),
);
vi.mock("@/lib/inspiration/enrich-error-classifier", () => ({
  classifyEnrichError: classifyMock,
}));

import { enrichClaimedVideo, type ClaimedRow,
  popularCreatorEnrichRepeatableRegistration,
} from "../popular-creator-enrich";
import { enrichVideo } from "@/lib/inspiration/enrich";
import { ALERT_CODES } from "@/lib/alerts/registry";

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

/** Every `data` object handed to publicCreatorVideo.update. */
function updateData(): Array<Record<string, unknown>> {
  return updateMock.mock.calls.map(
    (c) => (c[0] as { data: Record<string, unknown> }).data,
  );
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
  redisMock.zrange.mockResolvedValue(["m", "1"]); // well under the 500-min cap
  classifyMock.mockReturnValue({ terminal: false });
  vi.mocked(enrichVideo).mockResolvedValue({
    enriched: true,
    hasTranscript: true,
    hasEmbedding: true,
  } as never);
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

describe("terminal failure — recorded as permanent, and made visible", () => {
  beforeEach(() => {
    vi.mocked(enrichVideo).mockRejectedValue(new Error("404 not found"));
    classifyMock.mockReturnValue({ terminal: true, reason: "provider_4xx" });
  });

  it("marks the row unEnrichable so it stops being retried", async () => {
    await enrichClaimedVideo(row());

    expect(updateData()).toContainEqual(
      expect.objectContaining({
        unEnrichable: true,
        unEnrichableReason: "provider_4xx",
      }),
    );
  });

  it("files ONE SystemAlert so the dead row does not vanish silently", async () => {
    await enrichClaimedVideo(row());

    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    const input = recordAlertMock.mock.calls[0][0] as Record<string, unknown>;
    expect(input.code).toBe(ALERT_CODES.ENRICHMENT_ROW_UNENRICHABLE);
    expect(input.severity).toBe("WARN");
    expect(input.context).toMatchObject({
      videoId: "pcv-1",
      platform: "INSTAGRAM",
      reason: "provider_4xx",
    });
  });

  it("AGGREGATES: 50 dead rows produce 50 occurrences of ONE fingerprint, not 50 alert rows", async () => {
    for (let i = 0; i < 50; i++) {
      await enrichClaimedVideo(row({ id: `pcv-${i}` }));
    }

    expect(recordAlertMock).toHaveBeenCalledTimes(50);
    // No entityType/entityId on ANY call — computeFingerprint folds those in,
    // so their absence is exactly what makes all 50 collapse into one row.
    for (const [input] of recordAlertMock.mock.calls) {
      const i = input as Record<string, unknown>;
      expect(i.entityType).toBeUndefined();
      expect(i.entityId).toBeUndefined();
    }
    const fingerprintInputs = recordAlertMock.mock.calls.map(([input]) => {
      const i = input as Record<string, unknown>;
      return `${String(i.source)}|${String(i.code)}|${String(i.entityType)}|${String(i.entityId)}`;
    });
    expect(new Set(fingerprintInputs).size).toBe(1);
  });

  it("survives a recordAlert failure — observability must never break enrichment", async () => {
    recordAlertMock.mockRejectedValue(new Error("alert db down"));

    await expect(enrichClaimedVideo(row())).resolves.toMatchObject({
      enriched: false,
    });
  });
});

describe("transient failure — retryable, no permanent marker, no alert", () => {
  it("leaves unEnrichable alone and files nothing", async () => {
    vi.mocked(enrichVideo).mockRejectedValue(new Error("503 upstream"));
    classifyMock.mockReturnValue({ terminal: false });

    await enrichClaimedVideo(row());

    for (const d of updateData()) expect(d).not.toHaveProperty("unEnrichable");
    expect(recordAlertMock).not.toHaveBeenCalled();
  });
});

describe("budget exhaustion — DEFERS, never poisons", () => {
  beforeEach(() => {
    // 600 booked minutes against the 500-minute default cap.
    redisMock.zrange.mockResolvedValue(["m", "600"]);
    // Stand in for enrichVideo's real F4 branch: when the caller reports the
    // skip was PURELY a budget denial, it stamps the deferral and returns
    // WITHOUT finalizing (no enrichedAt, no embedding spend).
    vi.mocked(enrichVideo).mockImplementation((async (
      _video: unknown,
      persist: {
        persistBudgetDeferral?: (d: Date) => Promise<void>;
      },
      options: { budgetDeferred?: boolean },
    ) => {
      if (options.budgetDeferred && persist.persistBudgetDeferral) {
        await persist.persistBudgetDeferral(new Date("2026-07-27T00:00:00.000Z"));
        return {
          enriched: false,
          skippedReason: "budget-deferred",
          hasTranscript: false,
          hasEmbedding: false,
        };
      }
      return { enriched: true, hasTranscript: false, hasEmbedding: false };
    }) as never);
  });

  it("routes the denial as skipTranscription + budgetDeferred (NOT as an error)", async () => {
    const outcome = await enrichClaimedVideo(row());

    expect(outcome.skippedBudget).toBe(true);
    const options = vi.mocked(enrichVideo).mock.calls[0][2] as {
      skipTranscription?: boolean;
      budgetDeferred?: boolean;
    };
    expect(options.skipTranscription).toBe(true);
    expect(options.budgetDeferred).toBe(true);
  });

  it("stamps asrDeferredUntil and NOTHING else — the row stays claimable after the reset", async () => {
    await enrichClaimedVideo(row());

    const deferral = updateData().find((d) => "asrDeferredUntil" in d);
    expect(deferral).toBeDefined();
    expect(Object.keys(deferral!)).toEqual(["asrDeferredUntil"]);
  });

  it("does NOT mark the row unEnrichable — a budget denial is retryable, not permanent", async () => {
    await enrichClaimedVideo(row());
    for (const d of updateData()) expect(d).not.toHaveProperty("unEnrichable");
  });

  it("does NOT stamp enrichedAt — a deferred row must not look finished", async () => {
    await enrichClaimedVideo(row());
    for (const d of updateData()) expect(d).not.toHaveProperty("enrichedAt");
  });

  it("files NO alert — routine cost control must not cry wolf", async () => {
    await enrichClaimedVideo(row());
    expect(recordAlertMock).not.toHaveBeenCalled();
  });

  it("stays deferral-only across 20 consecutive denials — no marker ever leaks in", async () => {
    for (let i = 0; i < 20; i++) {
      await enrichClaimedVideo(row({ id: `pcv-${i}` }));
    }
    for (const d of updateData()) {
      expect(d).not.toHaveProperty("unEnrichable");
      expect(d).not.toHaveProperty("enrichedAt");
    }
    expect(recordAlertMock).not.toHaveBeenCalled();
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
