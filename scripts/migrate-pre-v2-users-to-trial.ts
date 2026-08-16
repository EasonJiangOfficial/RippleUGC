/**
 * ONE-SHOT — give every pre-V2 user THE CREATOR TRIAL. Re-runnable, idempotent.
 *
 * ═══ THE RULING THIS REPLACES ═══════════════════════════════════════════════
 * Earlier V2 plans (`prisma/manual/20260814120000_v2_all_users_to_lite.sql`)
 * moved legacy PRO/MAX users straight to LITE. Owner, superseding that ruling
 * verbatim: *"transition all of them to the trial not lite then"*. So this
 * script does NOT touch `User.plan` at all — see the SQL file's own new
 * SUPERSEDED header for the full history.
 *
 * ═══ NO CREDITS, ANYWHERE, ON PURPOSE ═══════════════════════════════════════
 * An earlier version of this task tried to size a Hyper Credits grant from
 * `lib/credits/rates.ts` (EDIT=4, PREMIUM_POST=0.5/platform). That was the
 * wrong mechanism and was stopped before being built: `lib/credits/plans.ts`
 * says a LITE-or-below account must never hold a `CreditAccount`, "under any
 * circumstance", and the owner separately killed `grantTrialCredits`
 * (`lib/credits/trial-grant.ts`, deleted 2026-08-13) for the exact same reason
 * — see `lib/trial-gate.ts`'s header. This script grants NOTHING measured in
 * credits. It writes two Date/marker columns; the trial's post/edit budgets
 * (`TRIAL_FREE_POSTS` / `TRIAL_FREE_EDITS`, both 5, `lib/trial-gate.ts`) are
 * DERIVED counts, never a balance.
 *
 * ═══ THE MECHANISM — REUSED, NOT RE-DERIVED ═════════════════════════════════
 * `lib/plan/creator-trial-grant.ts#decideCreatorTrialGrant` already encodes the
 * whole decision (pure, no DB, no I/O): grant a fresh
 * `now + TRIAL_DURATION_MS` window iff `creatorTrialGrantedAt` has never been
 * set AND the user's CURRENT effective plan is FREE. It refuses everyone else:
 * an active trial, a paying PRO, LITE (a paid tier since V2), ADMIN, and any
 * row already granted once. See its own docblock for the full case table. This
 * script is only a sweep that calls it over a scoped candidate set. It makes
 * TWO INDEPENDENT WRITES per candidate, and their independence is the design:
 *
 *   (1) THE GRANT — only for rows `decideCreatorTrialGrant` approved.
 *       trialEndsAt           = now + TRIAL_DURATION_MS
 *       creatorTrialGrantedAt = now
 *       CAS on `creatorTrialGrantedAt: null`.
 *
 *   (2) THE COHORT MARKER — for EVERY candidate, granted or not.
 *       migratedFromV1At      = now
 *       CAS on `migratedFromV1At: null`.
 *
 * ═══ WHY THE MARKER IS DECOUPLED FROM THE GRANT ═════════════════════════════
 * These two facts have DIFFERENT eligibility sets. "Was handed a trial" is a
 * decision only `decideCreatorTrialGrant` may make. "Was moved from V1 to V2"
 * is true of every pre-V2 row in the candidate set — including the ~60 paying
 * legacy PRO/MAX subscribers the helper deliberately skips to avoid disturbing
 * paid state. They are our most valuable cohort and they are owed the
 * explanation too; riding the grant's CAS silently excluded them.
 *
 * So each write CAS-es on its OWN null guard. Sharing one guard would let the
 * grant's eligibility decide whether the marker is written, which is precisely
 * the double-fire hazard here: a row can be SKIPPED on one run (an active trial
 * → effective MAX) and become GRANT-ELIGIBLE on a later one (that trial lapsed).
 * Under a shared guard the later grant would re-stamp `migratedFromV1At` with
 * the later clock, destroying the record of when the account actually moved.
 * Guarding the marker on itself makes that unrepresentable — first write wins,
 * forever. The `MigrationPrisma.updateMany` union type enforces the pairing.
 *
 * ORDER: grant FIRST, mark SECOND. Neither write is transactional with the
 * other, so a crash between them must fail in the recoverable direction. Grant-
 * then-crash leaves a row granted but unmarked: silent, no banner, no mail, and
 * the next run repairs it (the marker CAS still matches null). Mark-then-crash
 * would leave a row marked but ungranted — mailed about a trial it never got,
 * which no re-run can take back. Marked-but-silent is recoverable; mailed-the-
 * wrong-thing is not.
 *
 * Two live readers depend on the marker and BOTH are dead without it:
 *   - `isMigratedFromV1` (lib/plan/v1-migration-notice.ts) → the in-app banner
 *     `components/plan/V1MigrationNotice.tsx`.
 *   - `scripts/send-v1-migration-emails.ts`, whose cohort query is built on it.
 *
 * ⚠️ THE MARKER IS NOT A LICENCE TO MAIL. Marking a payer is a DATA fact; it
 * does not mean the current copy deck fits them. That deck describes LOSSES
 * ("refreshes are gone", "the editing tools are no longer part of your plan")
 * and a 5-video trial — none of which is true for someone who is still paying
 * and never received a trial. Until payer copy exists, the mail sweep narrows
 * itself to the granted cohort; see that script's header. Marked-but-silent is
 * the deliberate state for payers.
 *
 * NEVER `plan`, NEVER `trialDecisionMade` — the helper's docblock spells out
 * why: writing `plan = "MAX"` would strand a user who later declines
 * (`trialDecisionMade = true`) on MAX forever, because `effectivePlan`
 * short-circuits the downgrade once a decision is recorded. Leaving `plan`
 * alone is what lets `effectivePlan` resolve MAX for the window and cleanly
 * fall back afterwards.
 *
 * ═══ "PRE-V2 USER", DEFINED ═════════════════════════════════════════════════
 * `User.plan IN ('PRO', 'MAX')` — the SAME population the (now superseded)
 * LITE SQL targeted, per the owner's 2026-08-11 ruling recorded in that file:
 * "everyone needs to be moved... no matter what plan they're on, unless it's a
 * free plan... except admin plans." Concretely:
 *
 *   MOVED    plan = 'MAX' — what registration writes for every 7-day trial
 *            signup (`app/api/auth/register/route.ts`), so this is the bulk of
 *            the table: mostly lapsed/expired trials, some still active.
 *   MOVED    plan = 'PRO' — a legacy grant, same treatment.
 *   SKIPPED  plan = 'FREE' — the free plan is RETIRED, not migrated (owner:
 *            "there will no longer be a free plan... show the decision
 *            screen"). A FREE row already resolves through `/pricing/decide`;
 *            handing it a trial here would be an unrequested second chance.
 *   SKIPPED  plan = 'ADMIN' — staff/operator tier, never trial-gated.
 *   SKIPPED  plan = 'LITE'  — did not exist pre-V2, so no legacy row can be on
 *            it; included for completeness of the reasoning, not the query.
 *
 * ⚠️ FLAGGED FOR THE OWNER: this predicate has NO `createdAt` cutoff, exactly
 * like the SQL it replaces did not. `decideCreatorTrialGrant` is what actually
 * protects every case that matters (paying subscribers, active trials,
 * already-granted rows) — see the "WHO IS NEVER TOUCHED" section below. The one
 * case it does NOT distinguish is a genuinely NEW (post-cutover) PRO/MAX
 * signup whose own 7-day trial has ALREADY lapsed with no decision made: that
 * account is walled behind `/pricing/decide` exactly like a legacy lapsed
 * trial, and if this script is re-run after such an account exists, it will
 * grant that account a trial too — that is the helper's own documented "gap
 * case" behaviour, not something this script adds, and matches every other
 * caller of `decideCreatorTrialGrant`. Run this at cutover, not on a recurring
 * schedule, unless that is genuinely wanted.
 *
 * ═══ WHO IS NEVER TOUCHED (verified against the helper, not re-derived) ════
 *   - A paying PRO subscriber → `decideCreatorTrialGrant` returns
 *     `effective-plan-PRO`. `effectivePlan` resolves PRO for anyone with a
 *     real `stripeSubscriptionId` OR whose stored plan is PRO with no lapsed
 *     trial — either way, never downgraded, never re-gated.
 *   - A paying/trialing MAX account (real sub, admin-override, or an ACTIVE
 *     trial) → `effective-plan-MAX`, no-op.
 *   - ADMIN → `effective-plan-ADMIN`, no-op.
 *   - LITE (a paid tier since V2) → `effective-plan-LITE`, no-op (the switch
 *     in `decideCreatorTrialGrant` is exhaustive over `Plan`, LITE included).
 *   - Anyone with `creatorTrialGrantedAt` already set → `already-granted`,
 *     no-op — this IS the idempotency marker; see below.
 * Nothing here is downgraded and nothing paid-for is disturbed.
 *
 * ═══ IDEMPOTENCY — ONE MARKER, NOT A SECOND ONE ═════════════════════════════
 * `creatorTrialGrantedAt` is the one-shot marker `decideCreatorTrialGrant`
 * already reads. This script does not invent a second one. The WRITE is also a
 * compare-and-set (`updateMany({ where: { id, creatorTrialGrantedAt: null } })`)
 * so two concurrent runs (or a retry racing the first run's own write) can
 * never double-grant: the loser's `updateMany` matches zero rows and is
 * counted as a benign race-skip, not an error.
 *
 * ═══ USAGE ═══════════════════════════════════════════════════════════════
 *   # plan only (default, safe, writes nothing):
 *   npx dotenv -e .env.local -- npx tsx scripts/migrate-pre-v2-users-to-trial.ts
 *
 *   # after the plan has been read and approved:
 *   npx dotenv -e .env.local -- npx tsx scripts/migrate-pre-v2-users-to-trial.ts --apply
 *
 * ⛔ NEVER RUN AGAINST PRODUCTION FROM AN AGENT SESSION. This file is written,
 * tested, and left un-executed — see the task brief.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { EFFECTIVE_PLAN_SELECT } from "@/lib/plan-entitlement";
import {
  decideCreatorTrialGrant,
  type CreatorTrialGrantDecision,
  type CreatorTrialGrantUser,
} from "@/lib/plan/creator-trial-grant";

/** "pre-V2 user" for this migration — see the module header. */
export const PRE_V2_TRIAL_MIGRATION_PLANS = ["PRO", "MAX"] as const;

