/**
 * Regression guard: the publish worker must NEVER auto-write `creativePhase`.
 *
 * The earlier planner redesign included an auto-sync that flipped
 * `creativePhase` to `POSTED` whenever the worker decided a post was
 * PUBLISHED or PARTIALLY_PUBLISHED. The user explicitly rejected that —
 * `creativePhase` is a USER-CONTROLLED label (a creative-pipeline stage
 * the user moves manually) and the worker is forbidden from writing it.
 *
 * This test asserts the property at the source level: the worker source
 * file must contain ZERO mentions of `creativePhase` in any of its
 * post-publish branches. We grep the worker source rather than booting
 * the full worker because the rule is "the worker has no writes to
 * creativePhase at all" — that's a static-source contract, not a runtime
 * one, and the source check catches every reintroduction immediately
 * regardless of which final-status branch the new code lands in.
 *
 * Covers all four publish outcomes the worker computes:
 *   PUBLISHED, PARTIALLY_PUBLISHED, FAILED, CANCELLED.
 * (If the source contains no `creativePhase` writes at all, none of the
 * four branches can write one.)
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const WORKER_INDEX_PATH = path.resolve(__dirname, "..", "index.ts");

describe("worker publish path — no auto creativePhase writes", () => {
  it("worker/index.ts source contains zero references to creativePhase", () => {
    const src = readFileSync(WORKER_INDEX_PATH, "utf8");
    // A literal substring search is enough — the worker has no legitimate
    // reason to even READ `creativePhase`. Any reintroduction (auto-sync,
    // logging that includes it, even a comment naming it as a "TODO") will
    // surface here.
    expect(src).not.toMatch(/creativePhase/);
  });

  it("publishPostEvent in worker/index.ts is called with status-only payload (no creativePhase)", () => {
    const src = readFileSync(WORKER_INDEX_PATH, "utf8");
    // Find every publishPostEvent call site and assert none of them name
    // creativePhase in the payload. This is a belt-and-suspenders check
    // for the case where someone later imports creativePhase indirectly.
    const calls = src.match(/publishPostEvent\([\s\S]*?\);/g) ?? [];
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call).not.toMatch(/creativePhase/);
    }
  });

  it("scheduledPost.update in worker/index.ts never names creativePhase", () => {
    const src = readFileSync(WORKER_INDEX_PATH, "utf8");
    const updates = src.match(/prisma\.scheduledPost\.update\([\s\S]*?\}\);/g) ?? [];
    expect(updates.length).toBeGreaterThan(0);
    for (const update of updates) {
      expect(update).not.toMatch(/creativePhase/);
    }
  });
});
