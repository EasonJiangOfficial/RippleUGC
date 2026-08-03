/**
 * One-time repair for the two data sets left behind by bugs C4 and C6.
 *
 * ⚠️  NOT RUN. Written for owner approval — `--apply` is required before this
 *     writes anything, and the default dry run only prints a plan.
 *
 * The code fixes in this PR stop both bad sets being PRODUCED. Neither heals a
 * row that already exists, and neither set can heal itself:
 *
 *  • C4 — ScheduledPosts whose status describes PostTargets that a
 *    ConnectedAccount delete cascaded away. 156 production rows sit at
 *    PARTIALLY_PUBLISHED with EVERY surviving target PUBLISHED (155 of them
 *    creativePhase ERROR, 1 POSTED). Nothing downstream can fix them: the
 *    worker's recovery cron only settles targets FROM PUBLISHING,
 *    `retryPublishTarget` only recomputes when a retry publishes a target, and
 *    the row either would have acted on is gone. The UI can't either — PATCH
 *    409s (PARTIALLY_PUBLISHED is not editable) and DELETE 409s on the
 *    live-parent guard.
 *
 *  • C6 — ScheduledPosts still carrying the `sortOrder = 0` "needs backfill"
 *    sentinel written by the two Drive importers. 818 rows, 770 joined to a
 *    Drive-imported Video, 224 created in the last 7 days. `sortOrder DESC` is
 *    the planner's PRIMARY sort key, so these sort BELOW everything.
 *
 * ── SAFETY CONTRACT ──────────────────────────────────────────────────────
 *  1. Dry run by default. `--apply` is the only way to write.
 *  2. Every write is a COMPARE-AND-SET `updateMany` that repeats the row's
 *     original state in `where`. A row a human or the worker changed between
 *     the read and the write matches 0 rows and is SKIPPED, never clobbered.
 *     The skip is counted and printed.
 *  3. Read-only outside those two `updateMany` shapes. No deletes, no
 *     publishes, no provider calls, no payouts, no emails, no queue jobs.
 *  4. Idempotent — a second run finds nothing left to do.
 *  5. Each leg can be run alone (`--only=c4` / `--only=c6`).
 *
 * ── C4 LEG ───────────────────────────────────────────────────────────────
 * Re-settles each candidate with the EXACT ladder the live code now uses —
 * `derivePublishStatus` from lib/posts/publish-summary.ts, the same function
 * worker/index.ts and lib/posts/recompute-status.ts call — so the backfill can
 * never invent a status the running system wouldn't. Rows whose computed
 * status equals their stored status are left alone.
 *
 * Default scope is the narrow, directly-evidenced shape: status
 * PARTIALLY_PUBLISHED, at least one target, and EVERY target settled
 * (no PUBLISHING / SCHEDULED). `--all-settled` widens it to FAILED parents with
 * fully-settled targets as well; read the printed plan before using it.
 *
 * `creativePhase` moves only when `creativePhaseForPublishOutcome` has an
 * opinion (PUBLISHED → POSTED, PARTIALLY_PUBLISHED/FAILED → ERROR), matching
 * the live recompute. Two columns are touched: `status`, `creativePhase`.
 *
 * It deliberately does NOT run `runPublishOutcomeEffects`: these posts went
 * live weeks-to-months ago and already got whatever mail they were going to
 * get. Emailing 156 "your post published successfully" notices during a
 * backfill would be the loudest possible way to repair a silent bug.
 *
 * ── C6 LEG ───────────────────────────────────────────────────────────────
 * Replaces `sortOrder = 0` with `INITIAL_TOP_SORT_ORDER + rank`, ranked PER
 * USER by `createdAt ASC` so the newest sentinel row ends up on top and the
 * whole set lands in the same 1 000 000+ band `POST /api/posts` and
 * `lib/posts/ensure-daily-rows.ts` write into.
 *
 * ⚠️ JUDGMENT CALL, FLAGGED FOR THE OWNER: a flat `INITIAL_TOP_SORT_ORDER` for
 * all of them is simpler but leaves every row TIED, falling through to the
 * scheduledAt/id tiebreaks and scrambling import order. Ranking preserves it.
 * Ranking per user (not globally) keeps one heavy account from pushing every
 * other user's rows into a high band. Say the word and this becomes one line.
 *
 * These values coexist with the planner's flat-drag rebalance (#1242), which
 * re-stamps a dragged run at `(n-i) * REBALANCE_STEP`: a later drag simply
 * re-ranks whatever it touches. Nothing here is load-bearing for that path — it
 * only lifts these rows out of the sentinel bucket they can never leave on
 * their own.
 *
 * ── USAGE ────────────────────────────────────────────────────────────────
 *   # plan only (safe, read-only):
 *   npx dotenv -e .env.local -- npx tsx scripts/backfill-stranded-posts-and-sort-order.ts
 *
 *   # after the plan has been read and approved:
 *   npx dotenv -e .env.local -- npx tsx scripts/backfill-stranded-posts-and-sort-order.ts --apply
 *
 *   flags: --apply  --only=c4|c6  --all-settled  --limit=N
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { derivePublishStatus } from "@/lib/posts/publish-summary";
import { creativePhaseForPublishOutcome } from "@/lib/planner/publish-creative-phase";
import { INITIAL_TOP_SORT_ORDER } from "@/lib/planner/sort-order";

const argv = process.argv.slice(2);
const APPLY = argv.includes("--apply");
const ALL_SETTLED = argv.includes("--all-settled");
const ONLY = (argv.find((a) => a.startsWith("--only=")) ?? "").split("=")[1] ?? "";
const LIMIT = Number(
  (argv.find((a) => a.startsWith("--limit=")) ?? "").split("=")[1] ?? "0",
);

const runC4 = ONLY === "" || ONLY === "c4";
const runC6 = ONLY === "" || ONLY === "c6";

const tag = APPLY ? "[apply]" : "[dry-run]";

/** Statuses whose targets have NOT settled — a post with any of these is live. */
const IN_FLIGHT_TARGET_STATUSES = new Set(["PUBLISHING", "SCHEDULED"]);

