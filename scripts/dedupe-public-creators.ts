/**
 * Merge duplicate `PublicCreator` rows, and canonicalize the usernames that
 * are left.
 *
 * Owner ruling 2026-07-26: "Yes, merge and prevent recurrence" — and, when
 * shown two examples, "there are other duplicates not just those 2". There
 * are 76 case/whitespace duplicates (#1104) — and, per a follow-up
 * production re-probe, a SECOND duplicate class #1104 could not see at all
 * (finding 1, below).
 *
 * ─── Three independent grouping signals ────────────────────────────────────
 *   1. USERNAME FOLD (original, #1104): `(platform, lower(btrim(username)))`
 *      — case/whitespace duplicates. `@@unique([platform, username])` is a
 *      Postgres unique index and Postgres unique indexes are CASE-SENSITIVE,
 *      so ("YOUTUBE","Eason Jiang") and ("YOUTUBE","eason jiang") are two
 *      legal rows for one creator. Recurrence is prevented by the producer
 *      fix plus prisma/migrations/20260726140000_public_creator_ci_unique_username.
 *   2. IG USER ID (NEW, finding 1): `(platform, igUserId)` for non-null
 *      igUserId — a handle RENAME. The username fold structurally cannot
 *      see this (the two rows have different folds by definition), but the
 *      provider's own numeric account id is DEFINITIVE proof they are one
 *      account. A 2026-07-26 production probe found exactly 3 such pairs.
 *      ALWAYS mergeable (see classifyGroup's `"identity"` branch).
 *   3. VIDEO OVERLAP (NEW, finding 1): rows on the same platform, different
 *      usernames, sharing >= CROSS_FOLD_VIDEO_OVERLAP_THRESHOLD provider
 *      video ids, with NO matching igUserId. WEAK evidence alone (could be
 *      one person legitimately running several distinct accounts, or a
 *      scrape mis-attribution) — ALWAYS ambiguous, exactly like the
 *      original 9 ambiguous YouTube fold pairs. Never merged, `--force`
 *      included. Reported so an admin can investigate with more context
 *      than this script has (e.g. publish-log account ownership).
 *
 * ─── DRY RUN IS THE DEFAULT AND IS GENUINELY READ-ONLY ─────────────────────
 * Without `--apply` this process issues SELECTs only. It prints the complete
 * plan — every survivor, every loser, every video that moves, every video
 * that is deleted as a genuine duplicate — and writes nothing.
 *
 *   Dry run (default):
 *     DOTENV_CONFIG_PATH=.env.local npx tsx scripts/dedupe-public-creators.ts
 *
 *   Apply:
 *     DOTENV_CONFIG_PATH=.env.local npx tsx scripts/dedupe-public-creators.ts --apply
 *
 *   Options:
 *     --apply              Perform the writes. Refuses if any safety gate fails.
 *     --no-normalize       Merge only; skip canonicalizing non-colliding rows.
 *     --force              Bypass the safety gates. Prints what it is bypassing.
 *
 * ─── Safety gates (all must hold before --apply writes anything) ───────────
 *   (a) every merge group (any signal) is exactly 2 rows
 *   (b) total collision groups (any signal) <= 90
 *   (c) projected PublicCreatorVideo total == current total - duplicate videos,
 *       with the duplicates itemized per group
 *   (d) no row carrying excludedByAdmin=true loses that flag
 *   (e) renames introduce no NEW collision
 * A failing gate aborts BEFORE the first write, printing which gate failed.
 * A row claimed by more than one MERGEABLE group (across signals) is a
 * separate, harder abort — see the overlap check in main().
 *
 * ─── What it will NOT do ───────────────────────────────────────────────────
 *   * AMBIGUOUS groups are never merged — the original 9 YouTube fold pairs
 *     (2–5 distinct channel ids each) plus any new video-overlap pairs.
 *     They are printed for admin review. See classifyGroup.
 *   * `ref:<platform>:<videoId>` synthetic stub rows are skipped entirely —
 *     a separate branch owns those.
 *   * Nothing is deleted except a loser creator row and the SPECIFIC
 *     (creatorId, platformVideoId) video rows the plan marks redundant —
 *     never every video under an id that merely repeats across losers (see
 *     applyMerge's `videoDeletions` step — finding 3 / #1104-repair).
 *
 * ─── Ordering ──────────────────────────────────────────────────────────────
 * Run this AFTER the producer fix is deployed. The merge deletes lowercase
 * PLATFORM rows whose survivor is a Title-Case ADMIN row; the OLD reconciler
 * looks its row up with an exact-case `findUnique` on the lowercase key, so
 * on its next daily tick it would not find the survivor and would re-create
 * every deleted row. The fixed reconciler folds on `lower(btrim(username))`,
 * finds the ADMIN survivor, and skips it as admin-owned. (Canonicalizing the
 * survivors' usernames also independently defuses this, but do not rely on
 * that for the rows whose survivor stays non-canonical.)
 *
 * ─── Recurrence prevention for the NEW igUserId signal ─────────────────────
 * Unlike the fold signal, there is NO unique index yet blocking a future
 * rename from minting a second row for the same igUserId — a
 * `CREATE UNIQUE INDEX ... ON "PublicCreator" (platform, "igUserId") WHERE
 * "igUserId" IS NOT NULL` is the obvious candidate (same partial-index
 * precedent as 20260726140000), but it is NOT satisfiable against
 * production today (the 3 pairs above violate it) — it can only be added
 * once this script's identity-groups have actually been merged in
 * production. See the worktree report for why that migration is
 * deliberately NOT included in this branch yet.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import type { Platform } from "@prisma/client";
import {
  classifyGroup,
  planMerge,
  planNormalize,
  findCrossFoldVideoOverlapPairs,
  CROSS_FOLD_VIDEO_OVERLAP_THRESHOLD,
  type DedupeCandidateRow,
  type DedupeGroup,
  type MergePlan,
  type NormalizePlan,
  type VideoOverlapCandidateRow,
} from "@/lib/inspiration/creator-dedupe-plan";
import { canonicalCreatorUsername } from "@/lib/inspiration/creator-identity";
import { recomputeAutoPopularity } from "@/lib/popular-creator-sync";
import { publicCreatorDedupKey } from "@/lib/refresh/targets";

// 76 pre-existing username-fold groups + 3 proven cross-fold igUserId
// (rename) groups + 2 weak, never-merged cross-fold video-overlap groups
// measured in production on 2026-07-26 = 81. Capped at 90 for headroom
// without losing the gate's job as a circuit breaker: still far below the
// full 574-row corpus, so a runaway/bogus grouping bug still trips it.
const MAX_GROUPS = 90;
const EXPECTED_ROWS_PER_GROUP = 2;

/** Synthetic reference stubs (lib/posts/reference-from-url.ts) — not ours. */
const REF_STUB_PREFIX = "ref:";

