import { assertPublishContextCurrent } from "@/lib/posting/publish-context";
import type { ConnectedAccount, PostTarget } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { refreshAccountToken } from "@/lib/token-refresh";
import { verifyTargetCampaignIntact } from "@/lib/publish-guard";
import { trackPublishedPost } from "@/lib/sync/track-published-post";
import {
  isTikTokRateCapError,
  publishBatchPostForMe,
  findExistingPfmPostByExternalId,
} from "@/lib/providers/post-for-me";
import type {
  BatchPublishOptions,
  BatchPublishTarget,
  DemuxedBatchResult,
} from "@/lib/providers/pfm-batch";
import { pfmPlatformSlug } from "@/lib/providers/pfm-tiktok-business";
import type { MediaCover } from "@/lib/providers/types";
import { scheduleCapRetryIfEligible } from "@/lib/posts/cap-retry";
import { deferYouTubeQuotaTarget } from "@/lib/posts/youtube-quota-defer";
import { isYouTubeUploadQuotaError } from "@/lib/posts/failure-summary";
import {
  isTransientPublishError,
  scheduleTransientRetryIfEligible,
  notifyTransientRetryExhausted,
} from "@/lib/posts/transient-retry";
import { shouldLeavePublishing } from "@/lib/posts/publish-error";
import {
  buildYouTubePublishDescription,
  buildYouTubePublishTitle,
} from "@/lib/posts/final-caption";
import { formatPfmHttpError } from "@/lib/providers/pfm-errors";
import {
  stampNeedsReauthIfHardFailure,
  clearNeedsReauth,
} from "@/lib/posts/needs-reauth";

type LogFn = (
  level: "INFO" | "WARN" | "ERROR",
  message: string,
) => Promise<void>;

type TargetWithAccount = PostTarget & { connectedAccount: ConnectedAccount };

interface BatchPostInput {
  id: string;
  userId: string;
  campaignId: string | null;
  user: { adminRole: string | null };
}

export interface PublishBatchForPostParams {
  post: BatchPostInput;
  targets: TargetWithAccount[];
  videoUrl: string;
  /**
   * The post's THUMBNAIL url (`null` when the Video row has none) — what the
   * PlatformPost row stores as `mediaUrl`.
   *
   * ⛳ SEPARATE FROM `videoUrl` ON PURPOSE. This path used to hand
   * `trackPublishedPost` the `videoUrl` (the .mp4 itself) while the per-target
   * worker loop, the retry engine and the Sheet writeback all handed it the
   * thumbnail. Every surface that renders `PlatformPost.mediaUrl` as an <img>
   * (ManualMatchPanel's PostThumbnail) therefore fell to its grey placeholder
   * for every batched post — i.e. for the ordinary Instagram + TikTok creator.
   */
  thumbnailUrl: string | null;
  /** Creator-chosen cover; undefined = let the platform pick its own frame. */
  cover?: MediaCover;
  finalCaption: string;
  postDescription: string;
  postHashtags: string | null;
  campaignDefaultHashtags: string | null;
  log: LogFn;
}

interface ClaimedBatchTarget {
  target: TargetWithAccount;
  account: ConnectedAccount;
  batchTarget: BatchPublishTarget;
  label: string;
  position: number;
  total: number;
}

type TargetClaim =
  | { kind: "ok" }
  | { kind: "claim-lost" }
  | { kind: "campaign-gone"; reason: string };

