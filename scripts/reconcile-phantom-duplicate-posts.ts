/**
 * Retire the phantom half of a duplicate PlatformPost pair.
 *
 * WHAT WENT WRONG
 * ───────────────
 * A post published through Ripple mints a PlatformPost at publish time under
 * whatever id Post for Me's publish confirmation returned. For two TikTok
 * upload routes that is a PFM publish HANDLE (`v_pub_url~…`, `v_pub_file~…`),
 * and for Facebook it is the bare Reel id — while the account feed returns
 * the Page-post composite, a different number in a different id space. None
 * of the three can be joined to the feed, so the feed created a SECOND row
 * seconds later and the publish-minted row sat at 0 views forever.
 *
 * The write path is fixed (lib/providers/post-for-me.ts — phantom promotion
 * now asks the feed whether it knows an id instead of testing a string
 * prefix), so no NEW pairs are created. This script settles the 583 pairs
 * production already carries (426 Facebook, 157 TikTok, measured 2026-08-24).
 *
 * WHICH ROW SURVIVES, AND WHY
 * ───────────────────────────
 * The TWIN survives. lib/platform-post-identity.ts states the identity of a
 * post as `(platform, platformPostId)` — and the phantom's id is not a
 * platform post id at all, so it never had an identity to keep. The twin
 * holds the real id, the real view counts and 8,705 of the 9,536 view-history
 * snapshots across the pair set. What the phantom uniquely holds is its
 * `scheduledPostTargetId`, so that link is MOVED to the twin before the
 * phantom is deleted; `linkFromScheduledPosts` then regroups the twin exactly
 * as it would have grouped the phantom.
 *
 * Merging the other way — twin's data onto the phantom's row — was measured
 * too: it swaps the pay snapshot on 4 pairs for +$2 and throws away the
 * larger view history. Retiring the phantom is both cheaper and closer to
 * what the sync would have done on its own.
 *
 * ⚠️ MONEY
 * ────────
 * A phantom sits at 0 views, so on a campaign with a minimum-views gate it
 * pays nothing and retiring it moves no money at all. 559 of the 583 pairs
 * are that case.
 *
 * The other 24 (all TikTok) carry `basePayMinViewsSnapshot = 0` — base pay
 * with NO gate — so they pay $513 of base pay TODAY at 0 views. Their twins
 * carry the identical rate and pay the identical $513, so that is $513 of
 * DUPLICATE base pay on 24 videos, and retiring the phantom REMOVES it. It is
 * a correction, not a loss, but it is money leaving creator totals that may
 * already have been paid out. Those 24 are therefore SKIPPED by default and
 * need `--include-paying` on top of `--apply`.
 *
 * USAGE
 * ─────
 *   npx dotenv -e .env.local -- npx tsx scripts/reconcile-phantom-duplicate-posts.ts
 *       Dry run. Prints every affected pair and changes nothing.
 *   npx dotenv -e .env.local -- npx tsx scripts/reconcile-phantom-duplicate-posts.ts --apply
 *       Retires the 559 zero-money pairs.
 *   npx dotenv -e .env.local -- npx tsx scripts/reconcile-phantom-duplicate-posts.ts --apply --include-paying
 *       Also retires the 24 pairs that remove $513 of duplicate base pay.
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

/** One candidate pair as read from the database. */
export interface DuplicatePairRow {
  stuckId: string;
  stuckPlatformPostId: string;
  stuckTargetId: string | null;
  /** Base-pay rate snapshotted on the phantom, in dollars. */
  stuckPayPerVideo: number | null;
  /** Minimum views the phantom's base pay is gated on. 0 = ungated. */
  stuckBasePayMinViews: number;
  stuckManualOverride: number | null;
  twinId: string;
  twinPlatformPostId: string;
  twinTargetId: string | null;
  twinViewCount: number;
  platform: string;
}

export type SkipReason =
  | "twin-claimed-twice"
  | "twin-already-linked"
  | "phantom-is-paying";

