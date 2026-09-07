/**
 * ONE-SHOT — tell every migrated legacy user what changed in V2. Re-runnable.
 *
 * ═══ DRY RUN BY DEFAULT, AND THE DEFAULT IS THE POINT ══════════════════════
 * With no flag this script WRITES NOTHING. It prints the recipients it would
 * mail and exits 0. Only `--send` enqueues, and even then "enqueue" is not
 * "deliver": rows land in `EmailOutbox` as PENDING and the worker's drain
 * (`drainOutbox`, lib/email/outbox.ts) is what talks to a provider. Nothing in
 * this file can put a message on the wire by itself, and importing it sends
 * nothing at all: the sweep runs only under the `require.main` guard at the
 * bottom.
 *
 * ═══ USAGE ════════════════════════════════════════════════════════════════
 *   # dry run (default, safe, writes nothing) — prints every recipient:
 *   npx dotenv -e .env.local -- npx tsx scripts/send-v1-migration-emails.ts
 *
 *   # after the recipient list has been read and approved:
 *   npx dotenv -e .env.local -- npx tsx scripts/send-v1-migration-emails.ts --send
 *
 * ═══ THE COHORT ═══════════════════════════════════════════════════════════
 * `migratedFromV1At IS NOT NULL` and nothing else — the same predicate the
 * in-app notice uses (`isMigratedFromV1`), so the two surfaces cannot disagree
 * about who was migrated. Rows with no email are skipped and counted, never
 * guessed at.
 *
 * ⛔ DO NOT ADD `creatorTrialGrantedAt IS NOT NULL` TO THIS QUERY. That clause
 * was a temporary copy gate on `v2/legacy-cutover-wiring` while only the trial
 * deck existed. Branched payer copy now lives in `v1MigrationCopyFor`, so the
 * sweep must mail BOTH cohorts. The grant timestamp is selected and passed
 * through so each recipient gets the right deck. Re-adding the clause would
 * silently drop the ~60 paying legacy subscribers this change exists to tell.
 *
 * `v1NoticeDismissedAt` is NOT part of the query. Dismissing the banner means "I
 * read it on screen", not "do not email me"; a user who dismissed it at 09:00
 * and would have been mailed at 09:05 is still owed the record in their inbox.
 *
 * ═══ IDEMPOTENT ═══════════════════════════════════════════════════════════
 * `enqueueV1MigrationEmail` keys each message `v1-migration:{userId}` with no
 * date in it, so a second `--send` re-enqueues the same keys, `enqueueEmail`
 * returns `deduped: true` for every one, and nobody is mailed twice. That makes
 * a re-run after a partial failure safe.
 *
 * ⛔ NEVER RUN AGAINST PRODUCTION FROM AN AGENT SESSION. This file is written,
 * tested, and left un-executed.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { enqueueV1MigrationEmail } from "@/lib/email/v1-migration";
import {
  V1_MIGRATION_EMAIL_SWEEP_WHERE,
  v1MigrationCohort,
  v1MigrationCopyFor,
  type V1MigrationCohort,
  type V1MigrationNoticeUser,
} from "@/lib/plan/v1-migration-notice";

export interface SweepResult {
  /** Rows matching the migrated set. */
  candidates: number;
  /** Rows with a usable email address. */
  mailable: number;
  /** Mailable rows `v1MigrationCohort` classifies as trial. */
  trial: number;
  /** Mailable rows `v1MigrationCohort` classifies as payer. */
  payer: number;
  /** Skipped for having no email on the row. */
  missingEmail: number;
  /** Newly queued this run. Always 0 on a dry run. */
  enqueued: number;
  /** Already queued by an earlier run. Always 0 on a dry run. */
  deduped: number;
}

/** Which notice a mailable migrated row is owed. Uses the shared discriminator. */
export function v1MigrationSweepNotice(
  user: V1MigrationNoticeUser,
): { cohort: V1MigrationCohort; subject: string } | null {
  const cohort = v1MigrationCohort(user);
  const copy = v1MigrationCopyFor(user);
  if (!cohort || !copy) return null;
  return { cohort, subject: copy.subject };
}

export async function sweepV1MigrationEmails(
  apply: boolean,
): Promise<SweepResult> {
  const users = await prisma.user.findMany({
    where: V1_MIGRATION_EMAIL_SWEEP_WHERE,
    select: {
      id: true,
      email: true,
      migratedFromV1At: true,
      v1NoticeDismissedAt: true,
      creatorTrialGrantedAt: true,
      stripeSubscriptionId: true,
    },
    orderBy: { migratedFromV1At: "asc" },
  });

  const result: SweepResult = {
    candidates: users.length,
    mailable: 0,
    trial: 0,
    payer: 0,
    missingEmail: 0,
    enqueued: 0,
    deduped: 0,
  };

  for (const user of users) {
    if (!user.email) {
      result.missingEmail += 1;
      console.log(`  SKIP  ${user.id} (no email on the row)`);
      continue;
    }
    result.mailable += 1;
    const notice = v1MigrationSweepNotice(user);
    if (notice?.cohort === "trial") result.trial += 1;
    else if (notice?.cohort === "payer") result.payer += 1;

    if (!apply) {
      console.log(
        `  WOULD MAIL  ${user.email}  cohort=${notice?.cohort ?? "unknown"}  ` +
          `notice=${notice?.subject ?? "none"}  (migrated ${user.migratedFromV1At?.toISOString()})`,
      );
      continue;
    }

    const queued = await enqueueV1MigrationEmail({
      id: user.id,
      email: user.email,
      migratedFromV1At: user.migratedFromV1At,
      v1NoticeDismissedAt: user.v1NoticeDismissedAt,
      creatorTrialGrantedAt: user.creatorTrialGrantedAt,
      stripeSubscriptionId: user.stripeSubscriptionId,
    });
    if (!queued) {
      // Unreachable given the query, and cheap to keep honest if the query
      // is ever widened: the template refuses non-migrated users itself.
      console.log(`  SKIP  ${user.email} (not a migrated user)`);
      continue;
    }
    if (queued.deduped) {
      result.deduped += 1;
      console.log(`  ALREADY QUEUED  ${user.email}  cohort=${notice?.cohort ?? "unknown"}`);
    } else {
      result.enqueued += 1;
      console.log(`  QUEUED  ${user.email}  cohort=${notice?.cohort ?? "unknown"}`);
    }
  }

  return result;
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--send");

  console.log(
    apply
      ? "V1 migration email sweep: SEND (rows will be written to EmailOutbox)"
      : "V1 migration email sweep: DRY RUN (nothing is written, pass --send to queue)",
  );

  const result = await sweepV1MigrationEmails(apply);

  console.log("");
  console.log(`  candidates    ${result.candidates}`);
  console.log(`  mailable      ${result.mailable}`);
  console.log(`  trial notice  ${result.trial}`);
  console.log(`  payer notice  ${result.payer}`);
  console.log(`  missing email ${result.missingEmail}`);
  console.log(`  enqueued      ${result.enqueued}`);
  console.log(`  already sent  ${result.deduped}`);
  if (!apply) {
    console.log("");
    console.log("Nothing was written. Re-run with --send to queue these.");
  }
}

// Import-safe: the sweep runs only when this file is executed directly, so a
// test or another module can import the functions above without mailing anyone.
if (require.main === module) {
  main()
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