export async function publishBatchForPost(
  params: PublishBatchForPostParams,
): Promise<{ publishedCount: number }> {
  const {
    post,
    targets,
    videoUrl,
    thumbnailUrl,
    cover,
    finalCaption,
    postDescription,
    postHashtags,
    campaignDefaultHashtags,
    log,
  } = params;
  let publishedCount = 0;
  const claimedTargets: ClaimedBatchTarget[] = [];

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    const account = target.connectedAccount;
    const position = i + 1;
    const total = targets.length;
    const label = `${account.platform} @${account.username}`;

    if (target.status === "PUBLISHED") {
      publishedCount++;
      continue;
    }

    if (account.disconnectedAt) {
      await log("WARN", `Account @${account.username} disconnected — skipping target`);
      await prisma.postTarget.update({
        where: { id: target.id },
        data: { status: "CANCELLED" },
      });
      continue;
    }

    const refreshOk = await refreshExpiredTokenIfNeeded(account, log);
    if (!refreshOk) {
      await prisma.postTarget.update({
        where: { id: target.id },
        data: { status: "FAILED" },
      });
      continue;
    }

    const claimOutcome = await claimTargetForPublishing(
      post.id,
      post.campaignId,
      target,
      account,
    );
    if (claimOutcome.kind === "claim-lost") {
      await log(
        "WARN",
        `[${position}/${total}] ${label} is already in-flight (PUBLISHING) — skipping to avoid a duplicate post. Verify on-platform and use retry-target if it did not publish.`,
      );
      continue;
    }
    if (claimOutcome.kind === "campaign-gone") {
      await log(
        "WARN",
        `[${position}/${total}] ${label}: campaign deleted mid-flight (${claimOutcome.reason}) — cancelling this target, not publishing`,
      );
      continue;
    }

    const batchTarget = await buildClaimedBatchTarget({
      target,
      account,
      postDescription,
      postHashtags,
      campaignDefaultHashtags,
      log,
      label,
      position,
      total,
    });
    if (!batchTarget) continue;

    claimedTargets.push({
      target,
      account,
      batchTarget,
      label,
      position,
      total,
    });
  }

  if (claimedTargets.length === 0) {
    return { publishedCount };
  }

  let savedProviderPostId: string | undefined;
  const claimedIds = claimedTargets.map((t) => t.target.id);

  try {
    const hasYouTube = claimedTargets.some(
      (t) => t.account.platform === "YOUTUBE",
    );
    // PFM rejects mixed-platform batch creates with an empty top-level caption
    // (400). YouTube description rides on `caption`; IG/TikTok use
    // platform_configurations. Keep hashtags out of the YouTube description by
    // sending postDescription at the top level while platformCaption carries
    // the full IG/TikTok caption.
    const batchCaption = hasYouTube
      ? buildYouTubePublishDescription(postDescription)
      : finalCaption;
    const batchResult = await publishBatchPostForMe({
      targets: claimedTargets.map((t) => t.batchTarget),
      // Rail evidence. The rows are already in hand from the claim loop above,
      // so proving the rail costs no extra query on the publish hot path.
      accounts: claimedTargets.map((t) => t.account),
      caption: batchCaption,
      platformCaption: finalCaption,
      videoUrl,
      cover,
      externalId: `post-batch-${post.id}`,
      onProviderPostCreated: async (providerPostId) => {
        savedProviderPostId = providerPostId;
        await prisma.postTarget.updateMany({
          where: { id: { in: claimedIds } },
          data: { providerPostId },
        });
      },
    });

    for (const claimed of claimedTargets) {
      const result =
        batchResult.results.get(claimed.batchTarget.providerAccountId) ??
        ({ success: null } satisfies DemuxedBatchResult);
      const wasPublished = await applyBatchResult({
        claimed,
        result,
        providerPostId: batchResult.providerPostId,
        finalCaption,
        thumbnailUrl,
        log,
      });
      if (wasPublished) publishedCount++;
    }
  } catch (err) {
    // Ambiguous create failure (a 5xx/timeout on the non-idempotent create is
    // NOT retried — PFM may still have created the batch post while the HTTP
    // response was lost, so onProviderPostCreated never fired). Adopt the
    // orphan by the BATCH external_id before deciding: marking these FAILED
    // would let a retry double-post (the single path is safe because its
    // external_id matches the retry lookup; the batch external_id differs).
    if (!savedProviderPostId) {
      const orphan = await findExistingPfmPostByExternalId(
        `post-batch-${post.id}`,
      ).catch(() => null);
      if (orphan) {
        savedProviderPostId = orphan;
        await prisma.postTarget.updateMany({
          where: { id: { in: claimedIds }, status: "PUBLISHING" },
          data: { providerPostId: orphan },
        });
      }
    }

    if (shouldLeavePublishing(err, Boolean(savedProviderPostId))) {
      await log(
        "WARN",
        `[publish-batch] left ${claimedTargets.length} target(s) PUBLISHING for reconciliation cron (PFM accepted the batch; transient error while waiting for results) | providerPostId=${savedProviderPostId}`,
      );
      return { publishedCount };
    }

    const message = formatPfmHttpError(err);
    await prisma.postTarget.updateMany({
      where: { id: { in: claimedIds }, status: "PUBLISHING" },
      data: { status: "FAILED" },
    });
    await log(
      "ERROR",
      `[publish-batch] Failed batch publish: ${message} | providerPostId=${savedProviderPostId ?? "none"}`,
    );

    // TRANSIENT provider failure on the create (5xx / network — e.g. PFM's
    // gateway returning 502 err:frontline:upstream:bad_gateway) with NO post
    // created upstream (no providerPostId, no adoptable orphan): schedule a
    // bounded automatic retry per target instead of stranding them FAILED
    // until a human clicks Retry. The cap-retry sweep replays them through
    // retryPublishTarget, whose atomic FAILED→PUBLISHING claim + external_id
    // adoption make a replay unable to double-post. Permanent errors (4xx
    // validation/auth, non-axios) are never scheduled. Best-effort: a
    // scheduling hiccup must not change the publish outcome.
    if (isTransientPublishError(err)) {
      let scheduledCount = 0;
      let nextAt: Date | null = null;
      for (const claimed of claimedTargets) {
        const sched = await scheduleTransientRetryIfEligible(
          claimed.target.id,
        ).catch((e) => {
          console.error(
            `[publish-batch] failed to schedule transient auto-retry for target ${claimed.target.id}:`,
            e instanceof Error ? e.message : e,
          );
          return null;
        });
        if (sched?.scheduled) {
          scheduledCount++;
          nextAt = sched.nextAt;
        } else if (sched?.exhausted) {
          // Budget spent for this target and the provider is still failing —
          // tell the creator once via the shared give-up handler (a WARN
          // Activity-Log line + the dedupe-keyed inbox notification) and leave
          // it FAILED for a manual retry.
          await notifyTransientRetryExhausted({
            userId: post.userId,
            postId: post.id,
            targetId: claimed.target.id,
            label: claimed.label,
          });
        }
      }
      if (scheduledCount > 0 && nextAt) {
        const mins = Math.max(1, Math.round((nextAt.getTime() - Date.now()) / 60_000));
        await log(
          "INFO",
          `That looked like a temporary provider outage — we'll retry ${scheduledCount} failed target(s) automatically in ~${mins} min. No action needed.`,
        );
      }
    }
  }

  return { publishedCount };
}