export interface ReconcilePlan {
  /** Pairs to act on: move `stuckTargetId` to the twin, delete the phantom. */
  retire: DuplicatePairRow[];
  skipped: Array<{ pair: DuplicatePairRow; reason: SkipReason }>;
  /** Dollars of duplicate base pay the plan removes. */
  dollarsRemoved: number;
}

/**
 * Decide what to do with the candidate pairs. PURE — this is where every risk
 * in the script lives, so it is the part under test.
 *
 * Three refusals, all precision-biased:
 *  - `twin-claimed-twice`: two phantoms nominate the SAME twin, so at most one
 *    of them is really that twin's duplicate and we cannot tell which. 7 such
 *    twins exist in production. Leave both alone.
 *  - `twin-already-linked`: the twin already carries its own
 *    `scheduledPostTargetId`. `PlatformPost.scheduledPostTargetId` is UNIQUE
 *    and an existing link is real evidence we would be overwriting.
 *  - `phantom-is-paying`: the phantom pays money at 0 views (ungated base pay,
 *    or a manual earnings override). Never silently move money.
 */
export function planReconciliation(
  rows: DuplicatePairRow[],
  options: { includePaying?: boolean } = {},
): ReconcilePlan {
  const claimCount = new Map<string, number>();
  for (const r of rows) {
    claimCount.set(r.twinId, (claimCount.get(r.twinId) ?? 0) + 1);
  }

  const retire: DuplicatePairRow[] = [];
  const skipped: ReconcilePlan["skipped"] = [];
  let dollarsRemoved = 0;

  for (const pair of rows) {
    if ((claimCount.get(pair.twinId) ?? 0) > 1) {
      skipped.push({ pair, reason: "twin-claimed-twice" });
      continue;
    }
    if (pair.twinTargetId !== null && pair.twinTargetId !== pair.stuckTargetId) {
      skipped.push({ pair, reason: "twin-already-linked" });
      continue;
    }
    const paying = phantomPayoutDollars(pair);
    if (paying > 0 && !options.includePaying) {
      skipped.push({ pair, reason: "phantom-is-paying" });
      continue;
    }
    dollarsRemoved += paying;
    retire.push(pair);
  }

  return { retire, skipped, dollarsRemoved };
}

/**
 * What the phantom pays TODAY, in dollars, at its stored 0 views.
 *
 * A manual override is the truth for finances when set, and otherwise base
 * pay only clears when the view gate is at or below 0 — a phantom has no
 * views, so any positive gate means it pays nothing. CPM is deliberately not
 * counted: every CPM lane multiplies by views, and 0 views is $0 whatever the
 * rate.
 */
export function phantomPayoutDollars(pair: DuplicatePairRow): number {
  if (pair.stuckManualOverride !== null) return pair.stuckManualOverride;
  if (pair.stuckBasePayMinViews > 0) return 0;
  return pair.stuckPayPerVideo ?? 0;
}

