/**
 * Contract: when the publish worker finishes a post, it syncs creativePhase to
 * the publish outcome:
 *   - PUBLISHED → POSTED (planner "Posted" section)
 *   - PARTIALLY_PUBLISHED → ERROR (planner "Publish error" section — NOT Posted)
 *
 * FAILED / CANCELLED leave creativePhase untouched.
 *
 * Owner, 2026-10-17: "Once a post has gone up move the post to posted status
 * but dont force to be there". So the write goes through
 * `writeSettledPostStatus`, which moves the phase only on the status
 * TRANSITION (lib/planner/__tests__/publish-creative-phase.test.ts proves the
 * guard). The worker never writes creativePhase itself.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const WORKER_INDEX_PATH = path.resolve(__dirname, "..", "index.ts");

describe("worker publish path — syncs creativePhase to publish outcome", () => {
  const src = readFileSync(WORKER_INDEX_PATH, "utf8");

  it("settles the post status through the transition-guarded helper", () => {
    expect(src).toMatch(/writeSettledPostStatus\(prisma, scheduledPostId, finalStatus\)/);
  });

  it("does not map PARTIALLY_PUBLISHED directly to POSTED", () => {
    expect(src).not.toMatch(
      /PARTIALLY_PUBLISHED[\s\S]{0,120}creativePhase:\s*"POSTED"/,
    );
  });

  it("never writes creativePhase from the publish outcome outside the guard", () => {
    expect(src).not.toMatch(/creativePhase:\s*creativePhaseForPublishOutcome/);
  });
});