export interface MigrationCandidate extends CreatorTrialGrantUser {
  id: string;
  /** Audit-log convenience only — never read by the decision. */
  email: string | null;
}

/** The minimal Prisma surface this script touches — swappable for a test fake. */
export interface MigrationPrisma {
  user: {
    findMany(args: {
      where: { plan: { in: readonly string[] } };
      select: Record<string, boolean>;
    }): Promise<MigrationCandidate[]>;
    /**
     * TWO shapes, and the union is the point: each write compare-and-sets on
     * its OWN `null` guard column, because the grant and the cohort marker have
     * DIFFERENT eligibility sets. A single combined `data` would let the grant's
     * guard decide whether the marker is written, which is exactly the
     * double-fire this union makes unrepresentable.
     */
    updateMany(
      args:
        | {
            where: { id: string; creatorTrialGrantedAt: null };
            data: { trialEndsAt: Date; creatorTrialGrantedAt: Date };
          }
        | {
            where: { id: string; migratedFromV1At: null };
            data: { migratedFromV1At: Date };
          },
    ): Promise<{ count: number }>;
  };
}

export interface MigrationRow {
  candidate: MigrationCandidate;
  decision: CreatorTrialGrantDecision;
}

/**
 * PURE planning step: decide every candidate's outcome without touching the
 * DB. Reuses `decideCreatorTrialGrant` verbatim — no re-derived rule here.
 */