const PAIR_SQL = `
  SELECT s.id                            AS "stuckId",
         s."platformPostId"              AS "stuckPlatformPostId",
         s."scheduledPostTargetId"       AS "stuckTargetId",
         s."paymentPerVideoSnapshot"     AS "stuckPayPerVideo",
         s."basePayMinViewsSnapshot"     AS "stuckBasePayMinViews",
         s."manualEarningsOverride"      AS "stuckManualOverride",
         s.platform                      AS platform,
         h.id                            AS "twinId",
         h."platformPostId"              AS "twinPlatformPostId",
         h."scheduledPostTargetId"       AS "twinTargetId",
         h."viewCount"                   AS "twinViewCount"
  FROM "PlatformPost" s
  JOIN "ConnectedAccount" ca ON ca.id = s."connectedAccountId"
  JOIN LATERAL (
    SELECT h.* FROM "PlatformPost" h
    WHERE h."connectedAccountId" = s."connectedAccountId"
      AND h.id <> s.id
      AND h."viewsSyncedAt" IS NOT NULL
      AND h."viewCount" > 0
      AND abs(extract(epoch from (h."postedAt" - s."postedAt"))) <= 300
    ORDER BY abs(extract(epoch from (h."postedAt" - s."postedAt"))) ASC
    LIMIT 1
  ) h ON true
  WHERE ca.provider = 'POST_FOR_ME'
    AND s."viewCount" = 0
    AND s."viewsSyncedAt" IS NULL
    AND s."scheduledPostTargetId" IS NOT NULL
    AND s."postedAt" < now() - interval '7 days'
    AND s.platform IN ('FACEBOOK', 'TIKTOK')
  ORDER BY s.platform, s.id`;

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const includePaying = process.argv.includes("--include-paying");
  const prisma = new PrismaClient();

  try {
    const raw = await prisma.$queryRawUnsafe<
      Array<Record<string, unknown>>
    >(PAIR_SQL);
    const rows: DuplicatePairRow[] = raw.map((r) => ({
      stuckId: String(r.stuckId),
      stuckPlatformPostId: String(r.stuckPlatformPostId),
      stuckTargetId: r.stuckTargetId === null ? null : String(r.stuckTargetId),
      stuckPayPerVideo:
        r.stuckPayPerVideo === null ? null : Number(r.stuckPayPerVideo),
      stuckBasePayMinViews: Number(r.stuckBasePayMinViews ?? 0),
      stuckManualOverride:
        r.stuckManualOverride === null ? null : Number(r.stuckManualOverride),
      twinId: String(r.twinId),
      twinPlatformPostId: String(r.twinPlatformPostId),
      twinTargetId: r.twinTargetId === null ? null : String(r.twinTargetId),
      twinViewCount: Number(r.twinViewCount ?? 0),
      platform: String(r.platform),
    }));

    const plan = planReconciliation(rows, { includePaying });

    // DUMP EVERYTHING BEFORE TOUCHING ANYTHING.
    console.log(`candidate pairs: ${rows.length}`);
    for (const p of plan.retire) {
      console.log(
        `RETIRE ${p.platform} phantom=${p.stuckId} (${p.stuckPlatformPostId}) ` +
          `-> twin=${p.twinId} (${p.twinPlatformPostId}, ${p.twinViewCount} views) ` +
          `target=${p.stuckTargetId ?? "-"} pays=$${phantomPayoutDollars(p)}`,
      );
    }
    for (const s of plan.skipped) {
      console.log(
        `SKIP   ${s.reason} phantom=${s.pair.stuckId} twin=${s.pair.twinId} ` +
          `pays=$${phantomPayoutDollars(s.pair)}`,
      );
    }
    const byPlatform = new Map<string, number>();
    for (const p of plan.retire) {
      byPlatform.set(p.platform, (byPlatform.get(p.platform) ?? 0) + 1);
    }
    console.log(
      `\nplan: retire ${plan.retire.length} ` +
        `(${[...byPlatform].map(([k, v]) => `${k} ${v}`).join(", ") || "none"}), ` +
        `skip ${plan.skipped.length}`,
    );
    console.log(
      `money: this removes $${plan.dollarsRemoved.toFixed(2)} of duplicate base pay`,
    );

    if (!apply) {
      console.log("\nDRY RUN — nothing was written. Re-run with --apply.");
      return;
    }

    let done = 0;
    for (const p of plan.retire) {
      // One transaction per pair: the phantom's delete FREES the UNIQUE
      // scheduledPostTargetId, so the twin can take it. Doing both in one
      // transaction means the target link can never be left dangling.
      await prisma.$transaction(async (tx) => {
        await tx.platformPost.delete({ where: { id: p.stuckId } });
        if (p.stuckTargetId) {
          await tx.platformPost.update({
            where: { id: p.twinId },
            data: { scheduledPostTargetId: p.stuckTargetId },
          });
        }
      });
      done++;
    }
    console.log(`applied: ${done} pair(s) retired`);
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1]?.includes("reconcile-phantom-duplicate-posts")) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