interface FoldRow {
  platform: Platform;
  fold: string;
  ids: string[];
}

/** Original #1104 signal: rows sharing `(platform, lower(btrim(username)))`. */
async function loadFoldGroups(): Promise<DedupeGroup[]> {
  const folds = await prisma.$queryRaw<FoldRow[]>`
    SELECT platform::text AS platform,
           lower(btrim(username)) AS fold,
           array_agg(id ORDER BY "createdAt" ASC) AS ids
      FROM "PublicCreator"
     WHERE lower(btrim(username)) NOT LIKE ${REF_STUB_PREFIX + "%"}
     GROUP BY platform, lower(btrim(username))
    HAVING count(*) > 1
     ORDER BY platform, fold`;

  const allIds = folds.flatMap((f) => f.ids);
  if (allIds.length === 0) return [];

  const rows = await loadCandidateRows(allIds);
  const byId = new Map(rows.map((r) => [r.id, r]));

  // How many distinct real platform identities wear each fold today?
  const accounts = await prisma.connectedAccount.findMany({
    select: { platform: true, username: true, platformUserId: true },
  });
  const identitiesByFold = new Map<string, Set<string>>();
  for (const a of accounts) {
    if (!a.platformUserId) continue;
    const key = `${a.platform}:${canonicalCreatorUsername(a.username)}`;
    let set = identitiesByFold.get(key);
    if (!set) identitiesByFold.set(key, (set = new Set()));
    set.add(a.platformUserId);
  }

  return folds.map((f) => ({
    platform: f.platform as Platform,
    fold: f.fold,
    rows: f.ids.map((id) => byId.get(id)!).filter(Boolean),
    distinctPlatformUserIds:
      identitiesByFold.get(`${f.platform}:${f.fold}`)?.size ?? 0,
  }));
}

/**
 * NEW signal (finding 1, 2026-07-26): rows sharing a non-null `igUserId` —
 * the provider's own numeric Instagram account id — across DIFFERENT
 * usernames. This is what the username fold can never see: a handle RENAME.
 * DEFINITIVE by construction (see classifyGroup's `"identity"` branch), so
 * every group this returns is always mergeable.
 */
async function loadIdentityGroups(): Promise<DedupeGroup[]> {
  const igGroups = await prisma.$queryRaw<
    Array<{ platform: string; igUserId: string; ids: string[] }>
  >`
    SELECT platform::text AS platform,
           "igUserId" AS "igUserId",
           array_agg(id ORDER BY "createdAt" ASC) AS ids
      FROM "PublicCreator"
     WHERE "igUserId" IS NOT NULL
       AND lower(btrim(username)) NOT LIKE ${REF_STUB_PREFIX + "%"}
     GROUP BY platform, "igUserId"
    HAVING count(*) > 1
     ORDER BY platform, "igUserId"`;

  const allIds = igGroups.flatMap((g) => g.ids);
  if (allIds.length === 0) return [];
  const rows = await loadCandidateRows(allIds);
  const byId = new Map(rows.map((r) => [r.id, r]));

  return igGroups.map((g) => ({
    platform: g.platform as Platform,
    // Cosmetic label only — these rows are DIFFERENT real handles by
    // construction (that is the entire point of this signal), never a
    // shared fold. See DedupeGroup.fold's doc.
    fold: g.ids.map((id) => byId.get(id)?.username ?? id).join(" ↔ "),
    rows: g.ids.map((id) => byId.get(id)!).filter(Boolean),
    distinctPlatformUserIds: 0, // unused by classifyGroup's "identity" branch
    kind: "identity" as const,
  }));
}

/**
 * NEW signal (finding 1, 2026-07-26): pairs of DIFFERENT-username rows on
 * the same platform sharing >= CROSS_FOLD_VIDEO_OVERLAP_THRESHOLD provider
 * video ids, with NO matching `igUserId` (a pair that has one is already
 * covered — more strongly — by loadIdentityGroups, and must not ALSO be
 * reported here as merely ambiguous). WEAK evidence only — classifyGroup's
 * `"video-overlap"` branch always returns ambiguous; these are reported for
 * admin review and never merged, `--force` included, exactly like the
 * original 9 ambiguous YouTube fold groups.
 */
