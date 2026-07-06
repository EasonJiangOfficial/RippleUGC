/**
 * Contract: when the publish worker finishes a post, it syncs creativePhase to
 * the publish outcome:
 *   - PUBLISHED → POSTED (planner "Posted" section)
 *   - PARTIALLY_PUBLISHED → ERROR (planner "Publish error" section — NOT Posted)
 *
 * FAILED / CANCELLED leave creativePhase untouched.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const WORKER_INDEX_PATH = path.resolve(__dirname, "..", "index.ts");

describe("worker publish path — syncs creativePhase to publish outcome", () => {
  const src = readFileSync(WORKER_INDEX_PATH, "utf8");

  it("uses creativePhaseForPublishOutcome helper", () => {
    expect(src).toContain("creativePhaseForPublishOutcome");
  });

  it("does not map PARTIALLY_PUBLISHED directly to POSTED", () => {
    expect(src).not.toMatch(
      /PARTIALLY_PUBLISHED[\s\S]{0,120}creativePhase:\s*"POSTED"/,
    );
  });

  it("guards creativePhase writes behind creativePhaseForPublishOutcome", () => {
    const writes = src.match(/creativePhase:\s*creativePhaseForPublishOutcome/g) ?? [];
    expect(writes.length).toBeGreaterThanOrEqual(2);
  });
});
