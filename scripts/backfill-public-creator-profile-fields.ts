/**
 * Backfill `PublicCreator.followerCount` / `profilePicUrl` for EXISTING rows.
 *
 * ROOT CAUSE (see lib/scrape/public-creator-profile-sync.ts's module doc):
 * these are PROFILE-level fields the feed/post scrape in
 * lib/scrape/refresh-public-creator.ts never touched — only the FEED/POST
 * endpoints were ever called, never the provider's PROFILE endpoint. Ground
 * truth (DB-verified 2026-07-24, re-measured — the 39/39 figure floating
 * around was stale): 628/628 PublicCreator rows NULL for BOTH columns, even
 * though ~17,445 PublicCreatorVideo rows prove the video-scrape path works
 * fine. `refreshPublicCreator` now calls the profile endpoint too (weekly
 * cadence per creator, via `syncPublicCreatorProfile`) — but that only helps
 * a creator the NEXT time it's naturally refreshed. This script drives the
 * SAME sync function directly against the existing backlog so it doesn't
 * have to wait out however many days remain on each creator's rotation turn.
 *
 * COST — READ BEFORE RUNNING WITH --apply: each candidate row costs ONE
 * BILLED RapidAPI request (Looter2 `/profile` for Instagram, tiktok-api23
 * `/api/user/info` for TikTok). This RapidAPI account has hit 402 billing
 * errors before — this is a real spend decision, not a free cleanup. That is
 * exactly why --apply is a separate, explicit gate from the dry run, and why
 * --limit exists: run a small --apply batch first (e.g. --limit=25), confirm
 * the RapidAPI account can absorb it, then run the rest.
 *
 * ── DRY RUN IS THE DEFAULT AND IS GENUINELY READ-ONLY ─────────────────────
 * Without --apply this process issues ONE SELECT and prints candidate counts.
 * It does NOT call `syncPublicCreatorProfile` (which itself calls the paid
 * provider endpoint), does not touch S3, and makes NO billable/external API
 * call of any kind.
 *
 *   Dry run (default, zero writes, zero external calls):
 *     DOTENV_CONFIG_PATH=.env.local npx tsx scripts/backfill-public-creator-profile-fields.ts
 *
 *   Apply:
 *     DOTENV_CONFIG_PATH=.env.local npx tsx scripts/backfill-public-creator-profile-fields.ts --apply
 *
 *   Apply a small first batch:
 *     DOTENV_CONFIG_PATH=.env.local npx tsx scripts/backfill-public-creator-profile-fields.ts --apply --limit=25
 *
 *   Options:
 *     --limit=N   Cap creators processed this run.
 *
 * ── IDEMPOTENT ─────────────────────────────────────────────────────────────
 * Candidates are selected by `profileSyncedAt IS NULL` — the SAME cadence
 * marker `refreshPublicCreator`'s wired-in sync uses (see
 * lib/scrape/public-creator-profile-sync.ts). A row this run --apply'd
 * successfully gets `profileSyncedAt` stamped and drops out of the candidate
 * set; a row that soft-failed (budget exhausted, mismatched echo, network
 * blip) is left with `profileSyncedAt` untouched and stays a candidate for
 * the next run — same "deferred, not failed" semantics the rest of the
 * scrape pipeline already uses. Re-running after a --limit-truncated or
 * partially-failed run is always safe and never re-charges an
 * already-synced creator.
 *
 * Only INSTAGRAM/TIKTOK are candidates — YOUTUBE/FACEBOOK have no approved
 * profile-endpoint source (see the module doc); `syncPublicCreatorProfile`
 * would just no-op for them, so they're excluded from the query entirely to
 * keep the printed candidate count honest.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { syncPublicCreatorProfile } from "@/lib/scrape/public-creator-profile-sync";
import { HANDLE_ALIVE_WHERE } from "@/lib/inspiration/handle-dead-state";

function argValue(name: string): string | null {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const limitRaw = argValue("limit");
  const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
  if (limitRaw && (!Number.isFinite(limit!) || limit! <= 0)) {
    throw new Error(`--limit must be a positive integer, got "${limitRaw}"`);
  }

  console.log(
    `[backfill-creator-profile] ${
      apply ? "APPLY (writing, calling RapidAPI)" : "DRY RUN — read-only, zero external calls"
    }${limit ? ` · limit=${limit}` : ""}`,
  );

  const candidates = await prisma.publicCreator.findMany({
    where: {
      profileSyncedAt: null,
      platform: { in: ["INSTAGRAM", "TIKTOK"] },
      ...HANDLE_ALIVE_WHERE,
    },
    // Never-scraped first, then oldest-scraped — mirrors refreshAllPublicCreators'
    // own rotation priority, so a --limit'd first batch covers the most stale
    // rows. Postgres's ASC default sorts NULLs LAST, which would otherwise push
    // never-scraped creators (lastScrapedAt: null) — the rows this backfill most
    // needs to reach — to the back of a capped batch.
    orderBy: { lastScrapedAt: { sort: "asc", nulls: "first" } },
    ...(limit ? { take: limit } : {}),
    select: {
      id: true,
      platform: true,
      username: true,
      profileSyncedAt: true,
    },
  });

  const byPlatform = new Map<string, number>();
  for (const c of candidates) {
    byPlatform.set(c.platform, (byPlatform.get(c.platform) ?? 0) + 1);
  }

  console.log(`[backfill-creator-profile] candidates: ${candidates.length}`);
  for (const [platform, n] of byPlatform.entries()) {
    console.log(`  ${platform.padEnd(10)} ${n}`);
  }

  if (!apply) {
    console.log(
      `\n[backfill-creator-profile] DRY RUN complete — 0 rows written, 0 external calls made.\n` +
        `Re-run with --apply to sync these ${candidates.length} creator(s) ` +
        `(1 billed RapidAPI call each — consider --limit for a first batch).`,
    );
    return;
  }

  let synced = 0;
  let softFailed = 0;
  let followerCountWritten = 0;
  let avatarWritten = 0;
  const failures: string[] = [];

  for (const creator of candidates) {
    try {
      const fields = await syncPublicCreatorProfile(
        {
          id: creator.id,
          platform: creator.platform,
          username: creator.username,
          profileSyncedAt: creator.profileSyncedAt,
        },
        // Background/bulk job, never a user-triggered interactive call — so
        // it defers silently (no red error surfaced anywhere) at the daily
        // bulk budget ceiling, same as the daily rotation cron.
        "bulk",
      );
      if (!fields) {
        softFailed++;
        continue;
      }
      if (fields.followerCount !== undefined) followerCountWritten++;
      if (fields.profilePicUrl !== undefined) avatarWritten++;
      await prisma.publicCreator.update({
        where: { id: creator.id },
        data: fields,
      });
      synced++;
    } catch (err) {
      failures.push(
        `${creator.platform} @${creator.username}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    // Stagger requests — mirrors refreshAllPublicCreators' own pacing so this
    // backfill doesn't hit per-IP/provider rate limits any harder than the
    // routine rotation already does.
    await new Promise((r) => setTimeout(r, 500));
  }

  console.log("");
  console.log("──────── APPLY RESULT ────────");
  console.log(`creators processed                     : ${candidates.length}`);
  console.log(`profile synced (profileSyncedAt stamped) : ${synced}`);
  console.log(`  followerCount written                : ${followerCountWritten}`);
  console.log(`  avatar written (durably mirrored)     : ${avatarWritten}`);
  console.log(`soft-failed (stays a candidate, retry next run) : ${softFailed}`);
  console.log(`hard failures                          : ${failures.length}`);
  for (const f of failures.slice(0, 20)) console.log(`  ${f}`);
}

main()
  .catch((err) => {
    console.error(
      "[backfill-creator-profile] fatal:",
      err instanceof Error ? err.message : err,
    );
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
