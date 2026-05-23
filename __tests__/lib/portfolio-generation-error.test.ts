/**
 * Tests for the structured GenerationError helpers.
 *
 * Validates:
 *   - Constructor preserves the phase + context payload verbatim.
 *   - `tail()` slices large strings to the ~10 KB cap, leaves small ones alone.
 *   - `isGenerationError` discriminates from generic Errors.
 *   - `snapshotWorkdir` returns the entries the worker passes back into the
 *     OUT_MISSING context (this is the "what dirs did the skill actually
 *     create?" payload the admin sees).
 *   - `friendlyPhaseSummary` returns a distinct title per phase (categorization).
 */
import { describe, it, expect } from "vitest";
import {
  GenerationError,
  type GenerationErrorPhase,
  friendlyPhaseSummary,
  isGenerationError,
  snapshotWorkdir,
  tail,
} from "@/lib/portfolio/generation-error";

describe("GenerationError", () => {
  it("preserves phase + context on the instance", () => {
    const e = new GenerationError("OUT_MISSING", "no ./out", {
      exitCode: 0,
      stdoutTail: "ok",
      workdirEntries: ["dist/", "assets/"],
    });
    expect(e.phase).toBe("OUT_MISSING");
    expect(e.context.exitCode).toBe(0);
    expect(e.context.workdirEntries).toEqual(["dist/", "assets/"]);
    expect(e.message).toBe("no ./out");
    expect(e.name).toBe("GenerationError");
  });

  it("isGenerationError discriminates from a plain Error", () => {
    expect(isGenerationError(new GenerationError("BUILD", "x"))).toBe(true);
    expect(isGenerationError(new Error("plain"))).toBe(false);
    expect(isGenerationError("string")).toBe(false);
    expect(isGenerationError(null)).toBe(false);
  });
});

describe("tail()", () => {
  it("returns the input unchanged when below the cap", () => {
    expect(tail("hello")).toBe("hello");
  });

  it("returns the empty string for null/undefined/empty input", () => {
    expect(tail(null)).toBe("");
    expect(tail(undefined)).toBe("");
    expect(tail("")).toBe("");
  });

  it("keeps the LAST ~10 KB of a large string", () => {
    const big = "x".repeat(20 * 1024) + "FINAL";
    const out = tail(big);
    expect(out.length).toBeLessThanOrEqual(10 * 1024);
    expect(out.endsWith("FINAL")).toBe(true);
  });
});

describe("snapshotWorkdir()", () => {
  it("returns an empty snapshot when the workdir does not exist", () => {
    const snap = snapshotWorkdir(
      "/definitely/does/not/exist/portfolio-snapshot-test",
      () => [],
    );
    expect(snap.entries).toEqual([]);
    expect(Object.values(snap.checks).every((v) => v === false)).toBe(true);
  });

  it("returns the listing from the injected readdir on a real dir", () => {
    // Use os.tmpdir which always exists. Inject a stub readdir.
    const tmp = require("os").tmpdir() as string;
    const snap = snapshotWorkdir(tmp, () => ["a/", "b/", "c.txt"]);
    expect(snap.entries).toEqual(["a/", "b/", "c.txt"]);
    // checks should include the standard candidates (values depend on fs).
    expect(Object.keys(snap.checks).sort()).toEqual(
      ["_site", "build", "dist", "out", "public", "site"].sort(),
    );
  });
});

describe("friendlyPhaseSummary()", () => {
  it("returns a distinct title for every known phase", () => {
    const phases: GenerationErrorPhase[] = [
      "BRIEF_BUILD",
      "ASSET_SIGNING",
      "CLI_SPAWN",
      "CLI_TIMEOUT",
      "CLI_NONZERO",
      "OUT_MISSING",
      "BUILD",
      "DEPLOY",
      "UNKNOWN",
    ];
    const titles = phases.map((p) => friendlyPhaseSummary(p).title);
    expect(new Set(titles).size).toBe(titles.length);
  });

  it("uses the timeout copy specifically for CLI_TIMEOUT", () => {
    expect(friendlyPhaseSummary("CLI_TIMEOUT").title).toMatch(/timed out/i);
  });

  it("uses the OUT_MISSING copy specifically for that phase", () => {
    expect(friendlyPhaseSummary("OUT_MISSING").title).toMatch(/output missing/i);
  });

  it("falls back to the UNKNOWN copy on a nullish phase", () => {
    expect(friendlyPhaseSummary(null).title).toMatch(/snag/i);
    expect(friendlyPhaseSummary(undefined).title).toMatch(/snag/i);
  });
});
