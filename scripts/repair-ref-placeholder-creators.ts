/**
 * Repair the `ref:` placeholder-creator rows that leaked onto Popular
 * Creators while view count alone could promote a row. Two changes stop the
 * bleeding: view-based promotion is gone (`deriveAutoIsPopular` reads
 * `promotedByAdmin` alone — lib/inspiration/popular-view-threshold.ts), and
 * `listPopularCreators` filters `ref:` handles off the page outright
 * (lib/inspiration/popular-creators.ts) so the already-live rows disappear on
 * deploy rather than on the next reconcile tick. This script cleans up the
 * underlying data.
 *
 * 2026-07-26: quarantine (demote) alone is not enough — the owner asked to
 * actually RESOLVE every stub to a real handle where possible. Resolution
 * order, cheapest first (this ordering is the point — it holds billed calls
 * to roughly one per genuinely unresolvable Instagram orphan):
 *
 *   1. TikTok (FREE) — the real handle is already in the stored `postUrl`
 *      permalink (`https://www.tiktok.com/@handle/video/…`). Extracted with
 *      `extractTikTokHandle` (lib/platform-display.ts). No API call, ever.
 *   2. DB twin (FREE) — an existing non-placeholder creator already owns a
 *      video with the same `platformVideoId` or `postUrl` as one of the
 *      stub's. Merge into it. No API call.
 *   3. Remaining Instagram orphans (BILLED, ~1 call each) — one
 *      `classifyLooter2PostFetch` (`GET /post?url=`) call per orphan, gated
 *      behind `--apply` OR an explicit `--resolve-orphans` flag so a plain
 *      `--dry-run` stays entirely free. The exact call count is printed
 *      BEFORE any call is made.
 *
 * After resolution a stub either MERGES into an existing row sharing that
 * handle (re-pointing videos, honouring the SAME repoint/duplicate-delete
 * rule a DB-twin merge uses) or is RENAMED in place to the real handle with
 * displayName/profilePicUrl/igUserId filled — renaming respects
 * `@@unique([platform, username])`: if a row at (platform, handle) already
 * exists, it's a merge, not a rename. Instagram's `confirmed-gone` signal
 * (deleted/private post) is unresolvable → demote (`isPopular: false` only,
 * never `excludedByAdmin`, never delete content) — exactly as before this
 * extension. An `indeterminate` signal (network hiccup, budget exhaustion,
 * empty payload) proves NOTHING — the stub is left untouched for a future
 * run rather than treated as evidence of anything.
 *
 * ALL DECISION LOGIC LIVES IN `lib/inspiration/repair-ref-creators.ts`
 * (`planRefCreatorRepair`, `hasContentTwin`) — pure functions with no Prisma
 * access, unit-tested in isolation. This script is ONLY: read the DB into
 * that module's input shape, resolve what it can (permalink extraction is
 * free and always attempted; the billed Instagram call is gated), print the
 * plan, and (only with `--apply`) execute it.
 *
 * ── Safety ────────────────────────────────────────────────────────────────
 *   - `--dry-run` is the DEFAULT. Nothing is written unless `--apply` is
 *     passed explicitly, and NO billed Instagram call fires unless `--apply`
 *     OR `--resolve-orphans` is passed explicitly.
 *   - A merge NEVER destroys content with no surviving twin — see the
 *     planner's rule-5 invariant assertion. Every non-duplicate stub video
 *     is RE-POINTED, never dropped.
 *   - Every merge's writes run inside ONE `prisma.$transaction`, ordered so
 *     every keep-worthy video is re-pointed (or the duplicate explicitly
 *     deleted) BEFORE the stub PublicCreator row is deleted —
 *     PublicCreatorVideo.creator is `onDelete: Cascade`, so deleting the stub
 *     first would silently destroy any video this plan intended to keep.
 *   - A rename touches ONLY username/displayName/profilePicUrl/igUserId/
 *     igUserIdResolvedAt on the SAME row — zero video rows touched, and
 *     `isPopular` is left exactly as it was (the normal reconcile pass
 *     re-derives it for a now-ordinary corpus row on its own schedule).
 *   - A demote writes ONLY `isPopular: false`. Never `excludedByAdmin` (that
 *     column means "an admin removed this" — a lie here) and never
 *     `promotedByAdmin` / `popularNicheId` / any video row.
 *   - Idempotent: a second run plans zero actions for anything already
 *     resolved (a merged/renamed stub either no longer exists or no longer
 *     reads as a `ref:` row on the next scan; a demoted stub is no longer
 *     `isPopular:true`).
 *
 * Run with (from the repo ROOT — this needs prod credentials in .env.local,
 * which is why the agent that wrote this script does not run --apply or
 * --resolve-orphans):
 *   npx dotenv -e .env.local -- npx tsx scripts/repair-ref-placeholder-creators.ts --dry-run
 *   npx dotenv -e .env.local -- npx tsx scripts/repair-ref-placeholder-creators.ts --dry-run --resolve-orphans
 *   npx dotenv -e .env.local -- npx tsx scripts/repair-ref-placeholder-creators.ts --apply
 */
