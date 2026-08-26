/**
 * Mark every PlatformPost that is past its own view-counting window as frozen.
 *
 * WHY THIS EXISTS
 * ───────────────
 * `lib/providers/post-for-me.ts` discarded the campaign's freeze window
 * outright, and Post-for-Me carries 100% of production PlatformPost rows — so
 * the owner-ruled counting window bound nothing at all and `viewsFrozen` was
 * true on 0 of 25,704 rows. The forward-looking fix landed separately (#1508):
 * new syncs now honour the window, and the per-campaign override with it.
 *
 * That fix only reaches a row the next time its feed is synced, and the PFM
 * walker deliberately skips re-upserting posts that are both >30d old and
 * already stored — so a large tail of old rows would carry `viewsFrozen =
 * false` forever. This script settles them in one pass.
 *
 * Owner ruling 2026-08-24: "for the posts already synced past day 14 yeah do
 * it except for the overide keep the overides".
 *
 * ⚠️ MONEY — READ THIS BEFORE RUNNING
 * ───────────────────────────────────
 * This script moves NO money, and cannot.
 *
 * `viewsFrozen` is a WRITE-ONLY column. Nothing reads it: not the payout
 * calculation, not the pay-cycle aggregation, not any brand statistic. Grep it
 * — every occurrence outside a comment is a write. The sync freeze itself is
 * derived from `postedAt` against the resolved window at sync time, not read
 * back from this column. So setting it does not change any stored `viewCount`,
 * and does not retroactively de-count a post a brand was already invoiced for.
 * The column is a truthful marker of a state the pay rail already reaches on
 * its own; this backfill makes it match reality.
 *
 * What this script does NOT do, deliberately: roll back the views that already
 * accrued after each window closed. Measured on production 2026-08-24, 7,449
 * past-window posts have enough view history to establish a baseline, and
 * across them 2,930,279 views landed AFTER their window had closed. On the 327
 * of those that are CPM-priced that is 231,717 views, worth about $464 at a
 * linear CPM estimate (an UPPER BOUND — it ignores tier and cap structures,
 * which only ever reduce it). That money is already baked into stored
 * `viewCount` values and, for closed cycles, already invoiced. Clawing it back
 * would mean rewriting `viewCount` on already-invoiced posts. That is a
 * separate decision and is NOT authorised here.
 *
 * THE WINDOW IS PER CAMPAIGN, NEVER A BLANKET 14
 * ──────────────────────────────────────────────
 * Resolution is `resolveViewFreezeDays` (lib/view-freeze.ts), the same shared
 * helper the sync paths use: campaign override -> SiteSettings -> the shared
 * DEFAULT_VIEW_FREEZE_DAYS (lib/view-freeze-defaults.ts, 14). No local default
 * is declared here — that is the bug PR #1503 fixed.
 *
 * This matters, and it is measured (production, 2026-08-24): a flat 14 would
 * freeze 21,738 posts; the effective per-campaign windows freeze 21,672. The
 * 66 posts in between belong to campaigns that WIDENED their window (one at
 * 36, two at 60) and are still INSIDE it. Freezing them would be exactly the
 * thing the owner told us not to do. The dry run prints the breakdown, and the
 * two 60-day campaigns show 0 posts past their window — the visible proof this
 * script resolves per campaign rather than blanket-14.
 *
 * USAGE
 * ─────
 *   DOTENV_CONFIG_PATH=.env.local npx tsx scripts/backfill-view-freeze.ts
 *       Dry run. Prints the full breakdown and every affected row. Writes nothing.
 *
 *   DOTENV_CONFIG_PATH=.env.local npx tsx scripts/backfill-view-freeze.ts --apply
 *       Sets viewsFrozen = true on every post past its own effective window.
 *
 * Add `--quiet` to skip the per-row dump and print only the summary.
 *
 * (`npx dotenv -e .env.local -- …`, the form the older scripts document, needs
 * the separate `dotenv-cli` package, which is not installed. `dotenv` alone —
 * which IS a dependency — reads DOTENV_CONFIG_PATH, so the form above works
 * with no extra install.)
 *
 * The day arithmetic here is deliberately the SAME truncating comparison the
 * sync paths use (`differenceInDays(now, postedAt) > window`), so the script
 * and the live code agree on the boundary to the day. A raw SQL interval
 * comparison does not truncate and would freeze ~260 more posts that are only
 * fractionally past their window and that the sync itself still counts.
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { resolveViewFreezeDays } from "../lib/view-freeze";

const prisma = new PrismaClient();

const APPLY = process.argv.includes("--apply");
const QUIET = process.argv.includes("--quiet");
const DAY_MS = 24 * 60 * 60 * 1000;
/** Keep each UPDATE statement bounded rather than sending ~22k ids at once. */
const CHUNK = 1000;

type Row = {
  id: string;
  platform: string;
  platformPostId: string;
  postedAt: Date;
  viewsSyncedAt: Date | null;
  viewCount: number;
  campaignId: string | null;
  campaignName: string | null;
  campaignWindow: number | null;
};

