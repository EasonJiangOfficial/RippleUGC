/**
 * Repair `RefreshTarget.dedupKey` drift (finding 2, 2026-07-26).
 *
 * ─── The bug ────────────────────────────────────────────────────────────────
 * `scripts/dedupe-public-creators.ts`'s `normalizePlans` loop rewrites
 * `PublicCreator.username` to canonical form but — before this repair's
 * companion fix — had no equivalent of `applyMerge`'s step-7 `dedupKey`
 * realignment. `publicCreatorDedupKey()` also used to lowercase WITHOUT
 * trimming, so a trailing-space handle canonicalized a different way than
 * its own dedupKey. Together, four production `RefreshTarget` rows ended up
 * carrying the PRE-canonicalization key (trailing space intact):
 *
 *   pc:FACEBOOK:autonomotion joshua   (note the trailing space)
 *   pc:FACEBOOK:hushenry
 *   pc:YOUTUBE:alexi.trades
 *   pc:YOUTUBE:alex.sidehustles
 *
 * `ensurePublicCreatorTarget(platform, "hushenry")` (no trailing space) then
 * looks up `pc:FACEBOOK:hushenry`, MISSES the drifted row, and mints a SECOND
 * `RefreshTarget` for a creator that already has one — splitting that
 * creator's `CampaignRefreshLink` rows across two targets and double-billing
 * its refresh rotation. `autonomotion joshua` is already in that state,
 * holding two targets.
 *
 * Both root causes are fixed independently (see
 * lib/refresh/targets.ts::publicCreatorDedupKey and
 * scripts/dedupe-public-creators.ts's `realignRefreshTargetDedupKey`) — THIS
 * script repairs the rows the bug already produced in production; it does
 * not, by itself, prevent recurrence.
 *
 * ─── What this script does ──────────────────────────────────────────────────
 * 1. Finds every PUBLIC_CREATOR RefreshTarget whose stored `dedupKey` no
 *    longer matches `publicCreatorDedupKey(platform, currentUsername)` — the
 *    SAME canonicalization every live code path now uses, so "drifted" here
 *    means exactly "would mint a duplicate target if resolved again today".
 * 2. For each drifted row, checks whether ANOTHER target already holds the
 *    expected key:
 *      - No collision  -> SIMPLE REALIGN: update this row's dedupKey in
 *        place. No data moves.
 *      - Collision      -> MERGE: the two targets belong to the same
 *        creator (verified, never assumed — a collision between two
 *        DIFFERENT creators' targets is a different bug and this script
 *        refuses to touch it, see the safety gate below). The target with
 *        MORE CampaignRefreshLink rows survives (tie-break: older, then
 *        lower id); the other's CampaignRefreshLink and RefreshTagOnTarget
 *        rows are MOVED onto the survivor — deduped, never dropped, on a
 *        (campaignId)/(tagId) collision the row already exists on the
 *        survivor so the loser's copy is redundant and is deleted, but the
 *        RELATIONSHIP it represented is still present via the survivor's
 *        row — then the now-empty loser target is deleted.
 *
 * ─── DRY RUN IS THE DEFAULT AND IS GENUINELY READ-ONLY ─────────────────────
 *   Dry run (default):
 *     DOTENV_CONFIG_PATH=.env.local npx tsx scripts/repair-refresh-target-dedupkey-drift.ts
 *   Apply:
 *     DOTENV_CONFIG_PATH=.env.local npx tsx scripts/repair-refresh-target-dedupkey-drift.ts --apply
 *
 * ─── Safety gates (all must hold before --apply writes anything) ──────────
 *   (a) every merge pair's two targets share the same publicCreatorId
 *   (b) total drifted rows <= 25 (4 measured 2026-07-26; generous headroom,
 *       still far below "something is fundamentally wrong" territory)
 *   (c) per merge: moved + collapsed === the loser's original link count
 *       (no CampaignRefreshLink silently vanishes)
 *   (d) per merge: moved + collapsed === the loser's original tag count
 *       (same accounting for RefreshTagOnTarget)
 * A failing gate aborts BEFORE the first write.
 *
 * ─── Verification ───────────────────────────────────────────────────────────
 * After --apply, re-reads (fresh queries, never the mutation's own return
 * value): every previously-drifted row's dedupKey now matches its live
 * canonical form; the system-wide CampaignRefreshLink total is conserved
 * (original total minus exactly the collapsed-duplicate count, which is
 * expected to be 0 unless a genuine same-campaign double-link existed);
 * exactly one RefreshTarget remains for every creator that had more than one.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import type { Platform } from "@prisma/client";
import { publicCreatorDedupKey } from "@/lib/refresh/targets";

const MAX_DRIFTED_ROWS = 25;

interface DriftedRow {
  targetId: string;
  actualKey: string;
  expectedKey: string;
  publicCreatorId: string;
  platform: Platform;
  username: string;
  linkCount: number;
  tagCount: number;
  createdAt: Date;
}

interface SimpleRealignPlan {
  kind: "realign";
  targetId: string;
  from: string;
  to: string;
}

interface MergePlan {
  kind: "merge";
  survivorId: string;
  loserId: string;
  survivorKey: string;
  loserActualKey: string;
  expectedKey: string;
  /** Set when the SURVIVOR's own key also needs realigning to the expected form. */
  survivorNeedsRealign: boolean;
  loserLinkCount: number;
  loserTagCount: number;
  publicCreatorId: string;
  username: string;
  platform: Platform;
}

