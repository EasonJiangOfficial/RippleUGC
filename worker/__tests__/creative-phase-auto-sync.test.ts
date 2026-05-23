/**
 * Tests for the worker's auto-sync of `creativePhase` to POSTED on
 * successful publish.
 *
 * Mirrors the conditional inside worker/index.ts: when the worker flips
 * scheduledPost.status to PUBLISHED or PARTIALLY_PUBLISHED it ALSO writes
 * creativePhase=POSTED in the SAME prisma.scheduledPost.update so the
 * planner reflects the live state without a manual click.
 *
 * The test mirrors the helper-style of worker-guards.test.ts (no live
 * Prisma — we exercise the pure conditional that drives the update
 * payload).
 */
import { describe, it, expect } from "vitest";

type FinalStatus = "PUBLISHED" | "PARTIALLY_PUBLISHED" | "FAILED" | "CANCELLED";

/**
 * Mirrors worker/index.ts lines around the post-publish update:
 *
 *   const phaseSync =
 *     finalStatus === "PUBLISHED" || finalStatus === "PARTIALLY_PUBLISHED"
 *       ? { creativePhase: "POSTED" as const }
 *       : {};
 */
function phaseSyncForFinalStatus(
  finalStatus: FinalStatus,
): { creativePhase?: "POSTED" } {
  if (finalStatus === "PUBLISHED" || finalStatus === "PARTIALLY_PUBLISHED") {
    return { creativePhase: "POSTED" };
  }
  return {};
}

describe("Worker — creativePhase auto-sync", () => {
  it("PUBLISHED -> creativePhase=POSTED in the same update payload", () => {
    expect(phaseSyncForFinalStatus("PUBLISHED")).toEqual({
      creativePhase: "POSTED",
    });
  });

  it("PARTIALLY_PUBLISHED -> creativePhase=POSTED (some targets live)", () => {
    expect(phaseSyncForFinalStatus("PARTIALLY_PUBLISHED")).toEqual({
      creativePhase: "POSTED",
    });
  });

  it("FAILED -> phase untouched (creator may still iterate, don't move backwards)", () => {
    expect(phaseSyncForFinalStatus("FAILED")).toEqual({});
  });

  it("CANCELLED -> phase untouched (creator may still iterate)", () => {
    expect(phaseSyncForFinalStatus("CANCELLED")).toEqual({});
  });
});

/**
 * Mirrors the publishPostEvent fan-out in worker/index.ts:
 *   publishPostEvent(scheduledPostId, {
 *     status: finalStatus,
 *     ...(phaseSync.creativePhase ? { creativePhase: phaseSync.creativePhase } : {}),
 *   });
 */
function ssePayloadForFinalStatus(
  finalStatus: FinalStatus,
): { status: FinalStatus; creativePhase?: "POSTED" } {
  const phaseSync = phaseSyncForFinalStatus(finalStatus);
  return {
    status: finalStatus,
    ...(phaseSync.creativePhase ? { creativePhase: phaseSync.creativePhase } : {}),
  };
}

describe("Worker — SSE event payload", () => {
  it("PUBLISHED carries creativePhase=POSTED", () => {
    expect(ssePayloadForFinalStatus("PUBLISHED")).toEqual({
      status: "PUBLISHED",
      creativePhase: "POSTED",
    });
  });

  it("FAILED carries status only, no creativePhase", () => {
    expect(ssePayloadForFinalStatus("FAILED")).toEqual({ status: "FAILED" });
  });
});
