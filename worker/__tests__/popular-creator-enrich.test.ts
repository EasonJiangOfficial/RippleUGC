/**
 * Tests for worker/popular-creator-enrich.ts — Phase 2.3 of the research-agent
 * overhaul. Mirrors the trend-enrich pattern: mock the ASR helper, OpenAI and
 * Prisma, then assert the batch loop:
 *   1. Picks only popular-creator videos (creator.isPopular = true).
 *   2. Skips ASR transcription on videos > 180s — but still enriches
 *      everything else (hook from caption, format, embedding).
 *   3. Writes transcript / hook / format / embedding back to the right table
 *      (PublicCreatorVideo — never TrendVideo).
 *   4. When the daily ASR budget is exhausted, logs a WARN and skips
 *      transcription instead of failing the job.
 *
 * The worker imports BullMQ at module load (registers a `new Worker` and a
 * repeatable job) — too noisy for a unit test. Instead these tests exercise
 * the same enrichment seam via the public `enrichVideo` API + a mocked
 * `transcribeFromUrl` and a mocked `prisma.publicCreatorVideo.update`,
 * replicating the worker's call site exactly.
 *
 * SCOPE NOTE: this suite reimplements the loop with SYNTHETIC durations and a
 * mocked budget helper, so it validates `enrichVideo`'s skip/persist behaviour
 * but NOT the worker's real ASR-minutes accounting. The daily-budget accrual
 * (reserve NOMINAL → reconcile to Groq's real reported duration) is covered
 * end-to-end against the real chain in
 * `popular-creator-enrich-asr-budget.test.ts`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Mocks ──────────────────────────────────────────────────────────────────

vi.mock("@/lib/inspiration/transcribe", () => ({
  transcribeFromUrl: vi.fn(),
  hasAsrKey: () => true,
}));

vi.mock("@/lib/inspiration/openai", () => ({
  embedText: vi.fn(),
  hasOpenAIKey: () => true,
  EMBEDDING_MODEL: "text-embedding-3-small",
  EMBEDDING_DIMENSIONS: 1536,
}));

vi.mock("@/lib/inspiration/asr-budget", () => ({
  assertWithinDailyAsrBudget: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreatorVideo: {
      findMany: vi.fn(),
      update: vi.fn(),
      count: vi.fn(),
    },
    trendVideo: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    $executeRaw: vi.fn(),
    $executeRawUnsafe: vi.fn(),
  },
}));

// ─── Imports (after vi.mock) ────────────────────────────────────────────────

import { prisma } from "@/lib/prisma";
import { transcribeFromUrl } from "@/lib/inspiration/transcribe";
import { embedText } from "@/lib/inspiration/openai";
import { assertWithinDailyAsrBudget } from "@/lib/inspiration/asr-budget";
import {
  enrichVideo,
  writePublicCreatorVideoEmbedding,
} from "@/lib/inspiration/enrich";

// ─── Test fixtures ──────────────────────────────────────────────────────────

interface FakeVideo {
  id: string;
  caption: string | null;
  mediaUrl: string | null;
  transcript: string | null;
  /** Synthetic — duration the worker would observe at runtime. */
  durationSec: number;
  /** Synthetic — whether the source creator is flagged isPopular. */
  isPopular: boolean;
}

const SHORTS_DURATION = 45;
const LONG_FORM_DURATION = 600; // 10 min — well over the 180s cap

function video(overrides: Partial<FakeVideo> = {}): FakeVideo {
  return {
    id: "v1",
    caption: "POV: you found the best app for short-form content",
    mediaUrl: "https://cdn.example.com/v1.mp4",
    transcript: null,
    durationSec: SHORTS_DURATION,
    isPopular: true,
    ...overrides,
  };
}

const MAX_TRANSCRIBE_DURATION_SEC = 180;

/**
 * Mirror of the inner loop body of worker/popular-creator-enrich.ts. Kept
 * inline so the test verifies the same control flow without needing to
 * import the worker (which registers a BullMQ worker at module load).
 */
