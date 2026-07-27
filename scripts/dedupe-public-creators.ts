/**
 * Merge the case-collision duplicate `PublicCreator` rows, and canonicalize
 * the usernames that are left.
 *
 * Owner ruling 2026-07-26: "Yes, merge and prevent recurrence" — and, when
 * shown two examples, "there are other duplicates not just those 2". There
 * are 76.
 *
 * ─── What went wrong ───────────────────────────────────────────────────────
 * `@@unique([platform, username])` is a Postgres unique index and Postgres
 * unique indexes are CASE-SENSITIVE, so ("YOUTUBE","Eason Jiang") and
 * ("YOUTUBE","eason jiang") are two legal rows for one creator. Two producers
 * exploited that (see lib/inspiration/creator-identity.ts for the full
 * history); the second one forked 74 creators in a 22-second window on its
 * first backfill tick. Recurrence is prevented by the producer fix plus
 * prisma/migrations/20260726140000_public_creator_ci_unique_username. THIS
 * script cleans up what already landed.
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
 *   (a) every merge group is exactly 2 rows
 *   (b) total merge groups <= 80
 *   (c) projected PublicCreatorVideo total == current total - duplicate videos,
 *       with the duplicates itemized per group
 *   (d) no row carrying excludedByAdmin=true loses that flag
 * A failing gate aborts BEFORE the first write, printing which gate failed.
 *
 * ─── What it will NOT do ───────────────────────────────────────────────────
 *   * AMBIGUOUS groups are never merged. Nine YouTube pairs map to 2–5
 *     distinct channel ids each; merging them would conflate real accounts.
 *     They are printed for admin review. See classifyGroup.
 *   * `ref:<platform>:<videoId>` synthetic stub rows are skipped entirely —
 *     a separate branch owns those.
 *   * Nothing is deleted except a loser creator row and its videos that the
 *     survivor already holds under the same provider video id.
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
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import type { Platform } from "@prisma/client";
import {
  classifyGroup,
  planMerge,
  planNormalize,
  type DedupeCandidateRow,
  type DedupeGroup,
  type MergePlan,
  type NormalizePlan,
} from "@/lib/inspiration/creator-dedupe-plan";
import { canonicalCreatorUsername } from "@/lib/inspiration/creator-identity";
import { recomputeAutoPopularity } from "@/lib/popular-creator-sync";
import { publicCreatorDedupKey } from "@/lib/refresh/targets";

const MAX_GROUPS = 80;
const EXPECTED_ROWS_PER_GROUP = 2;

/** Synthetic reference stubs (lib/posts/reference-from-url.ts) — not ours. */
const REF_STUB_PREFIX = "ref:";

interface FoldRow {
  platform: Platform;
  fold: string;
  ids: string[];
}

