/**
 * Track a post published THROUGH RippleUGC as a PlatformPost.
 *
 * A post published via RippleUGC's own publish path (the BullMQ worker or
 * the retry-target API route) writes a `platformPostId` onto its
 * `PostTarget`, but historically was NOT registered as a `PlatformPost` —
 * the model the views / engagement / earnings / matching layers read from.
 * It only converged later, once the periodic feed sync discovered it.
 *
 * That gap meant a freshly-published post was invisible to the Revenue
 * panel, the finances pages, and the unified-video matcher until the next
 * sync cycle. This helper closes the gap: on a successful publish it
 * immediately mints (or links) the matching `PlatformPost` so the post is
 * tracked identically to a scraped post from the moment it goes live.
 *
 * Dedupe: the upsert is keyed on the `(connectedAccountId, platformPostId)`
 * unique constraint — the exact key the feed syncs (instagram-sync,
 * tiktok-sync, youtube-sync, post-for-me) use. When the later feed sync
 * runs it finds this row and takes the UPDATE branch instead of creating a
 * duplicate, so the post is never double-counted.
 */
import type { Platform } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { loadCampaignPaySnapshot } from "@/lib/sync/campaign-pay-snapshot";

interface TrackPublishedPostInput {
  /** The PostTarget that was just published. */
  postTargetId: string;
  /** The connected account the post went out on. */
  connectedAccountId: string;
  /** The platform (IG media ID / TikTok video ID / YouTube video ID owner). */
  platform: Platform;
  /** The platform-side post ID returned by the publish call. */
  platformPostId: string;
  /** Final caption that was posted (description + hashtags). */
  caption: string | null;
  /** Thumbnail / media URL, if known. */
  mediaUrl?: string | null;
  /** When the post went live. Defaults to now. */
  postedAt?: Date;
}

/**
 * Upsert the PlatformPost for a just-published target.
 *
 * - viewCount starts at 0 — the post is brand new; the next feed sync /
 *   insights refresh fills in real metrics.
 * - The pay-rate snapshot is written on CREATE only (never on UPDATE),
 *   matching every other PlatformPost producer — the rate is locked to the
 *   campaign's value at publish time.
 * - mediaType mirrors the feed syncs: IG posts are REEL, TikTok / YouTube
 *   are VIDEO. The matching pipeline filters on these values, so getting
 *   them right keeps published posts eligible for unified-video grouping.
 *
 * Best-effort: callers should not let a tracking failure fail the publish
 * itself (the post is already live). Log and continue.
 */
export async function trackPublishedPost(
  input: TrackPublishedPostInput,
): Promise<{ platformPostRowId: string }> {
  const {
    postTargetId,
    connectedAccountId,
    platform,
    platformPostId,
    caption,
    mediaUrl,
    postedAt,
  } = input;

  // RippleUGC only publishes video content; the matching pipeline's hash
  // filter keys off these exact strings (VIDEO / REEL / REELS).
  const mediaType = platform === "INSTAGRAM" ? "REEL" : "VIDEO";

  const paySnapshot = await loadCampaignPaySnapshot(connectedAccountId);

  const row = await prisma.platformPost.upsert({
    where: {
      connectedAccountId_platformPostId: {
        connectedAccountId,
        platformPostId,
      },
    },
    create: {
      connectedAccountId,
      platformPostId,
      platform,
      caption: caption ?? null,
      mediaUrl: mediaUrl ?? null,
      mediaType,
      viewCount: 0,
      likeCount: 0,
      commentCount: 0,
      shareCount: 0,
      savedCount: 0,
      postedAt: postedAt ?? new Date(),
      scheduledPostTargetId: postTargetId,
      // Pay-rate snapshot — CREATE only, locked at publish time.
      paymentPerVideoSnapshot: paySnapshot.paymentPerVideoSnapshot,
      basePayMinViewsSnapshot: paySnapshot.basePayMinViewsSnapshot,
      viewBonusesSnapshot: paySnapshot.viewBonusesSnapshot,
      viewBonusModeSnapshot: paySnapshot.viewBonusModeSnapshot,
    },
    update: {
      // The row already exists (an earlier feed sync beat us, or this is a
      // retry). Only backfill the originating target link — never touch
      // metrics, caption, mediaUrl, or the pay snapshot, which are owned by
      // the feed sync and may already hold richer data.
      scheduledPostTargetId: postTargetId,
    },
  });

  return { platformPostRowId: row.id };
}
