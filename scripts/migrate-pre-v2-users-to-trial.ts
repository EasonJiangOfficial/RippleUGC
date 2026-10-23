/**
 * ⛔⛔⛔ SUPERSEDED 2026-08-31 — DO NOT RUN THIS AS THE MERGE-DAY MIGRATION. ⛔⛔⛔
 * ═══════════════════════════════════════════════════════════════════════════
 * Owner, 2026-08-31, verbatim, reversing the 2026-08-15 ruling this file was
 * written to carry out:
 *
 *   "For the paying users on v2 merge, everyone should be transitioning to the
 *    lite plan. If they're still subscribed, put them on lite. If their plan
 *    expired because they're in Creator Catalyst, then just make them choose.
 *    Obviously put them on the decide screen."
 *
 * LITE IS CORRECT AGAIN. The ruling recorded below — *"transition all of them
 * to the trial not lite then"* — is no longer what happens on merge day, and
 * this script's central promise ("NEVER `plan`") is now the wrong behaviour for
 * that job: it would leave every still-subscribed PRO/MAX customer on their old
 * plan under V2 pricing.
 *
 * ⇒ THE MERGE-DAY TOOL IS `scripts/v2-merge-day-lite-migration.mts`.
 *   It moves still-subscribed users to LITE and reports — without touching —
 *   the cohorts the app already routes to /pricing/decide
 *   (`needsFreePlanUpgrade`, `needsExpiredPlanDecision`).
 *
 * ═══ WHAT THIS FILE IS STILL FOR — IT IS NOT DEAD ═════════════════════════
 * The plan sweep was only ever one of its three writes. The other two have no
 * other writer and are still owed:
 *   · `migratedFromV1At` — the V1→V2 cohort marker, read by the in-app notice
 *     (lib/plan/v1-migration-notice.ts) and by the WHERE of
 *     `scripts/send-v1-migration-emails.ts`.
 *   · `creatorTrialGrantedAt` / `trialEndsAt` — the trial flag and its window.
 * Nothing about the LITE ruling changes who is owed an explanation of the
 * migration, so this stays runnable FOR THAT. It is simply no longer the thing
 * that decides anybody's plan.
 *
 * ⚠️ ORDER, IF BOTH ARE RUN: this one FIRST, the LITE sweep SECOND. This script
 * selects on `User.plan IN ('PRO','MAX')` (see "PRE-V2 USER", DEFINED below),
 * so running it after the sweep would find the swept payers already on LITE and
 * silently skip marking them as migrated — the cohort most owed the notice.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * ONE-SHOT — mark every pre-V2 user as migrated, and flag the trial cohort.
 * Re-runnable, idempotent.
 *
 * ═══ THE RULING THIS REPLACES ═══════════════════════════════════════════════
 * Earlier V2 plans (`prisma/manual/20260814120000_v2_all_users_to_lite.sql`)
 * moved legacy PRO/MAX users straight to LITE. Owner, superseding that ruling
 * verbatim: *"transition all of them to the trial not lite then"*. So this
 * script does NOT touch `User.plan` at all — see the SQL file's own new
 * SUPERSEDED header for the full history.
 *
 * ═══ SEVEN DAYS **OR** FIVE VIDEOS, WHICHEVER COMES FIRST ═══════════════════
 * ⚠️ THIS PARAGRAPH IS THE 2026-08-31 REVERSAL OF THE ONE IT REPLACES. Owner,
 * overriding his own 2026-08-15 ruling in his own words: *"When I said there
 * was no clock, I didn't think about the system enough back then. Override that
 * and implement the seven-day trial thing again"*. The superseded text read
 * "NO CLOCK. THE TRIAL IS FIVE VIDEOS … a stored-MAX row whose date passed
 * still has its five videos … re-granting them would be a second trial they
 * were not promised."
 *
 * Two things about this script change with it, and both are behaviour, not
 * wording:
 *   · A STORED-MAX ROW WHOSE DATE PASSED NO LONGER RESOLVES MAX. It resolves
 *     FREE through `needsTrialDecision`, so `decideCreatorTrialGrant` approves
 *     it — which is the "gap case" that helper was written for and documents
 *     by name (*"a lapsed-trial stored-MAX user whose trial expired + no
 *     decision resolves to FREE → GRANT"*). It is a one-shot: the same write
 *     stamps `creatorTrialGrantedAt`, so it can never fire twice on a row.
 *   · THE TRIAL FLAG STAMPS `now + TRIAL_DURATION_MS`, NOT `now` — see (2)
 *     below. A bare `now` marker under a clock is a trial that is over before
 *     the transaction commits.
 *
 * What this script still must do, because nobody else writes these columns:
 *
 *   (1) THE GRANT — only for rows `decideCreatorTrialGrant` approved (rare:
 *       effective FREE). trialEndsAt + creatorTrialGrantedAt, CAS on the grant.
 *   (2) THE TRIAL FLAG — every NON-PAYING candidate who was not just granted.
 *       creatorTrialGrantedAt = now, CAS on itself. Does NOT rewrite an existing
 *       trialEndsAt. If trialEndsAt is null, stamps it to `now + 7d` (2026-08-31;
 *       it was a bare `now` while a date ended nothing), CAS on trialEndsAt — a
 *       pre-existing grant stamp must not block funding. `isTrialFunded` keys on
 *       that column AND on the clock, so a `now` stamp would hand the cohort a
 *       trial that is already over.
 *   (3) THE COHORT MARKER — EVERY candidate, granted / flagged / paying.
 *       migratedFromV1At = now, CAS on itself.
 *
 * ═══ WHY THE MARKER IS DECOUPLED FROM THE GRANT ═════════════════════════════
 * "Was handed a trial" and "was moved from V1 to V2" are different sets. The
 * ~60 paying legacy PRO/MAX subscribers are skipped by the helper on purpose
 * (never disturb paid state) and they are still owed the explanation. Riding
 * the grant's CAS silently excluded them.
 *
 * Each write CAS-es on its OWN null guard. Sharing one guard would let the
 * grant's eligibility decide whether the marker is written. A later run that
 * became grant-eligible would then re-stamp `migratedFromV1At` and destroy the
 * record of when the account actually moved. First write wins, forever.
 *
 * ORDER: grant-or-flag FIRST, mark SECOND. A crash between them must fail
 * recoverable: flagged-but-unmarked is silent (no banner, no mail) and a re-run
 * repairs it. Marked-but-unflagged would mail a trial user the payer deck
 * ("your paid subscription"), which no re-run can take back.
 *
 * Two live readers depend on the marker:
 *   - `isMigratedFromV1` / `v1MigrationCohort` / `v1MigrationCopyFor`
 *     (lib/plan/v1-migration-notice.ts) → the in-app banner.
 *   - `scripts/send-v1-migration-emails.ts`, whose WHERE is
 *     `V1_MIGRATION_EMAIL_SWEEP_WHERE` (migrated set only). The grant timestamp
 *     is a copy-deck input, never a filter: both cohorts get mailed.
 *
 * NEVER `plan`, NEVER `trialDecisionMade` — writing `plan = "MAX"` would strand
 * a user who later declines on MAX forever.
 *
 * ═══ "PRE-V2 USER", DEFINED ═════════════════════════════════════════════════
 * `User.plan IN ('PRO', 'MAX')` — the SAME population the (now superseded)
 * LITE SQL targeted. FREE / ADMIN / LITE are never fetched.
 *
 * ⚠️ This predicate has NO `createdAt` cutoff. Run this at cutover, not on a
 * recurring schedule.
 *
 * ═══ WHO IS NEVER GRANTED A NEW TRIAL ═══════════════════════════════════════
 *   - A paying PRO/MAX subscriber (truthy `stripeSubscriptionId`) → payer
 *     cohort. Marked, not flagged, not granted.
 *   - A stored-MAX row with a past `trialEndsAt` and no decision → already
 *     has the five-video trial. Flagged (so they get the trial deck), not
 *     re-granted.
 *   - ADMIN / LITE / already-granted → no-op on the grant.
 * Nothing paid-for is disturbed.
 *
 * ═══ USAGE ═══════════════════════════════════════════════════════════════
 *   npx dotenv -e .env.local -- npx tsx scripts/migrate-pre-v2-users-to-trial.ts
 *   npx dotenv -e .env.local -- npx tsx scripts/migrate-pre-v2-users-to-trial.ts --apply
 *
 * ⛔ NEVER RUN AGAINST PRODUCTION FROM AN AGENT SESSION.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { EFFECTIVE_PLAN_SELECT } from "@/lib/plan-entitlement";
import {
  decideCreatorTrialGrant,
  type CreatorTrialGrantDecision,
  type CreatorTrialGrantUser,
} from "@/lib/plan/creator-trial-grant";
import { grantTrialCredits } from "@/lib/credits";
import { isV1MigrationPayer } from "@/lib/plan/v1-migration-notice";
import { TRIAL_DURATION_MS } from "@/lib/stripe";

/** "pre-V2 user" for this migration — see the module header. */
export const PRE_V2_TRIAL_MIGRATION_PLANS = ["PRO", "MAX"] as const;