async function backfillStrandedPosts(): Promise<void> {
  console.log(`\n${tag} ── C4: ScheduledPosts stranded by a target cascade ──`);

  const candidateStatuses = ALL_SETTLED
    ? (["PARTIALLY_PUBLISHED", "FAILED"] as const)
    : (["PARTIALLY_PUBLISHED"] as const);

  const posts = await prisma.scheduledPost.findMany({
    where: { status: { in: [...candidateStatuses] } },
    select: {
      id: true,
      status: true,
      creativePhase: true,
      targets: { select: { status: true } },
    },
    orderBy: { id: "asc" },
    ...(LIMIT > 0 ? { take: LIMIT } : {}),
  });

  let planned = 0;
  let written = 0;
  let racedAndSkipped = 0;
  const byTransition = new Map<string, number>();

  for (const post of posts) {
    const total = post.targets.length;
    // A post with NO targets is out of scope: the live code declines to invent
    // an outcome from an empty tally, and so does this.
    if (total === 0) continue;
    if (post.targets.some((t) => IN_FLIGHT_TARGET_STATUSES.has(t.status))) continue;

    const countOf = (s: string): number =>
      post.targets.filter((t) => t.status === s).length;

    const finalStatus = derivePublishStatus({
      total,
      published: countOf("PUBLISHED"),
      failed: countOf("FAILED"),
      cancelled: countOf("CANCELLED"),
      stillProcessing: 0,
    });
    if (finalStatus === "PUBLISHING") continue; // unreachable here, belt-and-braces
    const nextPhase = creativePhaseForPublishOutcome(finalStatus);

    const statusChanges = finalStatus !== post.status;
    const phaseChanges = nextPhase != null && nextPhase !== post.creativePhase;
    if (!statusChanges && !phaseChanges) continue;

    planned++;
    const key = `${post.status}/${post.creativePhase ?? "—"} → ${finalStatus}/${nextPhase ?? "—"}`;
    byTransition.set(key, (byTransition.get(key) ?? 0) + 1);

    if (!APPLY) continue;

    // COMPARE-AND-SET: the row must still look exactly as it did when read.
    const res = await prisma.scheduledPost.updateMany({
      where: {
        id: post.id,
        status: post.status,
        creativePhase: post.creativePhase,
      },
      data: {
        status: finalStatus,
        ...(nextPhase ? { creativePhase: nextPhase } : {}),
      },
    });
    if (res.count === 1) written++;
    else racedAndSkipped++;
  }

  console.log(`${tag} scanned ${posts.length} candidate row(s)`);
  for (const [transition, n] of [...byTransition].sort((a, b) => b[1] - a[1])) {
    console.log(`${tag}   ${n.toString().padStart(5)} × ${transition}`);
  }
  console.log(`${tag} would change: ${planned}`);
  if (APPLY) {
    console.log(`${tag} written: ${written}, skipped (raced): ${racedAndSkipped}`);
  }
}

