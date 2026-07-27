/**
 * Prioritized, resumable, budget-capped backfill of video mirrors.
 *
 * DRY-RUN BY DEFAULT. Nothing is enqueued and nothing is spent unless you pass
 * `--apply` explicitly.
 *
 * Usage
 * ─────
 *   # See the plan and what it would cost (safe, no writes, no provider calls):
 *   DOTENV_CONFIG_PATH=.env.local npx tsx -r dotenv/config \
 *     scripts/backfill-warm-video-mirrors.ts
 *
 *   # Actually enqueue, capped at 400 metered calls for this run:
 *   DOTENV_CONFIG_PATH=.env.local npx tsx -r dotenv/config \
 *     scripts/backfill-warm-video-mirrors.ts --apply --budget 400
 *
 * Flags
 * ─────
 *   --apply          Actually enqueue. WITHOUT THIS NOTHING HAPPENS.
 *   --budget N       Max metered tiktok-api23 calls this run may cause.
 *                    Default: whatever is left under the WARM tier ceiling
 *                    today (45% of the daily limit, minus today's spend).
 *   --tier 1|2|all   Which priority tier(s) to process. Default: all.
 *   --limit N        Hard cap on rows enqueued, on top of the budget cap.
 *
 * ## Why this script ENQUEUES rather than mirroring inline
 *
 * Everything that makes mirroring safe already lives on the queue path: the
 * per-call budget gate, the in-process resolve retry loop, the cooldown
 * bookkeeping, the S3 upload caps, the concurrency bound, and — critically —
 * the warm/live split that keeps a speculative failure from dead-ending a real
 * user. A script that re-implemented the download inline would duplicate all of
 * it and drift. So this selects and enqueues; `worker/video-mirror.ts`'s warm
 * pool does the work, paced by its own limiter and cut off by the warm budget
 * tier. That also means an interrupted run costs nothing extra — the work
 * already queued simply continues.
 *
 * ## Budget: why the default is derived, not a constant
 *
 * The ceiling that matters is a shared one. tiktok-api23 is capped at
 * 6,000 calls/day (lib/scrape/tiktok-api23-budget.ts), and live scraping
 * already burns ~950–1,050 of them. Warm work is gated at 45% of the daily
 * limit — 2,700 — so this script's default budget is `2,700 − today's spend`,
 * read from the SAME Redis counter the gate reads. That has the property the
 * brief asks for: it can never exhaust the provider ceiling, because it stops
 * with the entire bulk band (2,700→4,800) and the whole interactive reserve
 * (4,800→6,000) still untouched. On a heavy scraping day the default shrinks
 * automatically.
 *
 * ## Priority order (and the negative result behind it)
 *
 * TIER 1 — unmirrored TikTok TrendVideos inside the trending feed's 14-day
 * window, ranked by the same `trendScore` the feed itself ranks by. This is
 * where 21 of 21 observed TikTok plays came from. Ranked by `postedAt` DESC all
 * 21 fell in the top 44; ranked by `viewCount` DESC they sat at 318–628 of 818,
 * so **view count is anti-predictive** and is deliberately not used here.
 *
 * TIER 2 — top-3-by-viewCount per POPULAR TikTok creator: the exact rows
 * `listPopularCreators` renders on a card (`take: 3, orderBy viewCount desc`).
 * Openly speculative — there is exactly one TikTok PublicCreatorVideo play in
 * the product's entire history, and it was rank 20 within its creator, not
 * top-3. Included because it is the surface the owner hand-curates, and it is
 * cheap; skip it with `--tier 1` if you would rather not.
 *
 * NOT INCLUDED, ON PURPOSE: the ~3,600 remaining cold TikTok rows. 1,442 sit on
 * non-popular creators reachable only by deep-paginating the picker's "All" tab
 * (row 3,000 is page 125); the rest are TrendVideos outside the 14-day window
 * and therefore invisible to `getTrendingFeed` by construction. Warming them
 * would cost ~11,300 metered calls to cover zero observed plays.
 *
 * ## Resumability
 *
 * There is no cursor file and none is needed — the SELECTOR is the resume
 * state. It excludes `mirroredVideoKey != null` (already done) and, via
 * `shouldWarmMirror`, rows inside either failure cooldown. So a re-run
 * naturally continues: completed rows drop out because they are mirrored,
 * failed rows drop out for WARM_MIRROR_FAILURE_COOLDOWN_MS (7 days) instead of
 * re-burning ~3.2 calls each on the same doomed posts, and everything else is
 * still there in the same priority order.
 */
