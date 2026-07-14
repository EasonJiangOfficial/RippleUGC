/**
 * Worker-seam integration test for #66 (anti-strand hardening, round 2).
 *
 * lib/inspiration/__tests__/enrich-error-classifier.test.ts exercises
 * `classifyEnrichError` as a pure predicate. This file exercises the SEAM
 * where the worker actually CONSUMES that verdict — the strand/retry
 * decision in worker/popular-creator-enrich.ts's outer catch block
 * (mirrored here verbatim, lines ~285-317, minus the unrelated post-mortem
 * #8 `markVideoTerminal` batch-tracking call): a TERMINAL verdict must write
 * `unEnrichable: true` via `prisma.publicCreatorVideo.update`; a TRANSIENT
 * verdict must leave the row alone (no such write) so the next tick retries.
 *
 * The real worker module registers a BullMQ `Worker` at import time (too
 * noisy/heavy for a unit test — see the sibling
 * `popular-creator-enrich.test.ts`'s file-level docstring for the same
 * rationale), so this mirrors the catch block's control flow exactly rather
 * than importing worker/popular-creator-enrich.ts directly. A regression in
 * either the classifier (e.g. losing the 501 carve-out or the Prisma
 * connection-code recognition) or in this consuming logic will flip these
 * assertions.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreatorVideo: {
      update: vi.fn().mockResolvedValue({}),
    },
  },
}));

import { prisma } from "@/lib/prisma";
import { classifyEnrichError } from "@/lib/inspiration/enrich-error-classifier";

/**
 * Verbatim mirror of worker/popular-creator-enrich.ts's outer catch block's
 * classify-and-mark logic (lines ~300-317). Omits the post-mortem #8
 * `markVideoTerminal` call (batch-run bookkeeping, orthogonal to the
 * strand/retry decision under test).
 */
async function simulateWorkerCatch(
  err: unknown,
  videoId: string,
): Promise<void> {
  const verdict = classifyEnrichError(err);
  if (verdict.terminal) {
    await prisma.publicCreatorVideo
      .update({
        where: { id: videoId },
        data: {
          unEnrichable: true,
          unEnrichableReason: verdict.reason.slice(0, 200),
          unEnrichableCheckedAt: new Date(),
        },
      })
      .catch(() => {});
  }
}

describe("worker/popular-creator-enrich.ts catch block — consumes classifyEnrichError (#66 round 2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("a transient Prisma connection error (P1001) from persistScalars/persistEmbedding does NOT strand the row — even with a terminal-decoy message", async () => {
    // The row's own prisma write is what throws in production (persistScalars
    // is a plain prisma.publicCreatorVideo.update; persistEmbedding is a raw
    // $executeRaw) — a P1001 (can't reach database server) is the realistic
    // shape of that failure, not an HTTP provider error.
    //
    // The message deliberately carries a TERMINAL-pattern decoy
    // ("content_policy") so this test can only pass because the P1001 TYPE
    // short-circuits before message matching — a message-classification
    // fallback (e.g. if PRISMA_TRANSIENT_CODES were ever emptied) would flip
    // this to a terminal write instead of silently staying green by
    // coincidence of the conservative default.
    const dbErr = new Prisma.PrismaClientKnownRequestError(
      "content_policy violation while writing — can't reach database server at `db`:`5432`",
      { code: "P1001", clientVersion: "6.19.3" },
    );

    await simulateWorkerCatch(dbErr, "video-transient");

    // No unEnrichable write — the row must stay retryable for the next tick.
    expect(prisma.publicCreatorVideo.update).not.toHaveBeenCalled();
  });

  it("a typed HTTP 501 (Not Implemented) DOES strand the row (writes unEnrichable: true)", async () => {
    const err = Object.assign(new Error("Provider responded 501"), {
      status: 501,
    });

    await simulateWorkerCatch(err, "video-terminal");

    expect(prisma.publicCreatorVideo.update).toHaveBeenCalledWith({
      where: { id: "video-terminal" },
      data: {
        unEnrichable: true,
        unEnrichableReason: "not_implemented",
        unEnrichableCheckedAt: expect.any(Date),
      },
    });
  });

  it("a terminal-decoy error (own status 404, 5xx-shaped .cause) DOES strand the row — the .cause walk must not override the outer verdict", async () => {
    const err = Object.assign(new Error("media unavailable: post deleted"), {
      status: 404,
      cause: { status: 500 },
    });

    await simulateWorkerCatch(err, "video-decoy");

    expect(prisma.publicCreatorVideo.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "video-decoy" },
        data: expect.objectContaining({
          unEnrichable: true,
          unEnrichableReason: "media_unavailable",
        }),
      }),
    );
  });
});