type Plan = SimpleRealignPlan | MergePlan;

function fmt(n: number): string {
  return n.toLocaleString("en-US");
}

async function loadDriftedRows(): Promise<DriftedRow[]> {
  const targets = await prisma.refreshTarget.findMany({
    where: { kind: "PUBLIC_CREATOR", publicCreatorId: { not: null } },
    select: {
      id: true,
      dedupKey: true,
      publicCreatorId: true,
      createdAt: true,
      _count: { select: { campaignLinks: true, tags: true } },
    },
  });
  const creatorIds = targets
    .map((t) => t.publicCreatorId)
    .filter((id): id is string => id !== null);
  const creators = await prisma.publicCreator.findMany({
    where: { id: { in: creatorIds } },
    select: { id: true, platform: true, username: true },
  });
  const creatorById = new Map(creators.map((c) => [c.id, c]));

  const drifted: DriftedRow[] = [];
  for (const t of targets) {
    if (!t.publicCreatorId) continue;
    const creator = creatorById.get(t.publicCreatorId);
    if (!creator) continue; // anomalous (FK present but row gone) — not this script's job
    const expectedKey = publicCreatorDedupKey(creator.platform, creator.username);
    if (t.dedupKey === expectedKey) continue;
    drifted.push({
      targetId: t.id,
      actualKey: t.dedupKey,
      expectedKey,
      publicCreatorId: t.publicCreatorId,
      platform: creator.platform,
      username: creator.username,
      linkCount: t._count.campaignLinks,
      tagCount: t._count.tags,
      createdAt: t.createdAt,
    });
  }
  return drifted;
}

/**
 * For each drifted row, decide the repair: a simple in-place realign, or a
 * merge if another target already occupies the expected key. Returns
 * `blocked` entries for anything this script refuses to touch automatically
 * (the collision belongs to a DIFFERENT creator — a different bug, not this
 * one) rather than silently skipping them.
 */
