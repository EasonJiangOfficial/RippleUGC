/**
 * Delete `PublicCreator` rows whose `username` was never a real public
 * identity AND which nothing references.
 *
 * All decision logic lives in `lib/inspiration/repair-inert-creators.ts`
 * (pure, unit-tested); this file only reads, prints, and — with `--apply` —
 * deletes. Same split as `scripts/repair-ref-placeholder-creators.ts`.
 *
 * ── DRY RUN IS THE DEFAULT AND IS GENUINELY READ-ONLY ─────────────────────
 * Without `--apply` this process issues SELECTs only: no write, no external
 * call, no RapidAPI request, no cost of any kind.
 *
 *   Dry run (default):
 *     DOTENV_CONFIG_PATH=.env.local npx tsx scripts/repair-inert-creators.ts
 *
 *   Apply (deletes rows — irreversible):
 *     DOTENV_CONFIG_PATH=.env.local npx tsx scripts/repair-inert-creators.ts --apply
 *
 *   Options:
 *     --cohort=youtube|nonhandle   Restrict to ONE producer cohort.
 *     --limit=N                    Cap deletions this run (dry run still
 *                                  reports the full plan).
 *
 * ── WHAT IT WILL AND WILL NOT TOUCH ───────────────────────────────────────
 * Deletes ONLY a row with, simultaneously: 0 videos, 0 refreshTargets, 0
 * campaign links, 0 planner references, `isPopular: false`,
 * `promotedByAdmin: false`, `excludedByAdmin: false`, and no
 * `popularCampaignId`. Anything else is printed under KEPT with the exact
 * reason and left completely alone — see `inertKeepReasons`.
 *
 * `ref:<platform>:<id>` placeholder stubs are excluded by construction:
 * `scripts/repair-ref-placeholder-creators.ts` owns that cohort and RECOVERS
 * their videos onto a real-handle twin, which deletion would destroy.
 *
 * ── IDEMPOTENT ────────────────────────────────────────────────────────────
 * A deleted row is gone, so a second run simply finds fewer candidates and
 * deletes nothing. Re-running after a `--limit`-truncated run is always safe.
 *
 * ── PRODUCERS ARE ALREADY CLOSED ──────────────────────────────────────────
 * This is cleanup for rows that already exist, NOT the fix. The two producers
 * were closed in the same PR:
 *   - `isTitleOnlyAccountUsernamePlatform` (lib/inspiration/creator-identity.ts)
 *     stops the reconciler minting a creator from a YouTube channel title;
 *   - `addSourceSchema` (lib/inspiration/add-source-schema.ts, used by
 *     app/api/campaigns/[id]/inspiration/route.ts) now applies the same
 *     canonical handle rules the reconciler uses.
 * So the set this script finds is bounded and will not refill.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import {
  planInertCreatorRepair,
  collisionsResolvedBy,
  type InertCandidateRow,
} from "@/lib/inspiration/repair-inert-creators";

function argValue(name: string): string | null {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}

async function loadCandidates(): Promise<InertCandidateRow[]> {
  // Deliberately loads the WHOLE corpus (a few hundred rows): the planner
  // needs every row to compute fold-collision resolution honestly, and a
  // pre-filtered query would have to re-spell the classification rules in
  // SQL — the exact drift this repo keeps paying for.
  const rows = await prisma.publicCreator.findMany({
    select: {
      id: true,
      platform: true,
      username: true,
      displayName: true,
      source: true,
      isPopular: true,
      promotedByAdmin: true,
      excludedByAdmin: true,
      popularCampaignId: true,
      _count: { select: { videos: true, refreshTargets: true } },
      refreshTargets: { select: { _count: { select: { campaignLinks: true } } } },
      videos: { select: { id: true } },
    },
  });

  // Planner references: a ScheduledPost pointing at one of the creator's
  // videos. Batched in ONE query over every candidate video id rather than
  // per creator.
  const videoIds = rows.flatMap((r) => r.videos.map((v) => v.id));
  const referencedVideoIds = new Set<string>();
  if (videoIds.length > 0) {
    const refs = await prisma.scheduledPost.findMany({
      where: { referenceVideoId: { in: videoIds } },
      select: { referenceVideoId: true },
    });
    for (const r of refs) if (r.referenceVideoId) referencedVideoIds.add(r.referenceVideoId);
  }

  return rows.map((r) => ({
    id: r.id,
    platform: r.platform,
    username: r.username,
    displayName: r.displayName,
    source: r.source,
    isPopular: r.isPopular,
    promotedByAdmin: r.promotedByAdmin,
    excludedByAdmin: r.excludedByAdmin,
    popularCampaignId: r.popularCampaignId,
    videoCount: r._count.videos,
    refreshTargetCount: r._count.refreshTargets,
    campaignLinkCount: r.refreshTargets.reduce(
      (s, t) => s + t._count.campaignLinks,
      0,
    ),
    plannerReferenceCount: r.videos.filter((v) => referencedVideoIds.has(v.id))
      .length,
  }));
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const cohortArg = argValue("cohort");
  const limitRaw = argValue("limit");
  const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
  if (limitRaw && (!Number.isFinite(limit!) || limit! <= 0)) {
    throw new Error(`--limit must be a positive integer, got "${limitRaw}"`);
  }
  if (cohortArg && cohortArg !== "youtube" && cohortArg !== "nonhandle") {
    throw new Error(`--cohort must be "youtube" or "nonhandle", got "${cohortArg}"`);
  }
  const cohortFilter =
    cohortArg === "youtube"
      ? "youtube-channel-title"
      : cohortArg === "nonhandle"
        ? "non-handle-username"
        : null;

  console.log(
    `[repair-inert-creators] ${
      apply ? "APPLY (DELETING rows)" : "DRY RUN — read-only, zero writes"
    }${cohortFilter ? ` · cohort=${cohortFilter}` : ""}${limit ? ` · limit=${limit}` : ""}`,
  );

  const rows = await loadCandidates();
  console.log(`\nPublicCreator rows scanned: ${rows.length}`);

  const plan = planInertCreatorRepair(rows);
  const deletes = cohortFilter
    ? plan.deletes.filter((d) => d.cohort === cohortFilter)
    : plan.deletes;
  const kept = cohortFilter
    ? plan.kept.filter((k) => k.cohort === cohortFilter)
    : plan.kept;

  console.log(`\n──────── DELETE PLAN (${deletes.length}) ────────`);
  for (const d of deletes) {
    console.log(
      `[${d.cohort.padEnd(21)}] ${d.row.platform.padEnd(10)} ${d.row.source.padEnd(9)} "${d.row.username}"` +
        (d.row.displayName ? ` (displayName "${d.row.displayName}")` : ""),
    );
  }

  console.log(`\n──────── KEPT — inert-looking but REFERENCED (${kept.length}) ────────`);
  for (const k of kept) {
    console.log(
      `[${k.cohort.padEnd(21)}] ${k.row.platform.padEnd(10)} ${k.row.source.padEnd(9)} "${k.row.username}" :: ${k.reasons.join(", ")}`,
    );
  }

  const toDelete = limit ? deletes.slice(0, limit) : deletes;
  const deletedIds = new Set(toDelete.map((d) => d.row.id));
  const resolved = collisionsResolvedBy(rows, deletedIds);
  console.log(`\n──────── FOLD COLLISIONS THIS PLAN RESOLVES (${resolved.length}) ────────`);
  for (const r of resolved) {
    console.log(`  ${r.platform.padEnd(10)} "${r.fold}"  ${r.before} row(s) -> ${r.after}`);
  }

  if (!apply) {
    console.log(
      `\n[repair-inert-creators] DRY RUN complete — 0 rows written.\n` +
        `Re-run with --apply to delete ${toDelete.length} row(s).`,
    );
    return;
  }

  // Safety gate: every row in `toDelete` was classified from a snapshot read
  // at the top of this run. Re-assert the zero-reference invariant against the
  // LIVE row immediately before deleting it, so a row that gained a video or a
  // campaign link between the read and the write is skipped rather than
  // silently destroyed.
  let deleted = 0;
  let skippedRaced = 0;
  for (const d of toDelete) {
    const live = await prisma.publicCreator.findUnique({
      where: { id: d.row.id },
      select: {
        isPopular: true,
        promotedByAdmin: true,
        excludedByAdmin: true,
        popularCampaignId: true,
        _count: { select: { videos: true, refreshTargets: true } },
      },
    });
    if (
      !live ||
      live._count.videos > 0 ||
      live._count.refreshTargets > 0 ||
      live.isPopular ||
      live.promotedByAdmin ||
      live.excludedByAdmin ||
      live.popularCampaignId
    ) {
      skippedRaced++;
      console.warn(
        `  SKIP (changed since scan): ${d.row.platform} "${d.row.username}"`,
      );
      continue;
    }
    await prisma.publicCreator.delete({ where: { id: d.row.id } });
    deleted++;
  }

  console.log("\n──────── APPLY RESULT ────────");
  console.log(`rows deleted                     : ${deleted}`);
  console.log(`rows skipped (changed since scan): ${skippedRaced}`);
  console.log(`rows kept (referenced)           : ${kept.length}`);
}

main()
  .catch((err) => {
    console.error(
      "[repair-inert-creators] fatal:",
      err instanceof Error ? err.message : err,
    );
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