/** Whole elapsed days, truncating — matches date-fns `differenceInDays`. */
export function daysBetween(a: Date, b: Date): number {
  return Math.floor((a.getTime() - b.getTime()) / DAY_MS);
}

/**
 * The one decision this script makes, isolated so it can be tested without a
 * database: is this post past ITS OWN window? Exported for
 * scripts/__tests__/backfill-view-freeze.test.ts.
 */
export function freezeDecision(
  postedAt: Date,
  campaignWindow: number | null,
  siteWindow: number | null,
  now: Date,
): { window: number; age: number; freeze: boolean } {
  const window = resolveViewFreezeDays(campaignWindow, siteWindow);
  const age = daysBetween(now, postedAt);
  return { window, age, freeze: age > window };
}

async function main(): Promise<void> {
  const site = await prisma.siteSettings.findFirst({
    select: { viewFreezeDays: true },
  });
  const siteWindow = site?.viewFreezeDays ?? null;
  console.log(
    `Site window: ${siteWindow ?? "(unset — falling back to the shared default)"}`,
  );
  console.log(
    `Mode: ${APPLY ? "APPLY (writes)" : "DRY RUN (writes nothing)"}\n`,
  );

  // One pass over every unfrozen post plus its campaign's override. The window
  // is resolved in TypeScript by the shared helper rather than in SQL, so this
  // script can never drift from what the sync paths do.
  const rows = (await prisma.$queryRaw`
    SELECT p.id,
           p.platform::text        AS "platform",
           p."platformPostId",
           p."postedAt",
           p."viewsSyncedAt",
           p."viewCount",
           c.id                    AS "campaignId",
           c.name                  AS "campaignName",
           c."viewFreezeDays"      AS "campaignWindow"
    FROM "PlatformPost" p
    JOIN "ConnectedAccount" a ON a.id = p."connectedAccountId"
    LEFT JOIN "Campaign" c ON c.id = a."campaignId"
    WHERE p."viewsFrozen" = false
    ORDER BY p."postedAt"
  `) as Row[];

  const now = new Date();
  const toFreeze: { row: Row; window: number; age: number }[] = [];
  let insideWindow = 0;
  // Posts whose views were actually WRITTEN after their own window closed —
  // the set the owner's "already synced past day 14" names. Reported for
  // information; the freeze itself covers every past-window post, because a
  // marker column that is true for only some of them is not a usable marker.
  let syncedPastWindow = 0;
  const byWindow = new Map<number, { total: number; frozen: number }>();

  for (const row of rows) {
    const { window, age, freeze } = freezeDecision(
      row.postedAt,
      row.campaignWindow,
      siteWindow,
      now,
    );
    const bucket = byWindow.get(window) ?? { total: 0, frozen: 0 };
    bucket.total++;
    if (freeze) {
      bucket.frozen++;
      toFreeze.push({ row, window, age });
      if (
        row.viewsSyncedAt &&
        daysBetween(row.viewsSyncedAt, row.postedAt) > window
      ) {
        syncedPastWindow++;
      }
    } else {
      insideWindow++;
    }
    byWindow.set(window, bucket);
  }

  console.log("Effective window breakdown (unfrozen rows only):");
  for (const [window, b] of [...byWindow].sort((a, x) => a[0] - x[0])) {
    console.log(
      `  ${String(window).padStart(3)}d  ${String(b.total).padStart(6)} posts  ` +
        `→ ${String(b.frozen).padStart(6)} past their window`,
    );
  }
  console.log(
    `\n  scanned .................... ${rows.length}` +
      `\n  still inside their window .. ${insideWindow}  (untouched)` +
      `\n  TO FREEZE .................. ${toFreeze.length}` +
      `\n    of which view-synced past their own window: ${syncedPastWindow}\n`,
  );

  if (!QUIET) {
    console.log(
      "id,platform,platformPostId,postedAt,ageDays,window,viewCount,campaign",
    );
    for (const { row, window, age } of toFreeze) {
      console.log(
        [
          row.id,
          row.platform,
          row.platformPostId,
          row.postedAt.toISOString(),
          age,
          window,
          row.viewCount,
          row.campaignName ?? row.campaignId ?? "(no campaign)",
        ].join(","),
      );
    }
    console.log("");
  }

  if (!APPLY) {
    console.log(
      `DRY RUN — nothing written. Re-run with --apply to freeze ${toFreeze.length} posts.`,
    );
    return;
  }

  let written = 0;
  const ids = toFreeze.map((t) => t.row.id);
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    // `viewsFrozen: false` in the filter keeps this idempotent and safe to
    // re-run: a row another process froze in the meantime is left alone.
    const res = await prisma.platformPost.updateMany({
      where: { id: { in: chunk }, viewsFrozen: false },
      data: { viewsFrozen: true },
    });
    written += res.count;
    console.log(`  frozen ${written}/${ids.length}`);
  }
  console.log(`\nDone. ${written} posts marked viewsFrozen = true.`);
}

// Only run when invoked as a script — importing this module (the test does)
// must never open a connection to production.
if (process.argv[1]?.includes("backfill-view-freeze")) {
  main()
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