async function refreshExpiredTokenIfNeeded(
  account: ConnectedAccount,
  log: LogFn,
): Promise<boolean> {
  if (!account.tokenExpiresAt || new Date(account.tokenExpiresAt) >= new Date()) {
    return true;
  }

  await log("WARN", `Token expired for @${account.username} — attempting refresh...`);
  try {
    await refreshAccountToken(account);
    await prisma.connectedAccount.findUnique({
      where: { id: account.id },
      select: { accessToken: true },
    });
    await log("INFO", `Token refreshed for @${account.username}`);
    return true;
  } catch (refreshErr) {
    const msg = refreshErr instanceof Error ? refreshErr.message : "Unknown error";
    await log(
      "ERROR",
      `Token refresh failed for @${account.username}: ${msg} — reconnect your account`,
    );
    return false;
  }
}

async function claimTargetForPublishing(
  postId: string,
  campaignId: string | null,
  target: TargetWithAccount,
  account: ConnectedAccount,
): Promise<TargetClaim> {
  return prisma.$transaction(async (tx) => {
    await assertPublishContextCurrent(tx, postId, campaignId);
    const claim = await tx.postTarget.updateMany({
      where: { id: target.id, status: { in: ["SCHEDULED", "FAILED"] } },
      data: { status: "PUBLISHING" },
    });
    if (claim.count === 0) return { kind: "claim-lost" };

    await tx.connectedAccount.update({
      where: { id: account.id },
      data: { updatedAt: new Date() },
    });

    const check = await verifyTargetCampaignIntact(campaignId, account.id, tx);
    if (!check.intact) {
      await tx.postTarget.update({
        where: { id: target.id },
        data: { status: "CANCELLED" },
      });
      return {
        kind: "campaign-gone",
        reason: check.reason ?? "campaign deleted",
      };
    }

    return { kind: "ok" };
  });
}