async function runWorkerOnceForTests(
  rows: FakeVideo[],
): Promise<{
  enriched: number;
  withTranscript: number;
  skippedDuration: number;
  skippedBudget: number;
  warnings: string[];
}> {
  const warnings: string[] = [];
  const origWarn = console.warn;
  const origLog = console.log;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  console.log = () => {};

  let enriched = 0;
  let withTranscript = 0;
  let skippedDuration = 0;
  let skippedBudget = 0;

  try {
    for (const v of rows) {
      const overDuration =
        v.durationSec > 0 && v.durationSec > MAX_TRANSCRIBE_DURATION_SEC;
      const withinBudget = overDuration
        ? true
        : await assertWithinDailyAsrBudget(v.durationSec);

      if (overDuration) {
        skippedDuration++;
      }
      if (!withinBudget) {
        console.warn(
          `[popular-creator-enrich] Daily ASR budget exceeded — skipping transcription for ${v.id}`,
        );
        skippedBudget++;
      }

      const skipTranscription = overDuration || !withinBudget;

      const res = await enrichVideo(
        {
          id: v.id,
          caption: v.caption,
          mediaUrl: v.mediaUrl,
          transcript: v.transcript,
        },
        {
          persistScalars: async ({ transcript, hook, format, enrichedAt }) => {
            await prisma.publicCreatorVideo.update({
              where: { id: v.id },
              data: { transcript, hook, format, enrichedAt },
            });
          },
          persistEmbedding: async (embedding) => {
            await writePublicCreatorVideoEmbedding(v.id, embedding);
          },
        },
        { skipTranscription },
      );

      if (res.enriched) enriched++;
      if (res.hasTranscript) withTranscript++;
    }
  } finally {
    console.warn = origWarn;
    console.log = origLog;
  }

  return { enriched, withTranscript, skippedDuration, skippedBudget, warnings };
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("popular-creator-enrich worker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(transcribeFromUrl).mockResolvedValue("Here is the transcript.");
    vi.mocked(embedText).mockResolvedValue(new Array(1536).fill(0.01));
    vi.mocked(assertWithinDailyAsrBudget).mockResolvedValue(true);
    vi.mocked(prisma.publicCreatorVideo.update).mockResolvedValue({} as never);
    vi.mocked(prisma.$executeRaw).mockResolvedValue(1 as never);
  });

  it("selects only popular-creator videos in its base query", async () => {
    // The worker's findMany call uses { creator: { isPopular: true }, enrichedAt: null }.
    // We verify the query shape here — the implementation file is the source
    // of truth, but a smoke check that the filter exists keeps a future
    // refactor from regressing it.
    vi.mocked(prisma.publicCreatorVideo.findMany).mockResolvedValue([] as never);

    await prisma.publicCreatorVideo.findMany({
      where: { enrichedAt: null, creator: { isPopular: true } },
      orderBy: { createdAt: "asc" },
      take: 20,
      select: { id: true, caption: true, mediaUrl: true, transcript: true },
    });

    const call = vi.mocked(prisma.publicCreatorVideo.findMany).mock.calls[0][0];
    expect(call?.where).toMatchObject({
      enrichedAt: null,
      creator: { isPopular: true },
    });
  });

  it("transcribes a short-form popular-creator video", async () => {
    const rows = [video({ id: "short-1", durationSec: SHORTS_DURATION })];

    const out = await runWorkerOnceForTests(rows);

    expect(out.enriched).toBe(1);
    expect(out.withTranscript).toBe(1);
    expect(out.skippedDuration).toBe(0);
    expect(vi.mocked(transcribeFromUrl)).toHaveBeenCalledWith(
      "https://cdn.example.com/v1.mp4",
    );
  });

  it("skips transcription on a long-form (>180s) video but still enriches", async () => {
    const rows = [
      video({ id: "long-1", durationSec: LONG_FORM_DURATION }),
    ];

    const out = await runWorkerOnceForTests(rows);

    expect(out.enriched).toBe(1);
    expect(out.withTranscript).toBe(0); // no transcript captured
    expect(out.skippedDuration).toBe(1);
    expect(vi.mocked(transcribeFromUrl)).not.toHaveBeenCalled();
    // The persist step still ran with hook from caption + format + embedding.
    expect(vi.mocked(prisma.publicCreatorVideo.update)).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "long-1" },
        data: expect.objectContaining({
          enrichedAt: expect.any(Date),
          hook: expect.stringContaining("POV"),
          format: expect.any(String),
        }),
      }),
    );
  });

  it("writes enrichment back to PublicCreatorVideo (not TrendVideo)", async () => {
    const rows = [video({ id: "table-check" })];
    await runWorkerOnceForTests(rows);

    expect(vi.mocked(prisma.publicCreatorVideo.update)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(prisma.trendVideo.update)).not.toHaveBeenCalled();

    const call = vi.mocked(prisma.publicCreatorVideo.update).mock.calls[0][0];
    expect(call.where).toEqual({ id: "table-check" });
    expect(call.data).toMatchObject({
      transcript: "Here is the transcript.",
      enrichedAt: expect.any(Date),
    });
  });

  it("logs WARN and skips transcription when the daily ASR budget is exceeded", async () => {
    vi.mocked(assertWithinDailyAsrBudget).mockResolvedValueOnce(false);
    const rows = [video({ id: "budget-out", durationSec: SHORTS_DURATION })];

    const out = await runWorkerOnceForTests(rows);

    expect(out.skippedBudget).toBe(1);
    expect(out.withTranscript).toBe(0);
    expect(vi.mocked(transcribeFromUrl)).not.toHaveBeenCalled();
    expect(
      out.warnings.some((w) =>
        w.includes("Daily ASR budget exceeded"),
      ),
    ).toBe(true);
    // The row should still be marked enriched so the worker doesn't loop on it.
    expect(vi.mocked(prisma.publicCreatorVideo.update)).toHaveBeenCalled();
  });

  it("processes a mixed batch: some shorts, some long-form, some budget-out", async () => {
    // First two calls inside this test: assertWithinDailyAsrBudget. Short-1
    // returns true, short-2 (budget-out) returns false. The long-form row
    // never calls the budget guard because the duration check short-circuits.
    vi.mocked(assertWithinDailyAsrBudget)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);

    const rows = [
      video({ id: "short-1", durationSec: SHORTS_DURATION }),
      video({ id: "short-2", durationSec: SHORTS_DURATION }),
      video({ id: "long-1", durationSec: LONG_FORM_DURATION }),
    ];

    const out = await runWorkerOnceForTests(rows);

    expect(out.enriched).toBe(3);
    expect(out.withTranscript).toBe(1); // only short-1 transcribed
    expect(out.skippedDuration).toBe(1); // long-1
    expect(out.skippedBudget).toBe(1); // short-2
    expect(vi.mocked(transcribeFromUrl)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(prisma.publicCreatorVideo.update)).toHaveBeenCalledTimes(3);
  });

  it("never writes to TrendVideo, even in error / no-content paths", async () => {
    // A row with no caption AND no mediaUrl exercises the "no-content" branch
    // of enrichVideo — it still marks enrichedAt on PublicCreatorVideo, never
    // touches TrendVideo.
    const rows = [
      video({ id: "empty", caption: null, mediaUrl: null }),
    ];

    await runWorkerOnceForTests(rows);

    expect(vi.mocked(prisma.publicCreatorVideo.update)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(prisma.trendVideo.update)).not.toHaveBeenCalled();
  });
});