export interface MigrationCandidate extends CreatorTrialGrantUser {
  id: string;
  /** Audit-log convenience only — never read by the decision. */
  email: string | null;
}

/**
 * Paying legacy subscriber: any truthy `stripeSubscriptionId` (real `sub_…`,
 * admin-override, dual-account-max). Same truthiness test `needsTrialDecision`
 * uses. These rows get the payer deck, so they must NOT receive the trial flag.
 */
export function isLegacyPayer(user: Pick<MigrationCandidate, "stripeSubscriptionId">): boolean {
  return isV1MigrationPayer(user);
}

/** The minimal Prisma surface this script touches — swappable for a test fake. */
export interface MigrationPrisma {
  user: {
    findMany(args: {
      where: { plan: { in: readonly string[] } };
      // `unknown`, not `boolean`: EFFECTIVE_PLAN_SELECT carries the trial-post
      // budget as a NESTED relation select (`scheduledPosts: TRIAL_POSTS_SELECT`),
      // so the flat boolean map no longer describes it.
      select: Record<string, unknown>;
    }): Promise<MigrationCandidate[]>;
    /**
     * FOUR shapes. The union is the point: each write compare-and-sets on
     * its OWN null guard, because the grant, the trial flag, the funded
     * marker, and the cohort marker have different eligibility sets.
     */
    updateMany(
      args:
        | {
            where: { id: string; creatorTrialGrantedAt: null };
            data: { trialEndsAt: Date; creatorTrialGrantedAt: Date };
          }
        | {
            where: { id: string; creatorTrialGrantedAt: null };
            data: { creatorTrialGrantedAt: Date };
          }
        | {
            where: { id: string; trialEndsAt: null };
            data:
              | { trialEndsAt: Date }
              | { trialEndsAt: Date; creatorTrialGrantedAt: Date };
          }
        | {
            where: { id: string; migratedFromV1At: null };
            data: { migratedFromV1At: Date };
          },
    ): Promise<{ count: number }>;
  };
}

