/**
 * Source-level regression net for the PortfolioJobSkip short-circuit in
 * worker/portfolio.ts.
 *
 * The skip class is intentionally NOT exported from the worker module
 * (worker/portfolio.ts is a side-effect entry-point — BullMQ subscribe +
 * cron startup). Booting the real worker in a test would require Redis +
 * Prisma + a real Claude OAuth token. So this test pins the skip-handling
 * code paths textually, ensuring future refactors can't accidentally:
 *
 *   - Throw a bare `new Error(...)` for "Portfolio not found" /
 *     "Portfolio is deleted" / "PortfolioJob not found" / "Job already
 *     succeeded" / "Daily generation cap reached" — those would land as
 *     phase=UNKNOWN and overwrite the portfolio row to GENERATION_FAILED
 *     on the final attempt (consolidated codex review finding #1).
 *   - Remove the `isPortfolioJobSkip(err)` branch from the worker catch.
 *   - Send a creator email or admin alert on a no-op skip.
 *
 * Cheap, hermetic, and load-bearing the moment anyone refactors the
 * pre-pipeline guard rails.
 */
import { readFileSync } from "fs";
import path from "path";
import { describe, it, expect } from "vitest";

const WORKER_PATH = path.resolve(__dirname, "../../worker/portfolio.ts");
const source = readFileSync(WORKER_PATH, "utf8");