import { prisma } from "@/lib/prisma";
import { readUsageStrict } from "@/lib/capacity/counters";
import {
  TIKTOK_API23_PROVIDER_ID,
  dailyLimit,
  tierThreshold,
} from "@/lib/scrape/tiktok-api23-budget";
import {
  EXPECTED_CALLS_PER_TIKTOK_WARM,
  WARM_CANDIDATE_SELECT,
  WARM_POPULAR_CREATOR_TOP_N,
  WARM_TREND_RECENCY_DAYS,
  enqueueWarmMirrors,
  selectWarmTrendHead,
  type WarmMirrorCandidate,
} from "@/lib/inspiration/warm-mirror";
import { shouldWarmMirror } from "@/lib/inspiration/video-mirror";
import {
  resolveRunBudget,
  planWarmBackfill,
} from "@/lib/inspiration/warm-mirror-backfill";

interface Args {
  apply: boolean;
  budget: number | null;
  tier: "1" | "2" | "all";
  limit: number | null;
}

function parseArgs(argv: string[]): Args {
  const apply = argv.includes("--apply");
  const num = (flag: string): number | null => {
    const i = argv.indexOf(flag);
    if (i === -1) return null;
    const v = Number(argv[i + 1]);
    return Number.isFinite(v) && v > 0 ? Math.floor(v) : null;
  };
  const tierIdx = argv.indexOf("--tier");
  const rawTier = tierIdx === -1 ? "all" : argv[tierIdx + 1];
  const tier = rawTier === "1" || rawTier === "2" ? rawTier : "all";
  return { apply, budget: num("--budget"), tier, limit: num("--limit") };
}

/** One selected row plus which tier picked it — for the plan printout. */
interface PlannedRow {
  readonly row: WarmMirrorCandidate;
  readonly source: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO";
  readonly tier: 1 | 2;
  readonly label: string;
}

async function selectTier1(now: Date): Promise<PlannedRow[]> {
  const since = new Date(
    now.getTime() - WARM_TREND_RECENCY_DAYS * 24 * 60 * 60 * 1000,
  );
  const rows = await prisma.trendVideo.findMany({
    where: {
      platform: "TIKTOK",
      postedAt: { gte: since },
      mirroredVideoKey: null,
      thumbnailDeadAt: null,
      thumbnailUrl: { not: null },
    },
    orderBy: { postedAt: "desc" },
    take: 300,
    select: {
      ...WARM_CANDIDATE_SELECT,
      platform: true,
      viewCount: true,
      postedAt: true,
      creatorHandle: true,
    },
  });

  return selectWarmTrendHead(rows, rows.length, now)
    .filter((r) => shouldWarmMirror(r, now.getTime()))
    .map((r) => ({
      row: { ...r } as unknown as WarmMirrorCandidate,
      source: "TREND_VIDEO" as const,
      tier: 1 as const,
      label: `@${r.creatorHandle} ${r.viewCount.toLocaleString()} views`,
    }));
}

async function selectTier2(now: Date): Promise<PlannedRow[]> {
  const creators = await prisma.publicCreator.findMany({
    where: { platform: "TIKTOK", isPopular: true },
    select: { id: true, username: true },
  });

  const planned: PlannedRow[] = [];
  for (const creator of creators) {
    const rows = await prisma.publicCreatorVideo.findMany({
      where: { creatorId: creator.id, mirroredVideoKey: null, thumbnailDeadAt: null },
      orderBy: { viewCount: "desc" },
      take: WARM_POPULAR_CREATOR_TOP_N,
      select: { ...WARM_CANDIDATE_SELECT, viewCount: true },
    });
    for (const r of rows) {
      if (!shouldWarmMirror(r, now.getTime())) continue;
      planned.push({
        row: { ...r, platform: "TIKTOK" } as unknown as WarmMirrorCandidate,
        source: "PUBLIC_CREATOR_VIDEO",
        tier: 2,
        label: `@${creator.username} ${r.viewCount.toLocaleString()} views`,
      });
    }
  }
  return planned;
}

/**
 * Fail fast, and legibly, when `videoMirrorWarmAttemptedAt` has not been
 * migrated yet.
 *
 * Without this the first selector query dies with a raw `P2022` and a Prisma
 * stack trace pointing at a `findMany` — which reads like a bug in the script
 * rather than what it is: a deploy step that has not run. The column is the
 * thing that keeps a warm failure from dead-ending a real user's play for 24h
 * (see the migration's docstring), so running without it would be genuinely
 * unsafe, not merely broken — hence a hard stop rather than a fallback.
 */
