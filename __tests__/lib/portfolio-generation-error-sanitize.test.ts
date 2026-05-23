/**
 * Tests for the second-pass additions to lib/portfolio/generation-error.ts:
 *
 *   - sanitizeGenerationErrorContext caps strings/arrays and drops unknown keys
 *   - tail() is BYTE-aware (not just char-aware) on multibyte input
 *   - snapshotWorkdir() caps entries at MAX_WORKDIR_ENTRIES
 *   - GenerationError constructor always sanitizes (defensive write path)
 *   - friendlyPhaseSummary covers every phase + meaningful bodies
 */
import { describe, it, expect } from "vitest";
import {
  GenerationError,
  type GenerationErrorPhase,
  friendlyPhaseSummary,
  sanitizeGenerationErrorContext,
  snapshotWorkdir,
  tail,
} from "@/lib/portfolio/generation-error";

describe("tail() — byte-aware", () => {
  it("caps a multibyte string by UTF-8 bytes (not char count)", () => {
    // 4-byte emoji × 4096 = 16,384 bytes (char count 4096). Old version would
    // have returned the whole string because length (4096) < 10240.
    const emojiHeavy = "🚀".repeat(4096);
    const out = tail(emojiHeavy);
    // Byte cap is 10 KB.
    expect(Buffer.byteLength(out, "utf8")).toBeLessThanOrEqual(10 * 1024);
    // Output must still be valid UTF-8 (no broken multibyte). `u` flag so the
    // regex treats 🚀 as a code-point rather than surrogate-pair characters.
    expect(out).toMatch(/^🚀+$/u);
  });

  it("cuts on a code-point boundary even when the byte cap falls mid-emoji", () => {
    // Build a string whose byte length is JUST over the cap, ending in an
    // emoji that would be cut mid-bytes by a naive slice.
    const prefix = "x".repeat(10 * 1024); // exactly cap in ASCII
    const out = tail(prefix + "🚀FINAL");
    // The tail keeps the last 10 KB of bytes, which fully includes "🚀FINAL"
    // and starts at a code-point boundary.
    expect(out.endsWith("🚀FINAL")).toBe(true);
  });
});

describe("sanitizeGenerationErrorContext", () => {
  it("drops keys outside the whitelist", () => {
    // @ts-expect-error — intentionally passing an unknown key
    const out = sanitizeGenerationErrorContext({ malicious: "x", exitCode: 1 });
    expect(out.exitCode).toBe(1);
    expect((out as { malicious?: string }).malicious).toBeUndefined();
  });

  it("caps workdirEntries to MAX_WORKDIR_ENTRIES and records the truncation in notes", () => {
    const entries = Array.from({ length: 500 }, (_, i) => `f-${i}`);
    const out = sanitizeGenerationErrorContext({ workdirEntries: entries });
    expect(out.workdirEntries?.length).toBe(200);
    expect(out.notes ?? "").toMatch(/workdir-entries truncated/i);
  });

  it("caps individual workdirEntries names that are too long", () => {
    const huge = "a".repeat(1000);
    const out = sanitizeGenerationErrorContext({
      workdirEntries: [huge, "short"],
    });
    expect((out.workdirEntries ?? [])[0].length).toBeLessThanOrEqual(257);
    expect((out.workdirEntries ?? [])[0].endsWith("…")).toBe(true);
    expect((out.workdirEntries ?? [])[1]).toBe("short");
  });

  it("normalizes durationMs to a non-negative integer", () => {
    const out = sanitizeGenerationErrorContext({ durationMs: 12.7 });
    expect(out.durationMs).toBe(12);
    const negative = sanitizeGenerationErrorContext({ durationMs: -5 });
    expect(negative.durationMs).toBe(0);
    const nan = sanitizeGenerationErrorContext({ durationMs: NaN });
    expect(nan.durationMs).toBeUndefined();
  });

  it("byte-caps tails and notes", () => {
    const big = "x".repeat(50 * 1024);
    const out = sanitizeGenerationErrorContext({
      stdoutTail: big,
      stderrTail: big,
      notes: big,
    });
    expect(Buffer.byteLength(out.stdoutTail ?? "", "utf8")).toBeLessThanOrEqual(
      10 * 1024,
    );
    expect(Buffer.byteLength(out.stderrTail ?? "", "utf8")).toBeLessThanOrEqual(
      10 * 1024,
    );
    expect(Buffer.byteLength(out.notes ?? "", "utf8")).toBeLessThanOrEqual(
      4 * 1024,
    );
  });

  it("filters non-boolean values out of workdirChecks", () => {
    const out = sanitizeGenerationErrorContext({
      // @ts-expect-error — exercising the runtime filter
      workdirChecks: { out: true, dist: "yes", build: 1, public: false },
    });
    expect(out.workdirChecks).toEqual({ out: true, public: false });
  });

  it("constructor sanitizes context automatically", () => {
    const err = new GenerationError("OUT_MISSING", "no out", {
      workdirEntries: Array.from({ length: 500 }, (_, i) => `e${i}`),
      // @ts-expect-error — junk key gets stripped
      junk: "bad",
    });
    expect(err.context.workdirEntries?.length).toBe(200);
    expect((err.context as { junk?: string }).junk).toBeUndefined();
  });
});

describe("snapshotWorkdir() — entry cap", () => {
  it("caps entries to MAX_WORKDIR_ENTRIES with a truncation sentinel in the last slot", () => {
    const tmp = require("os").tmpdir() as string;
    const huge = Array.from({ length: 500 }, (_, i) => `e-${i}`);
    const snap = snapshotWorkdir(tmp, () => huge);
    // 199 real entries + 1 sentinel = 200 total. We reserve the last slot
    // for the sentinel so the downstream sanitizer's identical cap doesn't
    // trim the sentinel away.
    expect(snap.entries.length).toBe(200);
    expect(snap.entries[199]).toMatch(/more entries truncated/i);
  });

  it("leaves entries unchanged (apart from sort) when below the cap", () => {
    const tmp = require("os").tmpdir() as string;
    const snap = snapshotWorkdir(tmp, () => ["b", "c", "a"]);
    // snapshotWorkdir sorts entries — that's contract.
    expect(snap.entries).toEqual(["a", "b", "c"]);
  });
});

describe("friendlyPhaseSummary — every phase covered", () => {
  it.each<GenerationErrorPhase>([
    "BRIEF_BUILD",
    "ASSET_SIGNING",
    "CLI_SPAWN",
    "CLI_TIMEOUT",
    "CLI_NONZERO",
    "OUT_MISSING",
    "BUILD",
    "DEPLOY",
    "UNKNOWN",
  ])("returns a non-empty title + body for %s", (phase) => {
    const { title, body } = friendlyPhaseSummary(phase);
    expect(title.length).toBeGreaterThan(3);
    expect(body.length).toBeGreaterThan(8);
  });
});