async function loadVideoOverlapGroups(
  identityGroups: readonly DedupeGroup[],
): Promise<DedupeGroup[]> {
  const provenPairKeys = new Set<string>();
  for (const g of identityGroups) {
    const ids = g.rows.map((r) => r.id).sort();
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) provenPairKeys.add(`${ids[i]}|${ids[j]}`);
    }
  }

  const rows = await prisma.publicCreator.findMany({
    where: { NOT: { username: { startsWith: REF_STUB_PREFIX } } },
    select: { id: true, platform: true, username: true },
  });
  const videos = await prisma.publicCreatorVideo.findMany({
    select: { creatorId: true, platformVideoId: true },
  });
  const videosByCreator = new Map<string, string[]>();
  for (const v of videos) {
    const list = videosByCreator.get(v.creatorId);
    if (list) list.push(v.platformVideoId);
    else videosByCreator.set(v.creatorId, [v.platformVideoId]);
  }

  const candidateRows: VideoOverlapCandidateRow[] = rows.map((r) => ({
    id: r.id,
    platform: r.platform,
    fold: canonicalCreatorUsername(r.username),
    platformVideoIds: videosByCreator.get(r.id) ?? [],
  }));
  const pairs = findCrossFoldVideoOverlapPairs(
    candidateRows,
    CROSS_FOLD_VIDEO_OVERLAP_THRESHOLD,
  );

  const neededIds = new Set<string>();
  const survivingPairs = pairs.filter((p) => !provenPairKeys.has(`${p.aId}|${p.bId}`));
  for (const p of survivingPairs) {
    neededIds.add(p.aId);
    neededIds.add(p.bId);
  }
  if (survivingPairs.length === 0) return [];
  const candidates = await loadCandidateRows([...neededIds]);
  const byId = new Map(candidates.map((r) => [r.id, r]));

  return survivingPairs.map((p) => ({
    platform: p.platform,
    fold: `${byId.get(p.aId)?.username ?? p.aId} ↔ ${byId.get(p.bId)?.username ?? p.bId}`,
    rows: [byId.get(p.aId)!, byId.get(p.bId)!].filter(Boolean),
    distinctPlatformUserIds: 0, // unused by classifyGroup's "video-overlap" branch
    kind: "video-overlap" as const,
  }));
}

async function loadCandidateRows(ids: string[]): Promise<DedupeCandidateRow[]> {
  const rows = await prisma.publicCreator.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      platform: true,
      username: true,
      displayName: true,
      source: true,
      createdAt: true,
      isPopular: true,
      promotedByAdmin: true,
      excludedByAdmin: true,
      autoActive: true,
      maxVideoViews: true,
      igUserId: true,
      sourcedFromConnectedAccountId: true,
      followerCount: true,
      profilePicUrl: true,
      profileSyncedAt: true,
      popularNicheId: true,
      popularCampaignId: true,
      _count: { select: { refreshTargets: true } },
    },
  });
  const videos = await prisma.publicCreatorVideo.findMany({
    where: { creatorId: { in: ids } },
    select: { creatorId: true, platformVideoId: true },
  });
  const videosByCreator = new Map<string, string[]>();
  for (const v of videos) {
    const list = videosByCreator.get(v.creatorId);
    if (list) list.push(v.platformVideoId);
    else videosByCreator.set(v.creatorId, [v.platformVideoId]);
  }
  return rows.map((r) => ({
    ...r,
    source: r.source as "ADMIN" | "PLATFORM",
    refreshTargetCount: r._count.refreshTargets,
    platformVideoIds: videosByCreator.get(r.id) ?? [],
  }));
}

/**
 * `NormalizePlan` doesn't carry `platform` (the pure planner never needs
 * it), but applying the plan does — realigning the RefreshTarget dedupKey
 * (finding 2) requires `publicCreatorDedupKey(platform, ...)`. Carried
 * locally rather than widening the shared pure interface, so the existing
 * `planNormalize` unit tests (which construct plans without a platform)
 * stay untouched.
 */
type NormalizePlanWithPlatform = NormalizePlan & { platform: Platform };

/** Non-colliding rows whose username is not stored in canonical form. */
async function loadNormalizeTargets(
  excludedRowIds: ReadonlySet<string>,
): Promise<NormalizePlanWithPlatform[]> {
  const rows = await prisma.publicCreator.findMany({
    where: { NOT: { username: { startsWith: REF_STUB_PREFIX } } },
    select: { id: true, platform: true, username: true, displayName: true },
  });
  const plans: NormalizePlanWithPlatform[] = [];
  for (const row of rows) {
    // Rows inside a merge group are handled by the merge itself, and rows in
    // an AMBIGUOUS group must keep their current form: canonicalizing both
    // sides of "Alex"/"alex" would collide them into one identity, which is
    // exactly the conflation we refused to perform. Excluded by ROW ID, not
    // by fold key: an "identity"/"video-overlap" (cross-fold) group's two
    // rows have DIFFERENT folds, so a fold-keyed set could only ever catch
    // one side of it — see the finding-1 rename-class groups.
    if (excludedRowIds.has(row.id)) continue;
    const plan = planNormalize(row);
    if (plan) plans.push({ ...plan, platform: row.platform });
  }
  return plans;
}

interface Gates {
  allGroupsArePairs: boolean;
  groupCountWithinCap: boolean;
  videoAccountingBalances: boolean;
  noExcludedFlagLost: boolean;
  noNewCollisionIntroduced: boolean;
}