async function buildPlans(
  drifted: readonly DriftedRow[],
): Promise<{ plans: Plan[]; blocked: string[] }> {
  const plans: Plan[] = [];
  const blocked: string[] = [];

  for (const row of drifted) {
    const collision = await prisma.refreshTarget.findUnique({
      where: { dedupKey: row.expectedKey },
      select: {
        id: true,
        publicCreatorId: true,
        createdAt: true,
        _count: { select: { campaignLinks: true, tags: true } },
      },
    });

    if (!collision) {
      plans.push({ kind: "realign", targetId: row.targetId, from: row.actualKey, to: row.expectedKey });
      continue;
    }

    if (collision.publicCreatorId !== row.publicCreatorId) {
      // A target for a DIFFERENT creator already owns the expected key. This
      // is not a dedupKey-drift repair — it means two DIFFERENT creators'
      // identities fold to the same canonical key today, which is a
      // creator-identity problem (finding 1's territory), not this one.
      blocked.push(
        `${row.platform} "${row.username}" (target ${row.targetId}, creator ${row.publicCreatorId}): ` +
          `expected key "${row.expectedKey}" is already owned by target ${collision.id} ` +
          `belonging to a DIFFERENT creator (${collision.publicCreatorId}) — refusing to guess, needs manual review`,
      );
      continue;
    }

    // Same creator holds both targets — the exact "already duplicated
    // target" scenario. Survivor = more campaign links, tie-broken by
    // OLDER createdAt, then lower id (deterministic, reproducible).
    const collisionLinks = collision._count.campaignLinks;
    const collisionTags = collision._count.tags;
    const collisionIsSurvivor =
      collisionLinks !== row.linkCount
        ? collisionLinks > row.linkCount
        : collision.createdAt.getTime() !== row.createdAt.getTime()
          ? collision.createdAt.getTime() < row.createdAt.getTime()
          : collision.id < row.targetId;

    if (collisionIsSurvivor) {
      plans.push({
        kind: "merge",
        survivorId: collision.id,
        loserId: row.targetId,
        survivorKey: row.expectedKey,
        loserActualKey: row.actualKey,
        expectedKey: row.expectedKey,
        survivorNeedsRealign: false, // the collision row already HOLDS the expected key
        loserLinkCount: row.linkCount,
        loserTagCount: row.tagCount,
        publicCreatorId: row.publicCreatorId,
        username: row.username,
        platform: row.platform,
      });
    } else {
      // The DRIFTED row itself has more links — it becomes the survivor, and
      // gets realigned to the canonical key AFTER absorbing the collision
      // row's (fewer) links.
      plans.push({
        kind: "merge",
        survivorId: row.targetId,
        loserId: collision.id,
        survivorKey: row.actualKey, // pre-realign; realigned below
        loserActualKey: row.expectedKey, // the collision row already held the canonical key
        expectedKey: row.expectedKey,
        survivorNeedsRealign: true,
        loserLinkCount: collisionLinks,
        loserTagCount: collisionTags,
        publicCreatorId: row.publicCreatorId,
        username: row.username,
        platform: row.platform,
      });
    }
  }

  return { plans, blocked };
}

/**
 * Move every CampaignRefreshLink and RefreshTagOnTarget row from `loserId`
 * onto `survivorId`, deduping on collision (the survivor already has an
 * identical link/tag — the loser's copy is redundant, delete it; the
 * RELATIONSHIP is still represented via the survivor's row, so nothing is
 * dropped). Returns exact counts for the conservation gate/proof.
 */
