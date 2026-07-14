/**
 * Static-source contract for the va-trend-alerts cron nesting bug fix (#76).
 *
 * Background: `cron.schedule("0 6 * * *")` (va-trend-alerts) was accidentally
 * nested INSIDE the editor-trend-alerts cron tick callback. Every daily tick
 * of the editor cron re-registered a new ScheduledTask for va-trend-alerts ->
 * duplicate accumulation (memory growth + alert job firing N times/schedule).
 *
 * Fix: moved the va-trend-alerts `cron.schedule` call out to module top-level
 * so it is registered exactly once at worker init.
 *
 * Pattern: worker/index.ts has top-level side effects so it cannot be imported
 * under vitest. We assert structural properties against its source text
 * (same pattern as auto-pay-cycles-cron.test.ts and token-expiry-alerts-cron.test.ts).
 *
 * Two mutation smokes are embedded via comments that describe what each
 * re-introduction would break:
 *   SMOKE-A: re-nest `cron.schedule("0 6 * * *", va-lock)` inside editor callback
 *            -> "editor block must not contain a nested cron.schedule" fails
 *   SMOKE-B: remove the `});` that closes the editor cron before va-trend-alerts
 *            -> same test fails (editor block encompasses va registration)
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const WORKER_INDEX_PATH = path.resolve(__dirname, "..", "index.ts");
const src = readFileSync(WORKER_INDEX_PATH, "utf8");

/**
 * Balance-counts `{` / `}` from `startIdx` forward and returns the index of
 * the `}` that brings depth back to 0. Sufficient for the arrow-function
 * callbacks used here; template-literal `${...}` expressions are balanced so
 * they do not affect the final tally.
 */
function findClosingBrace(source: string, startIdx: number): number {
  let depth = 0;
  for (let i = startIdx; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

describe("worker — va-trend-alerts cron nesting (bug fix #76)", () => {
  it("va-trend-alerts cron.schedule is NOT nested inside the editor-trend-alerts callback (SMOKE-A/B)", () => {
    // Find the editor cron (45 5 * * * = 05:45 UTC).
    const editorStart = src.indexOf('cron.schedule("45 5 * * *"');
    expect(editorStart).toBeGreaterThan(-1);

    // Find the end of the editor cron entire callback block.
    const editorEnd = findClosingBrace(src, editorStart);
    expect(editorEnd).toBeGreaterThan(editorStart);

    const editorBlock = src.slice(editorStart, editorEnd + 1);

    // Count cron.schedule calls inside the editor block.
    // Should be exactly 1 (the editor itself — no nested va-trend-alerts).
    // With the bug restored, this would be 2.
    const nestedScheduleCalls = (editorBlock.match(/cron\.schedule\(/g) ?? [])
      .length;
    expect(nestedScheduleCalls).toBe(1);

    // Confirm va-trend-alerts lock name is NOT inside the editor block.
    expect(editorBlock).not.toContain('safeWithCronLock("va-trend-alerts"');
  });

  it("va-trend-alerts cron.schedule registers exactly once at top level", () => {
    // The va-trend-alerts cron (housekeeping role) must appear at column 0
    // (no leading whitespace on its line), proving it is top-level.
    const vaLockIdx = src.indexOf('safeWithCronLock("va-trend-alerts"');
    expect(vaLockIdx).toBeGreaterThan(-1);

    // Walk backwards to find the enclosing cron.schedule.
    const precedingBlock = src.slice(0, vaLockIdx);
    const lastScheduleIdx = precedingBlock.lastIndexOf('cron.schedule("0 6 * * *"');
    expect(lastScheduleIdx).toBeGreaterThan(-1);

    // The if-guard immediately before cron.schedule must start at column 0.
    const ifIdx = precedingBlock.lastIndexOf("if (roles.has", lastScheduleIdx);
    expect(ifIdx).toBeGreaterThan(-1);
    const charBefore = src[ifIdx - 1];
    expect(charBefore).toBe("\n");
  });

  it("va-trend-alerts schedule spec is still 0 6 * * * (06:00 UTC daily)", () => {
    const lockIdx = src.indexOf('safeWithCronLock("va-trend-alerts"');
    expect(lockIdx).toBeGreaterThan(-1);

    // The cron.schedule for va-trend-alerts immediately precedes the lock call.
    const precedingBlock = src.slice(0, lockIdx);
    const schedIdx = precedingBlock.lastIndexOf("cron.schedule");
    expect(schedIdx).toBeGreaterThan(-1);
    const schedLine = src.slice(schedIdx, schedIdx + 60);
    expect(schedLine).toContain('"0 6 * * *"');
  });

  it("editor-trend-alerts cron closes before the va-trend-alerts comment marker", () => {
    // After the fix, the editor cron `});` must appear before the VA comment.
    const editorStart = src.indexOf('cron.schedule("45 5 * * *"');
    const editorEnd = findClosingBrace(src, editorStart);
    const vaCommentIdx = src.indexOf(
      "// \u2500\u2500\u2500 VA trend alerts \u2014 runs daily at 06:00 UTC",
    );
    expect(vaCommentIdx).toBeGreaterThan(-1);
    // The editor callback ends BEFORE the VA comment.
    expect(editorEnd).toBeLessThan(vaCommentIdx);
  });
});