/**
 * Gate (e): SIMULATE the post-run corpus and assert the run introduces no
 * fold collision that is not already a KNOWN, deliberately-preserved one.
 *
 * Renaming rows to canonical form is the one operation here that could CREATE
 * a duplicate rather than remove one — two rows that differ today ("Nick" on
 * TikTok, "nick" on TikTok) collapse onto one string. It is collision-free by
 * construction (any such pair is, by definition, already a fold group, and
 * fold groups are either merged or excluded from renaming), but "by
 * construction" is an argument, not a check. Without the case-insensitive
 * unique index deployed there is nothing else standing between a flaw in that
 * reasoning and a corrupted corpus, so the check is cheap insurance.
 *
 * `knownAmbiguousFoldKeys` is subtracted because those groups are SUPPOSED to
 * remain collided — refusing to merge them is the whole point. Counting them
 * as failures would make the gate permanently red and therefore worthless.
 */
function checkNoNewCollision(
  allRows: ReadonlyArray<{ id: string; platform: string; username: string }>,
  merges: readonly MergePlan[],
  normalizePlans: readonly NormalizePlan[],
  knownAmbiguousFoldKeys: ReadonlySet<string>,
): { ok: boolean; collisions: string[] } {
  const deleted = new Set(merges.flatMap((p) => p.loserIds));
  const renamed = new Map<string, string>();
  for (const p of merges) {
    if (p.usernameRewrite) renamed.set(p.survivorId, p.usernameRewrite.to);
  }
  for (const p of normalizePlans) renamed.set(p.id, p.to);

  const seen = new Map<string, string>();
  const collisions: string[] = [];
  for (const row of allRows) {
    if (deleted.has(row.id)) continue;
    const finalUsername = renamed.get(row.id) ?? row.username;
    const key = `${row.platform}:${canonicalCreatorUsername(finalUsername)}`;
    if (knownAmbiguousFoldKeys.has(key)) continue;
    const prior = seen.get(key);
    if (prior) collisions.push(`${key} (${prior} + ${row.id})`);
    else seen.set(key, row.id);
  }
  return { ok: collisions.length === 0, collisions };
}

function evaluateGates(
  merges: readonly MergePlan[],
  groups: readonly DedupeGroup[],
  mergeableGroups: readonly DedupeGroup[],
  currentVideoTotal: number,
  projectedVideoTotal: number,
  noNewCollisionIntroduced: boolean,
): Gates {
  const excludedSurvives = merges.every((plan) => {
    const group = mergeableGroups.find((g) => g.fold === plan.fold && g.platform === plan.platform)!;
    const anyExcluded = group.rows.some((r) => r.excludedByAdmin);
    return !anyExcluded || plan.flags.excludedByAdmin;
  });
  const duplicateTotal = merges.reduce((n, p) => n + p.duplicateVideoIds.length, 0);
  return {
    allGroupsArePairs: groups.every((g) => g.rows.length === EXPECTED_ROWS_PER_GROUP),
    groupCountWithinCap: groups.length <= MAX_GROUPS,
    videoAccountingBalances:
      projectedVideoTotal === currentVideoTotal - duplicateTotal,
    noExcludedFlagLost: excludedSurvives,
    noNewCollisionIntroduced,
  };
}

/**
 * Collapse a list of (creatorId, platformVideoId) pairs into one IN-list per
 * creatorId.
 *
 * This is a ROUND-TRIP optimisation only — it must never widen a predicate.
 * `{ creatorId: X, platformVideoId: { in: [a, b] } }` matches exactly the same
 * rows as two separate `{ creatorId: X, platformVideoId: a|b }` calls, because
 * the creatorId stays pinned to a single value. That is the whole distinction
 * from the `creatorId: { in: loserIds }` form the steps below forbid: THAT one
 * drops the per-creator pinning and matches every holder of the id.
 */
function groupPairsByCreator(
  pairs: ReadonlyArray<{ creatorId: string; platformVideoId: string }>,
): Array<{ creatorId: string; platformVideoIds: string[] }> {
  const byCreator = new Map<string, string[]>();
  for (const p of pairs) {
    const list = byCreator.get(p.creatorId);
    if (list) list.push(p.platformVideoId);
    else byCreator.set(p.creatorId, [p.platformVideoId]);
  }
  return [...byCreator].map(([creatorId, platformVideoIds]) => ({
    creatorId,
    platformVideoIds,
  }));
}

