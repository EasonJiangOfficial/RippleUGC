/**
 * Source-level regression net for the pre-launch hardening fixes in
 * worker/portfolio.ts. These pin the *structural* guards so a future refactor
 * that drops one fails loudly here instead of silently re-introducing the bug.
 *
 * It deliberately does NOT boot BullMQ / node-cron / Prisma (the module
 * constructs a Worker + cron schedule at import time, which needs Redis). The
 * runtime behaviour of the helpers it calls is covered by the deterministic
 * unit tests in lib/__tests__/portfolio-rate-limit-daily-cap.test.ts; here we
 * assert the worker actually WIRES those helpers in the right places.
 *
 * Mirrors the existing source-grep pattern in
 * __tests__/worker/portfolio-phase-ordering.test.ts.
 */
import { readFileSync } from "fs";
import path from "path";
import { describe, it, expect } from "vitest";

const WORKER_PATH = path.resolve(__dirname, "../../worker/portfolio.ts");
const source = readFileSync(WORKER_PATH, "utf8");

/** Index of the first occurrence of a literal substring (-1 if absent). */
function at(needle: string): number {
  return source.indexOf(needle);
}

describe("worker/portfolio.ts — daily-cap idempotency + release wiring", () => {
  it("reserves the daily-cap slot keyed by jobId (idempotent across retries)", () => {
    // The reservation must pass `jobId` so a BullMQ retry of the same job
    // re-presents the same member and does NOT double-count.
    const re = /reserveDailyGenerationSlot\(\s*settings\?\.maxGenerationsPerDay\s*,\s*jobId\s*,?\s*\)/;
    expect(
      re.test(source),
      "reserveDailyGenerationSlot must be called with (maxGenerationsPerDay, jobId)",
    ).toBe(true);
  });

  it("releases the slot when the CLI did not actually run (cache hit / early failure)", () => {
    // The release lives in the finally, guarded by `!cliConsumedSlot`.
    const guardIdx = at("if (!cliConsumedSlot)");
    const releaseIdx = at("releaseDailyGenerationSlot(jobId)");
    expect(guardIdx, "missing `if (!cliConsumedSlot)` release guard").toBeGreaterThan(0);
    expect(releaseIdx, "missing releaseDailyGenerationSlot(jobId) call").toBeGreaterThan(0);
    // The release must sit immediately under the guard.
    expect(releaseIdx).toBeGreaterThan(guardIdx);
  });

  it("only KEEPS the slot after a real CLI completion (cliConsumedSlot=true)", () => {
    const flipIdx = at("cliConsumedSlot = true");
    const cliCleanIdx = at('claude CLI exited cleanly');
    expect(flipIdx, "cliConsumedSlot must be set true after the CLI run").toBeGreaterThan(0);
    // The flip happens right before the "exited cleanly" phase log, i.e. only
    // on the cache-MISS path where the CLI really ran.
    expect(flipIdx).toBeLessThan(cliCleanIdx);
  });
});

describe("worker/portfolio.ts — take-down email gated on recordTakeDown", () => {
  it("captures the recordTakeDown return and skips when it did not apply", () => {
    const captureIdx = at("const tookDown = await recordTakeDown(portfolio.id)");
    const guardIdx = at("if (!tookDown)");
    expect(captureIdx, "recordTakeDown return must be captured into `tookDown`").toBeGreaterThan(0);
    expect(guardIdx, "missing `if (!tookDown)` early-skip guard").toBeGreaterThan(0);
    expect(guardIdx).toBeGreaterThan(captureIdx);
  });

  it("does the recordTakeDown write BEFORE removing the domain / sending the email", () => {
    // Paid-race correctness: the atomic, paid-guarded write decides whether the
    // take-down applied, so it must precede both the domain teardown and the
    // "your site was taken down" email.
    const recordIdx = at("const tookDown = await recordTakeDown(portfolio.id)");
    const removeDomainIdx = at("await removeProjectDomain(");
    const emailIdx = at("await sendTakenDownEmail(");
    expect(recordIdx).toBeGreaterThan(0);
    expect(removeDomainIdx).toBeGreaterThan(0);
    expect(emailIdx).toBeGreaterThan(0);
    expect(recordIdx, "recordTakeDown must run before removeProjectDomain").toBeLessThan(removeDomainIdx);
    expect(recordIdx, "recordTakeDown must run before sendTakenDownEmail").toBeLessThan(emailIdx);
  });
});

describe("worker/portfolio.ts — trial reminder sent at most once", () => {
  it("claims a send-once marker before sending the reminder email", () => {
    const claimIdx = at("await claimTrialReminder(");
    const skipIdx = at("if (!firstClaim) continue");
    const sendIdx = at("await sendTrialReminderEmail(");
    expect(claimIdx, "missing claimTrialReminder call in the reminder loop").toBeGreaterThan(0);
    expect(skipIdx, "missing `if (!firstClaim) continue` guard").toBeGreaterThan(0);
    // The claim + skip must precede the actual send, so a non-first tick never
    // reaches sendTrialReminderEmail.
    expect(claimIdx).toBeLessThan(sendIdx);
    expect(skipIdx).toBeLessThan(sendIdx);
  });
});