async function buildClaimedBatchTarget(args: {
  target: TargetWithAccount;
  account: ConnectedAccount;
  postDescription: string;
  postHashtags: string | null;
  campaignDefaultHashtags: string | null;
  log: LogFn;
  label: string;
  position: number;
  total: number;
}): Promise<BatchPublishTarget | null> {
  const {
    target,
    account,
    postDescription,
    postHashtags,
    campaignDefaultHashtags,
    log,
    label,
    position,
    total,
  } = args;

  if (account.provider !== "POST_FOR_ME" || !account.providerAccountId) {
    await prisma.postTarget.update({
      where: { id: target.id },
      data: { status: "FAILED" },
    });
    await log(
      "ERROR",
      `[${position}/${total}] ${label}: batch publish requires a Post for Me provider account. Reconnect this account and retry.`,
    );
    return null;
  }

  if (account.platform === "TIKTOK" && !target.tiktokPrivacyLevel) {
    await prisma.postTarget.update({
      where: { id: target.id },
      data: { status: "FAILED" },
    });
    await log(
      "ERROR",
      `[${position}/${total}] ${label}: TikTok target missing required privacy_level — post was created before the compliant flow shipped, please reschedule.`,
    );
    return null;
  }

  if (
    account.platform === "YOUTUBE" &&
    (!target.youtubePrivacy || target.youtubeMadeForKids === null)
  ) {
    await prisma.postTarget.update({
      where: { id: target.id },
      data: { status: "FAILED" },
    });
    await log(
      "ERROR",
      `[${position}/${total}] ${label}: YouTube target missing required settings (visibility + made-for-kids) — post was created before the YouTube flow shipped, please reschedule.`,
    );
    return null;
  }

  return {
    providerAccountId: account.providerAccountId,
    // The account's OWN connection slug, not the bare platform: a TikTok row
    // reconnected onto PFM's TikTok Business rail must be addressed as
    // `tiktok_business`, and a legacy row must stay `tiktok`.
    // See lib/providers/pfm-tiktok-business.ts.
    platform: pfmPlatformSlug(account.platform, account.providerPlatformSlug),
    options: batchOptionsForTarget(target, account, {
      postDescription,
      postHashtags,
      campaignDefaultHashtags,
    }),
  };
}

function batchOptionsForTarget(
  target: TargetWithAccount,
  account: ConnectedAccount,
  ctx: {
    postDescription: string;
    postHashtags: string | null;
    campaignDefaultHashtags: string | null;
  },
): BatchPublishOptions | undefined {
  if (account.platform === "INSTAGRAM" && target.igTrialReelType) {
    return {
      instagram: {
        trialReelType: target.igTrialReelType as NonNullable<
          BatchPublishOptions["instagram"]
        >["trialReelType"],
      },
    };
  }

  if (account.platform === "TIKTOK") {
    return {
      tiktok: {
        privacyLevel: target.tiktokPrivacyLevel as NonNullable<
          BatchPublishOptions["tiktok"]
        >["privacyLevel"],
        allowComment: target.tiktokAllowComment,
        allowDuet: target.tiktokAllowDuet,
        allowStitch: target.tiktokAllowStitch,
        isBrandOrganic: target.tiktokIsBrandOrganic,
        isBrandedContent: target.tiktokIsBrandedContent,
      },
    };
  }

  if (account.platform === "YOUTUBE") {
    return {
      youtube: {
        title: buildYouTubePublishTitle(
          target.youtubeTitle,
          ctx.postDescription,
          ctx.postHashtags,
          ctx.campaignDefaultHashtags,
        ),
        privacyStatus: target.youtubePrivacy as NonNullable<
          BatchPublishOptions["youtube"]
        >["privacyStatus"],
        madeForKids: target.youtubeMadeForKids ?? false,
      },
    };
  }

  return undefined;
}