async function loadGroups(): Promise<DedupeGroup[]> {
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

/** Non-colliding rows whose username is not stored in canonical form. */
async function loadNormalizeTargets(
  mergedFoldKeys: ReadonlySet<string>,
  ambiguousFoldKeys: ReadonlySet<string>,
): Promise<NormalizePlan[]> {
  const rows = await prisma.publicCreator.findMany({
    where: { NOT: { username: { startsWith: REF_STUB_PREFIX } } },
    select: { id: true, platform: true, username: true, displayName: true },
  });
  const plans: NormalizePlan[] = [];
  for (const row of rows) {
    const foldKey = `${row.platform}:${canonicalCreatorUsername(row.username)}`;
    // Rows inside a merge group are handled by the merge itself, and rows in
    // an AMBIGUOUS group must keep their current form: canonicalizing both
    // sides of "Alex"/"alex" would collide them into one identity, which is
    // exactly the conflation we refused to perform.
    if (mergedFoldKeys.has(foldKey) || ambiguousFoldKeys.has(foldKey)) continue;
    const plan = planNormalize(row);
    if (plan) plans.push(plan);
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

async function applyMerge(plan: MergePlan): Promise<void> {
  await prisma.$transaction(async (tx) => {
    // 1. Delete the loser's videos the survivor ALREADY holds. Re-pointing
    //    them would violate @@unique([creatorId, platformVideoId]); these are
    //    the same provider video scraped twice, so one copy is redundant.
    if (plan.duplicateVideoIds.length > 0) {
      await tx.publicCreatorVideo.deleteMany({
        where: {
          creatorId: { in: plan.loserIds },
          platformVideoId: { in: plan.duplicateVideoIds },
        },
      });
    }
    // 2. Move every remaining loser video onto the survivor.
    await tx.publicCreatorVideo.updateMany({
      where: { creatorId: { in: plan.loserIds } },
      data: { creatorId: plan.survivorId },
    });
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
  });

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
  //    rewritten) username, so ensurePublicCreatorTarget resolves to the
  //    existing target instead of minting a second one for the same creator.
  //    Skipped on collision — an existing target already owns that key, and
  //    both point at the survivor anyway.
  if (plan.usernameRewrite) {
    const wantedKey = publicCreatorDedupKey(plan.platform, plan.canonicalUsername);
    const staleKey = publicCreatorDedupKey(plan.platform, plan.usernameRewrite.from);
    if (wantedKey !== staleKey) {
      const taken = await prisma.refreshTarget.findUnique({
        where: { dedupKey: wantedKey },
        select: { id: true },
      });
      if (!taken) {
        await prisma.refreshTarget.updateMany({
          where: { dedupKey: staleKey, publicCreatorId: plan.survivorId },
          data: { dedupKey: wantedKey },
        });
      }
    }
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

  const groups = await loadGroups();
  const mergeable: DedupeGroup[] = [];
  const ambiguous: Array<{ group: DedupeGroup; reason: string }> = [];
  for (const group of groups) {
    const c = classifyGroup(group);
    if (c.verdict === "same-account") mergeable.push(group);
    else ambiguous.push({ group, reason: c.reason });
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

  const mergedFoldKeys = new Set(merges.map((p) => `${p.platform}:${p.fold}`));
  const ambiguousFoldKeys = new Set(
    ambiguous.map((a) => `${a.group.platform}:${a.group.fold}`),
  );
  const normalizePlans = normalize
    ? await loadNormalizeTargets(mergedFoldKeys, ambiguousFoldKeys)
    : [];

  // ─── Report ──────────────────────────────────────────────────────────────
  console.log("");
  console.log("──────── CURRENT STATE ────────");
  console.log(`PublicCreator rows                  : ${fmt(currentCreatorTotal)}`);
  console.log(`PublicCreatorVideo rows             : ${fmt(currentVideoTotal)}`);
  console.log(`rows with excludedByAdmin           : ${fmt(currentExcluded)}`);
  console.log(`rows with a non-null displayName    : ${fmt(currentDisplayNames)}`);
  console.log(`fold-collision groups               : ${fmt(groups.length)}`);
  console.log(`  mergeable (same account)          : ${fmt(mergeable.length)}`);
  console.log(`  AMBIGUOUS (left alone)            : ${fmt(ambiguous.length)}`);

  console.log("");
  console.log("──────── MERGE PLAN ────────");
  for (const plan of merges) {
    const survivor = mergeable
      .find((g) => g.platform === plan.platform && g.fold === plan.fold)!
      .rows.find((r) => r.id === plan.survivorId)!;
    const losers = mergeable
      .find((g) => g.platform === plan.platform && g.fold === plan.fold)!
      .rows.filter((r) => r.id !== plan.survivorId);
    console.log(
      `${plan.platform.padEnd(9)} ${plan.fold.padEnd(34)} keep "${survivor.username}" (${survivor.source}, v${survivor.platformVideoIds.length}, t${survivor.refreshTargetCount})` +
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
      `${group.platform.padEnd(9)} ${group.fold.padEnd(24)} ${reason} :: ` +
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
  console.log(`remaining fold-collision groups     : ${remaining.length}`);
  for (const r of remaining) console.log(`  ${r.platform} ${r.fold} n=${r.n}`);
  console.log(`rows still non-canonical            : ${stillNonCanonical[0]?.n ?? 0}`);
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (err) => {
    console.error(err);
    await prisma.$disconnect();
    process.exit(1);
  });
