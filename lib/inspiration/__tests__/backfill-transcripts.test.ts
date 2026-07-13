/**
 * Tests for lib/inspiration/backfill-transcripts.ts.
 *
 * Load-bearing behaviours:
 *   - SELECTION: transcript IS NULL + popular + not-yet-dead-lettered, INCLUDING
 *     retired rows (no retiredAt filter) — the resumability/idempotency filter.
 *   - BATCHING: batchSize per fetch, cursor advances, delay between batches.
 *   - DRY-RUN / CANARY: measures the recovery rate but commits NOTHING.
 *   - REPORTING: recovery-rate + dead-rate + full-backlog scrape-call estimate.
 *   - ASR budget circuit-breaker stops the run cleanly.
 *
 * enrichVideo runs for real; only I/O (scraper, transcriber, writers, cache,
 * budget, sleep) is injected/mocked so the suite is network- and DB-free.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreatorVideo: { findMany: vi.fn(), count: vi.fn(), update: vi.fn() },
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
  },
}));
vi.mock("@/lib/inspiration/openai", () => ({
  embedText: vi.fn(),
  hasOpenAIKey: () => false,
  EMBEDDING_MODEL: "text-embedding-3-small",
  EMBEDDING_DIMENSIONS: 1536,
}));
vi.mock("@/lib/inspiration/transcript-cache", () => ({
  lookupCachedEnrichment: vi.fn(async () => null),
}));

import { prisma } from "@/lib/prisma";
import {
  runTranscriptBackfill,
  type BacklogRow,
} from "@/lib/inspiration/backfill-transcripts";
import type {
  RecoverAndRetryDeps,
  TranscriptionOutcome,
} from "@/lib/inspiration/transcript-recovery";

const SILENT = { log: () => {}, warn: () => {} };
const NO_SLEEP = async () => {};
const OK_BUDGET = async () => true;

function brow(id: string, opts: { mediaUrl?: string; postUrl?: string } = {}): BacklogRow {
  return {
    id,
    caption: `caption ${id}`,
    mediaUrl: opts.mediaUrl ?? `https://expired.cdn/${id}.mp4`,
    transcript: null,
    platform: "INSTAGRAM",
    postUrl: opts.postUrl ?? `https://www.instagram.com/reel/${id}/`,
    platformVideoId: `pv-${id}`,
  };
}

/** Recovery deps that recover every row (stored 403 → fresh URL → transcript). */
function recoverAllDeps(over: Partial<RecoverAndRetryDeps> = {}): RecoverAndRetryDeps {
  return {
    scrapeInstagramPost: vi.fn().mockResolvedValue({ mediaUrl: "https://fresh.cdn/v.mp4" }),
    transcribe: vi.fn(async (url?: string | null): Promise<TranscriptionOutcome> =>
      url?.includes("fresh")
        ? { status: "ok", transcript: `T-${url}` }
        : { status: "media-unfetchable", message: "403 failed to retrieve media" },
    ),
    persistMediaUrl: vi.fn(async () => {}),
    markUnEnrichable: vi.fn(async () => {}),
    hasRapidApiKey: () => true,
    isPermanentScrapeError: () => false,
    logger: SILENT,
    ...over,
  };
}

/** An injected loadBatch that serves `rows` respecting the cursor + take. */
function stubLoad(rows: BacklogRow[]) {
  return vi.fn(async (cursorId: string | null, take: number) => {
    const start = cursorId ? rows.findIndex((r) => r.id === cursorId) + 1 : 0;
    return rows.slice(start, start + take);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.publicCreatorVideo.update).mockResolvedValue({} as never);
});

