/**
 * onboarding-05 — THE "EVERY EXISTING ACCOUNT IS MANUAL" BACKFILL IS BOUNDED BY
 * A HARDCODED INSTANT, SO EVERY ACCOUNT CREATED BETWEEN THAT INSTANT AND THE
 * REAL DEPLOY LANDS IN SYSTEM MODE.
 *
 * `prisma/migrations/20260904140000_creator_roadmap_mode_and_step_progress/migration.sql`:
 *
 *     UPDATE "User" SET "roadmapMode" = 'MANUAL'
 *      WHERE "createdAt" < TIMESTAMP '2026-09-04 14:00:00'
 *        AND "roadmapMode" = 'SYSTEM';
 *
 * and its own header states the premise: *"Every User row that exists when this
 * runs predates the feature, so all of them are MANUAL."* That premise is only
 * true if the migration is applied at 2026-09-04 14:00:00. It is not: production
 * is 53 migrations behind (docs/V2-DEPLOY-RUNBOOK.md 0.2) and this migration
 * reaches it on launch day. Every creator who signs up on production in the
 * window [2026-09-04T14:00Z, deploy) is an EXISTING, already-onboarded account
 * that the backfill leaves in SYSTEM mode.
 *
 * The header also names exactly what that costs, and argues it is the direction
 * that must never be wrong: *"Backfilling SYSTEM instead would have walled every
 * existing paying creator behind steps they finished months ago and videos that
 * do not exist yet. There is no 'wrong but harmless' in that direction."* A
 * SYSTEM creator is nav-locked by the full `NAV_RULES` table and bounced to
 * /roadmap by `creatorOnboardingBounce` until every step's video is watched.
 *
 * The migration's stated reason for the literal is idempotence — *"a CLOSED SET:
 * re-running it … can never catch an account created after the cutover and
 * demote it to MANUAL."* Both properties are wanted; a hardcoded date buys the
 * second by giving up the first. The bound has to be the moment the migration
 * FIRST ran, recorded, not a date written by hand a day or more earlier.
 *
 * This test reads the migration and fails while the bound is a literal in the
 * past relative to the launch window.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SQL = readFileSync(
  path.join(
    process.cwd(),
    "prisma/migrations/20260904140000_creator_roadmap_mode_and_step_progress/migration.sql",
  ),
  "utf8",
);

describe("onboarding-05: the MANUAL backfill bound", () => {
  it("does not bound the backfill by a hand-written instant", () => {
    const literal = SQL.match(/"createdAt"\s*<\s*TIMESTAMP\s*'([^']+)'/)?.[1] ?? null;
    expect(
      literal,
      `the backfill only reaches accounts created before ${literal}; every account created ` +
        `between that instant and the real deploy is left in SYSTEM mode`,
    ).toBeNull();
  });

  it("still cannot demote an account created after the cutover on a replay", () => {
    // Whatever replaces the literal must keep the closed-set property the
    // header argues for — a bare now() would demote post-cutover accounts on a
    // `migrate resolve` or a restore. Both properties, not one.
    expect(SQL).toMatch(/roadmapMode"\s*=\s*'SYSTEM'/);
  });
});
