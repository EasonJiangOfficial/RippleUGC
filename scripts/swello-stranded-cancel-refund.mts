/**
 * ═══ THE STRANDED `SWELLO_PENDING` CANCEL + REFUND TOOL ════════════════════
 *
 * Owner ruling, 2026-09-10: **stranded SWELLO_PENDING posts are CANCELLED AND
 * REFUNDED.**
 *
 * ─── WHAT "STRANDED" MEANS, AND WHY THESE ROWS CAN NEVER PUBLISH ───────────
 * A post stamped `publishTransport = "SWELLO_PENDING"` was SELECTED for the
 * Swello rail and never authorized. Both rails then refuse it, permanently and
 * by design:
 *
 *   · the legacy publisher refuses any non-null transport
 *     (`assertLegacyPublishTransport`, lib/swello/publish-transport.ts:6-8);
 *   · Swello's own ready-post path answers `DISABLED` while the dispatch flag
 *     is off (lib/swello/ready-post.ts:28) and `BLOCKED` on any refusal.
 *
 * NOTHING SWEEPS THEM. They sit `SCHEDULED`, the scheduled time passes, and the
 * creator's content silently never goes out.
 *
 * ─── ⛔ AND THE REFUND IS NOT UNIFORM. THIS IS THE PART THAT COSTS MONEY ────
 * `createScheduledPostRow` (lib/scheduling/create.ts) DEFERS the creation debit
 * for a row that took the Swello transport under explicit account-default
 * consent, and charges a row that did not. So this population is a MIXTURE:
 * some of these posts were billed and are owed credits back, and some were
 * never billed and are owed NOTHING.
 *
 * Therefore this tool NEVER computes a refund from a price. Every figure it
 * prints and every credit it moves is derived from the CreditLedger through
 * `refundableCredits` / `refundCreditsInTx` (lib/credits/refund.ts) — the same
 * net-paid lineage `premiumPostChargeState` and the publish pipeline already
 * read. Emitting a refund for a row that was never debited would be inventing
 * money, and `refundCreditsInTx`'s per-reference bound (guard 2) would refuse
 * it anyway.
 *
 * ─── ⛔ WHO MAY RUN THIS ───────────────────────────────────────────────────
 * **THE OWNER. NOT AN AGENT.** Agents hold READ-ONLY production credentials
 * (CLAUDE.md, "Watch out"), so an `--apply` from an agent session must fail on
 * the write — but do not rely on that: this tool cancels real creators'
 * scheduled content and mints real credits. It was written and unit-tested by
 * an agent; it is RUN by a human who has read a dry run first.
 *
 * ─── ⛳ THE DRY RUN IS STRUCTURAL, NOT A DEFAULTED BOOLEAN ─────────────────
 * `runStrandedSweep` takes an OPTIONAL `apply` object carrying the executor
 * that performs the write. There is no `execute: boolean` anywhere in it. A dry
 * run cannot write because THERE IS NO WRITER IN SCOPE — not because a flag was
 * false. Inverting a comparison, deleting a `!`, or mis-parsing an argv can
 * therefore never turn a survey into a sweep; the only way to write is to
 * construct and hand over a cancel executor, which exactly one branch of the
 * command line below does.
 *
 * ─── IDEMPOTENT, AND RESUMABLE AFTER A CRASH MID-BATCH ────────────────────
 * Resumability lives in the DATABASE, not in a local checkpoint file — a file
 * would be a second source of truth that a crash can desynchronise.
 *
 *   · Each row is its own `cancelPendingSwelloPost` transaction. A crash leaves
 *     completed rows fully done (cancelled AND refunded — one transaction) and
 *     untouched rows untouched. There is no half-row.
 *   · A cancelled row KEEPS its `SWELLO_PENDING` marker
 *     (lib/swello/cancel-pending.ts), so a re-run finds it again, sees
 *     `status = CANCELLED`, and returns `duplicate: true` having refunded 0.
 *   · The refund carries the fixed key `swello:pending-cancel:<postId>`
 *     (`pendingSwelloCancelRefundKey`), so even a re-derived attempt is acked
 *     by `refundCreditsInTx` guard 1 rather than posting a second REFUND.
 *
 * Running it twice is a no-op. Running it after a crash finishes the job.
 *
 * ─── RUN IT ───────────────────────────────────────────────────────────────
 *   1. SIZE THE BLAST RADIUS FIRST (counts + ages only, touches no ledger):
 *        node --env-file=.env.local --import tsx \
 *          scripts/swello-stranded-cancel-refund.mts --mode=size
 *
 *   2. READ THE DRY RUN (THE DEFAULT — per row, with the money, writes nothing):
 *        node --env-file=.env.local --import tsx \
 *          scripts/swello-stranded-cancel-refund.mts
 *
 *   3. ONLY THEN APPLY. `--expect=<n>` must equal the number of rows the dry
 *      run said it would cancel; a mismatch REFUSES, because it means the
 *      population moved under you since you read it:
 *        node --env-file=.env.local --import tsx \
 *          scripts/swello-stranded-cancel-refund.mts --apply --expect=17
 *
 *   `--limit=<n>` bounds a batch in every mode.
 *
 * ⛔ THIS TOOL NEVER ENABLES DISPATCH AND NEVER CALLS A PROVIDER. It is
 * local-only cancellation: `cancelPendingSwelloPost` refuses any row that has a
 * Swello operation, because such a row may have reached Swello and must be
 * cancelled THERE first.
 */
