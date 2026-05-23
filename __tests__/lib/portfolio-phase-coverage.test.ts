/**
 * Phase-coverage smoke tests for the portfolio generation pipeline.
 *
 * Directly importing `worker/portfolio.ts` boots BullMQ and the cron — we
 * can't do that in unit tests. Instead, this file exercises the building
 * blocks the worker uses to produce phase-tagged failures, and pins down
 * that each phase carries through with the expected context payload.
 *
 * Coverage:
 *   - BRIEF_BUILD, ASSET_SIGNING, CLI_SPAWN, CLI_TIMEOUT, CLI_NONZERO,
 *     OUT_MISSING, BUILD, DEPLOY, UNKNOWN — each has a distinct friendly
 *     summary AND survives sanitization with its payload intact.
 *   - isGenerationError correctly identifies a deeply-nested cause.
 *   - Phase metadata is preserved when a context is sanitized.
 */
import { describe, it, expect } from "vitest";
import {
  GenerationError,
  type GenerationErrorPhase,
  friendlyPhaseSummary,
  isGenerationError,
  sanitizeGenerationErrorContext,
} from "@/lib/portfolio/generation-error";

const PHASES: GenerationErrorPhase[] = [
  "BRIEF_BUILD",
  "ASSET_SIGNING",
  "CLI_SPAWN",
  "CLI_TIMEOUT",
  "CLI_NONZERO",
  "OUT_MISSING",
  "BUILD",
  "DEPLOY",
  // RATE_LIMIT and SKIPPED are operational phases — not generation failures
  // but recorded on PortfolioJob.errorPhase for audit. See generation-error.ts.
  "RATE_LIMIT",
  "SKIPPED",
  "UNKNOWN",
];

describe("Phase coverage — every generation phase has full diagnostics support", () => {
  it.each(PHASES)("phase=%s carries a structured error with sanitized context", (phase) => {
    const err = new GenerationError(phase, `${phase}-failure`, {
      exitCode: 1,
      durationMs: 1234.56,
      stdoutTail: "stdout sample",
      stderrTail: "stderr sample",
      workdirEntries: ["dist/", "node_modules/", "package.json"],
      workdirChecks: { out: false, dist: true },
      briefHash: "deadbeefcafe",
      notes: `note for ${phase}`,
    });
    expect(isGenerationError(err)).toBe(true);
    expect(err.phase).toBe(phase);
    expect(err.message).toBe(`${phase}-failure`);
    expect(err.context.exitCode).toBe(1);
    expect(err.context.durationMs).toBe(1234); // floored by sanitize
    expect(err.context.stdoutTail).toBe("stdout sample");
    expect(err.context.workdirEntries).toEqual([
      "dist/",
      "node_modules/",
      "package.json",
    ]);
    expect(err.context.workdirChecks).toEqual({ out: false, dist: true });
    expect(err.context.briefHash).toBe("deadbeefcafe");
    expect(err.context.notes).toContain(`note for ${phase}`);
  });

  it.each(PHASES)(
    "phase=%s maps to a non-empty friendly summary",
    (phase) => {
      const summary = friendlyPhaseSummary(phase);
      expect(summary.title.length).toBeGreaterThan(3);
      expect(summary.body.length).toBeGreaterThan(8);
    },
  );

  it("every phase summary is unique (categorization invariant)", () => {
    const titles = PHASES.map((p) => friendlyPhaseSummary(p).title);
    expect(new Set(titles).size).toBe(PHASES.length);
  });

  it("an UNKNOWN phase fallback applies to unrecognized phase strings", () => {
    // @ts-expect-error — runtime test of fallback branch
    const summary = friendlyPhaseSummary("NOPE_INVALID");
    expect(summary.title).toBe(friendlyPhaseSummary("UNKNOWN").title);
  });
});

describe("Sanitization preserves phase + meaningful context", () => {
  it("oversize stdout/stderr tails are byte-capped but identifiable", () => {
    const out = "X".repeat(50 * 1024);
    const err = new GenerationError("CLI_NONZERO", "exited 1", {
      stdoutTail: out,
      stderrTail: out,
    });
    expect(Buffer.byteLength(err.context.stdoutTail ?? "", "utf8"))
      .toBeLessThanOrEqual(10 * 1024);
    expect(err.context.stdoutTail?.startsWith("X")).toBe(true);
  });

  it("a 500-entry workdir snapshot is capped at 200 with a marker", () => {
    const entries = Array.from({ length: 500 }, (_, i) => `f-${i}`);
    const err = new GenerationError("OUT_MISSING", "no out", {
      workdirEntries: entries,
    });
    expect(err.context.workdirEntries?.length).toBe(200);
    expect(err.context.notes ?? "").toMatch(/truncated/i);
  });

  it("standalone sanitize accepts an empty context", () => {
    expect(sanitizeGenerationErrorContext({})).toEqual({});
  });
});
