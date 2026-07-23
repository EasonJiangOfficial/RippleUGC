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
import { Prisma, type Platform } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { loadCampaignPaySnapshot } from "@/lib/sync/campaign-pay-snapshot";
import { highestTierReached } from "@/lib/milestones/select";
import { appendViewSnapshot } from "@/lib/analytics/view-snapshots";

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

  // A feed sync may have created the row first. If it did, check whether it
  // recorded a pay snapshot — the YouTube feed sync's create path does NOT
  // write the *Snapshot fields, so a YouTube row created by sync has a null
  // snapshot. In that case backfill the publish-time snapshot here so
  // earnings stay locked to the publish-time rate instead of silently
  // recomputing at the campaign's current rate.
  const existing = await prisma.platformPost.findUnique({
    where: {
      connectedAccountId_platformPostId: {
        connectedAccountId,
        platformPostId,
      },
    },
    select: {
      paymentPerVideoSnapshot: true,
      viewBonusesSnapshot: true,
      cpmRateSnapshot: true,
      cpmTiersSnapshot: true,
    },
  });
  // "Has a snapshot" = ANY pay component was captured (base pay, bonuses,
  // OR CPM) — a CPM-only snapshot must not be clobbered by a backfill.
  // `?? null` coalesces row shapes minted before the CPM columns existed
  // (undefined must mean "no snapshot", never "has one").
  const existingHasSnapshot =
    existing !== null &&
    (existing.paymentPerVideoSnapshot !== null ||
      existing.viewBonusesSnapshot !== null ||
      (existing.cpmRateSnapshot ?? null) !== null ||
      (existing.cpmTiersSnapshot ?? null) !== null);

  // Spread covers ALL snapshot columns (base pay, bonuses, CPM) so a
  // newly-added component can't silently miss this writer.
  const snapshotFields = { ...paySnapshot };

  // The update payload is shared between the upsert below and the P2002
  // recovery path: backfill the originating target link, and — only when the
  // existing row has NO snapshot — backfill the publish-time pay snapshot.
  // Never touch metrics / caption / mediaUrl (owned by the feed sync) and
  // never overwrite an existing snapshot.
  const updatePayload = {
    scheduledPostTargetId: postTargetId,
    ...(existingHasSnapshot ? {} : snapshotFields),
  };

  try {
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
        // Milestone marker seeding — CREATE only, like every PlatformPost
        // producer. A just-published post starts at 0 views so this is null,
        // which keeps the post eligible for genuine future crossings.
        milestoneEmailedViews: highestTierReached(0),
        // Pay-rate snapshot — CREATE only, locked at publish time.
        ...snapshotFields,
      },
      update: updatePayload,
    });

    // Seeding: a genuinely brand-new post (no racing feed sync beat us to
    // the create branch — `existing` was null above) gets its view-history
    // starting point recorded immediately at publish time (views: 0), so
    // the graph has a real t=0 instead of waiting for the next sync pass.
    // An update branch (row already existed) is never a fresh view read —
    // feed sync owns that write and snapshots it separately.
    if (existing === null) {
      await appendViewSnapshot(row.id, { views: 0 });
    }

    return { platformPostRowId: row.id };
  } catch (err) {
    // P2002: a concurrent feed sync inserted the same
    // (connectedAccountId, platformPostId) row between our findUnique above
    // and the upsert's create branch. Prisma's upsert is not atomic against
    // a racing insert, so the create branch can still trip the unique
    // constraint on this hot publish path. Recover by re-reading the row the
    // racer created and applying the same conditional backfill via a plain
    // update — the row now exists, so the create branch can't fire again.
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      const racer = await prisma.platformPost.findUnique({
        where: {
          connectedAccountId_platformPostId: {
            connectedAccountId,
            platformPostId,
          },
        },
        select: {
          id: true,
          paymentPerVideoSnapshot: true,
          viewBonusesSnapshot: true,
          cpmRateSnapshot: true,
          cpmTiersSnapshot: true,
        },
      });
      if (racer) {
        const racerHasSnapshot =
          racer.paymentPerVideoSnapshot !== null ||
          racer.viewBonusesSnapshot !== null ||
          (racer.cpmRateSnapshot ?? null) !== null ||
          (racer.cpmTiersSnapshot ?? null) !== null;
        const row = await prisma.platformPost.update({
          where: { id: racer.id },
          data: {
            scheduledPostTargetId: postTargetId,
            ...(racerHasSnapshot ? {} : snapshotFields),
          },
        });
        return { platformPostRowId: row.id };
      }
    }
    throw err;
  }
}
