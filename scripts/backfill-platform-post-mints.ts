/**
 * Reconcile PostTargets that published successfully but never got their
 * `PlatformPost` minted — the 2026-07-23 `campaignViewFreezeDays` regression
 * (see lib/sync/track-published-post.ts).
 *
 * WHAT BROKE: #962 added `campaignViewFreezeDays` — a LIVE campaign policy
 * with no PlatformPost column — to the `CampaignPaySnapshot` interface.
 * `trackPublishedPost` spread that object wholesale into the Prisma payload,
 * so every publish-time mint threw `PrismaClientValidationError: Unknown
 * argument campaignViewFreezeDays`. Publishing itself succeeded; the callers
 * all swallow tracking failures, so the posts silently lost view + earnings
 * tracking. Affected EVERY platform (the ride-along is present on every
 * snapshot, including the no-campaign EMPTY_SNAPSHOT).
 *
 * WHAT THIS DOES: re-drives the FIXED `trackPublishedPost` for each affected
 * target, so a backfilled row is byte-identical to one that had been minted
 * correctly at publish time — same dedupe key, same pay snapshot, same
 * mediaType, same caption composition. It is idempotent: the upsert keys on
 * (connectedAccountId, platformPostId), so re-running is safe and a target
 * whose row was since discovered by feed sync just gets its missing
 * `scheduledPostTargetId` link backfilled.
 *
 * `postedAt` is taken from the target's real `publishedAt`, NEVER `new Date()`
 * — otherwise every backfilled post would date to the backfill run and land in
 * the wrong day bucket for earnings and the views-over-time charts.
 *
 * ── DRY RUN IS THE DEFAULT AND IS GENUINELY READ-ONLY ─────────────────────
 * Without `--apply` this process issues SELECTs only. It does not call
 * `trackPublishedPost`, does not touch S3, and makes no billable/external API
 * calls of any kind. Read the printed counts, then re-run with `--apply`.
 *
 *   Dry run (default, zero writes):
 *     npx tsx scripts/backfill-platform-post-mints.ts
 *
 *   Apply:
 *     npx tsx scripts/backfill-platform-post-mints.ts --apply
 *
 *   Options:
 *     --since=YYYY-MM-DD   Lower bound on publishedAt. Default 2026-07-23 (the
 *                          regression start). Targets older than that are the
 *                          domain of backfill-scheduled-post-target-links.ts,
 *                          which has its own recoverable/ambiguous analysis —
 *                          do not widen this window without reading that first.
 *     --limit=N            Cap the number of targets processed.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { trackPublishedPost } from "@/lib/sync/track-published-post";
import { buildFinalCaption } from "@/lib/posts/final-caption";
import { getPublicUrl } from "@/lib/storage";

/** Start of the campaignViewFreezeDays regression (commit bc638c14, #962). */
const DEFAULT_SINCE = "2026-07-23";

