/**
 * Backfill: queue a FULL-history import for Outstand accounts that
 * connected BEFORE the connect-time import shipped.
 *
 * Those accounts have no back catalogue in Ripple at all — `GET /posts` only
 * returns posts CREATED THROUGH OUTSTAND, so their analytics show nothing but
 * what Ripple published after the cutover. This queues the same import the
 * OAuth callback now queues, for the accounts that missed it.
 *
 * It is also the RETRY path: `requestOutstandHistoryImport` never fails a
 * connect, so a connect whose queue attempt errored simply leaves the account
 * with no import job — exactly the population this script targets.
 *
 * NOT AUTO-RUN, and DRY BY DEFAULT. `POST /imports` is a real write that queues
 * a real crawl on Outstand's side, so nothing happens without `--apply`.
 *
 *   Dry run (default — reports what WOULD be queued, writes nothing):
 *     npx tsx scripts/backfill-outstand-history-import.ts
 *
 *   For real:
 *     npx tsx scripts/backfill-outstand-history-import.ts --apply
 *
 *   Options:
 *     --apply          actually do the work (default: dry run)
 *     --sync           INGEST what Outstand already holds, instead of queueing.
 *                      This is the REPAIR mode: an account whose import already
 *                      completed does NOT need another crawl, it needs a sync —
 *                      and `--apply` alone will refuse to re-queue it ("recently-
 *                      imported"), which is why queueing alone never fixed the
 *                      accounts stuck on "0 posts".
 *     --limit=N        process at most N accounts
 *     --account=<id>   only this ConnectedAccount id
 *
 * Idempotent: `queueOutstandHistoryImport` reads the account's existing job
 * list first and skips an account whose import is already running or completed
 * in the last 24h, so re-running this costs a cheap GET per account and queues
 * nothing twice.
 *
 * Ingest is NOT this script's job. Outstand fires `import.completed` when the
 * crawl finishes and app/api/webhooks/outstand/route.ts syncs the posts in,
 * through the one guarded ingest path.
 */
import { prisma } from "@/lib/prisma";
import { queueOutstandHistoryImport } from "@/lib/providers/outstand-import";
import { syncOutstandPosts } from "@/lib/providers/outstand";

const TAG = "[backfill-outstand-history-import]";

export interface Args {
  apply: boolean;
  sync: boolean;
  limit?: number;
  accountId?: string;
}

export function parseArgs(argv: string[] = process.argv.slice(2)): Args {
  const get = (name: string): string | undefined =>
    argv.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
  const rawLimit = get("limit");
  const limit = rawLimit ? Number.parseInt(rawLimit, 10) : undefined;
  return {
    apply: argv.includes("--apply"),
    sync: argv.includes("--sync"),
    limit: Number.isFinite(limit) && (limit as number) > 0 ? limit : undefined,
    accountId: get("account"),
  };
}

export interface BackfillSummary {
  eligible: number;
  queued: number;
  skipped: number;
  failed: number;
  /** PlatformPost rows settled by `--sync`. */
  synced: number;
}

export async function runOutstandHistoryImportBackfill(
  args: Args,
): Promise<BackfillSummary> {
  const accounts = await prisma.connectedAccount.findMany({
    where: {
      provider: "OUTSTAND",
      providerAccountId: { not: null },
      disconnectedAt: null,
      ...(args.accountId ? { id: args.accountId } : {}),
    },
    select: {
      id: true,
      username: true,
      platform: true,
      providerAccountId: true,
    },
    orderBy: { createdAt: "asc" },
    ...(args.limit ? { take: args.limit } : {}),
  });

  const summary: BackfillSummary = {
    eligible: accounts.length,
    queued: 0,
    skipped: 0,
    failed: 0,
    synced: 0,
  };
  console.log(
    `${TAG} ${accounts.length} active Outstand account(s) eligible for a ` +
      `FULL-history ${args.sync ? "sync" : "import"}` +
      (args.apply ? "" : " — DRY RUN, nothing will happen (pass --apply)"),
  );

  for (const account of accounts) {
    const label = `${account.platform} @${account.username} (${account.id})`;
    if (!args.apply) {
      console.log(`${TAG} would ${args.sync ? "sync" : "queue"}: ${label}`);
      continue;
    }
    try {
      if (args.sync) {
        // THE ONE guarded ingest path — upsert dedupe, pay snapshot, milestone
        // seeding and the positive-only metrics guard. `recentDays: null` for
        // the full back catalogue; this is a repair, not the 14-day refresh.
        const { synced, errors } = await syncOutstandPosts(
          await prisma.connectedAccount.findUniqueOrThrow({
            where: { id: account.id },
          }),
          { recentDays: null },
        );
        summary.synced += synced;
        if (errors > 0) summary.failed++;
        console.log(`${TAG} synced ${synced} row(s) for ${label}`);
        continue;
      }
      const result = await queueOutstandHistoryImport(account.providerAccountId!);
      if (result.queued) {
        summary.queued++;
        console.log(`${TAG} queued ${result.job?.id ?? "?"} for ${label}`);
      } else {
        summary.skipped++;
        console.log(`${TAG} skipped (${result.reason}) ${label}`);
      }
    } catch (err) {
      summary.failed++;
      console.error(
        `${TAG} FAILED ${label}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  console.log(
    `${TAG} done — eligible=${summary.eligible} queued=${summary.queued} ` +
      `synced=${summary.synced} skipped=${summary.skipped} failed=${summary.failed}`,
  );
  return summary;
}

// Guarded so importing this module never triggers a live run, matching the
// other backfill scripts in this directory.
if (require.main === module) {
  runOutstandHistoryImportBackfill(parseArgs())
    .catch((err) => {
      console.error(`${TAG} FATAL:`, err);
      process.exit(1);
    })
    .finally(() => prisma.$disconnect());
}
