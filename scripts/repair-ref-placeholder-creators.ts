/**
 * Repair the 44 (2026-07-26 production count) `ref:` placeholder-creator
 * rows that leaked onto Popular Creators before `deriveAutoIsPopular` grew
 * its rung-0 structural guard (lib/inspiration/popular-view-threshold.ts) and
 * `listPopularCreators` grew its defence-in-depth exclusion
 * (lib/inspiration/popular-creators.ts). Those two fixes stop the bleeding
 * going forward and hide the bad rows immediately — this script cleans up
 * the underlying data: merges a stub's content onto its real-handle twin
 * where one exists, or demotes an orphan stub's `isPopular` flag to false.
 *
 * ALL DECISION LOGIC LIVES IN `lib/inspiration/repair-ref-creators.ts`
 * (`planRefCreatorRepair`) — a pure function with no Prisma access, unit-
 * tested in isolation. This script is ONLY: read the DB into that function's
 * input shape, print the plan, and (only with `--apply`) execute it.
 *
 * ── Twin identification ──────────────────────────────────────────────────
 * A stub's twin is the creator of any NON-placeholder PublicCreatorVideo that
 * matches one of the stub's videos by `platformVideoId` OR by `postUrl`,
 * scoped to the same platform — see `planRefCreatorRepair`'s doc for why
 * both match kinds are needed (Instagram's numeric Graph media id vs its
 * shortcode can both identify the same post while disagreeing with each
 * other, so a stub scraped one way and a twin scraped the other way can
 * share ONE field but not the other).
 *
 * ── Safety ────────────────────────────────────────────────────────────────
 *   - `--dry-run` is the DEFAULT. Nothing is written unless `--apply` is
 *     passed explicitly.
 *   - A merge NEVER destroys content with no surviving twin — a stub video is
 *     only ever deleted when an identical (by platformVideoId or postUrl)
 *     row already exists on the target creator (see the planner's rule-5
 *     invariant assertion). Every non-duplicate stub video is RE-POINTED,
 *     never dropped.
 *   - Every merge's writes run inside ONE `prisma.$transaction`, ordered so
 *     every keep-worthy video is re-pointed (or the duplicate explicitly
 *     deleted) BEFORE the stub PublicCreator row is deleted —
 *     PublicCreatorVideo.creator is `onDelete: Cascade`, so deleting the stub
 *     first would silently destroy any video this plan intended to keep.
 *   - A demote writes ONLY `isPopular: false`. Never `excludedByAdmin` (that
 *     column means "an admin removed this" — a lie here) and never
 *     `promotedByAdmin` / `popularNicheId` / any video row.
 *   - Idempotent: a second run plans zero actions (merged stubs are gone from
 *     the next read; a demoted stub is no longer `isPopular:true`, so the
 *     planner's demote gate skips it).
 *
 * Run with (from the repo ROOT — this needs prod credentials in .env.local,
 * which is why the agent that wrote this script does not run --apply):
 *   npx dotenv -e .env.local -- npx tsx scripts/repair-ref-placeholder-creators.ts --dry-run
 *   npx dotenv -e .env.local -- npx tsx scripts/repair-ref-placeholder-creators.ts --apply
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { PLACEHOLDER_HANDLE_PREFIX } from "@/lib/inspiration/placeholder-handle";
import {
  planRefCreatorRepair,
  type CandidateTwinVideoInput,
  type RefStubCreatorInput,
} from "@/lib/inspiration/repair-ref-creators";

const TAG = "[repair-ref-placeholder-creators]";
const APPLY = process.argv.includes("--apply");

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

async function main(): Promise<void> {
  console.log(
    `${TAG} ${APPLY ? "APPLY — will write" : "DRY RUN — read-only, nothing will be written"}\n`,
  );

  const { stubs, candidates } = await readStubsAndCandidates();
  const { actions, summary } = planRefCreatorRepair({ stubs, candidates });

  console.log(`${TAG} plan (${actions.length} action(s), full enumeration — never truncated):\n`);
  for (const action of actions) {
    if (action.kind === "merge") {
      console.log(
        `  MERGE  stub=@${action.stubUsername} (${action.stubCreatorId}) -> ` +
          `target=@${action.targetUsername} (${action.targetCreatorId})\n` +
          `         repoint=[${action.repoint.join(", ") || "-"}] ` +
          `deleteDuplicateVideos=[${action.deleteDuplicateVideos.join(", ") || "-"}]`,
      );
    } else {
      console.log(
        `  DEMOTE stub=@${action.stubUsername} (${action.stubCreatorId}) — ${action.reason}`,
      );
    }
  }

  console.log(`\n${TAG} summary:`);
  console.log(`  stubs scanned ............ ${summary.stubsScanned}`);
  console.log(`  merges (twin found) ...... ${summary.merges}`);
  console.log(`    videos re-pointed ...... ${summary.repoints}`);
  console.log(`    duplicate videos del'd . ${summary.duplicateVideoDeletions}`);
  console.log(`  demotes (no twin) ........ ${summary.demotes}`);
  console.log(`  stub creators removed .... ${summary.stubsRemoved}`);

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
        `  MERGED @${action.stubUsername} -> @${action.targetUsername} ` +
          `(repointed ${action.repoint.length}, deleted ${action.deleteDuplicateVideos.length} duplicate video(s))`,
      );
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