/**
 * The grant decision, plus ONE reason `decideCreatorTrialGrant` cannot express
 * because it is specific to a BULK SWEEP. See {@link planTrialMigration}.
 */
export type MigrationDecision =
  | CreatorTrialGrantDecision
  | { readonly grant: false; readonly reason: "already-had-a-trial" };

export interface MigrationRow {
  candidate: MigrationCandidate;
  decision: MigrationDecision;
}

/**
 * PURE planning step: decide every candidate's outcome without touching the DB.
 *
 * Reuses `decideCreatorTrialGrant` for the decision itself — no re-derived rule
 * here — behind ONE sweep-specific guard.
 *
 * ═══ ⚠️ A ROW THAT ALREADY HAS A `trialEndsAt` IS NEVER GRANTED HERE ════════
 * Added 2026-08-31, with the clock. `decideCreatorTrialGrant` keys on EFFECTIVE
 * plan, and a lapsed-trial stored-MAX row now resolves FREE again (the clock
 * ended its trial), so the helper approves it — by design: that is the "gap
 * case" it documents by name, and it is right for POST /api/user/enable-creator,
 * where a HUMAN just asked for a creator account.
 *
 * It is NOT right for this sweep. Nobody in this cohort asked for anything;
 * they are legacy V1 rows being backfilled, and granting here would hand every
 * lapsed-trial account a fresh seven days of MAX in a batch job. The owner's
 * merge-day ruling says the opposite for exactly this population: *"If their
 * plan expired ... then just make them choose. Obviously put them on the decide
 * screen."*
 *
 * `trialEndsAt != null` is the test because it means THIS ACCOUNT ALREADY HAD A
 * TRIAL — the one thing a second grant would silently re-issue. A row with no
 * date at all is untouched by this guard and still reaches the helper.
 */