async function backfillSortOrderSentinel(): Promise<void> {
  console.log(`\n${tag} ── C6: ScheduledPosts at the sortOrder = 0 sentinel ──`);

  const rows = await prisma.scheduledPost.findMany({
    where: { sortOrder: 0 },
    select: { id: true, userId: true, createdAt: true },
    // Oldest first per user, so the LAST rank (highest sortOrder, top of the
    // DESC list) goes to the newest sentinel row.
    orderBy: [{ userId: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    ...(LIMIT > 0 ? { take: LIMIT } : {}),
  });

  const rankByUser = new Map<string, number>();
  let written = 0;
  let racedAndSkipped = 0;
  const perUser = new Map<string, number>();

  for (const row of rows) {
    const rank = (rankByUser.get(row.userId) ?? 0) + 1;
    rankByUser.set(row.userId, rank);
    perUser.set(row.userId, rank);
    const nextSortOrder = INITIAL_TOP_SORT_ORDER + rank;

    if (!APPLY) continue;

    // COMPARE-AND-SET on the sentinel: a row someone dragged in the meantime
    // no longer has sortOrder 0 and is left exactly as they left it.
    const res = await prisma.scheduledPost.updateMany({
      where: { id: row.id, sortOrder: 0 },
      data: { sortOrder: nextSortOrder },
    });
    if (res.count === 1) written++;
    else racedAndSkipped++;
  }

  console.log(`${tag} found ${rows.length} sentinel row(s) across ${perUser.size} user(s)`);
  const heaviest = [...perUser].sort((a, b) => b[1] - a[1]).slice(0, 5);
  for (const [userId, n] of heaviest) {
    console.log(`${tag}   ${n.toString().padStart(5)} rows — user ${userId}`);
  }
  console.log(
    `${tag} would write sortOrder ${INITIAL_TOP_SORT_ORDER + 1}..${INITIAL_TOP_SORT_ORDER}+rank per user`,
  );
  if (APPLY) {
    console.log(`${tag} written: ${written}, skipped (raced): ${racedAndSkipped}`);
  }
}

async function main(): Promise<void> {
  if (!APPLY) {
    console.log(
      "[dry-run] NOTHING WILL BE WRITTEN. Re-run with --apply once the plan below is approved.",
    );
  }
  if (runC4) await backfillStrandedPosts();
  if (runC6) await backfillSortOrderSentinel();
}

main()
  .then(async () => {
    await prisma.$disconnect();
    console.log(`\n${tag} Done.`);
    process.exit(0);
  })
  .catch(async (err) => {
    await prisma.$disconnect();
    console.error(`${tag} FAILED:`, err);
    process.exit(1);
  });