describe("runTranscriptBackfill — selection filter (default loadBatch)", () => {
  it("selects transcript-null popular rows INCLUDING retired (no retiredAt filter)", async () => {
    vi.mocked(prisma.publicCreatorVideo.count).mockResolvedValue(1 as never);
    vi.mocked(prisma.publicCreatorVideo.findMany)
      .mockResolvedValueOnce([
        {
          id: "r1",
          caption: "c",
          mediaUrl: "https://expired.cdn/r1.mp4",
          transcript: null,
          postUrl: "https://www.instagram.com/reel/r1/",
          platformVideoId: "pv-r1",
          creator: { platform: "INSTAGRAM" },
        },
      ] as never)
      .mockResolvedValueOnce([] as never);

    await runTranscriptBackfill({
      recoveryDeps: recoverAllDeps(),
      checkAsrBudget: OK_BUDGET,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    const where = vi.mocked(prisma.publicCreatorVideo.findMany).mock.calls[0][0]?.where;
    expect(where).toEqual({
      transcript: null,
      unEnrichable: false,
      creator: { isPopular: true, platform: "INSTAGRAM" },
    });
    // Critically: retiredAt is NOT in the filter — retired rows are included.
    expect(JSON.stringify(where)).not.toContain("retiredAt");
  });
});

describe("runTranscriptBackfill — batching + cursor (default loadBatch)", () => {
  it("fetches in batches of batchSize and advances the cursor, sleeping between", async () => {
    vi.mocked(prisma.publicCreatorVideo.count).mockResolvedValue(3 as never);
    const mkRow = (id: string) => ({
      id,
      caption: "c",
      mediaUrl: `https://expired.cdn/${id}.mp4`,
      transcript: null,
      postUrl: `https://www.instagram.com/reel/${id}/`,
      platformVideoId: `pv-${id}`,
      creator: { platform: "INSTAGRAM" },
    });
    vi.mocked(prisma.publicCreatorVideo.findMany)
      .mockResolvedValueOnce([mkRow("a"), mkRow("b")] as never)
      .mockResolvedValueOnce([mkRow("c")] as never)
      .mockResolvedValueOnce([] as never);

    const sleep = vi.fn(async () => {});
    const summary = await runTranscriptBackfill({
      batchSize: 2,
      batchDelayMs: 1234,
      recoveryDeps: recoverAllDeps(),
      checkAsrBudget: OK_BUDGET,
      sleep,
      logger: SILENT,
    });

    expect(summary.scanned).toBe(3);
    expect(summary.recovered).toBe(3);

    const calls = vi.mocked(prisma.publicCreatorVideo.findMany).mock.calls;
    // First page: no cursor.
    expect(calls[0][0]).toMatchObject({ take: 2 });
    expect(calls[0][0]?.cursor).toBeUndefined();
    // Second page: cursor at the last row of page 1, skip 1.
    expect(calls[1][0]).toMatchObject({ cursor: { id: "b" }, skip: 1 });
    // Slept between the non-final full batches (≥1 delay).
    expect(sleep).toHaveBeenCalledWith(1234);
  });
});

describe("runTranscriptBackfill — dry-run / canary", () => {
  it("dry-run MEASURES recovery but writes NOTHING", async () => {
    const deps = recoverAllDeps();
    const summary = await runTranscriptBackfill({
      dryRun: true,
      loadBatch: stubLoad([brow("r1")]),
      countBacklog: async () => 1,
      recoveryDeps: deps,
      checkAsrBudget: OK_BUDGET,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    expect(summary.dryRun).toBe(true);
    expect(summary.scanned).toBe(1);
    expect(summary.recovered).toBe(1); // measured
    // No writes anywhere: enrichVideo scalar persist, mediaUrl persist, mark.
    expect(vi.mocked(prisma.publicCreatorVideo.update)).not.toHaveBeenCalled();
    expect(deps.persistMediaUrl).not.toHaveBeenCalled();
    expect(deps.markUnEnrichable).not.toHaveBeenCalled();
  });

  it("canary forces dry-run and caps the sample size", async () => {
    const deps = recoverAllDeps();
    const summary = await runTranscriptBackfill({
      canarySample: 2,
      loadBatch: stubLoad([brow("r1"), brow("r2"), brow("r3"), brow("r4"), brow("r5")]),
      countBacklog: async () => 5,
      recoveryDeps: deps,
      checkAsrBudget: OK_BUDGET,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    expect(summary.dryRun).toBe(true);
    expect(summary.scanned).toBe(2);
    expect(vi.mocked(prisma.publicCreatorVideo.update)).not.toHaveBeenCalled();
    expect(summary.backlogTotal).toBe(5);
    expect(summary.expectedScrapeCallsForFullBacklog).toBe(5);
  });
});

describe("runTranscriptBackfill — recovery-rate report (mixed outcomes)", () => {
  it("tallies recovered / dead / transient and computes the rates", async () => {
    const deps: RecoverAndRetryDeps = {
      // Every stored URL 403s → recovery runs; the scrape outcome decides fate.
      transcribe: vi.fn(async (url?: string | null): Promise<TranscriptionOutcome> =>
        url?.includes("fresh")
          ? { status: "ok", transcript: "T" }
          : { status: "media-unfetchable", message: "403 failed to retrieve media" },
      ),
      scrapeInstagramPost: vi.fn(async (postUrl: string) => {
        // R5: a bare null is NEVER "post gone" — it's ambiguous → transient.
        // Permanence is signalled the way the real code detects it: a thrown
        // error the classifier calls permanent (404 / not-found).
        if (postUrl.includes("dead")) throw new Error("404 not found"); // CONFIRMED gone → dead
        if (postUrl.includes("trans")) throw new Error("timeout"); // transient scrape error
        if (postUrl.includes("ambignull")) return null; // ambiguous null → transient (R5)
        return { mediaUrl: "https://fresh.cdn/v.mp4" }; // live → recover
      }),
      persistMediaUrl: vi.fn(async () => {}),
      markUnEnrichable: vi.fn(async () => {}),
      hasRapidApiKey: () => true,
      isPermanentScrapeError: (err: unknown) =>
        /404|not[- ]found/i.test(err instanceof Error ? err.message : String(err)),
      logger: SILENT,
    };

    const rows = [
      brow("r1"),
      brow("r2"),
      brow("d1", { postUrl: "https://www.instagram.com/reel/dead-d1/" }),
      brow("t1", { postUrl: "https://www.instagram.com/reel/trans-t1/" }),
      // R5: an ambiguous null must be counted TRANSIENT (recoverable), not dead.
      brow("n1", { postUrl: "https://www.instagram.com/reel/ambignull-n1/" }),
    ];

    const summary = await runTranscriptBackfill({
      loadBatch: stubLoad(rows),
      countBacklog: async () => 5,
      recoveryDeps: deps,
      checkAsrBudget: OK_BUDGET,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    expect(summary.scanned).toBe(5);
    expect(summary.recovered).toBe(2);
    expect(summary.dead).toBe(1); // only the CONFIRMED-permanent (404) row
    expect(summary.transient).toBe(2); // the timeout throw AND the ambiguous null
    expect(summary.freshUrlObtained).toBe(2);
    expect(summary.markedUnEnrichable).toBe(1); // ONLY the dead row
    expect(summary.recoveryRatePct).toBe(40); // 2/5
    expect(summary.deadRatePct).toBe(20); // 1/5
    // Only the CONFIRMED-dead row got dead-lettered; the timeout AND the
    // ambiguous-null rows were both left recoverable.
    expect(deps.markUnEnrichable).toHaveBeenCalledTimes(1);
    expect(deps.markUnEnrichable).toHaveBeenCalledWith("d1", expect.any(String));
  });
});

describe("runTranscriptBackfill — ASR budget circuit-breaker", () => {
  it("stops early when the ASR budget is exhausted (resumable)", async () => {
    const load = stubLoad([brow("r1"), brow("r2")]);
    const summary = await runTranscriptBackfill({
      loadBatch: load,
      countBacklog: async () => 2,
      recoveryDeps: recoverAllDeps(),
      checkAsrBudget: async () => false,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    expect(summary.stoppedEarly).toBe(true);
    expect(summary.stopReason).toBe("asr-budget-exhausted");
    expect(summary.scanned).toBe(0);
    expect(load).not.toHaveBeenCalled();
  });
});

describe("runTranscriptBackfill — R6 stored-URL no-speech is terminal", () => {
  it("dead-letters a no-speech row whose STORED URL is valid + tallies it (no re-scrape)", async () => {
    const scrape = vi.fn();
    const markUnEnrichable = vi.fn(async () => {});
    const deps: RecoverAndRetryDeps = {
      scrapeInstagramPost: scrape,
      // Stored URL fetches fine, but the clip has NO speech.
      transcribe: vi.fn(
        async (): Promise<TranscriptionOutcome> => ({ status: "empty" }),
      ),
      persistMediaUrl: vi.fn(async () => {}),
      markUnEnrichable,
      hasRapidApiKey: () => true,
      isPermanentScrapeError: () => false,
      logger: SILENT,
    };

    const summary = await runTranscriptBackfill({
      loadBatch: stubLoad([brow("ns1")]),
      countBacklog: async () => 1,
      recoveryDeps: deps,
      checkAsrBudget: OK_BUDGET,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    // Counted in its own bucket + dead-lettered so a later drain skips it.
    expect(summary.storedNoSpeech).toBe(1);
    expect(summary.markedUnEnrichable).toBe(1);
    expect(markUnEnrichable).toHaveBeenCalledWith("ns1", "no-speech-stored-url");
    // No re-scrape for a valid-URL no-speech clip.
    expect(scrape).not.toHaveBeenCalled();
    // Not miscounted as recovered / dead / transient / otherNoTranscript.
    expect(summary.recovered).toBe(0);
    expect(summary.dead).toBe(0);
    expect(summary.transient).toBe(0);
    expect(summary.otherNoTranscript).toBe(0);
  });
});

describe("runTranscriptBackfill — R7 backfill meters its own ASR consumption", () => {
  it("stops the drain when the estimated ASR minutes would exceed the per-run cap", async () => {
    const load = stubLoad([brow("r1"), brow("r2"), brow("r3"), brow("r4")]);
    const reserveAsrMinutes = vi.fn(async () => true);

    const summary = await runTranscriptBackfill({
      loadBatch: load,
      countBacklog: async () => 4,
      recoveryDeps: recoverAllDeps(),
      checkAsrBudget: OK_BUDGET,
      reserveAsrMinutes,
      asrMinutesPerRow: 2,
      // Room for exactly two rows (2 + 2 = 4); the third (→ 6) exceeds the cap.
      maxAsrMinutes: 4,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    expect(summary.scanned).toBe(2);
    expect(summary.estimatedAsrMinutes).toBe(4);
    expect(summary.stoppedEarly).toBe(true);
    expect(summary.stopReason).toBe("asr-run-cap-reached");
    // The run cap rejects the 3rd row BEFORE reserving, so reserve ran twice.
    expect(reserveAsrMinutes).toHaveBeenCalledTimes(2);
    expect(reserveAsrMinutes).toHaveBeenCalledWith(2);
  });

  it("stops the drain when the daily ASR reservation is denied mid-drain", async () => {
    const load = stubLoad([brow("r1"), brow("r2"), brow("r3")]);
    // Allow the first row; deny from the second (daily budget exhausted).
    const reserveAsrMinutes = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValue(false);

    const summary = await runTranscriptBackfill({
      loadBatch: load,
      countBacklog: async () => 3,
      recoveryDeps: recoverAllDeps(),
      checkAsrBudget: OK_BUDGET,
      reserveAsrMinutes,
      asrMinutesPerRow: 2,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    expect(summary.scanned).toBe(1);
    expect(summary.estimatedAsrMinutes).toBe(2);
    expect(summary.stoppedEarly).toBe(true);
    expect(summary.stopReason).toBe("asr-budget-exhausted");
  });

  it("reserves the estimate for EACH processed row (contributes its own consumption)", async () => {
    const reserveAsrMinutes = vi.fn(async () => true);
    const summary = await runTranscriptBackfill({
      loadBatch: stubLoad([brow("r1"), brow("r2"), brow("r3")]),
      countBacklog: async () => 3,
      recoveryDeps: recoverAllDeps(),
      checkAsrBudget: OK_BUDGET,
      reserveAsrMinutes,
      asrMinutesPerRow: 2,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    expect(summary.scanned).toBe(3);
    expect(reserveAsrMinutes).toHaveBeenCalledTimes(3);
    expect(summary.estimatedAsrMinutes).toBe(6);
    expect(summary.stoppedEarly).toBe(false);
  });
});