async function applyMerge(plan: MergePlan): Promise<void> {
  await prisma.$transaction(
    async (tx) => {
    // 1. Delete EXACTLY the (creatorId, platformVideoId) rows the plan marked
    //    redundant — never a batched `creatorId: { in: loserIds }` predicate.
    //    On a 2-row group these are identical; on a 3+-row group (which
    //    finding-1's new igUserId/video-overlap grouping signals can now
    //    produce) they are NOT: a video held by two losers but not the
    //    survivor must lose only the SECOND holder's copy, and a batched
    //    IN-list predicate over CREATORS cannot express that — it matches
    //    every holder, deleting the video from the corpus entirely instead of
    //    moving one copy to the survivor. See planMerge's `videoDeletions` doc
    //    (finding 3 / #1104-repair) and dedupe-public-creators-plan.test.ts's
    //    3-row fixture, which pins exactly this.
    //
    //    Batching by creatorId (one call per creator, explicit video-id list)
    //    preserves that precision exactly — see groupPairsByCreator. It is
    //    required, not cosmetic: the per-pair loop issued one round-trip PER
    //    VIDEO, so a 113-deletion plan spent 113 sequential round-trips to a
    //    pooled remote Postgres and blew past Prisma's 5s default transaction
    //    timeout with P2028 ("Transaction not found... refers to an old closed
    //    transaction"). Observed on the 2026-07-27 production run.
    for (const del of groupPairsByCreator(plan.videoDeletions)) {
      await tx.publicCreatorVideo.deleteMany({
        where: {
          creatorId: del.creatorId,
          platformVideoId: { in: del.platformVideoIds },
        },
      });
    }
    // 2. Move exactly the one surviving copy of every non-survivor video onto
    //    the survivor — scoped per loser creatorId with an explicit video-id
    //    list, never a blanket `creatorId: { in: loserIds }` move (which, on
    //    a 3+-row group, could try to move a video that step 1 above already
    //    deleted from a DIFFERENT loser under the same id — harmless in that
    //    specific case since it would match 0 rows, but the precise scoped
    //    form is correct BY CONSTRUCTION rather than by accident of overlap).
    for (const rep of groupPairsByCreator(plan.videoRepoints)) {
      await tx.publicCreatorVideo.updateMany({
        where: {
          creatorId: rep.creatorId,
          platformVideoId: { in: rep.platformVideoIds },
        },
        data: { creatorId: plan.survivorId },
      });
    }
    // 3. Move refresh targets (and therefore their CampaignRefreshLinks).
    await tx.refreshTarget.updateMany({
      where: { publicCreatorId: { in: plan.loserIds } },
      data: { publicCreatorId: plan.survivorId },
    });
    // 4. Drop the now-empty loser rows.
    //
    // THIS MUST HAPPEN BEFORE THE SURVIVOR IS RENAMED. In the common case the
    // loser IS the row already holding the canonical name — "Rence" survives,
    // "rence" is dropped — so renaming the survivor to "rence" while "rence"
    // still exists violates @@unique([platform, username]). (Learned the hard
    // way: the first --apply run took a P2002 here on group 2 of 67. The
    // transaction rolled the group back cleanly and the script is idempotent,
    // so re-running after the reorder simply resumed.)
    //
    // Safe at this point precisely because steps 1–3 emptied the losers: their
    // videos are deleted-or-moved and their refresh targets re-pointed, so the
    // Cascade relations on PublicCreatorVideo/RefreshTarget have nothing left
    // to take down with them.
    await tx.publicCreator.deleteMany({ where: { id: { in: plan.loserIds } } });
    // 5. Survivor absorbs the loser's scalars and the combined flags. `absorbed`
    //    was computed from the plan, not re-read, so the deletion above cannot
    //    affect it.
    await tx.publicCreator.update({
      where: { id: plan.survivorId },
      data: {
        ...plan.absorbed,
        ...(plan.usernameRewrite ? { username: plan.usernameRewrite.to } : {}),
        excludedByAdmin: plan.flags.excludedByAdmin,
        promotedByAdmin: plan.flags.promotedByAdmin,
        autoActive: plan.flags.autoActive,
      },
    });
    },
    // Prisma's 5s interactive-transaction default is far too tight for this
    // work against a POOLED REMOTE Postgres: even after batching, a group
    // still costs a handful of sequential round-trips, and the largest
    // observed group (@oliversungg -> @ollysung: 70 deletions + 24 repoints)
    // is one merge among several run back-to-back. The 2026-07-27 production
    // run died with P2028 mid-loop. Sized generously — this is a one-shot
    // maintenance script, not a request path, and a merge that rolls back
    // halfway costs another full re-run.
    { timeout: 120_000, maxWait: 20_000 },
  );

  // 6. Re-derive popularity from the UNION of both rows' videos. Never pick
  //    one side's maxVideoViews: TIKTOK "rence" held 4,500,000 on one row and
  //    1,300,000 on the other over genuinely different video sets, so the
  //    merged row's real max is only knowable after the union exists.
  const survivor = await prisma.publicCreator.findUnique({
    where: { id: plan.survivorId },
    select: {
      source: true,
      promotedByAdmin: true,
      excludedByAdmin: true,
      autoActive: true,
    },
  });
  if (survivor) {
    const { maxVideoViews, isPopular } = await recomputeAutoPopularity(
      plan.survivorId,
      survivor,
    );
    await prisma.publicCreator.update({
      where: { id: plan.survivorId },
      data: { maxVideoViews, isPopular },
    });
  }

  // 7. Realign the survivor's refresh-target dedup key with its (possibly
  //    rewritten) username — see realignRefreshTargetDedupKey.
  if (plan.usernameRewrite) {
    await realignRefreshTargetDedupKey(
      plan.survivorId,
      plan.platform,
      plan.usernameRewrite.from,
      plan.usernameRewrite.to,
    );
  }
}

/**
 * Realign a PublicCreator's RefreshTarget.dedupKey after its username
 * changes, so `ensurePublicCreatorTarget` keeps resolving to the SAME
 * existing target instead of minting a second one for a creator that
 * already has one.
 *
 * Shared by applyMerge (step 7, above — the survivor's username may be
 * rewritten to a canonical fold or absorb a rename) AND the normalizePlans
 * apply loop (finding 2: before this fix, normalizing a non-colliding
 * singleton's username had NO equivalent of this step — the exact gap that
 * left 4 production RefreshTarget rows holding a pre-canonicalization key,
 * one of them already split across two targets. See
 * scripts/repair-refresh-target-dedupkey-drift.ts, which repairs the rows
 * this bug already produced).
 *
 * Skipped on collision — an existing target already owns the wanted key, and
 * (for the applyMerge caller) both point at the survivor anyway; for the
 * normalize caller a collision here would mean a genuine second target
 * already exists for this creator, which is exactly what
 * repair-refresh-target-dedupkey-drift.ts exists to fix — this function
 * only prevents NEW drift, it does not repair existing drift.
 */