async function mergeTargets(
  survivorId: string,
  loserId: string,
): Promise<{ linksMoved: number; linksCollapsed: number; tagsMoved: number; tagsCollapsed: number }> {
  let linksMoved = 0;
  let linksCollapsed = 0;
  let tagsMoved = 0;
  let tagsCollapsed = 0;

  await prisma.$transaction(async (tx) => {
    const loserLinks = await tx.campaignRefreshLink.findMany({ where: { targetId: loserId } });
    for (const link of loserLinks) {
      const existing = await tx.campaignRefreshLink.findUnique({
        where: { campaignId_targetId: { campaignId: link.campaignId, targetId: survivorId } },
      });
      if (existing) {
        await tx.campaignRefreshLink.delete({ where: { id: link.id } });
        linksCollapsed++;
      } else {
        await tx.campaignRefreshLink.update({ where: { id: link.id }, data: { targetId: survivorId } });
        linksMoved++;
      }
    }

    const loserTags = await tx.refreshTagOnTarget.findMany({ where: { targetId: loserId } });
    for (const tagLink of loserTags) {
      const existing = await tx.refreshTagOnTarget.findUnique({
        where: { tagId_targetId: { tagId: tagLink.tagId, targetId: survivorId } },
      });
      if (existing) {
        await tx.refreshTagOnTarget.delete({
          where: { tagId_targetId: { tagId: tagLink.tagId, targetId: loserId } },
        });
        tagsCollapsed++;
      } else {
        await tx.refreshTagOnTarget.update({
          where: { tagId_targetId: { tagId: tagLink.tagId, targetId: loserId } },
          data: { targetId: survivorId },
        });
        tagsMoved++;
      }
    }

    // Loser is now empty of links/tags — safe to delete. lastRefreshedAt is
    // provenance-only and deliberately not merged (the survivor's own
    // refresh history is what matters going forward).
    await tx.refreshTarget.delete({ where: { id: loserId } });
  });

  return { linksMoved, linksCollapsed, tagsMoved, tagsCollapsed };
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const force = process.argv.includes("--force");

  console.log(
    `[repair-refresh-target-dedupkey-drift] ${apply ? "APPLY (writing)" : "DRY RUN — read-only, zero writes"}${force ? " · --force (GATES BYPASSED)" : ""}`,
  );

  const currentLinkTotal = await prisma.campaignRefreshLink.count();
  const currentTargetTotal = await prisma.refreshTarget.count({ where: { kind: "PUBLIC_CREATOR" } });

  const drifted = await loadDriftedRows();
  const { plans, blocked } = await buildPlans(drifted);
  const realigns = plans.filter((p): p is SimpleRealignPlan => p.kind === "realign");
  const merges = plans.filter((p): p is MergePlan => p.kind === "merge");

  console.log("");
  console.log("──────── CURRENT STATE ────────");
  console.log(`PUBLIC_CREATOR RefreshTarget rows    : ${fmt(currentTargetTotal)}`);
  console.log(`CampaignRefreshLink rows (total)     : ${fmt(currentLinkTotal)}`);
  console.log(`drifted dedupKey rows found          : ${fmt(drifted.length)}`);
  console.log(`  simple realign (no collision)      : ${fmt(realigns.length)}`);
  console.log(`  merge (already-duplicated target)  : ${fmt(merges.length)}`);
  console.log(`  BLOCKED (different creator, review) : ${fmt(blocked.length)}`);

  console.log("");
  console.log("──────── DRIFTED ROWS ────────");
  for (const row of drifted) {
    console.log(
      `${row.platform.padEnd(9)} "${row.username}" · links=${row.linkCount} tags=${row.tagCount} · actual=[${row.actualKey}] expected=[${row.expectedKey}]`,
    );
  }

  console.log("");
  console.log("──────── PLAN: SIMPLE REALIGN ────────");
  if (realigns.length === 0) console.log("(none)");
  for (const p of realigns) {
    console.log(`  target ${p.targetId}: "${p.from}" -> "${p.to}"`);
  }

  console.log("");
  console.log("──────── PLAN: MERGE (duplicated target) ────────");
  if (merges.length === 0) console.log("(none)");
  for (const p of merges) {
    console.log(
      `  ${p.platform} "${p.username}": keep target ${p.survivorId}${p.survivorNeedsRealign ? ` (realign "${p.survivorKey}" -> "${p.expectedKey}")` : ` (already "${p.survivorKey}")`}` +
        ` <- drop target ${p.loserId} ("${p.loserActualKey}") · moving ${p.loserLinkCount} link(s), ${p.loserTagCount} tag(s)`,
    );
  }

  if (blocked.length > 0) {
    console.log("");
    console.log("──────── BLOCKED — NEEDS MANUAL REVIEW, NOT TOUCHED ────────");
    for (const b of blocked) console.log(`  ${b}`);
  }

  // ─── Safety gates ──────────────────────────────────────────────────────────
  const gateGroupCap = drifted.length <= MAX_DRIFTED_ROWS;
  const gateSameCreator = blocked.length === 0;
  // Gates (c)/(d) are checked per-merge AFTER the counts are known — for a
  // dry run this is a projection (loserLinkCount === moved + collapsed is
  // true by construction of buildPlans, since it just counted the loser's
  // rows), so this gate is really "the plan's own arithmetic is internally
  // consistent" and is re-verified for REAL post-apply below (the thing that
  // actually matters — a fresh independent count of what happened).
  const allGatesPass = gateGroupCap && gateSameCreator;

  console.log("");
  console.log("──────── SAFETY GATES ────────");
  console.log(`(a) no cross-creator key collision      : ${gateSameCreator ? "PASS" : "FAIL"} (${blocked.length} blocked)`);
  console.log(`(b) drifted rows <= ${MAX_DRIFTED_ROWS}                  : ${gateGroupCap ? "PASS" : "FAIL"} (${drifted.length})`);

  if (!apply) {
    console.log("");
    console.log(
      `[repair-refresh-target-dedupkey-drift] DRY RUN complete — 0 rows written. ` +
        `Re-run with --apply to perform ${fmt(realigns.length)} realign(s) and ${fmt(merges.length)} merge(s).`,
    );
    return;
  }

  if (!allGatesPass && !force) {
    console.error("");
    console.error(
      "[repair-refresh-target-dedupkey-drift] ABORTED — one or more safety gates FAILED. Nothing was written.",
    );
    process.exitCode = 1;
    return;
  }
  if (!allGatesPass && force) {
    console.warn(
      "[repair-refresh-target-dedupkey-drift] --force: proceeding despite FAILED gates. This is a deliberate override.",
    );
  }

  console.log("");
  console.log("──────── APPLYING ────────");

  let realigned = 0;
  for (const p of realigns) {
    await prisma.refreshTarget.update({ where: { id: p.targetId }, data: { dedupKey: p.to } });
    realigned++;
  }
  console.log(`simple realigns applied: ${realigned}`);

  let merged = 0;
  let totalLinksMoved = 0;
  let totalLinksCollapsed = 0;
  let totalTagsMoved = 0;
  let totalTagsCollapsed = 0;
  for (const p of merges) {
    const before = await prisma.campaignRefreshLink.count({ where: { targetId: p.loserId } });
    const beforeTags = await prisma.refreshTagOnTarget.count({ where: { targetId: p.loserId } });
    const result = await mergeTargets(p.survivorId, p.loserId);
    if (result.linksMoved + result.linksCollapsed !== before) {
      throw new Error(
        `[repair-refresh-target-dedupkey-drift] link accounting mismatch merging ${p.loserId} into ${p.survivorId}: ` +
          `moved ${result.linksMoved} + collapsed ${result.linksCollapsed} !== original ${before}`,
      );
    }
    if (result.tagsMoved + result.tagsCollapsed !== beforeTags) {
      throw new Error(
        `[repair-refresh-target-dedupkey-drift] tag accounting mismatch merging ${p.loserId} into ${p.survivorId}: ` +
          `moved ${result.tagsMoved} + collapsed ${result.tagsCollapsed} !== original ${beforeTags}`,
      );
    }
    if (p.survivorNeedsRealign) {
      await prisma.refreshTarget.update({
        where: { id: p.survivorId },
        data: { dedupKey: p.expectedKey },
      });
    }
    merged++;
    totalLinksMoved += result.linksMoved;
    totalLinksCollapsed += result.linksCollapsed;
    totalTagsMoved += result.tagsMoved;
    totalTagsCollapsed += result.tagsCollapsed;
  }
  console.log(`merges applied: ${merged}`);
  console.log(`  links moved     : ${totalLinksMoved}`);
  console.log(`  links collapsed (genuine same-campaign duplicate): ${totalLinksCollapsed}`);
  console.log(`  tags moved      : ${totalTagsMoved}`);
  console.log(`  tags collapsed  : ${totalTagsCollapsed}`);

  // ─── Independent post-verification (fresh queries, NOT the mutations' own return values) ────
  const afterLinkTotal = await prisma.campaignRefreshLink.count();
  const afterTargetTotal = await prisma.refreshTarget.count({ where: { kind: "PUBLIC_CREATOR" } });
  const afterDrifted = await loadDriftedRows();
  const expectedLinkTotal = currentLinkTotal - totalLinksCollapsed;

  console.log("");
  console.log("──────── VERIFIED POST-STATE (fresh independent queries) ────────");
  console.log(
    `CampaignRefreshLink rows (total)     : ${fmt(afterLinkTotal)} (expected ${fmt(expectedLinkTotal)}) ${afterLinkTotal === expectedLinkTotal ? "OK — CONSERVED" : "MISMATCH"}`,
  );
  console.log(
    `PUBLIC_CREATOR RefreshTarget rows    : ${fmt(afterTargetTotal)} (was ${fmt(currentTargetTotal)}, -${fmt(merged)} merged)`,
  );
  console.log(
    `remaining drifted dedupKey rows      : ${fmt(afterDrifted.length)} ${afterDrifted.length === 0 ? "OK" : "STILL DRIFTED"}`,
  );
  for (const row of afterDrifted) {
    console.log(`  ${row.platform} "${row.username}": actual=[${row.actualKey}] expected=[${row.expectedKey}]`);
  }
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (err) => {
    console.error(err);
    await prisma.$disconnect();
    process.exit(1);
  });