describe("worker/portfolio.ts — PortfolioJobSkip short-circuit", () => {
  it("defines PortfolioJobSkip with no-op + retry kinds", () => {
    expect(source).toMatch(/class\s+PortfolioJobSkip\s+extends\s+Error/);
    expect(source).toMatch(/kind:\s*"no-op"\s*\|\s*"retry"/);
  });

  it("uses PortfolioJobSkip for every pre-pipeline guard", () => {
    // Each guard must throw a typed PortfolioJobSkip — not a bare Error.
    // The four no-op guards live in generatePortfolio() before the
    // RUNNING-status flip. The retry guard is the daily generation cap.
    const noOpGuards = [
      // Portfolio row missing
      /throw\s+new\s+PortfolioJobSkip\(\s*"no-op",\s*`Portfolio\s+\$\{portfolioId\}\s+not\s+found/,
      // Portfolio row marked DELETED
      /throw\s+new\s+PortfolioJobSkip\(\s*"no-op",\s*`Portfolio\s+\$\{portfolioId\}\s+is\s+deleted/,
      // PortfolioJob row missing
      /throw\s+new\s+PortfolioJobSkip\(\s*"no-op",\s*`PortfolioJob\s+\$\{jobId\}\s+not\s+found/,
      // PortfolioJob row already SUCCEEDED
      /throw\s+new\s+PortfolioJobSkip\(\s*"no-op",\s*`Job\s+\$\{jobId\}\s+already\s+succeeded/,
    ];
    for (const re of noOpGuards) {
      expect(source, `pre-pipeline guard pattern missing: ${re}`).toMatch(re);
    }

    // Daily generation cap → retry deferral.
    expect(source).toMatch(
      /throw\s+new\s+PortfolioJobSkip\(\s*"retry",\s*"Daily generation cap reached/,
    );
  });

  it("worker catch checks isPortfolioJobSkip BEFORE the generic failure path", () => {
    // The skip branch must short-circuit the catch — otherwise we'd
    // (a) email the creator on a stale-enqueue no-op,
    // (b) alert admins on a daily-cap deferral,
    // (c) flip the portfolio to GENERATION_FAILED on a retry deferral's
    //     final attempt exhaustion.
    const skipBlock = /isPortfolioJobSkip\(err\)[\s\S]{0,3000}?return\s*;/;
    expect(source).toMatch(skipBlock);

    // The phase tag for a retry must be RATE_LIMIT (operational, not failure).
    expect(source).toMatch(/errorPhase:\s*err\.kind\s*===\s*"retry"\s*\?\s*"RATE_LIMIT"\s*:\s*"SKIPPED"/);
  });

  it("uses updateMany with a SUCCEEDED guard so stale-success rows are NEVER clobbered", () => {
    // Codex review on the fix diff caught that a plain `prisma.portfolioJob.update({ where: { id } })`
    // would overwrite an already-SUCCEEDED row to FAILED for the
    // "Job already succeeded" no-op skip. The idempotency guard MUST be a
    // compare-and-set via updateMany with `status: { notIn: ["SUCCEEDED"] }`.
    expect(source).toMatch(
      /prisma\.portfolioJob[\s\S]{0,80}\.updateMany\(\{[\s\S]{0,400}status:\s*\{\s*notIn:\s*\[\s*"SUCCEEDED"\s*\][^}]*\}/,
    );
  });

  it("retry skip does NOT rethrow (avoids stuck-QUEUED state from BullMQ retry exhaustion)", () => {
    // Codex review on the fix diff caught that rethrowing the retry skip
    // for BullMQ's backoff burns the 2-attempt budget on a daily cap that
    // won't lift in 60s, leaving the DB row stuck QUEUED. The fix marks
    // the row terminal FAILED with phase=RATE_LIMIT and does NOT rethrow;
    // admin retry / lifecycle cron handles the next-day restart.
    const noThrowAfterUpdateMany =
      /\/\/\s*Both kinds: do NOT rethrow[\s\S]{0,200}?return\s*;/;
    expect(source).toMatch(noThrowAfterUpdateMany);

    // Negative assertion: the skip block must NOT contain a `throw err;`
    // anywhere — the boundary is the start of the generic-failure branch
    // (the `const phase: GenerationErrorPhase = ...` line) so any
    // `throw err` introduced later in the skip-handling code (e.g. after a
    // future logger.flush() / updateMany / cleanup) would also be caught.
    const skipStart = source.indexOf("if (isPortfolioJobSkip(err))");
    const genericStart = source.indexOf("const phase: GenerationErrorPhase");
    expect(skipStart).toBeGreaterThan(0);
    expect(genericStart).toBeGreaterThan(skipStart);
    const skipBody = source.slice(skipStart, genericStart);
    expect(skipBody).not.toMatch(/throw\s+err\s*;/);
  });

  it("retry skip flips Portfolio.status out of PENDING/GENERATING so the UI doesn't hang", () => {
    // Codex review on the fix diff caught that leaving Portfolio.status
    // untouched on the rate-limit branch left the public StatusView
    // showing "Queued" / "Building" forever even though the job row is
    // terminal. Fix: updateMany the portfolio row to GENERATION_FAILED
    // with a human-readable generationError, guarded so a live regen
    // doesn't clobber the LIVE_TRIAL row.
    expect(source).toMatch(
      /if\s*\(err\.kind\s*===\s*"retry"\)\s*\{[\s\S]{0,500}?prisma\.portfolio\s*\.updateMany\(/,
    );
    expect(source).toMatch(
      /status:\s*\{\s*in:\s*\[\s*"PENDING"\s*,\s*"GENERATING"\s*\]\s*\}/,
    );
    expect(source).toMatch(/status:\s*"GENERATION_FAILED"/);
  });

  it("no-op skip does NOT call sendGenerationFailedEmail or sendAdminFailureAlert", () => {
    // The skip block must short-circuit with `return;` BEFORE the failure
    // email + admin alert call sites — they live below in the catch's
    // generic-failure branch.
    expect(source).toMatch(/sendGenerationFailedEmail\(\{/);
    expect(source).toMatch(/sendAdminFailureAlert\(\{/);

    // Order check: isPortfolioJobSkip handling must come BEFORE the
    // failure-email + admin-alert CALL SITES in the catch. (The import
    // statement at the top of the file is irrelevant — that's just a
    // symbol binding, not the execution path.)
    const skipIdx = source.indexOf("isPortfolioJobSkip(err)");
    const failureEmailCallIdx = source.indexOf("sendGenerationFailedEmail({");
    const adminAlertCallIdx = source.indexOf("sendAdminFailureAlert({");
    expect(skipIdx).toBeGreaterThan(0);
    expect(failureEmailCallIdx).toBeGreaterThan(0);
    expect(adminAlertCallIdx).toBeGreaterThan(0);
    expect(skipIdx).toBeLessThan(failureEmailCallIdx);
    expect(skipIdx).toBeLessThan(adminAlertCallIdx);
  });
});