export function planTrialMigration(
  candidates: readonly MigrationCandidate[],
  now: Date = new Date(),
): MigrationRow[] {
  return candidates.map((candidate) => ({
    candidate,
    decision:
      candidate.trialEndsAt != null
        ? ({ grant: false, reason: "already-had-a-trial" } as const)
        : decideCreatorTrialGrant(candidate, now),
  }));
}

/** One reconciliation-ready audit line for a single candidate's outcome. */
export function auditLine(tag: string, row: MigrationRow): string {
  const { candidate, decision } = row;
  const who = `${candidate.id}${candidate.email ? ` <${candidate.email}>` : ""}`;
  if (decision.grant) {
    return `${tag} GRANT  ${who} plan=${candidate.plan} trialEndsAt=${decision.trialEndsAt.toISOString()}`;
  }
  const cohort = isLegacyPayer(candidate) ? "payer" : "trial";
  return `${tag} skip   ${who} plan=${candidate.plan} reason=${decision.reason} cohort=${cohort}`;
}

export interface MigrationSummary {
  candidates: number;
  granted: number;
  skipped: number;
  written: number;
  racedAndSkipped: number;
  /**
   * Non-paying rows that received a trial-flag write this run (grant stamp
   * and/or a funded trialEndsAt marker). On a clean first run this is the
   * trial cohort minus any rare grants. On a re-run it is 0.
   */
  flagged: number;
  /**
   * Rows newly stamped `migratedFromV1At` this run — the WHOLE candidate set.
   * On a clean first run this equals `candidates`; on a re-run it is 0.
   */
  marked: number;
}

/**
 * Run the sweep. `apply: false` (the default everywhere this is called from
 * `main`) reports the plan and writes nothing.
 */
/**
 * FUND A TRIAL THIS SWEEP JUST STARTED. Owner, 2026-08-31: *"but still issue
 * credits"*.
 *
 * Both write legs below stamp a live `trialEndsAt`, so both of them start a
 * trial and both owe the same 27.5 credits a fresh registration gets — a
 * migrated V1 creator must not land on a MAX entitlement with no money in it.
 *
 * ⚠️ CALLED ONLY AFTER A WRITE ACTUALLY LANDED (`count === 1`). A row that lost
 * the compare-and-set was already funded by whoever won it; granting on a
 * raced row would be the one way this sweep could pay twice for one trial.
 * `grantTrialCredits` is itself idempotent on the credit account for its whole
 * lifetime, so the two guards agree rather than one covering for the other.
 *
 * BEST-EFFORT: a migration that dies on one credit write leaves the cohort
 * half-marked, which is worse than a creator who needs one adjust.
 */
async function fundTrial(userId: string): Promise<void> {
  try {
    await grantTrialCredits(userId);
  } catch (err) {
    console.error(`[migrate-trial] credit grant failed for ${userId}:`, err);
  }
}