async function assertMigrationApplied(): Promise<boolean> {
  // Asked of information_schema rather than by SELECTing the column, so a
  // missing migration produces THIS message and nothing else. Probing with a
  // real `findFirst` also works, but Prisma logs its own `prisma:error` block
  // first, and burying an actionable instruction under a stack trace is how
  // operators end up reading the trace instead of the instruction.
  const rows = await prisma.$queryRaw<{ count: bigint }[]>`
    SELECT COUNT(*)::bigint AS count
      FROM information_schema.columns
     WHERE table_name = 'TrendVideo'
       AND column_name = 'videoMirrorWarmAttemptedAt'
  `;
  if (Number(rows[0]?.count ?? 0) > 0) return true;

  console.error(
    "PREREQUISITE MISSING: the column `videoMirrorWarmAttemptedAt` does not " +
      "exist in this database.\n\n" +
      "  Apply prisma/migrations/20260726140000_video_mirror_warm_attempted_at\n" +
      "  (Vercel's build runs `prisma migrate deploy` automatically; for a\n" +
      "   manual run: `npx prisma migrate deploy`).\n\n" +
      "Refusing to continue. That column is what stops a speculative mirror " +
      "failure from stamping the LIVE 24h cooldown and turning a merely-cold " +
      "video into an instant dead end for real users — without it, warming " +
      "would make the product worse for exactly the rows it fails on.",
  );
  return false;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const now = new Date();

  if (!(await assertMigrationApplied())) {
    process.exitCode = 1;
    return;
  }

  // ─── Budget ─────────────────────────────────────────────────────────────
  const limit = dailyLimit();
  const warmCeiling = tierThreshold("warm", limit);
  let spentToday: number;
  try {
    spentToday = await readUsageStrict(TIKTOK_API23_PROVIDER_ID, "day");
  } catch (err) {
    console.error(
      `Could not read today's tiktok-api23 spend (${
        err instanceof Error ? err.message : String(err)
      }). Refusing to guess — re-run when Redis is reachable.`,
    );
    process.exitCode = 1;
    return;
  }
  const { headroom, budget, exhausted } = resolveRunBudget({
    warmCeiling,
    spentToday,
    requestedBudget: args.budget,
  });

  console.log("═══ warm video-mirror backfill ═══");
  console.log(`mode             : ${args.apply ? "APPLY (will enqueue)" : "DRY RUN (no writes)"}`);
  console.log(`tiktok-api23     : daily limit ${limit}, warm ceiling ${warmCeiling} (45%)`);
  console.log(`spent today      : ${spentToday}`);
  console.log(`warm headroom    : ${headroom} calls`);
  console.log(
    `run budget       : ${budget} calls${
      args.budget !== null ? " (--budget, clamped to headroom)" : " (default = headroom)"
    }`,
  );
  console.log(
    `bulk band untouched above ${warmCeiling} → ${tierThreshold("bulk", limit)}, ` +
      `interactive reserve above that → ${limit}`,
  );
  console.log("");

  if (exhausted) {
    console.log(
      `Today's warm allowance is already spent (${spentToday} ≥ ${warmCeiling}). ` +
        "Nothing to do — re-run after 00:00 UTC. Live scraping is unaffected: " +
        `the bulk band up to ${tierThreshold("bulk", limit)} and the interactive ` +
        `reserve up to ${limit} were never touched by warm work.`,
    );
    return;
  }

  // ─── Selection, in priority order ───────────────────────────────────────
  const planned: PlannedRow[] = [];
  if (args.tier === "1" || args.tier === "all") planned.push(...(await selectTier1(now)));
  if (args.tier === "2" || args.tier === "all") planned.push(...(await selectTier2(now)));

  const tier1Total = planned.filter((p) => p.tier === 1).length;
  const tier2Total = planned.filter((p) => p.tier === 2).length;

  // ─── Apply the budget and the row cap, in priority order ────────────────
  const plan = planWarmBackfill({
    eligible: planned,
    budget,
    limit: args.limit,
  });
  const selected = plan.selected;
  const deferred = plan.deferredCount;

  console.log("─── plan ───");
  console.log(`tier 1 (trending head, 14d, by trendScore) : ${tier1Total} eligible`);
  console.log(`tier 2 (popular-creator top-${WARM_POPULAR_CREATOR_TOP_N})            : ${tier2Total} eligible`);
  console.log(`total eligible                             : ${planned.length}`);
  console.log(
    `affordable within budget                   : ${plan.affordable} rows ` +
      `(@ ${EXPECTED_CALLS_PER_TIKTOK_WARM} calls/row expected)`,
  );
  console.log(`SELECTED THIS RUN                          : ${selected.length}`);
  console.log(`deferred to a later run                    : ${deferred}`);
  console.log(`projected spend                            : ~${plan.projectedCalls} calls`);
  console.log("");

  if (selected.length > 0) {
    console.log("─── first 10 in priority order ───");
    for (const p of selected.slice(0, 10)) {
      console.log(`  [tier ${p.tier}] ${p.source} ${p.row.id}  ${p.label}`);
    }
    if (selected.length > 10) console.log(`  … and ${selected.length - 10} more`);
    console.log("");
  }

  if (!args.apply) {
    console.log("DRY RUN — nothing was enqueued and no provider calls were made.");
    console.log("Re-run with --apply to enqueue. Recommended first run:");
    console.log("  … scripts/backfill-warm-video-mirrors.ts --apply --tier 1");
    return;
  }

  // ─── Enqueue, tallying as we go ─────────────────────────────────────────
  let enqueued = 0;
  let skipped = 0;
  let failed = 0;
  const byTier = { 1: 0, 2: 0 };

  for (const p of selected) {
    const summary = await enqueueWarmMirrors([p.row], p.source, now.getTime());
    enqueued += summary.enqueued;
    skipped += summary.skippedNotWarmable + summary.skippedNoSource;
    failed += summary.enqueueFailed;
    if (summary.enqueued > 0) byTier[p.tier]++;

    const done = enqueued + skipped + failed;
    if (done % 25 === 0 || done === selected.length) {
      const projected = Math.ceil(enqueued * EXPECTED_CALLS_PER_TIKTOK_WARM);
      console.log(
        `  … ${done}/${selected.length} processed — enqueued ${enqueued} ` +
          `(tier1 ${byTier[1]}, tier2 ${byTier[2]}), skipped ${skipped}, failed ${failed}, ` +
          `~${projected} calls projected, ~${Math.max(
            0,
            budget - projected,
          )} of run budget left`,
      );
    }
  }

  const spentAfter = await readUsageStrict(TIKTOK_API23_PROVIDER_ID, "day").catch(
    () => spentToday,
  );

  console.log("");
  console.log("─── result ───");
  console.log(`enqueued            : ${enqueued} (tier1 ${byTier[1]}, tier2 ${byTier[2]})`);
  console.log(`skipped (not warmable / no source) : ${skipped}`);
  console.log(`enqueue failures    : ${failed}`);
  console.log(`projected calls     : ~${Math.ceil(enqueued * EXPECTED_CALLS_PER_TIKTOK_WARM)}`);
  console.log(`counter at start/now: ${spentToday} → ${spentAfter}`);
  console.log(`still eligible after this run: ~${deferred}`);
  console.log("");
  console.log(
    "Jobs are now on the warm queue. worker/video-mirror.ts's warm pool drains " +
      "them at its own limiter (12/min) and STOPS on its own when today's spend " +
      `reaches the warm ceiling (${warmCeiling}). Live plays are unaffected — they ` +
      "run on a separate queue with a separate concurrency pool.",
  );
  console.log("Re-run this script tomorrow to continue; the selector resumes itself.");
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    // A CLI that needs Ctrl-C to exit is a CLI nobody trusts to run in a cron,
    // and this one does not exit on its own without help.
    //
    // WHY AN EXPLICIT EXIT RATHER THAN CLOSING THINGS. Importing `@/lib/queue`
    // — which this script does transitively, via warm-mirror.ts — constructs
    // TWENTY-THREE BullMQ Queues at module load, and each opens its own
    // ioredis connection from `getRedisConnection()`. They are therefore all
    // open here even on a `--dry-run` that enqueued nothing and named none of
    // them, and every one holds the event loop open. Closing the two this
    // feature added is worse than useless: it does not stop the hang (verified
    // empirically — the script printed its entire report and then sat there)
    // while implying a completeness it does not have, and enumerating all 23
    // would silently rot the moment someone adds a 24th.
    //
    // So: release what this script genuinely owns, then exit — but only AFTER
    // stdout has actually drained. `process.exit()` truncates pending async
    // writes, and stdout is a pipe (not a tty) under `| tee` or a cron's log
    // capture, which is exactly when losing the final lines of the report
    // matters most. The write-callback fires once the data has reached the OS.
    await prisma.$disconnect().catch(() => {});
    try {
      const { getPublisher } = await import("@/lib/redis-pubsub");
      await getPublisher().quit();
    } catch {
      /* already closed, or never opened */
    }
    await new Promise<void>((resolve) => process.stdout.write("", () => resolve()));
    process.exit(process.exitCode ?? 0);
  });
