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
    const reserveAsrMinutes = vi.fn(async () => ({
      allowed: true,
      release: vi.fn(async () => {}),
    }));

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
      .mockResolvedValueOnce({ allowed: true, release: vi.fn(async () => {}) })
      .mockResolvedValue({ allowed: false, release: vi.fn(async () => {}) });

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

  it("reserves the estimate for EACH processed row that consumes ASR (contributes its own consumption)", async () => {
    const reserveAsrMinutes = vi.fn(async () => ({
      allowed: true,
      release: vi.fn(async () => {}),
    }));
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
    // All three recovered → all consumed real ASR → all reservations retained.
    expect(summary.estimatedAsrMinutes).toBe(6);
    expect(summary.stoppedEarly).toBe(false);
  });
});

describe("runTranscriptBackfill — Finding 1: stored-no-speech dead-letter is DEFERRED to post-settle", () => {
  it("does NOT dead-letter a no-speech row when a downstream enrichVideo step throws transiently (stays retryable)", async () => {
    const markUnEnrichable = vi.fn(async () => {});
    const deps: RecoverAndRetryDeps = {
      scrapeInstagramPost: vi.fn(),
      // Stored URL fetches fine but the clip has NO speech.
      transcribe: vi.fn(
        async (): Promise<TranscriptionOutcome> => ({ status: "empty" }),
      ),
      persistMediaUrl: vi.fn(async () => {}),
      markUnEnrichable,
      hasRapidApiKey: () => true,
      isPermanentScrapeError: () => false,
      logger: SILENT,
    };
    // The scalar persist — a step DOWNSTREAM of the no-speech transcribe inside
    // enrichVideo — throws transiently (a DB/network blip after the caption-
    // derived hook/format were computed). Pre-fix, recoverAwareTranscribe had
    // ALREADY flipped unEnrichable=true mid-flow, stranding the row; the fix
    // defers the mark to AFTER a clean settle, so this throw leaves it retryable.
    vi.mocked(prisma.publicCreatorVideo.update).mockRejectedValue(
      new Error("transient DB write error"),
    );

    const summary = await runTranscriptBackfill({
      loadBatch: stubLoad([brow("ns1")]),
      countBacklog: async () => 1,
      recoveryDeps: deps,
      checkAsrBudget: OK_BUDGET,
      reserveAsrMinutes: async () => ({ allowed: true, release: vi.fn(async () => {}) }),
      asrMinutesPerRow: 2,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    // The load-bearing anti-stranding property: NO dead-letter on a transient
    // downstream failure. The deferred mark runs only after a clean settle.
    expect(markUnEnrichable).not.toHaveBeenCalled();
    expect(summary.markedUnEnrichable).toBe(0);
    // Counted as transient (retryable next drain), not stored-no-speech.
    expect(summary.transient).toBe(1);
    expect(summary.storedNoSpeech).toBe(0);
  });

  it("still dead-letters a no-speech row post-settle when enrichVideo settles cleanly (R6 benefit preserved)", async () => {
    const markUnEnrichable = vi.fn(async () => {});
    const deps: RecoverAndRetryDeps = {
      scrapeInstagramPost: vi.fn(),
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
      reserveAsrMinutes: async () => ({ allowed: true, release: vi.fn(async () => {}) }),
      asrMinutesPerRow: 2,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    // Clean settle → the deferred dead-letter fires so a later drain skips it.
    expect(markUnEnrichable).toHaveBeenCalledTimes(1);
    expect(markUnEnrichable).toHaveBeenCalledWith("ns1", "no-speech-stored-url");
    expect(summary.markedUnEnrichable).toBe(1);
    expect(summary.storedNoSpeech).toBe(1);
  });
});

describe("runTranscriptBackfill — Round 3: recovered-no-speech dead-letter is DEFERRED to post-settle", () => {
  /** Stored URL 403s → re-scrape yields a fresh URL → the retry ASR is silent. */
  function recoveredNoSpeechDeps(
    markUnEnrichable: (id: string, reason: string) => Promise<void>,
  ): RecoverAndRetryDeps {
    return {
      scrapeInstagramPost: vi
        .fn()
        .mockResolvedValue({ mediaUrl: "https://fresh.cdn/v.mp4" }),
      transcribe: vi.fn(async (url?: string | null): Promise<TranscriptionOutcome> =>
        url?.includes("fresh")
          ? { status: "empty" } // fresh URL fetches but the clip is silent
          : { status: "media-unfetchable", message: "403 failed to retrieve media" },
      ),
      persistMediaUrl: vi.fn(async () => {}),
      markUnEnrichable,
      hasRapidApiKey: () => true,
      isPermanentScrapeError: () => false,
      logger: SILENT,
    };
  }

  it("does NOT dead-letter a recovered-no-speech row when a downstream enrichVideo step throws transiently (stays retryable)", async () => {
    const markUnEnrichable = vi.fn(async () => {});
    // persistScalars — a step DOWNSTREAM of the no-speech re-scrape+retry inside
    // enrichVideo — throws transiently (a DB/network blip after the caption-derived
    // hook/format were computed). Pre-fix, recoverAndRetryTranscript had ALREADY
    // flipped unEnrichable=true mid-flow, stranding the row; the fix defers the
    // mark to AFTER a clean settle, so this throw leaves the row retryable.
    vi.mocked(prisma.publicCreatorVideo.update).mockRejectedValue(
      new Error("transient DB write error"),
    );

    const summary = await runTranscriptBackfill({
      loadBatch: stubLoad([brow("rns1")]),
      countBacklog: async () => 1,
      recoveryDeps: recoveredNoSpeechDeps(markUnEnrichable),
      checkAsrBudget: OK_BUDGET,
      reserveAsrMinutes: async () => ({ allowed: true, release: vi.fn(async () => {}) }),
      asrMinutesPerRow: 2,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    // The load-bearing anti-stranding property: NO dead-letter on a transient
    // downstream failure. The deferred mark runs only after a clean settle.
    expect(markUnEnrichable).not.toHaveBeenCalled();
    expect(summary.markedUnEnrichable).toBe(0);
    // Counted as transient (retryable next drain), not recovered-no-speech.
    expect(summary.transient).toBe(1);
    expect(summary.recoveredNoSpeech).toBe(0);
  });

  it("dead-letters a recovered-no-speech row post-settle when enrichVideo settles cleanly, and ONLY after persistScalars (R6 benefit preserved)", async () => {
    const markUnEnrichable = vi.fn(async () => {});

    const summary = await runTranscriptBackfill({
      loadBatch: stubLoad([brow("rns1")]),
      countBacklog: async () => 1,
      recoveryDeps: recoveredNoSpeechDeps(markUnEnrichable),
      checkAsrBudget: OK_BUDGET,
      reserveAsrMinutes: async () => ({ allowed: true, release: vi.fn(async () => {}) }),
      asrMinutesPerRow: 2,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    // Clean settle → the deferred dead-letter fires so a later drain (which filters
    // unEnrichable:false) skips this silent clip: R6's "not re-transcribed every
    // drain" benefit, achieved WITHOUT the mid-flow strand risk. Reason is the
    // re-scrape variant, distinguishing it from the stored-no-speech reason.
    expect(markUnEnrichable).toHaveBeenCalledTimes(1);
    expect(markUnEnrichable).toHaveBeenCalledWith("rns1", "no-speech-after-rescrape");
    expect(summary.markedUnEnrichable).toBe(1);
    expect(summary.recoveredNoSpeech).toBe(1);

    // Mutation-smoke discriminator: the mark must land AFTER persistScalars (the
    // only prisma.update on this path — persistMediaUrl + markUnEnrichable are
    // injected mocks, embedding is skipped), proving it is POST-settle, not
    // mid-flow. Pre-fix (mid-flow mark, during transcribe) this order is reversed.
    const scalarOrder = vi.mocked(prisma.publicCreatorVideo.update).mock
      .invocationCallOrder[0];
    const markOrder = markUnEnrichable.mock.invocationCallOrder[0];
    expect(markOrder).toBeGreaterThan(scalarOrder);
  });
});

describe("runTranscriptBackfill — Finding 2: refunds reserved minutes for non-consuming rows", () => {
  it("releases the reservation for a non-consuming (dead) row but keeps it for a recovered one", async () => {
    const releases: Array<ReturnType<typeof vi.fn>> = [];
    const reserveAsrMinutes = vi.fn(async () => {
      const release = vi.fn(async () => {});
      releases.push(release);
      return { allowed: true, release };
    });

    const deps: RecoverAndRetryDeps = {
      transcribe: vi.fn(async (url?: string | null): Promise<TranscriptionOutcome> =>
        url?.includes("fresh")
          ? { status: "ok", transcript: "T" }
          : { status: "media-unfetchable", message: "403 failed to retrieve media" },
      ),
      scrapeInstagramPost: vi.fn(async (postUrl: string) => {
        if (postUrl.includes("dead")) throw new Error("404 not found"); // → dead
        return { mediaUrl: "https://fresh.cdn/v.mp4" }; // → recovered
      }),
      persistMediaUrl: vi.fn(async () => {}),
      markUnEnrichable: vi.fn(async () => {}),
      hasRapidApiKey: () => true,
      isPermanentScrapeError: (err: unknown) =>
        /404|not[- ]found/i.test(err instanceof Error ? err.message : String(err)),
      logger: SILENT,
    };

    const summary = await runTranscriptBackfill({
      loadBatch: stubLoad([
        brow("r1"),
        brow("d1", { postUrl: "https://www.instagram.com/reel/dead-d1/" }),
      ]),
      countBacklog: async () => 2,
      recoveryDeps: deps,
      checkAsrBudget: OK_BUDGET,
      reserveAsrMinutes,
      asrMinutesPerRow: 2,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    expect(summary.scanned).toBe(2);
    expect(summary.recovered).toBe(1);
    expect(summary.dead).toBe(1);
    // One reservation booked per scanned row.
    expect(reserveAsrMinutes).toHaveBeenCalledTimes(2);
    expect(releases).toHaveLength(2);
    // The RECOVERED row (real ASR) keeps its reservation…
    expect(releases[0]).not.toHaveBeenCalled();
    // …the DEAD row (Groq never processed audio) refunds it.
    expect(releases[1]).toHaveBeenCalledTimes(1);
    // Retained estimate reflects ONLY the row that actually consumed ASR — the
    // shared daily counter is no longer over-booked by the non-consuming row.
    expect(summary.estimatedAsrMinutes).toBe(2);
  });

  it("KEEPS the reservation for a stored-no-speech row (Groq processed audio → real ASR)", async () => {
    const release = vi.fn(async () => {});
    const reserveAsrMinutes = vi.fn(async () => ({ allowed: true, release }));
    const deps: RecoverAndRetryDeps = {
      scrapeInstagramPost: vi.fn(),
      transcribe: vi.fn(
        async (): Promise<TranscriptionOutcome> => ({ status: "empty" }),
      ),
      persistMediaUrl: vi.fn(async () => {}),
      markUnEnrichable: vi.fn(async () => {}),
      hasRapidApiKey: () => true,
      isPermanentScrapeError: () => false,
      logger: SILENT,
    };

    const summary = await runTranscriptBackfill({
      loadBatch: stubLoad([brow("ns1")]),
      countBacklog: async () => 1,
      recoveryDeps: deps,
      checkAsrBudget: OK_BUDGET,
      reserveAsrMinutes,
      asrMinutesPerRow: 2,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    expect(summary.storedNoSpeech).toBe(1);
    // A silent clip still PROCESSED audio → billable ASR → reservation retained.
    expect(release).not.toHaveBeenCalled();
    expect(summary.estimatedAsrMinutes).toBe(2);
  });

  it("releases the reservation for a cache-hit row (no ASR performed at all)", async () => {
    // A cross-table cached-transcript hit short-circuits enrichVideo BEFORE any
    // transcription — it consumes zero ASR and must refund its reservation.
    const { lookupCachedEnrichment } = await import(
      "@/lib/inspiration/transcript-cache"
    );
    vi.mocked(lookupCachedEnrichment).mockResolvedValueOnce({
      transcript: "CACHED",
      hook: "hook",
      format: "Storytime",
      embedding: null,
      source: "TrendVideo",
    } as never);

    const release = vi.fn(async () => {});
    const reserveAsrMinutes = vi.fn(async () => ({ allowed: true, release }));

    const summary = await runTranscriptBackfill({
      loadBatch: stubLoad([brow("c1")]),
      countBacklog: async () => 1,
      recoveryDeps: recoverAllDeps(),
      checkAsrBudget: OK_BUDGET,
      reserveAsrMinutes,
      asrMinutesPerRow: 2,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    expect(summary.cacheHits).toBe(1);
    expect(release).toHaveBeenCalledTimes(1);
    expect(summary.estimatedAsrMinutes).toBe(0);
  });
});

describe("runTranscriptBackfill — task #63: reconciles the reservation to Groq's real reported duration", () => {
  it("reconciles a transcribed row to Groq's duration and refunds a non-consuming row", async () => {
    // Per-row reservation handles captured so we can assert each independently.
    const reconciles: Array<ReturnType<typeof vi.fn>> = [];
    const releases: Array<ReturnType<typeof vi.fn>> = [];
    const reserveAsrMinutes = vi.fn(async () => {
      const reconcile = vi.fn(async () => {});
      const release = vi.fn(async () => {});
      reconciles.push(reconcile);
      releases.push(release);
      return { allowed: true, release, reconcile };
    });

    // Row a1 transcribes on the STORED url and Groq reports 90s of audio; row b2
    // hits a rate-limit — no transcript, no ASR consumed.
    const transcribe = vi.fn(
      async (url?: string | null): Promise<TranscriptionOutcome> =>
        url?.includes("a1")
          ? { status: "ok", transcript: "T-real", durationSec: 90 }
          : { status: "error", message: "429 rate limit" },
    );

    const summary = await runTranscriptBackfill({
      loadBatch: stubLoad([brow("a1"), brow("b2")]),
      countBacklog: async () => 2,
      recoveryDeps: recoverAllDeps({ transcribe }),
      checkAsrBudget: OK_BUDGET,
      reserveAsrMinutes,
      asrMinutesPerRow: 2,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    expect(summary.scanned).toBe(2);
    expect(reserveAsrMinutes).toHaveBeenCalledTimes(2);
    // Row a1 stored URL transcribed directly (no re-scrape).
    expect(summary.storedUrlWorked).toBe(1);

    // Row a1 consumed real ASR → reconciled to Groq's 90s (NOT the flat 2-min
    // estimate, NOT 0), and NOT released.
    expect(reconciles[0]).toHaveBeenCalledTimes(1);
    expect(reconciles[0]).toHaveBeenCalledWith(90);
    expect(releases[0]).not.toHaveBeenCalled();

    // Row b2 consumed nothing → released, NEVER reconciled.
    expect(releases[1]).toHaveBeenCalledTimes(1);
    expect(reconciles[1]).not.toHaveBeenCalled();
  });

  it("keeps the conservative estimate (no reconcile) for a consuming row Groq reported no duration for", async () => {
    const reconcile = vi.fn(async () => {});
    const release = vi.fn(async () => {});
    const reserveAsrMinutes = vi.fn(async () => ({
      allowed: true,
      release,
      reconcile,
    }));

    // Transcribes, but the outcome carries NO durationSec (Groq omitted it).
    const transcribe = vi.fn(
      async (): Promise<TranscriptionOutcome> => ({
        status: "ok",
        transcript: "T-no-duration",
      }),
    );

    const summary = await runTranscriptBackfill({
      loadBatch: stubLoad([brow("n1")]),
      countBacklog: async () => 1,
      recoveryDeps: recoverAllDeps({ transcribe }),
      checkAsrBudget: OK_BUDGET,
      reserveAsrMinutes,
      asrMinutesPerRow: 2,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    expect(summary.storedUrlWorked).toBe(1);
    // Consumed ASR, but no reported duration → keep the estimate: neither
    // reconciled nor released, and the run tally stays at the estimate.
    expect(reconcile).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    expect(summary.estimatedAsrMinutes).toBe(2);
  });
});

describe("runTranscriptBackfill — dead-branch fix: dead-letter is DEFERRED to post-settle", () => {
  /** Stored URL 403s → re-scrape throws a CONFIRMED-permanent 404 → `dead`. */
  function deadDeps(
    markUnEnrichable: (id: string, reason: string) => Promise<void>,
  ): RecoverAndRetryDeps {
    return {
      scrapeInstagramPost: vi.fn().mockRejectedValue(new Error("404 not found")),
      transcribe: vi.fn(
        async (): Promise<TranscriptionOutcome> => ({
          status: "media-unfetchable",
          message: "403 failed to retrieve media",
        }),
      ),
      persistMediaUrl: vi.fn(async () => {}),
      markUnEnrichable,
      hasRapidApiKey: () => true,
      isPermanentScrapeError: (err: unknown) =>
        /404|not[- ]found/i.test(err instanceof Error ? err.message : String(err)),
      logger: SILENT,
    };
  }

  it("dead-letters a dead row post-settle, and ONLY after persistScalars (no mid-flow mark)", async () => {
    const markUnEnrichable = vi.fn(async () => {});

    const summary = await runTranscriptBackfill({
      loadBatch: stubLoad([brow("d1")]),
      countBacklog: async () => 1,
      recoveryDeps: deadDeps(markUnEnrichable),
      checkAsrBudget: OK_BUDGET,
      reserveAsrMinutes: async () => ({ allowed: true, release: vi.fn(async () => {}) }),
      asrMinutesPerRow: 2,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    // Clean settle → the deferred dead-letter fires so a later drain (which
    // re-selects on transcript IS NULL) stops re-scraping the 404 post every drain.
    expect(markUnEnrichable).toHaveBeenCalledTimes(1);
    expect(markUnEnrichable).toHaveBeenCalledWith("d1", "post-deleted-or-unavailable");
    expect(summary.dead).toBe(1);
    // Counted exactly ONCE (post-settle), never double-counted with tallyRow.
    expect(summary.markedUnEnrichable).toBe(1);

    // Mutation-smoke discriminator: the mark must land AFTER persistScalars (the
    // only prisma.update on this path — persistMediaUrl is not called for a dead
    // row, markUnEnrichable is an injected mock, embedding is skipped), proving it
    // is POST-settle, not mid-flow. Pre-fix (mid-flow mark during transcribe) this
    // order is reversed.
    const scalarOrder = vi.mocked(prisma.publicCreatorVideo.update).mock
      .invocationCallOrder[0];
    const markOrder = markUnEnrichable.mock.invocationCallOrder[0];
    expect(markOrder).toBeGreaterThan(scalarOrder);
  });

  it("does NOT dead-letter a dead row when a downstream enrichVideo step throws transiently (stays retryable)", async () => {
    const markUnEnrichable = vi.fn(async () => {});
    // persistScalars — the settle step DOWNSTREAM of the dead decision inside
    // enrichVideo (caption-derived hook/format already computed) — throws
    // transiently. Pre-fix, recoverAndRetryTranscript had ALREADY flipped
    // unEnrichable=true mid-flow, stranding a row whose metadata is intact; the
    // fix defers the mark to AFTER a clean settle, so this throw leaves the row
    // retryable (unEnrichable=false → re-selected next drain).
    vi.mocked(prisma.publicCreatorVideo.update).mockRejectedValue(
      new Error("transient DB write error"),
    );

    const summary = await runTranscriptBackfill({
      loadBatch: stubLoad([brow("d1")]),
      countBacklog: async () => 1,
      recoveryDeps: deadDeps(markUnEnrichable),
      checkAsrBudget: OK_BUDGET,
      reserveAsrMinutes: async () => ({ allowed: true, release: vi.fn(async () => {}) }),
      asrMinutesPerRow: 2,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    // The load-bearing anti-stranding property: NO dead-letter on a transient
    // downstream failure. The deferred mark runs only after a clean settle.
    expect(markUnEnrichable).not.toHaveBeenCalled();
    expect(summary.markedUnEnrichable).toBe(0);
    // Counted as transient (retryable next drain), not dead.
    expect(summary.transient).toBe(1);
    expect(summary.dead).toBe(0);
  });
});

describe("runTranscriptBackfill — still-unfetchable stays retryable (ambiguous, never dead-lettered)", () => {
  /** Stored URL 403s → re-scrape yields a FRESH URL → the retry STILL 403s. */
  function stillUnfetchableDeps(
    markUnEnrichable: (id: string, reason: string) => Promise<void>,
  ): RecoverAndRetryDeps {
    return {
      scrapeInstagramPost: vi
        .fn()
        .mockResolvedValue({ mediaUrl: "https://fresh.cdn/v.mp4" }),
      transcribe: vi.fn(
        async (): Promise<TranscriptionOutcome> => ({
          status: "media-unfetchable",
          message: "403 failed to retrieve media",
        }),
      ),
      persistMediaUrl: vi.fn(async () => {}),
      markUnEnrichable,
      hasRapidApiKey: () => true,
      isPermanentScrapeError: () => false,
      logger: SILENT,
    };
  }

  it("clean settle → counted stillUnfetchable, NEVER dead-lettered (stays retryable next drain)", async () => {
    const markUnEnrichable = vi.fn(async () => {});

    const summary = await runTranscriptBackfill({
      loadBatch: stubLoad([brow("su1")]),
      countBacklog: async () => 1,
      recoveryDeps: stillUnfetchableDeps(markUnEnrichable),
      checkAsrBudget: OK_BUDGET,
      reserveAsrMinutes: async () => ({ allowed: true, release: vi.fn(async () => {}) }),
      asrMinutesPerRow: 2,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    expect(summary.stillUnfetchable).toBe(1);
    // A fresh URL WAS obtained (the post exists) — reflected in freshUrlObtained.
    expect(summary.freshUrlObtained).toBe(1);
    // A fresh URL Groq still can't fetch is AMBIGUOUS → NEVER dead-lettered
    // (unlike `dead`), so the row stays retryable on a later drain.
    expect(markUnEnrichable).not.toHaveBeenCalled();
    expect(summary.markedUnEnrichable).toBe(0);
    expect(summary.dead).toBe(0);
    expect(summary.recovered).toBe(0);
  });

  it("transient downstream throw → still NOT dead-lettered, counted transient (no strand)", async () => {
    const markUnEnrichable = vi.fn(async () => {});
    vi.mocked(prisma.publicCreatorVideo.update).mockRejectedValue(
      new Error("transient DB write error"),
    );

    const summary = await runTranscriptBackfill({
      loadBatch: stubLoad([brow("su1")]),
      countBacklog: async () => 1,
      recoveryDeps: stillUnfetchableDeps(markUnEnrichable),
      checkAsrBudget: OK_BUDGET,
      reserveAsrMinutes: async () => ({ allowed: true, release: vi.fn(async () => {}) }),
      asrMinutesPerRow: 2,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    // Never marked either way — no mid-flow write, no deferred mark. A downstream
    // transient throw simply leaves the row retryable (counted transient).
    expect(markUnEnrichable).not.toHaveBeenCalled();
    expect(summary.markedUnEnrichable).toBe(0);
    expect(summary.transient).toBe(1);
    expect(summary.stillUnfetchable).toBe(0);
  });
});

describe("runTranscriptBackfill — F5: settles from the ASR-event sentinel, not the row outcome", () => {
  /** Reservation factory capturing per-row reconcile/release spies. */
  function meteredReservations() {
    const reconciles: Array<ReturnType<typeof vi.fn>> = [];
    const releases: Array<ReturnType<typeof vi.fn>> = [];
    const reserveAsrMinutes = vi.fn(async () => {
      const reconcile = vi.fn(async () => {});
      const release = vi.fn(async () => {});
      reconciles.push(reconcile);
      releases.push(release);
      return { allowed: true, release, reconcile };
    });
    return { reserveAsrMinutes, reconciles, releases };
  }

  it("(b) ASR SUCCEEDED then a downstream persist THROWS → RECONCILES to the captured duration (never wrongly refunds real minutes)", async () => {
    // The F5 fix: the sentinel is captured DURING transcribe, before the
    // throwable persist. Pre-fix, `consumedAsr` was derived only AFTER
    // enrichVideo returned, so a persist throw made it read false → the row's
    // real 90s were wrongly REFUNDED. Now they reconcile.
    const { reserveAsrMinutes, reconciles, releases } = meteredReservations();
    // Stored URL transcribes with a real duration (no re-scrape needed)…
    const transcribe = vi.fn(
      async (): Promise<TranscriptionOutcome> => ({
        status: "ok",
        transcript: "T-real",
        durationSec: 90,
      }),
    );
    // …but the scalar persist (the ONLY prisma.update on this path) throws.
    vi.mocked(prisma.publicCreatorVideo.update).mockRejectedValue(
      new Error("transient DB write error"),
    );

    const summary = await runTranscriptBackfill({
      loadBatch: stubLoad([brow("a1")]),
      countBacklog: async () => 1,
      recoveryDeps: recoverAllDeps({ transcribe }),
      checkAsrBudget: OK_BUDGET,
      reserveAsrMinutes,
      asrMinutesPerRow: 2,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    // The row is counted transient (it threw) — but the ASR minutes it really
    // spent are reconciled from the sentinel, NOT released.
    expect(summary.transient).toBe(1);
    expect(reconciles[0]).toHaveBeenCalledTimes(1);
    expect(reconciles[0]).toHaveBeenCalledWith(90);
    expect(releases[0]).not.toHaveBeenCalled();
    // Estimate retained (reconcile path leaves the run tally at the estimate).
    expect(summary.estimatedAsrMinutes).toBe(2);
  });

  it("(c) SILENT ASR processed (empty) then a downstream persist THROWS → reconciles the reported duration, still no refund", async () => {
    const { reserveAsrMinutes, reconciles, releases } = meteredReservations();
    // Silent clip on the stored URL, Groq reports 55s → onAsrDuration(55).
    const transcribe = vi.fn(
      async (): Promise<TranscriptionOutcome> => ({ status: "empty", durationSec: 55 }),
    );
    vi.mocked(prisma.publicCreatorVideo.update).mockRejectedValue(
      new Error("transient DB write error"),
    );

    const summary = await runTranscriptBackfill({
      loadBatch: stubLoad([brow("s1")]),
      countBacklog: async () => 1,
      recoveryDeps: recoverAllDeps({ transcribe }),
      checkAsrBudget: OK_BUDGET,
      reserveAsrMinutes,
      asrMinutesPerRow: 2,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    expect(summary.transient).toBe(1);
    // Real audio was processed (silent) → reconcile, never refund.
    expect(reconciles[0]).toHaveBeenCalledWith(55);
    expect(releases[0]).not.toHaveBeenCalled();
  });

  it("(c') SILENT ASR with UNKNOWN length then a downstream persist THROWS → KEEPS the estimate (no reconcile, no refund)", async () => {
    const { reserveAsrMinutes, reconciles, releases } = meteredReservations();
    const transcribe = vi.fn(
      async (): Promise<TranscriptionOutcome> => ({ status: "empty" }), // no durationSec
    );
    vi.mocked(prisma.publicCreatorVideo.update).mockRejectedValue(
      new Error("transient DB write error"),
    );

    const summary = await runTranscriptBackfill({
      loadBatch: stubLoad([brow("s2")]),
      countBacklog: async () => 1,
      recoveryDeps: recoverAllDeps({ transcribe }),
      checkAsrBudget: OK_BUDGET,
      reserveAsrMinutes,
      asrMinutesPerRow: 2,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    expect(summary.transient).toBe(1);
    // Processed audio of unknown length → keep the estimate: neither reconciled
    // (no real figure) nor released (it WAS processed).
    expect(reconciles[0]).not.toHaveBeenCalled();
    expect(releases[0]).not.toHaveBeenCalled();
    expect(summary.estimatedAsrMinutes).toBe(2);
  });

  it("(a) a PRE-ASR failure (Groq never processed audio) still RELEASES", async () => {
    const { reserveAsrMinutes, reconciles, releases } = meteredReservations();
    // Stored URL 403s → re-scrape yields a fresh URL → retry STILL 403s: Groq
    // never got the bytes, so no ASR event ever fires.
    const deps: RecoverAndRetryDeps = {
      scrapeInstagramPost: vi.fn().mockResolvedValue({ mediaUrl: "https://fresh.cdn/v.mp4" }),
      transcribe: vi.fn(
        async (): Promise<TranscriptionOutcome> => ({
          status: "media-unfetchable",
          message: "403 failed to retrieve media",
        }),
      ),
      persistMediaUrl: vi.fn(async () => {}),
      markUnEnrichable: vi.fn(async () => {}),
      hasRapidApiKey: () => true,
      isPermanentScrapeError: () => false,
      logger: SILENT,
    };

    const summary = await runTranscriptBackfill({
      loadBatch: stubLoad([brow("u1")]),
      countBacklog: async () => 1,
      recoveryDeps: deps,
      checkAsrBudget: OK_BUDGET,
      reserveAsrMinutes,
      asrMinutesPerRow: 2,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    expect(summary.stillUnfetchable).toBe(1);
    // No ASR event → refund, and NEVER reconcile.
    expect(releases[0]).toHaveBeenCalledTimes(1);
    expect(reconciles[0]).not.toHaveBeenCalled();
    expect(summary.estimatedAsrMinutes).toBe(0);
  });

  it("(d) settles EXACTLY ONCE per row — never double-settles (reconcile XOR release, each ≤ 1)", async () => {
    const { reserveAsrMinutes, reconciles, releases } = meteredReservations();
    // Two rows: one transcribes (reconcile), one is a pre-ASR error (release).
    const transcribe = vi.fn(
      async (url?: string | null): Promise<TranscriptionOutcome> =>
        url?.includes("ok1")
          ? { status: "ok", transcript: "T", durationSec: 12 }
          : { status: "error", message: "429 rate limit" },
    );

    await runTranscriptBackfill({
      loadBatch: stubLoad([brow("ok1"), brow("err2")]),
      countBacklog: async () => 2,
      recoveryDeps: recoverAllDeps({ transcribe }),
      checkAsrBudget: OK_BUDGET,
      reserveAsrMinutes,
      asrMinutesPerRow: 2,
      sleep: NO_SLEEP,
      logger: SILENT,
    });

    // Row 0 (transcribed): reconciled once, released zero times.
    expect(reconciles[0]).toHaveBeenCalledTimes(1);
    expect(releases[0]).not.toHaveBeenCalled();
    // Row 1 (pre-ASR error): released once, reconciled zero times.
    expect(releases[1]).toHaveBeenCalledTimes(1);
    expect(reconciles[1]).not.toHaveBeenCalled();
  });
});