function argValue(name: string): string | null {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const sinceRaw = argValue("since") ?? DEFAULT_SINCE;
  const since = new Date(`${sinceRaw}T00:00:00.000Z`);
  if (Number.isNaN(since.getTime())) {
    throw new Error(`--since must be YYYY-MM-DD, got "${sinceRaw}"`);
  }
  const limitRaw = argValue("limit");
  const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
  if (limitRaw && (!Number.isFinite(limit!) || limit! <= 0)) {
    throw new Error(`--limit must be a positive integer, got "${limitRaw}"`);
  }

  console.log(
    `[backfill-platform-post-mints] ${
      apply ? "APPLY (writing)" : "DRY RUN — read-only, no writes"
    } · since=${since.toISOString()}${limit ? ` · limit=${limit}` : ""}`,
  );

  // A target needs reconciling when it published successfully (status
  // PUBLISHED + both provider and platform ids stored) but has no PlatformPost
  // pointing back at it. `platformPost` is the PlatformPost?  relation on
  // PostTarget (PlatformPost.scheduledPostTargetId, @unique).
  const targets = await prisma.postTarget.findMany({
    where: {
      status: "PUBLISHED",
      providerPostId: { not: null },
      platformPostId: { not: null },
      publishedAt: { gte: since },
      platformPost: { is: null },
    },
    orderBy: { publishedAt: "asc" },
    ...(limit ? { take: limit } : {}),
    select: {
      id: true,
      platformPostId: true,
      publishedAt: true,
      connectedAccountId: true,
      connectedAccount: {
        select: {
          id: true,
          platform: true,
          campaign: { select: { defaultHashtags: true } },
        },
      },
      scheduledPost: {
        select: {
          description: true,
          hashtags: true,
          video: { select: { thumbnailPath: true } },
        },
      },
    },
  });

  if (targets.length === 0) {
    console.log("[backfill-platform-post-mints] nothing to reconcile.");
    return;
  }

  // Which of these already have a PlatformPost under the dedupe key
  // (connectedAccountId, platformPostId)? Those were rediscovered by a later
  // feed sync and only need their target LINK restored — they already have
  // view tracking. The rest have no PlatformPost at all: those are the posts
  // currently earning and counting nothing.
  const existing = await prisma.platformPost.findMany({
    where: {
      OR: targets.map((t) => ({
        connectedAccountId: t.connectedAccountId,
        platformPostId: t.platformPostId!,
      })),
    },
    select: { connectedAccountId: true, platformPostId: true },
  });
  const existingKeys = new Set(
    existing.map((p) => `${p.connectedAccountId}::${p.platformPostId}`),
  );
  const isRelink = (t: (typeof targets)[number]) =>
    existingKeys.has(`${t.connectedAccountId}::${t.platformPostId}`);

  const byPlatform = new Map<string, { mint: number; relink: number }>();
  for (const t of targets) {
    const key = t.connectedAccount.platform;
    const cur = byPlatform.get(key) ?? { mint: 0, relink: 0 };
    if (isRelink(t)) cur.relink += 1;
    else cur.mint += 1;
    byPlatform.set(key, cur);
  }

  const relinkTotal = targets.filter(isRelink).length;
  const mintTotal = targets.length - relinkTotal;
  const dates = targets
    .map((t) => t.publishedAt)
    .filter((d): d is Date => d !== null);

  console.log(
    `\n  candidates ................ ${targets.length}` +
      `\n  → NEW mint (untracked) .... ${mintTotal}  (no PlatformPost at all: no views, no earnings)` +
      `\n  → relink only ............. ${relinkTotal}  (feed sync found it; only the target link is missing)` +
      `\n  publishedAt range ......... ${dates[0]?.toISOString() ?? "n/a"} → ${dates[dates.length - 1]?.toISOString() ?? "n/a"}`,
  );
  console.log("\n  by platform:");
  for (const [platform, c] of [...byPlatform].sort(
    (a, b) => b[1].mint + b[1].relink - (a[1].mint + a[1].relink),
  )) {
    console.log(
      `    ${platform.padEnd(10)} mint=${String(c.mint).padStart(4)}  relink=${String(c.relink).padStart(4)}`,
    );
  }

  if (!apply) {
    console.log(
      `\n[backfill-platform-post-mints] DRY RUN complete — 0 rows written, 0 external calls made.` +
        `\nRe-run with --apply to reconcile these ${targets.length} target(s).`,
    );
    return;
  }

  let ok = 0;
  const failures: { targetId: string; error: string }[] = [];
  for (const t of targets) {
    try {
      await trackPublishedPost({
        postTargetId: t.id,
        connectedAccountId: t.connectedAccount.id,
        platform: t.connectedAccount.platform,
        platformPostId: t.platformPostId!,
        // Same composition the publish paths use, so the backfilled caption
        // matches what actually went out.
        caption: buildFinalCaption(
          t.scheduledPost.description,
          t.scheduledPost.hashtags,
          t.connectedAccount.campaign?.defaultHashtags ?? null,
        ),
        mediaUrl: t.scheduledPost.video?.thumbnailPath
          ? getPublicUrl(t.scheduledPost.video.thumbnailPath)
          : null,
        // The REAL publish instant — never the backfill run's clock.
        postedAt: t.publishedAt ?? undefined,
      });
      ok += 1;
    } catch (err) {
      // Keep going: one bad row must not strand the rest of the reconcile.
      failures.push({
        targetId: t.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  console.log(
    `\n[backfill-platform-post-mints] APPLY complete: ${ok} reconciled, ${failures.length} failed.`,
  );
  if (failures.length > 0) {
    console.log("failures (first 20):");
    for (const f of failures.slice(0, 20)) {
      console.log(`  ${f.targetId}  ${f.error}`);
    }
    process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    console.error("[backfill-platform-post-mints] failed:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