import "dotenv/config";
import { Platform } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { PLACEHOLDER_HANDLE_PREFIX } from "@/lib/inspiration/placeholder-handle";
import { extractTikTokHandle } from "@/lib/platform-display";
import { classifyLooter2PostFetch } from "@/lib/scrape/looter2";
import { Looter2BudgetExhaustedError } from "@/lib/scrape/looter2-budget";
import { extractLooter2Owner } from "@/lib/scrape/instagram-inspiration";
import {
  planRefCreatorRepair,
  hasContentTwin,
  type CandidateTwinVideoInput,
  type RefStubCreatorInput,
} from "@/lib/inspiration/repair-ref-creators";

const TAG = "[repair-ref-placeholder-creators]";
const APPLY = process.argv.includes("--apply");
// --apply implies orphan resolution too (there'd be nothing left to gate).
const RESOLVE_ORPHANS = APPLY || process.argv.includes("--resolve-orphans");

async function readStubsAndCandidates(): Promise<{
  stubs: RefStubCreatorInput[];
  candidates: CandidateTwinVideoInput[];
}> {
  const stubRows = await prisma.publicCreator.findMany({
    where: {
      username: { startsWith: PLACEHOLDER_HANDLE_PREFIX, mode: "insensitive" },
    },
    select: {
      id: true,
      username: true,
      platform: true,
      isPopular: true,
      videos: {
        select: { id: true, platformVideoId: true, postUrl: true },
      },
    },
  });

  const stubs: RefStubCreatorInput[] = stubRows.map((c) => ({
    id: c.id,
    username: c.username,
    platform: c.platform,
    isPopular: c.isPopular,
    videos: c.videos,
  }));

  if (stubs.length === 0) {
    return { stubs, candidates: [] };
  }

  // Candidate twin videos: every platformVideoId/postUrl any stub video
  // carries, matched against NON-placeholder creators only (a placeholder can
  // never be a twin of another placeholder). Fetching by the exact id/url
  // sets a stub needs (rather than the whole PublicCreatorVideo table) keeps
  // this a bounded read regardless of corpus size.
  const platformVideoIds = Array.from(
    new Set(stubs.flatMap((s) => s.videos.map((v) => v.platformVideoId))),
  );
  const postUrls = Array.from(
    new Set(stubs.flatMap((s) => s.videos.map((v) => v.postUrl))),
  );

  const candidateRows = await prisma.publicCreatorVideo.findMany({
    where: {
      OR: [
        { platformVideoId: { in: platformVideoIds } },
        { postUrl: { in: postUrls } },
      ],
      creator: {
        NOT: { username: { startsWith: PLACEHOLDER_HANDLE_PREFIX, mode: "insensitive" } },
      },
    },
    select: {
      id: true,
      platformVideoId: true,
      postUrl: true,
      creator: { select: { id: true, username: true, platform: true } },
    },
  });

  const candidates: CandidateTwinVideoInput[] = candidateRows.map((v) => ({
    id: v.id,
    platformVideoId: v.platformVideoId,
    postUrl: v.postUrl,
    platform: v.creator.platform,
    creatorId: v.creator.id,
    creatorUsername: v.creator.username,
  }));

  return { stubs, candidates };
}