export function planTrialMigration(
  candidates: readonly MigrationCandidate[],
  now: Date = new Date(),
): MigrationRow[] {
  return candidates.map((candidate) => ({
    candidate,
    decision: decideCreatorTrialGrant(candidate, now),
  }));
}

/** One reconciliation-ready audit line for a single candidate's outcome. */
export function auditLine(tag: string, row: MigrationRow): string {
  const { candidate, decision } = row;
  const who = `${candidate.id}${candidate.email ? ` <${candidate.email}>` : ""}`;
  if (decision.grant) {
    return `${tag} GRANT  ${who} plan=${candidate.plan} trialEndsAt=${decision.trialEndsAt.toISOString()}`;
  }
  return `${tag} skip   ${who} plan=${candidate.plan} reason=${decision.reason}`;
}

export interface MigrationSummary {
  candidates: number;
  granted: number;
  skipped: number;
  written: number;
  racedAndSkipped: number;
  /**
   * Rows newly stamped `migratedFromV1At` this run — the WHOLE candidate set,
   * not just the granted ones. On a clean first run this equals `candidates`;
   * on a re-run it is 0. It is NOT `written`: paying legacy subscribers are
   * marked without being granted.
   */
  marked: number;
}

/**
 * Run the sweep. `apply: false` (the default everywhere this is called from
 * `main`) reports the plan and writes nothing.
 */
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
  let marked = 0;
  for (const row of rows) {
    console.log(auditLine(tag, row));
    if (!apply) continue;

    // ─── (1) THE GRANT — only for rows the helper approved ──────────────────
    // COMPARE-AND-SET on the one-shot marker: a row a concurrent run already
    // granted no longer matches `creatorTrialGrantedAt: null` and is skipped,
    // never double-written.
    if (row.decision.grant) {
      const res = await db.user.updateMany({
        where: { id: row.candidate.id, creatorTrialGrantedAt: null },
        data: { trialEndsAt: row.decision.trialEndsAt, creatorTrialGrantedAt: now },
      });
      if (res.count === 1) written++;
      else racedAndSkipped++;
    }

    // ─── (2) THE COHORT MARKER — for EVERY candidate, granted or not ────────
    // Its own CAS, on ITSELF. This runs SECOND on purpose: see the module
    // header's ordering note. A grant-then-crash leaves a row granted but
    // unmarked (silent, and a re-run repairs it); the reverse order would
    // leave it marked but ungranted — mailed about a trial it never received.
    const mark = await db.user.updateMany({
      where: { id: row.candidate.id, migratedFromV1At: null },
      data: { migratedFromV1At: now },
    });
    if (mark.count === 1) marked++;
  }

  const granted = rows.filter((r) => r.decision.grant).length;
  const summary: MigrationSummary = {
    candidates: rows.length,
    granted,
    skipped: rows.length - granted,
    written,
    racedAndSkipped,
    marked,
  };
  console.log(
    `${tag} candidates=${summary.candidates} would-grant=${summary.granted} ` +
      `skip=${summary.skipped}` +
      (apply
        ? ` written=${summary.written} raced=${summary.racedAndSkipped} marked=${summary.marked}`
        : ` would-mark=${summary.candidates}`),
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
