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
 * ═══ THE COHORT, AND THE COPY GATE NARROWING IT ════════════════════════════
 * The migrated cohort is `migratedFromV1At IS NOT NULL` — the same predicate
 * the in-app notice uses (`isMigratedFromV1`), so the two surfaces cannot
 * disagree about who was migrated. Rows with no email are skipped and counted,
 * never guessed at.
 *
 * ⚠️ BUT THIS QUERY ADDS `creatorTrialGrantedAt IS NOT NULL`, AND THAT IS A
 * DELIBERATE, TEMPORARY GATE ON THE COPY — not a claim about who was migrated.
 *
 * Since the cohort marker was decoupled from the trial grant
 * (`scripts/migrate-pre-v2-users-to-trial.ts`), the migrated set includes the
 * ~60 paying legacy PRO/MAX subscribers who were marked but deliberately NOT
 * granted a trial. The current deck (`lib/plan/v1-migration-notice.ts`)
 * describes LOSSES and a 5-video trial: "refreshes are gone", "the editing
 * tools you had are no longer part of your plan". None of that is true for
 * someone who is still paying us and never received a trial. Mailing them that
 * deck is worse than mailing them nothing, and mail cannot be recalled.
 *
 * So payers are MARKED (the data is right, and support can see it) but SILENT
 * until payer copy exists. Marked-but-silent is recoverable — a later run mails
 * them the moment the clause is removed. Mailed-the-wrong-thing is not.
 *
 * ⛔ REMOVING THIS CLAUSE IS SHIPPING THE PAYER MAIL. Do it in the same change
 * that lands branched payer copy, never on its own, and re-read the dry run
 * before `--send`: the recipient count will jump by the payer cohort.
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

export interface SweepResult {
  /** Rows matching the cohort. */
  candidates: number;
  /** Rows with a usable email address. */
  mailable: number;
  /** Skipped for having no email on the row. */
  missingEmail: number;
  /** Newly queued this run. Always 0 on a dry run. */
  enqueued: number;
  /** Already queued by an earlier run. Always 0 on a dry run. */
  deduped: number;
}

export async function sweepV1MigrationEmails(
  apply: boolean,
): Promise<SweepResult> {
  const users = await prisma.user.findMany({
    // ⚠️ THE SECOND CLAUSE IS A COPY GATE, NOT A COHORT DEFINITION — see the
    // module header. The migrated cohort is `migratedFromV1At IS NOT NULL`;
    // `creatorTrialGrantedAt IS NOT NULL` narrows it to the rows the CURRENT
    // copy deck is actually true for. Remove it in the same change that ships
    // payer copy — never before, and never on its own.
    where: { migratedFromV1At: { not: null }, creatorTrialGrantedAt: { not: null } },
    select: {
      id: true,
      email: true,
      migratedFromV1At: true,
      v1NoticeDismissedAt: true,
    },
    orderBy: { migratedFromV1At: "asc" },
  });

  const result: SweepResult = {
    candidates: users.length,
    mailable: 0,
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

    if (!apply) {
      console.log(
        `  WOULD MAIL  ${user.email}  (migrated ${user.migratedFromV1At?.toISOString()})`,
      );
      continue;
    }

    const queued = await enqueueV1MigrationEmail({
      id: user.id,
      email: user.email,
      migratedFromV1At: user.migratedFromV1At,
      v1NoticeDismissedAt: user.v1NoticeDismissedAt,
    });
    if (!queued) {
      // Unreachable given the query, and cheap to keep honest if the query
      // is ever widened: the template refuses non-migrated users itself.
      console.log(`  SKIP  ${user.email} (not a migrated user)`);
      continue;
    }
    if (queued.deduped) {
      result.deduped += 1;
      console.log(`  ALREADY QUEUED  ${user.email}`);
    } else {
      result.enqueued += 1;
      console.log(`  QUEUED  ${user.email}`);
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