/**
 * Rung 1 — TikTok permalink resolution. FREE, always attempted (no gate):
 * every TikTok stub with no content twin gets its real `@handle` extracted
 * from a stored video's `postUrl`. Mutates `stub.resolvedHandle` in place.
 */
function resolveTikTokPermalinks(
  stubs: RefStubCreatorInput[],
  candidates: CandidateTwinVideoInput[],
): number {
  let resolved = 0;
  for (const s of stubs) {
    if (s.platform !== "TIKTOK") continue;
    if (hasContentTwin(s, candidates)) continue; // already free-resolved via a twin
    for (const v of s.videos) {
      const handle = extractTikTokHandle(v.postUrl);
      if (handle) {
        s.resolvedHandle = {
          handle,
          source: "permalink",
          displayName: null,
          profilePicUrl: null,
          platformUserId: null,
        };
        resolved++;
        break;
      }
    }
  }
  return resolved;
}

interface OrphanResolutionStats {
  billedCalls: number;
  resolved: number;
  confirmedGone: number;
  indeterminate: number;
}

/**
 * Rung 3 — remaining Instagram orphans. BILLED (~1 `classifyLooter2PostFetch`
 * call per orphan). Only runs when `RESOLVE_ORPHANS` is true; otherwise
 * reports the exact count that WOULD be spent and returns without making
 * any call. Mutates `stub.resolvedHandle` (on `ok`) or `stub.demoteReason`
 * (on `confirmed-gone`) in place.
 */
