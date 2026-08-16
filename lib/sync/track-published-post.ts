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
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";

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
  /**
   * Canonical public permalink, when the caller already has one (staff
   * writeback pastes it). Persisted onto PlatformPost.permalinkUrl so the
   * partner analytics job can join on the URL, not just the platform id.
   */
  permalinkUrl?: string | null;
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
    permalinkUrl,
    postedAt,
  } = input;
  const permalink = permalinkUrl?.trim() ? permalinkUrl.trim() : null;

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

  // Spread covers ALL snapshot COLUMNS (base pay, bonuses, CPM) so a
  // newly-added pay component can't silently miss this writer — but
  // `CampaignPaySnapshot` also carries NON-column ride-alongs, which must be
  // stripped or Prisma rejects the whole upsert with
  // `Unknown argument <name>` (a PrismaClientValidationError, NOT a
  // PrismaClientKnownRequestError — so the P2002 recovery below never sees it
  // and the mint fails outright).
  //
  // Regression 2026-07-23 (#962 shipped `campaignViewFreezeDays`, the live
  // campaign counting-window policy, onto this interface): this writer kept
  // spreading the object wholesale while the four sibling callers
  // (instagram-sync, tiktok-sync, youtube-sync, post-for-me) all destructured
  // the ride-along off. Result: EVERY publish-time PlatformPost mint threw, on
  // every platform, so published posts silently lost view + earnings tracking.
  //
  // Destructure ride-alongs off EXPLICITLY here. Adding a new ride-along to
  // `CampaignPaySnapshot` without adding it to this list is caught by the
  // schema-conformance test in __tests__/track-published-post.test.ts, which
  // checks the payload against the real Prisma DMMF rather than a hand-copy.
  const {
    campaignViewFreezeDays: _campaignViewFreezeDays,
    ...snapshotFields
  } = paySnapshot;

  // The update payload is shared between the upsert below and the P2002
  // recovery path: backfill the originating target link, and — only when the
  // existing row has NO snapshot — backfill the publish-time pay snapshot.
  // Never touch metrics / caption / mediaUrl (owned by the feed sync) and
  // never overwrite an existing snapshot.
  const updatePayload = {
    scheduledPostTargetId: postTargetId,
    ...(existingHasSnapshot ? {} : snapshotFields),
    ...(permalink ? { permalinkUrl: permalink } : {}),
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
        ...(permalink ? { permalinkUrl: permalink } : {}),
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
            ...(permalink ? { permalinkUrl: permalink } : {}),
          },
        });
        return { platformPostRowId: row.id };
      }
    }
    // The mint genuinely failed (not a recovered race). Every caller of this
    // helper treats tracking as best-effort and swallows the throw so the
    // already-live post is still reported as published — which is exactly why
    // the 2026-07-23 regression ran for two days unnoticed, visible only as a
    // console line in the Railway worker log.
    //
    // Record a durable, queryable SystemAlert BEFORE re-throwing so the
    // failure is loud: it surfaces in the admin alerts UI with the ids needed
    // to reconcile the row (scripts/backfill-platform-post-mints.ts). Best-
    // effort by contract — recordAlert swallows its own errors and is
    // throttled per fingerprint, so a storm of failures can neither break this
    // path nor flood the table.
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_PLATFORM_POST_MINT_FAILED,
      message: `Published OK but failed to mint the PlatformPost for ${platform} — this post will have NO view or earnings tracking until it is reconciled.`,
      error: err,
      // No caption / mediaUrl here: ids are enough to reconcile, and the
      // alert context is admin-visible (keep PII + user content out).
      context: { platform, platformPostId, connectedAccountId },
      entityType: "PostTarget",
      entityId: postTargetId,
    });
    throw err;
  }
}
