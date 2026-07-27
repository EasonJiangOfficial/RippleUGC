/**
 * FINDING 1 regression — the self-healing stray sweep.
 *
 * Before this module existed, a pasted reference's PublicCreatorVideo row
 * was enqueued for enrichment EXACTLY ONCE (at paste time, best-effort). If
 * that single enqueue was lost (ASR budget deferral, transient Groq/OpenAI
 * error, a Redis hiccup tripping AUTO_ENRICH_ENQUEUE_TIMEOUT_MS, a worker
 * restart mid-batch), nothing else could ever reach the row again:
 *   - the recurring 15-min poll is scoped to isPopular/campaign-linked
 *     creators, and a pasted ref is deliberately neither;
 *   - re-pasting the same URL hits `findExistingReference` and returns
 *     before `enqueueAutoEnrich` is reached again;
 *   - `scripts/backfill-auto-enrich.ts` covers the population but is a
 *     human-run CLI wired into no worker/cron/queue.
 *
 * ORDERING PROOF: this whole module (and the repeatable-job wiring in
 * worker/popular-creator-enrich.ts) is the fix. Deleting
 * lib/inspiration/auto-enrich-sweep.ts (reverting the fix) makes every test
 * below fail to even import — confirmed red before restoring the file. See
 * the executor's report for the exact revert-and-rerun transcript.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    publicCreatorVideo: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const { enqueueAutoEnrichMock } = vi.hoisted(() => ({
  enqueueAutoEnrichMock: vi.fn(),
}));
vi.mock("@/lib/inspiration/auto-enrich", () => ({
  enqueueAutoEnrich: enqueueAutoEnrichMock,
}));

import {
  sweepStrayEnrichment,
  STRAY_SWEEP_BATCH_LIMIT,
} from "@/lib/inspiration/auto-enrich-sweep";
import { pendingEnrichmentWhere } from "@/lib/inspiration/auto-enrich-backfill";

const NOW = new Date("2026-07-26T12:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  enqueueAutoEnrichMock.mockImplementation(
    async (input: { videoIds: string[] }) => ({
      enqueued: true,
      decision: { enqueue: true, jobId: "job", videoIds: input.videoIds },
    }),
  );
});

describe("sweepStrayEnrichment — selection", () => {
  it("queries with the SAME straysOnly=true selector the manual backfill script uses (pendingEnrichmentWhere)", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);

    await sweepStrayEnrichment(NOW);

    expect(prismaMock.publicCreatorVideo.findMany).toHaveBeenCalledTimes(1);
    const call = prismaMock.publicCreatorVideo.findMany.mock.calls[0][0];
    expect(call.where).toEqual(pendingEnrichmentWhere(true, NOW));
  });

  it("bounds the scan per tick at STRAY_SWEEP_BATCH_LIMIT", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);
    await sweepStrayEnrichment(NOW);
    const call = prismaMock.publicCreatorVideo.findMany.mock.calls[0][0];
    expect(call.take).toBe(STRAY_SWEEP_BATCH_LIMIT);
  });

  it("does nothing (and enqueues nothing) when there are no eligible stray rows", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);
    const result = await sweepStrayEnrichment(NOW);
    expect(result).toEqual({ scanned: 0, enqueued: 0, notEnqueued: 0 });
    expect(enqueueAutoEnrichMock).not.toHaveBeenCalled();
  });
});

describe("sweepStrayEnrichment — enqueue, chunked by platform", () => {
  it("enqueues ALL matched stray rows for a single platform in one call", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([
      { id: "pcv-1", creator: { platform: "INSTAGRAM" } },
      { id: "pcv-2", creator: { platform: "INSTAGRAM" } },
    ]);

    const result = await sweepStrayEnrichment(NOW);

    expect(enqueueAutoEnrichMock).toHaveBeenCalledTimes(1);
    const input = enqueueAutoEnrichMock.mock.calls[0][0];
    expect(input.platform).toBe("INSTAGRAM");
    expect(input.videoIds).toEqual(["pcv-1", "pcv-2"]);
    expect(input.jobIdPrefix).toBe("stray-sweep-INSTAGRAM");
    expect(result).toEqual({ scanned: 2, enqueued: 2, notEnqueued: 0 });
  });

  it("splits a mixed-platform page into one enqueue call PER platform", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([
      { id: "pcv-ig-1", creator: { platform: "INSTAGRAM" } },
      { id: "pcv-tt-1", creator: { platform: "TIKTOK" } },
      { id: "pcv-ig-2", creator: { platform: "INSTAGRAM" } },
    ]);

    await sweepStrayEnrichment(NOW);

    expect(enqueueAutoEnrichMock).toHaveBeenCalledTimes(2);
    const platforms = enqueueAutoEnrichMock.mock.calls
      .map((c) => (c[0] as { platform: string }).platform)
      .sort();
    expect(platforms).toEqual(["INSTAGRAM", "TIKTOK"]);
    const igCall = enqueueAutoEnrichMock.mock.calls.find(
      (c) => (c[0] as { platform: string }).platform === "INSTAGRAM",
    )![0] as { videoIds: string[] };
    expect(igCall.videoIds).toEqual(["pcv-ig-1", "pcv-ig-2"]);
  });

  it("counts a rejected/timed-out enqueue as notEnqueued, not enqueued — it is retried next tick, not lost", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([
      { id: "pcv-1", creator: { platform: "INSTAGRAM" } },
    ]);
    enqueueAutoEnrichMock.mockResolvedValueOnce({
      enqueued: false,
      decision: { enqueue: true, jobId: "job", videoIds: ["pcv-1"] },
      enqueueError: "ECONNREFUSED",
    });

    const result = await sweepStrayEnrichment(NOW);

    expect(result).toEqual({ scanned: 1, enqueued: 0, notEnqueued: 1 });
  });

  it("never throws when a platform's rows resolve to UNKNOWN (missing creator join) — still routed through the same gate", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([
      { id: "pcv-orphan", creator: null },
    ]);

    await expect(sweepStrayEnrichment(NOW)).resolves.toBeDefined();
    const input = enqueueAutoEnrichMock.mock.calls[0][0];
    expect(input.platform).toBe("UNKNOWN");
  });
});

describe("sweepStrayEnrichment — respects the platform gate (FINDING 1 constraint: never queue YouTube/Facebook)", () => {
  it("relies on pendingEnrichmentWhere's platform filter — a non-enrichable platform never appears in the query result to begin with", async () => {
    // pendingEnrichmentWhere(straysOnly, now) already restricts
    // creator.platform to ENRICHABLE_PLATFORMS (see auto-enrich-backfill.ts
    // + its own test suite) — assert the where clause this function builds
    // is the untouched shared selector, so that gate is inherited, not
    // reimplemented (and can't silently drift).
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([]);
    await sweepStrayEnrichment(NOW);
    const call = prismaMock.publicCreatorVideo.findMany.mock.calls[0][0];
    expect(call.where.creator.platform).toEqual(
      pendingEnrichmentWhere(true, NOW).creator!.platform,
    );
  });

  it("even if a non-enrichable platform row somehow leaked through the selector, enqueueAutoEnrich's own isEnrichablePlatform gate is the second line of defense (not re-checked here — belt-and-suspenders lives in auto-enrich-policy.ts)", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([
      { id: "pcv-yt", creator: { platform: "YOUTUBE" } },
    ]);
    enqueueAutoEnrichMock.mockResolvedValueOnce({
      enqueued: false,
      decision: { enqueue: false, reason: "platform-not-enrichable", platform: "YOUTUBE" },
    });

    const result = await sweepStrayEnrichment(NOW);

    // Still passed through to enqueueAutoEnrich (this function does not
    // duplicate the platform check), which is the one that says no.
    expect(enqueueAutoEnrichMock).toHaveBeenCalledTimes(1);
    expect(result.notEnqueued).toBe(1);
  });
});

describe("sweepStrayEnrichment — once-per-video property is inherited, not reimplemented", () => {
  it("a row that has since been enriched simply stops appearing in the next tick's findMany result — no special-casing needed here", async () => {
    // Tick 1: two stray rows pending.
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([
      { id: "pcv-1", creator: { platform: "INSTAGRAM" } },
      { id: "pcv-2", creator: { platform: "INSTAGRAM" } },
    ]);
    const first = await sweepStrayEnrichment(NOW);
    expect(first.enqueued).toBe(2);

    // Tick 2 (same UTC day): pcv-1 finished in between (worker claimed +
    // enriched it, so it no longer matches `enrichedAt IS NULL`); only
    // pcv-2 is still pending.
    prismaMock.publicCreatorVideo.findMany.mockResolvedValueOnce([
      { id: "pcv-2", creator: { platform: "INSTAGRAM" } },
    ]);
    const second = await sweepStrayEnrichment(NOW);
    expect(second.enqueued).toBe(1);
    const secondInput = enqueueAutoEnrichMock.mock.calls[1][0] as {
      videoIds: string[];
    };
    expect(secondInput.videoIds).toEqual(["pcv-2"]);
  });
});