async function resolveInstagramOrphans(
  stubs: RefStubCreatorInput[],
  candidates: CandidateTwinVideoInput[],
): Promise<OrphanResolutionStats> {
  const orphans = stubs.filter(
    (s) => s.platform === "INSTAGRAM" && !s.resolvedHandle && !hasContentTwin(s, candidates),
  );

  if (!RESOLVE_ORPHANS) {
    console.log(
      `${TAG} ${orphans.length} Instagram orphan(s) need a BILLED /post?url= call to resolve — ` +
        `re-run with --resolve-orphans (or --apply) to spend ${orphans.length} call(s). 0 calls made.`,
    );
    return { billedCalls: 0, resolved: 0, confirmedGone: 0, indeterminate: 0 };
  }

  console.log(
    `${TAG} resolving ${orphans.length} Instagram orphan(s) — about to make ${orphans.length} billed /post?url= call(s)`,
  );

  let billedCalls = 0;
  let resolved = 0;
  let confirmedGone = 0;
  let indeterminate = 0;

  for (const s of orphans) {
    const video = s.videos[0];
    if (!video) continue;
    billedCalls++;
    try {
      const outcome = await classifyLooter2PostFetch(video.postUrl, { tier: "interactive" });
      if (outcome.kind === "ok") {
        const owner = extractLooter2Owner(outcome.payload);
        if (owner) {
          s.resolvedHandle = {
            handle: owner.username,
            source: "api",
            displayName: owner.fullName,
            profilePicUrl: owner.profilePicUrl,
            platformUserId: owner.platformUserId,
          };
          resolved++;
        } else {
          indeterminate++;
          console.warn(`${TAG} /post?url= returned ok but no usable owner for @${s.username}`);
        }
      } else if (outcome.kind === "confirmed-gone") {
        confirmedGone++;
        s.demoteReason = `Instagram confirms this post no longer exists (/post?url= status=false: ${outcome.detail})`;
      } else {
        indeterminate++;
      }
    } catch (err) {
      if (err instanceof Looter2BudgetExhaustedError) {
        console.warn(
          `${TAG} billed-call budget exhausted — stopping orphan resolution early (@${s.username})`,
        );
        break;
      }
      indeterminate++;
      console.warn(
        `${TAG} /post?url= threw for @${s.username}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  return { billedCalls, resolved, confirmedGone, indeterminate };
}

/**
 * For every stub that got a resolvedHandle, look up whether a non-placeholder
 * creator already owns that (platform, handle) — the rename-vs-merge
 * collision check, independent of shared video content. Also fetches that
 * creator's full video set, needed so a handle-merge honours the SAME
 * repoint/duplicate-delete rule a content-twin merge does.
 */
async function readHandleCollisions(stubs: RefStubCreatorInput[]): Promise<{
  existingCreatorsByHandle: { id: string; username: string; platform: string }[];
  extraCandidates: CandidateTwinVideoInput[];
}> {
  const resolved = stubs.filter((s) => s.resolvedHandle);
  if (resolved.length === 0) return { existingCreatorsByHandle: [], extraCandidates: [] };

  const rows = await prisma.publicCreator.findMany({
    where: {
      OR: resolved.map((s) => ({
        platform: s.platform as Platform,
        username: s.resolvedHandle!.handle,
      })),
      NOT: { username: { startsWith: PLACEHOLDER_HANDLE_PREFIX, mode: "insensitive" } },
    },
    select: {
      id: true,
      username: true,
      platform: true,
      videos: { select: { id: true, platformVideoId: true, postUrl: true } },
    },
  });

  const existingCreatorsByHandle = rows.map((r) => ({
    id: r.id,
    username: r.username,
    platform: r.platform,
  }));
  const extraCandidates: CandidateTwinVideoInput[] = rows.flatMap((r) =>
    r.videos.map((v) => ({
      id: v.id,
      platformVideoId: v.platformVideoId,
      postUrl: v.postUrl,
      platform: r.platform,
      creatorId: r.id,
      creatorUsername: r.username,
    })),
  );

  return { existingCreatorsByHandle, extraCandidates };
}

async function main(): Promise<void> {
  const mode = APPLY
    ? "APPLY — will write, will spend billed calls"
    : RESOLVE_ORPHANS
      ? "DRY RUN + --resolve-orphans — billed calls WILL fire, nothing will be written"
      : "DRY RUN — read-only, nothing will be written, 0 billed calls";
  console.log(`${TAG} ${mode}\n`);

  const { stubs, candidates } = await readStubsAndCandidates();

  const permalinkResolved = resolveTikTokPermalinks(stubs, candidates);
  const orphanStats = await resolveInstagramOrphans(stubs, candidates);

  const { existingCreatorsByHandle, extraCandidates } = await readHandleCollisions(stubs);
  const allCandidates = [...candidates, ...extraCandidates];

  const { actions, summary } = planRefCreatorRepair({
    stubs,
    candidates: allCandidates,
    existingCreatorsByHandle,
  });

  console.log(`${TAG} plan (${actions.length} action(s), full enumeration — never truncated):\n`);
  for (const action of actions) {
    if (action.kind === "merge") {
      console.log(
        `  MERGE  (${action.matchedVia}${action.resolvedVia ? `/${action.resolvedVia}` : ""}) ` +
          `stub=@${action.stubUsername} (${action.stubCreatorId}) -> ` +
          `target=@${action.targetUsername} (${action.targetCreatorId})\n` +
          `         repoint=[${action.repoint.join(", ") || "-"}] ` +
          `deleteDuplicateVideos=[${action.deleteDuplicateVideos.join(", ") || "-"}]`,
      );
    } else if (action.kind === "rename") {
      console.log(
        `  RENAME (${action.resolvedVia}) stub=@${action.stubUsername} (${action.stubCreatorId}) -> @${action.newUsername}` +
          (action.displayName ? ` displayName=${JSON.stringify(action.displayName)}` : "") +
          (action.platformUserId ? ` igUserId=${action.platformUserId}` : ""),
      );
    } else {
      console.log(
        `  DEMOTE stub=@${action.stubUsername} (${action.stubCreatorId}) — ${action.reason}`,
      );
    }
  }

  const contentMerges = actions.filter(
    (a) => a.kind === "merge" && a.matchedVia === "content",
  ).length;
  const handleMerges = summary.merges - contentMerges;
  const mergedByPermalink = actions.filter(
    (a) => a.kind === "merge" && a.matchedVia === "handle" && a.resolvedVia === "permalink",
  ).length;
  const mergedByApi = actions.filter(
    (a) => a.kind === "merge" && a.matchedVia === "handle" && a.resolvedVia === "api",
  ).length;
  const renamedByPermalink = actions.filter(
    (a) => a.kind === "rename" && a.resolvedVia === "permalink",
  ).length;
  const renamedByApi = actions.filter((a) => a.kind === "rename" && a.resolvedVia === "api").length;

  console.log(`\n${TAG} summary:`);
  console.log(`  stubs scanned .................. ${summary.stubsScanned}`);
  console.log(`  resolved by permalink (free) .... ${permalinkResolved} (renamed ${renamedByPermalink}, merged ${mergedByPermalink})`);
  console.log(`  resolved by DB twin (free) ...... ${contentMerges}`);
  console.log(`  resolved by billed API call ..... ${orphanStats.resolved} (renamed ${renamedByApi}, merged ${mergedByApi})`);
  console.log(`  merged .......................... ${summary.merges} (content=${contentMerges}, handle=${handleMerges})`);
  console.log(`    videos re-pointed ............. ${summary.repoints}`);
  console.log(`    duplicate videos del'd ........ ${summary.duplicateVideoDeletions}`);
  console.log(`  renamed ......................... ${summary.renames}`);
  console.log(`  demoted (unrecoverable) ......... ${summary.demotes}`);
  console.log(`  confirmed-gone this run ......... ${orphanStats.confirmedGone}`);
  console.log(`  indeterminate (retry later) ..... ${orphanStats.indeterminate}`);
  console.log(`  billed calls made ............... ${orphanStats.billedCalls}`);

  if (!APPLY) {
    console.log(`\n${TAG} DRY RUN complete — 0 rows written. Re-run with --apply to write.`);
    return;
  }

  console.log(`\n${TAG} APPLYING ${actions.length} action(s)...`);
  for (const action of actions) {
    if (action.kind === "merge") {
      // Ordered so every keep-worthy video is off the stub (re-pointed) and
      // every duplicate is explicitly gone BEFORE the stub row is deleted —
      // PublicCreatorVideo.creator cascades on delete, so deleting the stub
      // first would silently destroy any video this plan intended to keep.
      await prisma.$transaction([
        ...action.repoint.map((videoId) =>
          prisma.publicCreatorVideo.update({
            where: { id: videoId },
            data: { creatorId: action.targetCreatorId },
          }),
        ),
        ...action.deleteDuplicateVideos.map((videoId) =>
          prisma.publicCreatorVideo.delete({ where: { id: videoId } }),
        ),
        prisma.publicCreator.delete({ where: { id: action.stubCreatorId } }),
      ]);
      console.log(
        `  MERGED (${action.matchedVia}) @${action.stubUsername} -> @${action.targetUsername} ` +
          `(repointed ${action.repoint.length}, deleted ${action.deleteDuplicateVideos.length} duplicate video(s))`,
      );
    } else if (action.kind === "rename") {
      const data: {
        username: string;
        displayName?: string;
        profilePicUrl?: string;
        igUserId?: string;
        igUserIdResolvedAt?: Date;
      } = { username: action.newUsername };
      if (action.displayName) data.displayName = action.displayName;
      if (action.profilePicUrl) data.profilePicUrl = action.profilePicUrl;
      if (action.platformUserId) {
        data.igUserId = action.platformUserId;
        data.igUserIdResolvedAt = new Date();
      }
      await prisma.publicCreator.update({ where: { id: action.stubCreatorId }, data });
      console.log(`  RENAMED @${action.stubUsername} -> @${action.newUsername}`);
    } else {
      await prisma.$transaction([
        prisma.publicCreator.update({
          where: { id: action.stubCreatorId },
          data: { isPopular: false },
        }),
      ]);
      console.log(`  DEMOTED @${action.stubUsername}`);
    }
  }

  console.log(`\n${TAG} APPLY complete — ${actions.length} action(s) written.`);
}

main()
  .catch((err) => {
    console.error(`${TAG} FAILED:`, err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