async function applyBatchResult(args: {
  claimed: ClaimedBatchTarget;
  result: DemuxedBatchResult;
  providerPostId: string;
  finalCaption: string;
  thumbnailUrl: string | null;
  log: LogFn;
}): Promise<boolean> {
  const { claimed, result, providerPostId, finalCaption, thumbnailUrl, log } = args;
  const { target, account, label, position, total } = claimed;

  if (result.success === true) {
    const publishedAt = new Date();
    await prisma.postTarget.update({
      where: { id: target.id },
      data: {
        status: "PUBLISHED",
        platformPostId: result.platformPostId,
        providerPostId,
        publishedAt,
      },
    });

    // A successful publish is live proof the credential is healthy — clear
    // any prior needsReauthAt flag (health-sweep #40). Best-effort: must
    // never fail an already-live publish.
    await clearNeedsReauth(account.id).catch((e) => {
      console.error(
        `[publish-batch] failed to clear needsReauthAt for account ${account.id}:`,
        e instanceof Error ? e.message : e,
      );
    });

    try {
      await trackPublishedPost({
        postTargetId: target.id,
        connectedAccountId: account.id,
        platform: account.platform,
        platformPostId: result.platformPostId,
        caption: finalCaption,
        // The THUMBNAIL, matching every other PUBLISHED writer — never the
        // video object. See PublishBatchForPostParams.thumbnailUrl.
        mediaUrl: thumbnailUrl,
        postedAt: publishedAt,
      });
    } catch (trackErr) {
      await log(
        "WARN",
        `[${position}/${total}] Published OK but failed to register PlatformPost for ${label}: ${trackErr instanceof Error ? trackErr.message : String(trackErr)} — feed sync will backfill it.`,
      );
    }

    await log(
      "INFO",
      `[${position}/${total}] Published to ${label} — post ID: ${result.platformPostId}`,
    );
    return true;
  }

  if (result.success === false) {
    await prisma.postTarget.update({
      where: { id: target.id },
      data: { status: "FAILED" },
    });
    await log(
      "ERROR",
      `[${position}/${total}] Failed ${label}: ${result.error}`,
    );

    // Hard provider-credential failure (dead refresh token, invalidated/
    // revoked session)? Flag the account for reconnect (health-sweep #40) —
    // first detection wins. Best-effort: must not change the publish
    // outcome.
    await stampNeedsReauthIfHardFailure(account.id, result.error).catch(
      (e) => {
        console.error(
          `[publish-batch] failed to stamp needsReauthAt for account ${account.id}:`,
          e instanceof Error ? e.message : e,
        );
      },
    );

    if (isTikTokRateCapError(result.error)) {
      await scheduleCapRetryIfEligible(target.id).catch((e) =>
        console.error(
          `[publish-batch] failed to schedule TikTok cap auto-retry for target ${target.id}:`,
          e instanceof Error ? e.message : e,
        ),
      );
    } else if (isYouTubeUploadQuotaError(result.error)) {
      // Daily upload quota: defer to just after the midnight-Pacific reset.
      await deferYouTubeQuotaTarget(target.id, label, log);
    }
    return false;
  }

  await log(
    "WARN",
    `[${position}/${total}] ${label} still processing — leaving PUBLISHING for reconciliation cron | providerPostId=${providerPostId}`,
  );
  return false;
}