export async function realignRefreshTargetDedupKey(
  publicCreatorId: string,
  platform: Platform,
  fromUsername: string,
  toUsername: string,
): Promise<void> {
  const wantedKey = publicCreatorDedupKey(platform, toUsername);
  const staleKey = publicCreatorDedupKey(platform, fromUsername);
  if (wantedKey === staleKey) return;
  const taken = await prisma.refreshTarget.findUnique({
    where: { dedupKey: wantedKey },
    select: { id: true },
  });
  if (!taken) {
    await prisma.refreshTarget.updateMany({
      where: { dedupKey: staleKey, publicCreatorId },
      data: { dedupKey: wantedKey },
    });
  }
}

function fmt(n: number): string {
  return n.toLocaleString("en-US");
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const normalize = !process.argv.includes("--no-normalize");
  const force = process.argv.includes("--force");

  console.log(
    `[dedupe-public-creators] ${
      apply ? "APPLY (writing)" : "DRY RUN — read-only, zero writes"
    }${normalize ? "" : " · --no-normalize"}${force ? " · --force (GATES BYPASSED)" : ""}`,
  );

  const currentVideoTotal = await prisma.publicCreatorVideo.count();
  const currentCreatorTotal = await prisma.publicCreator.count();
  const currentExcluded = await prisma.publicCreator.count({
    where: { excludedByAdmin: true },
  });
  const currentDisplayNames = await prisma.publicCreator.count({
    where: { displayName: { not: null } },
  });

  // ─── Group discovery: 3 independent signals (finding 1) ──────────────────
  //   1. loadFoldGroups        — original #1104 case/whitespace-fold signal.
  //   2. loadIdentityGroups    — NEW: shared igUserId across a RENAME.
  //      Always mergeable (definitive) by construction.
  //   3. loadVideoOverlapGroups — NEW: shared video ids across a rename with
  //      NO matching igUserId. Always ambiguous (weak) by construction; the
  //      identity groups are passed in so a pair already proven via igUserId
  //      is never ALSO reported here as merely ambiguous.
  const foldGroups = await loadFoldGroups();
  const identityGroups = await loadIdentityGroups();
  const videoOverlapGroups = await loadVideoOverlapGroups(identityGroups);
  const groups = [...foldGroups, ...identityGroups, ...videoOverlapGroups];

  const mergeable: DedupeGroup[] = [];
  const ambiguous: Array<{ group: DedupeGroup; reason: string }> = [];
  for (const group of groups) {
    const c = classifyGroup(group);
    if (c.verdict === "same-account") mergeable.push(group);
    else ambiguous.push({ group, reason: c.reason });
  }

  // Safety check: no row may participate in more than one MERGEABLE group.
  // Not expected against today's production data (the fold and identity
  // signals target disjoint rows), but two independent grouping signals
  // could in principle both claim the same row, and silently picking one
  // plan over the other would be a heuristic, not a decision. Abort loudly
  // instead — before any classification/gate work below, and long before
  // any write.
  const mergeableRowGroupCount = new Map<string, number>();
  for (const g of mergeable) {
    for (const r of g.rows) {
      mergeableRowGroupCount.set(r.id, (mergeableRowGroupCount.get(r.id) ?? 0) + 1);
    }
  }
  const overlappingRowIds = [...mergeableRowGroupCount.entries()].filter(
    ([, n]) => n > 1,
  );
  if (overlappingRowIds.length > 0) {
    console.error(
      `[dedupe-public-creators] ABORTED — ${overlappingRowIds.length} row(s) claimed by more than one mergeable group ` +
        `(needs manual review, refusing to guess which plan wins): ${overlappingRowIds
          .map(([id, n]) => `${id} (${n}x)`)
          .join(", ")}`,
    );
    process.exitCode = 1;
    return;
  }

  const merges = mergeable.map(planMerge);

  const duplicateVideoTotal = merges.reduce(
    (n, p) => n + p.duplicateVideoIds.length,
    0,
  );
  const repointedVideoTotal = merges.reduce(
    (n, p) => n + p.repointedVideoIds.length,
    0,
  );
  const projectedVideoTotal = currentVideoTotal - duplicateVideoTotal;

  // Row-id (not fold-key) exclusion set — a cross-fold ("identity" /
  // "video-overlap") group's two rows have DIFFERENT folds, so a fold-keyed
  // set could only ever exclude one side of it from normalization. See
  // loadNormalizeTargets's doc.
  const excludedRowIds = new Set<string>();
  for (const g of mergeable) for (const r of g.rows) excludedRowIds.add(r.id);
  for (const { group } of ambiguous) for (const r of group.rows) excludedRowIds.add(r.id);
  const normalizePlans = normalize ? await loadNormalizeTargets(excludedRowIds) : [];

  // ─── Report ──────────────────────────────────────────────────────────────
  console.log("");
  console.log("──────── CURRENT STATE ────────");
  console.log(`PublicCreator rows                  : ${fmt(currentCreatorTotal)}`);
  console.log(`PublicCreatorVideo rows             : ${fmt(currentVideoTotal)}`);
  console.log(`rows with excludedByAdmin           : ${fmt(currentExcluded)}`);
  console.log(`rows with a non-null displayName    : ${fmt(currentDisplayNames)}`);
  console.log(`collision groups (all signals)      : ${fmt(groups.length)}`);
  console.log(`  username-fold (original #1104)    : ${fmt(foldGroups.length)}`);
  console.log(`  igUserId rename  (NEW, finding 1)  : ${fmt(identityGroups.length)}`);
  console.log(`  video-overlap    (NEW, finding 1)  : ${fmt(videoOverlapGroups.length)}`);
  console.log(`  mergeable (same account)          : ${fmt(mergeable.length)}`);
  console.log(`  AMBIGUOUS (left alone)            : ${fmt(ambiguous.length)}`);

  console.log("");
  console.log("──────── MERGE PLAN ────────");
  for (const plan of merges) {
    const survivor = mergeable
      .find((g) => g.platform === plan.platform && g.fold === plan.fold)!
      .rows.find((r) => r.id === plan.survivorId)!;
    const group = mergeable.find((g) => g.platform === plan.platform && g.fold === plan.fold)!;
    const losers = group.rows.filter((r) => r.id !== plan.survivorId);
    console.log(
      `[${(group.kind ?? "fold").padEnd(13)}] ${plan.platform.padEnd(9)} ${plan.fold.padEnd(34)} keep "${survivor.username}" (${survivor.source}, v${survivor.platformVideoIds.length}, t${survivor.refreshTargetCount})` +
        ` <- drop ${losers.map((l) => `"${l.username}" (${l.source}, v${l.platformVideoIds.length}, t${l.refreshTargetCount})`).join(", ")}` +
        (plan.usernameRewrite ? ` · rename -> "${plan.usernameRewrite.to}"` : "") +
        (plan.absorbed.displayName ? ` · displayName="${plan.absorbed.displayName}"` : "") +
        (plan.duplicateVideoIds.length
          ? ` · DELETE ${plan.duplicateVideoIds.length} dup video(s)`
          : "") +
        (plan.repointedVideoIds.length
          ? ` · move ${plan.repointedVideoIds.length} video(s)`
          : ""),
    );
  }

  console.log("");
  console.log("──────── AMBIGUOUS — NOT MERGED, NEEDS AN ADMIN DECISION ────────");
  if (ambiguous.length === 0) console.log("(none)");
  for (const { group, reason } of ambiguous) {
    console.log(
      `[${(group.kind ?? "fold").padEnd(13)}] ${group.platform.padEnd(9)} ${group.fold.padEnd(24)} ${reason} :: ` +
        group.rows
          .map(
            (r) =>
              `"${r.username}" (${r.source}, v${r.platformVideoIds.length}, t${r.refreshTargetCount}, popular=${r.isPopular})`,
          )
          .join("  |  "),
    );
  }

  if (normalize) {
    console.log("");
    console.log("──────── USERNAME CANONICALIZATION (non-colliding rows) ────────");
    console.log(`rows to canonicalize: ${fmt(normalizePlans.length)}`);
    for (const p of normalizePlans.slice(0, 40)) {
      console.log(
        `  "${p.from}" -> "${p.to}"${p.displayName ? ` · displayName="${p.displayName}"` : ""}`,
      );
    }
    if (normalizePlans.length > 40)
      console.log(`  … and ${fmt(normalizePlans.length - 40)} more`);
  }

  const displayNameWrites =
    merges.filter((p) => p.absorbed.displayName).length +
    normalizePlans.filter((p) => p.displayName).length;

  console.log("");
  console.log("──────── PROJECTED AFTER APPLY ────────");
  console.log(
    `PublicCreator rows                  : ${fmt(currentCreatorTotal)} -> ${fmt(
      currentCreatorTotal - merges.reduce((n, p) => n + p.loserIds.length, 0),
    )}`,
  );
  console.log(
    `PublicCreatorVideo rows             : ${fmt(currentVideoTotal)} -> ${fmt(projectedVideoTotal)}  (-${fmt(duplicateVideoTotal)} genuine duplicates)`,
  );
  console.log(`videos re-pointed (not lost)        : ${fmt(repointedVideoTotal)}`);
  console.log(
    `rows with a non-null displayName    : ${fmt(currentDisplayNames)} -> ${fmt(currentDisplayNames + displayNameWrites)}`,
  );
  console.log(`remaining fold collisions after run : ${fmt(ambiguous.length)} (all ambiguous)`);

  console.log("");
  console.log("──────── PER-GROUP DUPLICATE-VIDEO ITEMIZATION (gate c) ────────");
  const withDupes = merges.filter((p) => p.duplicateVideoIds.length > 0);
  if (withDupes.length === 0) console.log("(no group has overlapping videos)");
  for (const p of withDupes) {
    console.log(
      `${p.platform} ${p.fold}: ${p.duplicateVideoIds.length} — ${p.duplicateVideoIds.slice(0, 6).join(", ")}${p.duplicateVideoIds.length > 6 ? ", …" : ""}`,
    );
  }
  console.log(`TOTAL duplicate videos deleted: ${fmt(duplicateVideoTotal)}`);

  const allRows = await prisma.publicCreator.findMany({
    select: { id: true, platform: true, username: true },
  });
  // Only "fold"-kind ambiguous groups need this exclusion (two DIFFERENT
  // real usernames colliding onto one canonical form). "identity" /
  // "video-overlap" ambiguous groups are cross-fold by construction — their
  // two rows already have different folds and nothing here renames them
  // onto each other — so including their cosmetic labels is harmless (they
  // can never match a real row's canonical fold).
  const ambiguousFoldKeys = new Set(
    ambiguous.map((a) => `${a.group.platform}:${a.group.fold}`),
  );
  const collisionCheck = checkNoNewCollision(
    allRows,
    merges,
    normalizePlans,
    ambiguousFoldKeys,
  );

  const gates = evaluateGates(
    merges,
    groups,
    mergeable,
    currentVideoTotal,
    projectedVideoTotal,
    collisionCheck.ok,
  );
  console.log("");
  console.log("──────── SAFETY GATES ────────");
  console.log(`(a) every group is exactly ${EXPECTED_ROWS_PER_GROUP} rows        : ${gates.allGroupsArePairs ? "PASS" : "FAIL"}`);
  console.log(`(b) total groups <= ${MAX_GROUPS}                  : ${gates.groupCountWithinCap ? "PASS" : "FAIL"} (${groups.length})`);
  console.log(`(c) video accounting balances         : ${gates.videoAccountingBalances ? "PASS" : "FAIL"}`);
  console.log(`(d) no excludedByAdmin flag is lost   : ${gates.noExcludedFlagLost ? "PASS" : "FAIL"}`);
  console.log(`(e) renames introduce no NEW collision: ${gates.noNewCollisionIntroduced ? "PASS" : "FAIL"}`);
  for (const c of collisionCheck.collisions.slice(0, 20)) console.log(`      ${c}`);
  const allPass = Object.values(gates).every(Boolean);

  if (!apply) {
    console.log("");
    console.log(
      `[dedupe-public-creators] DRY RUN complete — 0 rows written.\n` +
        `Re-run with --apply to perform ${fmt(merges.length)} merge(s)` +
        (normalize ? ` and ${fmt(normalizePlans.length)} canonicalization(s)` : "") +
        `.`,
    );
    return;
  }

  if (!allPass && !force) {
    console.error("");
    console.error(
      "[dedupe-public-creators] ABORTED — one or more safety gates FAILED. " +
        "Nothing was written. Investigate the failing gate above; --force bypasses, deliberately loudly.",
    );
    process.exitCode = 1;
    return;
  }
  if (!allPass && force) {
    console.warn(
      "[dedupe-public-creators] --force: proceeding despite FAILED gates. This is a deliberate override.",
    );
  }

  console.log("");
  console.log("──────── APPLYING ────────");
  let merged = 0;
  for (const plan of merges) {
    await applyMerge(plan);
    merged++;
    if (merged % 10 === 0) console.log(`  merged ${merged}/${merges.length}…`);
  }
  console.log(`merged groups: ${merged}`);

  let normalized = 0;
  for (const p of normalizePlans) {
    await prisma.publicCreator.update({
      where: { id: p.id },
      data: {
        username: p.to,
        ...(p.displayName ? { displayName: p.displayName } : {}),
      },
    });
    // Finding 2: this row's RefreshTarget.dedupKey (if it has one) was
    // computed from its PRE-canonicalization username. Without this, the
    // next `ensurePublicCreatorTarget` call for the now-canonical handle
    // looks up the NEW key, misses, and mints a second target — splitting
    // this creator's CampaignRefreshLink rows across two targets. Same
    // realignment applyMerge's step 7 performs for a merge survivor.
    await realignRefreshTargetDedupKey(p.id, p.platform, p.from, p.to);
    normalized++;
  }
  console.log(`canonicalized usernames: ${normalized}`);

  // ─── Independent post-verification (NOT the plan's own return values) ────
  const afterCreators = await prisma.publicCreator.count();
  const afterVideos = await prisma.publicCreatorVideo.count();
  const afterExcluded = await prisma.publicCreator.count({
    where: { excludedByAdmin: true },
  });
  const afterDisplayNames = await prisma.publicCreator.count({
    where: { displayName: { not: null } },
  });
  const remaining = await prisma.$queryRaw<Array<{ platform: string; fold: string; n: bigint }>>`
    SELECT platform::text AS platform, lower(btrim(username)) AS fold, count(*)::bigint AS n
      FROM "PublicCreator"
     GROUP BY platform, lower(btrim(username))
    HAVING count(*) > 1`;
  const stillNonCanonical = await prisma.$queryRaw<Array<{ n: bigint }>>`
    SELECT count(*)::bigint AS n FROM "PublicCreator" WHERE username <> lower(btrim(username))`;
  const remainingIdentity = await prisma.$queryRaw<
    Array<{ platform: string; igUserId: string; n: bigint }>
  >`
    SELECT platform::text AS platform, "igUserId" AS "igUserId", count(*)::bigint AS n
      FROM "PublicCreator"
     WHERE "igUserId" IS NOT NULL
     GROUP BY platform, "igUserId"
    HAVING count(*) > 1`;

  console.log("");
  console.log("──────── VERIFIED POST-STATE (fresh independent queries) ────────");
  console.log(`PublicCreator rows                  : ${fmt(afterCreators)}`);
  console.log(
    `PublicCreatorVideo rows             : ${fmt(afterVideos)} (expected ${fmt(projectedVideoTotal)}) ${afterVideos === projectedVideoTotal ? "OK" : "MISMATCH"}`,
  );
  console.log(
    `rows with excludedByAdmin           : ${fmt(afterExcluded)} (was ${fmt(currentExcluded)}) ${afterExcluded >= currentExcluded ? "OK" : "LOST A FLAG"}`,
  );
  console.log(`rows with a non-null displayName    : ${fmt(afterDisplayNames)} (was ${fmt(currentDisplayNames)})`);
  console.log(`remaining username-fold collisions   : ${remaining.length}`);
  for (const r of remaining) console.log(`  ${r.platform} ${r.fold} n=${r.n}`);
  console.log(`remaining igUserId (rename) collisions: ${remainingIdentity.length}`);
  for (const r of remainingIdentity) console.log(`  ${r.platform} igUserId=${r.igUserId} n=${r.n}`);
  console.log(`rows still non-canonical            : ${stillNonCanonical[0]?.n ?? 0}`);
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (err) => {
    console.error(err);
    await prisma.$disconnect();
    process.exit(1);
  });