import { PrismaClient } from "@prisma/client";

import {
  STRANDED_SWELLO_PENDING_WHERE,
  surveyStrandedSwelloPost,
  cancelPendingSwelloPost,
  type CancelPendingSwelloResult,
  type StrandedRowSurvey,
} from "../lib/swello/cancel-pending";

// ═══════════════════════════════════════════════════════════════════════════
// MODE 1 — SIZE THE BLAST RADIUS. Counts and ages, nothing else.
// ═══════════════════════════════════════════════════════════════════════════

/** The only ScheduledPost fields sizing reads. */
export interface StrandedSizingRow {
  id: string;
  userId: string;
  status: string;
  scheduledAt: Date;
  createdAt: Date;
}

export interface StrandedSizing {
  total: number;
  creators: number;
  byStatus: Record<string, number>;
  /** Rows whose scheduled time has already passed — the content that has
   *  already silently failed to go out. This is the number that matters to a
   *  support conversation. */
  alreadyMissed: number;
  stillFuture: number;
  oldestScheduledAt: Date | null;
  newestScheduledAt: Date | null;
  oldestCreatedAt: Date | null;
  /** Age since creation, in whole days, bucketed. */
  ageBuckets: Array<{ label: string; count: number }>;
}

const AGE_BUCKETS: ReadonlyArray<{ label: string; maxDays: number }> = [
  { label: "0-1d", maxDays: 1 },
  { label: "1-7d", maxDays: 7 },
  { label: "7-30d", maxDays: 30 },
  { label: "30-90d", maxDays: 90 },
  { label: "90d+", maxDays: Number.POSITIVE_INFINITY },
];

const DAY_MS = 86_400_000;

/**
 * Pure. Given the stranded rows and a clock, say how big and how old the
 * problem is. Separated from the query so the arithmetic is testable without a
 * database — and so `--mode=size` and the dry-run header can never disagree,
 * because both call this.
 */