export async function runTrialMigration(
  db: MigrationPrisma,
  { apply, now = new Date() }: { apply: boolean; now?: Date },
): Promise<MigrationSummary> {
  const tag = apply ? "[apply]" : "[dry-run]";

  const candidates = await db.user.findMany({
    where: { plan: { in: PRE_V2_TRIAL_MIGRATION_PLANS } },
    select: { ...EFFECTIVE_PLAN_SELECT, id: true, creatorTrialGrantedAt: true, email: true },
  });

  const rows = planTrialMigration(candidates, now);

  let written = 0;
  let racedAndSkipped = 0;
  let flagged = 0;
  let marked = 0;
  const trialWindowEnd = new Date(now.getTime() + TRIAL_DURATION_MS);
  for (const row of rows) {
    console.log(auditLine(tag, row));
    if (!apply) continue;

    // ─── (1) THE GRANT — only for rows the helper approved ──────────────────
    if (row.decision.grant) {
      const res = await db.user.updateMany({
        where: { id: row.candidate.id, creatorTrialGrantedAt: null },
        data: { trialEndsAt: row.decision.trialEndsAt, creatorTrialGrantedAt: now },
      });
      if (res.count === 1) {
        written++;
        await fundTrial(row.candidate.id);
      } else racedAndSkipped++;
    } else if (!isLegacyPayer(row.candidate)) {
      // ─── (2) THE TRIAL FLAG — non-payers keep their existing trialEndsAt ──
      // An existing date is left alone (CAS on the grant column). A NULL
      // date is stamped to `now + TRIAL_DURATION_MS`, CAS on trialEndsAt — a
      // leftover grant stamp must not block funding. Paid fields are not in
      // this write. stripeSubscriptionId still wins above (payers skip).
      //
      // ⚠️ THE STAMP IS `now + 7d`, NOT `now` (fixed 2026-08-31). It was `now`
      // while a date ended nothing, with the note "not now+7d: that would
      // re-arm a window" — under the no-clock ruling a bare marker was enough
      // and a future date was meaningless. The owner has since overridden that
      // ruling — *"When I said there was no clock, I didn't think about the
      // system enough back then. Override that and implement the seven-day
      // trial thing again"* — and a marker of `now` under a clock is an
      // ALREADY-EXPIRED trial: this write's whole purpose ("so `isTrialFunded`
      // sees a trial") would be defeated at the instant it lands, and the
      // cohort would be flagged straight onto /pricing/decide. `now + 7d` is
      // what every other writer of this column stamps (lib/stripe.ts,
      // lib/auth.ts, lib/plan/creator-trial-grant.ts) and what production
      // always did.
      const flag = await db.user.updateMany(
        row.candidate.trialEndsAt == null
          ? {
              where: { id: row.candidate.id, trialEndsAt: null },
              data:
                row.candidate.creatorTrialGrantedAt == null
                  ? { creatorTrialGrantedAt: now, trialEndsAt: trialWindowEnd }
                  : { trialEndsAt: trialWindowEnd },
            }
          : {
              where: { id: row.candidate.id, creatorTrialGrantedAt: null },
              data: { creatorTrialGrantedAt: now },
            },
      );
      if (flag.count === 1) {
        flagged++;
        await fundTrial(row.candidate.id);
      }
    }

    // ─── (3) THE COHORT MARKER — for EVERY candidate ────────────────────────
    // SECOND on purpose: see the module header. Flag-then-crash is silent
    // and repairable; mark-then-crash would mail the wrong deck.
    const mark = await db.user.updateMany({
      where: { id: row.candidate.id, migratedFromV1At: null },
      data: { migratedFromV1At: now },
    });
    if (mark.count === 1) marked++;
  }

  const granted = rows.filter((r) => r.decision.grant).length;
  const wouldFlag = rows.filter((r) => !r.decision.grant && !isLegacyPayer(r.candidate)).length;
  const summary: MigrationSummary = {
    candidates: rows.length,
    granted,
    skipped: rows.length - granted,
    written,
    racedAndSkipped,
    flagged,
    marked,
  };
  console.log(
    `${tag} candidates=${summary.candidates} would-grant=${summary.granted} ` +
      `skip=${summary.skipped}` +
      (apply
        ? ` written=${summary.written} flagged=${summary.flagged} raced=${summary.racedAndSkipped} marked=${summary.marked}`
        : ` would-flag=${wouldFlag} would-mark=${summary.candidates}`),
  );
  return summary;
}

async function main(): Promise<void> {
  const apply = process.argv.slice(2).includes("--apply");
  if (!apply) {
    console.log(
      "[dry-run] NOTHING WILL BE WRITTEN. Re-run with --apply once the plan below is approved.",
    );
  }
  await runTrialMigration(prisma as unknown as MigrationPrisma, { apply });
}

// `process.exitCode`, NOT `process.exit()` — this module is imported by
// scripts/__tests__/migrate-pre-v2-users-to-trial.test.ts (for its pure/typed
// exports), and `main()` runs at import time. `process.exit()` would tear down
// the whole Vitest worker process on the test run's expected no-live-DB
// failure; `process.exitCode` only sets the eventual code for a REAL CLI
// invocation. Mirrors scripts/backfill-creator-niches.ts and
// scripts/dedupe-trend-videos.ts, the two other DB-touching scripts already
// imported by a test file in this repo.
main()
  .catch((err) => {
    console.error("[migrate-pre-v2-users-to-trial] FAILED:", err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