export function summarizeStranded(
  rows: readonly StrandedSizingRow[],
  now: Date,
): StrandedSizing {
  const byStatus: Record<string, number> = {};
  const creators = new Set<string>();
  const buckets = AGE_BUCKETS.map(b => ({ label: b.label, count: 0 }));
  let alreadyMissed = 0;
  let oldestScheduledAt: Date | null = null;
  let newestScheduledAt: Date | null = null;
  let oldestCreatedAt: Date | null = null;

  for (const row of rows) {
    byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
    creators.add(row.userId);
    if (row.scheduledAt.getTime() <= now.getTime()) alreadyMissed += 1;
    if (!oldestScheduledAt || row.scheduledAt < oldestScheduledAt) oldestScheduledAt = row.scheduledAt;
    if (!newestScheduledAt || row.scheduledAt > newestScheduledAt) newestScheduledAt = row.scheduledAt;
    if (!oldestCreatedAt || row.createdAt < oldestCreatedAt) oldestCreatedAt = row.createdAt;
    // A clock skew (a row created "in the future") floors at 0 rather than
    // landing in no bucket at all — a row that vanishes from the totals is
    // worse than one in the wrong bucket.
    const ageDays = Math.max(0, (now.getTime() - row.createdAt.getTime()) / DAY_MS);
    const index = AGE_BUCKETS.findIndex(b => ageDays < b.maxDays);
    buckets[index === -1 ? buckets.length - 1 : index].count += 1;
  }

  return {
    total: rows.length,
    creators: creators.size,
    byStatus,
    alreadyMissed,
    stillFuture: rows.length - alreadyMissed,
    oldestScheduledAt,
    newestScheduledAt,
    oldestCreatedAt,
    ageBuckets: buckets,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// MODE 2/3 — THE SWEEP. `apply` absent ⇒ DRY RUN, structurally.
// ═══════════════════════════════════════════════════════════════════════════

/** The one write this tool can perform. Nothing else is reachable from here:
 *  an executor is the ONLY way a sweep can change anything. */
export type StrandedCancelExecutor = (input: {
  userId: string;
  scheduledPostId: string;
}) => Promise<CancelPendingSwelloResult>;

export interface StrandedSweepRow {
  survey: StrandedRowSurvey;
  /** Absent on a dry run — there was no executor to produce one. */
  applied?: CancelPendingSwelloResult;
  /**
   * Set when the apply's own locked re-decision disagreed with the survey's
   * unlocked prediction (the row moved between the two reads). Surfaced rather
   * than swallowed: it is the one thing that makes a dry run less than a
   * promise, so the operator must see it counted.
   */
  divergedFromPrediction?: string;
}

export interface StrandedSweepReport {
  /** Rows the sweep would cancel (dry run) or did cancel (apply). */
  cancel: StrandedSweepRow[];
  /** Already CANCELLED and owing nothing. A resumed run's completed work. */
  alreadyDone: StrandedSweepRow[];
  /**
   * ⚠️ ALREADY CANCELLED, BUT THE LEDGER STILL SHOWS AN OUTSTANDING CHARGE.
   * These were cancelled by SOME OTHER PATH that did not give the money back,
   * so this tool's own cancel is a `duplicate: true` no-op that refunds 0 —
   * and it does NOT refund them behind that path's back. Reported under their
   * own heading for an owner decision. See the report footer.
   */
  cancelledButUnrefunded: StrandedSweepRow[];
  /** Not touched, with the reason. */
  blocked: StrandedSweepRow[];
  /** The executor threw. The row is unchanged (one transaction) and a re-run
   *  will pick it up again. */
  failed: Array<{ survey: StrandedRowSurvey; error: string }>;
  totals: {
    rows: number;
    creditsToRefund: number;
    creditsRefunded: number;
    postsToCancel: number;
    postsCancelled: number;
    targetsToCancel: number;
  };
}

/**
 * Classify every surveyed row and, ONLY IF an executor was supplied, cancel it.
 *
 * ⛳ THE DRY-RUN CONTRACT IS THE SIGNATURE. There is no boolean to invert: with
 * `apply` omitted this function has no way to reach the database at all. That
 * is deliberate — see the file header.
 *
 * `onRow` is called as each row is decided so a long apply leaves a readable
 * partial log behind if it dies. It is progress reporting only and can never
 * affect the outcome.
 */
export async function runStrandedSweep(opts: {
  surveys: readonly StrandedRowSurvey[];
  apply?: { cancel: StrandedCancelExecutor };
  onRow?: (row: StrandedSweepRow) => void;
}): Promise<StrandedSweepReport> {
  const report: StrandedSweepReport = {
    cancel: [],
    alreadyDone: [],
    cancelledButUnrefunded: [],
    blocked: [],
    failed: [],
    totals: {
      rows: opts.surveys.length,
      creditsToRefund: 0,
      creditsRefunded: 0,
      postsToCancel: 0,
      postsCancelled: 0,
      targetsToCancel: 0,
    },
  };

  for (const survey of opts.surveys) {
    const owed = survey.refund.kind === "REFUND" ? survey.refund.credits : 0;

    if (survey.decision.action === "BLOCKED") {
      const row: StrandedSweepRow = { survey };
      report.blocked.push(row);
      opts.onRow?.(row);
      continue;
    }

    if (survey.decision.action === "ALREADY_CANCELLED") {
      // ⛔ NO REFUND IS ATTEMPTED HERE, EVEN WHEN ONE IS OUTSTANDING.
      // `cancelPendingSwelloPost` short-circuits an already-CANCELLED row to
      // `duplicate: true` BEFORE its refund call, so the money it is owed was
      // withheld by whichever path cancelled it. Minting it from this tool
      // would overrule a decision this tool cannot see. It is reported.
      const row: StrandedSweepRow = { survey };
      if (owed > 0) report.cancelledButUnrefunded.push(row);
      else report.alreadyDone.push(row);
      opts.onRow?.(row);
      continue;
    }

    // ─── action === "CANCEL" ────────────────────────────────────────────────
    report.totals.postsToCancel += 1;
    report.totals.targetsToCancel += survey.decision.targetsToCancel;
    report.totals.creditsToRefund += owed;

    const row: StrandedSweepRow = { survey };
    if (!opts.apply) {
      report.cancel.push(row);
      opts.onRow?.(row);
      continue;
    }

    try {
      const applied = await opts.apply.cancel({
        userId: survey.userId,
        scheduledPostId: survey.postId,
      });
      row.applied = applied;
      if (applied.status === "BLOCKED") {
        // The locked re-decision refused what the unlocked survey predicted.
        row.divergedFromPrediction =
          `predicted CANCEL, apply returned BLOCKED/${applied.reason} — the row changed between the survey and the write`;
        report.blocked.push(row);
      } else {
        report.totals.postsCancelled += 1;
        report.totals.creditsRefunded += applied.refundedCredits;
        if (applied.duplicate) {
          // Someone (or an earlier crashed run) got there first between the
          // survey and this write. Not an error; not a second refund either.
          row.divergedFromPrediction =
            "predicted CANCEL, apply found it already CANCELLED — counted as done, refunded 0";
          report.alreadyDone.push(row);
        } else if (applied.refundedCredits !== owed) {
          row.divergedFromPrediction =
            `predicted a ${owed}-credit refund, the ledger gave back ${applied.refundedCredits}`;
          report.cancel.push(row);
        } else {
          report.cancel.push(row);
        }
      }
    } catch (error) {
      // One transaction, so nothing was written for this row. A re-run picks
      // it up again — that is the resume path, and it needs no local state.
      report.failed.push({ survey, error: error instanceof Error ? error.message : String(error) });
    }
    opts.onRow?.(row);
  }

  return report;
}

// ═══════════════════════════════════════════════════════════════════════════
// THE REPORT. An operator must be able to read this and believe it, and a
// support person must be able to answer "what happened to my post" from it.
// ═══════════════════════════════════════════════════════════════════════════

function iso(d: Date | null): string {
  return d ? d.toISOString() : "—";
}

export function renderStrandedSizing(sizing: StrandedSizing): string[] {
  const lines = [
    `  stranded rows          : ${sizing.total}`,
    `  distinct creators      : ${sizing.creators}`,
    `  scheduled time PASSED  : ${sizing.alreadyMissed}   (content that already silently did not go out)`,
    `  still in the future    : ${sizing.stillFuture}`,
    `  scheduledAt range      : ${iso(sizing.oldestScheduledAt)}  ..  ${iso(sizing.newestScheduledAt)}`,
    `  oldest row created     : ${iso(sizing.oldestCreatedAt)}`,
    "  by status              :",
  ];
  for (const [status, count] of Object.entries(sizing.byStatus).sort()) {
    lines.push(`      ${status.padEnd(20)} ${count}`);
  }
  lines.push("  age since creation     :");
  for (const bucket of sizing.ageBuckets) {
    lines.push(`      ${bucket.label.padEnd(20)} ${bucket.count}`);
  }
  return lines;
}

/** One line per row, with everything a support person needs: the post, the
 *  creator, when it was meant to go out, whether it was charged, and why. */
export function renderStrandedRow(row: StrandedSweepRow): string {
  const s = row.survey;
  const charged =
    s.refund.chargedCredits > 0
      ? `charged ${s.refund.chargedCredits} (refunded so far ${s.refund.alreadyRefundedCredits})`
      : "NEVER CHARGED";
  const outcome = row.applied
    ? row.applied.status === "BLOCKED"
      ? `  -> APPLY: BLOCKED/${row.applied.reason}`
      : `  -> APPLY: CANCELLED, refunded ${row.applied.refundedCredits}${row.applied.duplicate ? " (duplicate)" : ""}`
    : "";
  const diverged = row.divergedFromPrediction ? `\n      !! ${row.divergedFromPrediction}` : "";
  return (
    `  ${s.postId}  creator=${s.userId}  scheduledAt=${s.scheduledAt.toISOString()}  status=${s.status}  targets=${s.targetCount}\n` +
    `      ${charged}\n` +
    `      ${s.why}${outcome}${diverged}`
  );
}

export function renderStrandedReport(report: StrandedSweepReport, applied: boolean): string[] {
  const lines: string[] = [];
  const section = (title: string, rows: StrandedSweepRow[]) => {
    lines.push("");
    lines.push(`── ${title} (${rows.length}) ${"─".repeat(Math.max(3, 60 - title.length))}`);
    if (rows.length === 0) lines.push("  (none)");
    for (const row of rows) lines.push(renderStrandedRow(row));
  };

  section(applied ? "CANCELLED + REFUNDED" : "WOULD CANCEL + REFUND", report.cancel);
  section("ALREADY DONE (idempotent no-op)", report.alreadyDone);
  section(
    "⚠️ ALREADY CANCELLED BUT STILL OWED CREDITS — NOT REFUNDED, NEEDS AN OWNER DECISION",
    report.cancelledButUnrefunded,
  );
  section("NOT TOUCHED", report.blocked);

  lines.push("");
  lines.push(`── FAILED (${report.failed.length}) ${"─".repeat(48)}`);
  if (report.failed.length === 0) lines.push("  (none)");
  for (const f of report.failed) {
    lines.push(`  ${f.survey.postId}  creator=${f.survey.userId}  ${f.error}`);
    lines.push("      nothing was written for this row; re-run to retry it");
  }

  lines.push("");
  lines.push("── TOTALS ─────────────────────────────────────────────────────");
  lines.push(`  rows surveyed           : ${report.totals.rows}`);
  lines.push(
    applied
      ? `  posts cancelled         : ${report.totals.postsCancelled} of ${report.totals.postsToCancel} actionable`
      : `  posts that would cancel : ${report.totals.postsToCancel}`,
  );
  lines.push(`  targets involved        : ${report.totals.targetsToCancel}`);
  lines.push(
    applied
      ? `  credits refunded        : ${report.totals.creditsRefunded} (predicted ${report.totals.creditsToRefund})`
      : `  credits that would move : ${report.totals.creditsToRefund}`,
  );
  if (report.cancelledButUnrefunded.length > 0) {
    lines.push("");
    lines.push(
      "  ⚠️ Some rows were cancelled by another path while still holding a charge.",
    );
    lines.push(
      "     This tool does NOT refund those — it cannot see why that path withheld",
    );
    lines.push(
      "     the money. Decide per row and use the normal refund path if they are owed.",
    );
  }
  return lines;
}

// ═══════════════════════════════════════════════════════════════════════════
// ARGUMENT PARSING — pure, exported, and therefore testable.
//
// ⛔ THIS LIVES OUT HERE FOR A REASON. It was inline in the entrypoint below,
// where no test could reach it, and it shipped a bug that turned
// `--apply=false` into a REAL apply: the flag lookup matched both `--apply`
// and `--apply=<anything>`, and the resulting STRING is truthy. On a script
// that cancels live creator posts and mints refunds, the safest-looking
// spelling an operator could type was the one that wrote to production.
// A money switch that cannot be unit tested is a money switch that is wrong.
// ═══════════════════════════════════════════════════════════════════════════

export type StrandedCliMode = "size" | "plan" | "apply";

export interface StrandedCliArgs {
  mode: StrandedCliMode;
  /** True ONLY when the write branch is fully authorized. */
  apply: boolean;
  limit?: number;
  expect?: number;
}

/**
 * Parse the CLI. Returns `{ error }` rather than exiting, so the caller owns
 * the process and tests do not have to trap `process.exit`.
 */
export function parseStrandedCliArgs(
  argv: readonly string[],
): { args: StrandedCliArgs } | { error: string } {
  const err = (error: string) => ({ error });
  const valued = (name: string) => argv.find((a) => a.startsWith(`--${name}=`));
  const value = (name: string) => valued(name)?.slice(name.length + 3);

  // `--apply` is a BARE switch. There is no honest reading of `--apply=false`
  // on a script that cancels posts, so it is refused loudly rather than
  // silently reinterpreted in either direction.
  const applyWithValue = valued("apply");
  if (applyWithValue) {
    return err(
      `--apply takes no value; it is a bare switch. You wrote "${applyWithValue}".\n` +
        "  To WRITE:          pass --apply (and --expect=<n>).\n" +
        "  To change NOTHING: omit --apply entirely.\n" +
        "  Refusing, because this spelling used to mean APPLY regardless of the value.",
    );
  }
  const applySwitch = argv.includes("--apply");

  const mode = (value("mode") ?? (applySwitch ? "apply" : "plan")) as StrandedCliMode;
  if (!["size", "plan", "apply"].includes(mode)) {
    return err(`unknown --mode=${mode}. Use size | plan | apply.`);
  }

  // Both spellings must agree, so neither a stray `--mode=apply` nor a stray
  // `--apply` is enough on its own to reach the write branch.
  const apply = mode === "apply" && applySwitch;
  if (mode === "apply" && !apply) {
    return err("--mode=apply also requires the explicit --apply flag.");
  }

  const limitRaw = value("limit");
  const limit = limitRaw ? Number(limitRaw) : undefined;
  if (limitRaw && (!Number.isInteger(limit) || limit! <= 0)) {
    return err(`--limit must be a positive integer, got ${limitRaw}`);
  }

  const expectRaw = value("expect");
  const expect = expectRaw ? Number(expectRaw) : undefined;
  if (apply && (expectRaw === undefined || !Number.isInteger(expect) || expect! < 0)) {
    return err(
      "--apply requires --expect=<n>, the number of rows the dry run said it would cancel.\n" +
        "  Run the dry run first and pass its 'posts that would cancel' figure back in.\n" +
        "  A mismatch means the population moved since you read it, and the sweep stops.",
    );
  }

  return { args: { mode, apply, limit, expect } };
}

// ═══════════════════════════════════════════════════════════════════════════
// THE COMMAND LINE. Guarded so importing this module for tests runs no I/O.
// ═══════════════════════════════════════════════════════════════════════════
if (process.argv[1]?.includes("swello-stranded-cancel-refund")) {
  const fail = (msg: string): never => {
    console.error(`\nREFUSING TO RUN.\n  ${msg}\n`);
    process.exit(1);
  };

  // ONE parser, the same one the tests exercise. Nothing about which arguments
  // authorize a write is decided here any more.
  const parsed = parseStrandedCliArgs(process.argv.slice(2));
  if ("error" in parsed) fail(parsed.error);
  const { mode, apply: APPLY, limit, expect } = (parsed as { args: StrandedCliArgs }).args;

  if (!process.env.DATABASE_URL) fail("DATABASE_URL is not set.");

  const db = new PrismaClient();
  const now = new Date();

  console.log("");
  console.log("Stranded SWELLO_PENDING cancel + refund  (owner ruling 2026-09-10)");
  console.log(`  mode      : ${APPLY ? "APPLY (cancels posts and mints refunds)" : mode === "size" ? "SIZE (counts only)" : "DRY RUN (writes nothing)"}`);
  console.log(`  clock     : ${now.toISOString()}`);
  console.log(`  limit     : ${limit ?? "none"}`);
  console.log("");

  const sizingRows = await db.scheduledPost.findMany({
    where: STRANDED_SWELLO_PENDING_WHERE,
    select: { id: true, userId: true, status: true, scheduledAt: true, createdAt: true },
    orderBy: { scheduledAt: "asc" },
  });
  const sizing = summarizeStranded(sizingRows, now);
  console.log("── BLAST RADIUS ───────────────────────────────────────────────");
  for (const line of renderStrandedSizing(sizing)) console.log(line);
  console.log("");

  if (mode === "size") {
    await db.$disconnect();
    process.exit(0);
  }

  const ids = (limit ? sizingRows.slice(0, limit) : sizingRows).map(r => r.id);
  console.log(`Surveying ${ids.length} row(s) against the credit ledger...`);
  const surveys: StrandedRowSurvey[] = [];
  for (const id of ids) {
    const survey = await surveyStrandedSwelloPost(db, id);
    // A row deleted between the two reads is simply gone; there is nothing to
    // cancel or refund and no reason to fail the batch over it.
    if (survey) surveys.push(survey);
  }

  if (APPLY) {
    const actionable = surveys.filter(s => s.decision.action === "CANCEL").length;
    if (actionable !== expect) {
      await db.$disconnect();
      fail(
        `--expect=${expect} but ${actionable} row(s) are currently actionable.\n` +
          "  The population moved since your dry run. Re-read the dry run and try again.",
      );
    }
  }

  const report = await runStrandedSweep({
    surveys,
    // ⛳ THE ONLY WRITER. Present on exactly this branch and nowhere else.
    apply: APPLY ? { cancel: cancelPendingSwelloPost } : undefined,
    // Streamed so a crash mid-batch still leaves a readable record of every
    // row that was already decided.
    onRow: APPLY ? row => console.log(renderStrandedRow(row)) : undefined,
  });

  console.log("");
  for (const line of renderStrandedReport(report, APPLY)) console.log(line);
  console.log("");
  if (!APPLY) {
    console.log("Nothing was written. To apply, re-run with:");
    console.log(`  --apply --expect=${report.totals.postsToCancel}`);
    console.log("");
  }

  await db.$disconnect();
  process.exit(report.failed.length > 0 ? 1 : 0);
}
