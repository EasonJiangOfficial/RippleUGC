/**
 * Shared community feedback poster (campaign-wide learning channel).
 *
 * When a brand rejects a held post WITH a reason, the decision dispatcher
 * (lib/messaging/index.ts, winner-only) calls postSharedRejectionFeedback to
 * ALSO mirror that feedback into the brand's optional shared feedback channel
 * (CampaignMessaging.feedbackChannelId — Discord and Slack rows alike), framed
 * as a learning resource for every creator on the campaign.
 *
 * Contract:
 *   - NEVER throws. Every failure (post gone, no campaign, undecryptable
 *     token, provider error) is logged and swallowed — the rejection decision
 *     already happened and must stand regardless of this send.
 *   - Posts ONLY when a connection has a non-null feedbackChannelId (the
 *     feature is off by default) — the per-creator approval channels are
 *     never used for this.
 *   - PRIVACY: the message carries the creator's display NAME (never their
 *     email), the caption, a PUBLIC thumbnail URL when one exists, and the
 *     quoted reason. No money, no approval-status internals.
 *
 * Bot tokens are AES-256-GCM ciphertext — decrypted via lib/encrypt.ts only.
 */
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import { resolveDiscordBotToken } from "@/lib/messaging/discord-bot-token";
import { getPublicUrl } from "@/lib/storage";
import { isBrandSponsoredCampaign } from "@/lib/posts/warmup-gate";
import {
  effectivePlan,
  isSoftwareFeatureEligible,
  EFFECTIVE_PLAN_SELECT,
  type EffectivePlanUser,
} from "@/lib/plan";
import * as discord from "./discord";
import * as slack from "./slack";
import { resolveMessagingSourceCampaignId } from "./source-campaign";
import type { SharedFeedbackInfo } from "./discord";

/** Caption snippet length in the shared message (keeps embeds scannable). */
const FEEDBACK_CAPTION_MAX = 300;

/** Clamp the caption to a snippet without throwing on odd input. */
function captionSnippet(description: string | null | undefined): string {
  if (typeof description !== "string") return "";
  const trimmed = description.trim();
  if (trimmed.length <= FEEDBACK_CAPTION_MAX) return trimmed;
  return `${trimmed.slice(0, FEEDBACK_CAPTION_MAX - 1)}…`;
}

/**
 * Mirror a reasoned rejection into the campaign's shared feedback channel(s),
 * when configured. Best-effort: never throws, never blocks the decision.
 */
export async function postSharedRejectionFeedback(
  postId: string,
  reason: string,
): Promise<void> {
  try {
    const post = await prisma.scheduledPost.findUnique({
      where: { id: postId },
      select: {
        id: true,
        description: true,
        campaignId: true,
        user: { select: { name: true } },
        // brandId + brand.orgType feed isBrandSponsoredCampaign so the message
        // title says "Brand feedback" only for a genuine brand-sponsored post;
        // an Ultra own / community post reads "Ripple team feedback".
        campaign: {
          select: {
            name: true,
            brandId: true,
            brand: { select: { orgType: true } },
          },
        },
        video: { select: { thumbnailPath: true } },
      },
    });
    if (!post?.campaignId) return;

    const sourceId =
      (await resolveMessagingSourceCampaignId(post.campaignId)) ??
      post.campaignId;
    const integrations = await prisma.campaignMessaging.findMany({
      where: { campaignId: sourceId, feedbackChannelId: { not: null } },
      // The owning brand user (master campaign: userId == brandId) rides along
      // so the send-time MAX+ gate below can resolve the plan without an N+1
      // lookup. `include` keeps every scalar the loop already reads.
      include: {
        campaign: { select: { user: { select: EFFECTIVE_PLAN_SELECT } } },
      },
    });
    if (integrations.length === 0) return;

    let thumbnailUrl: string | null = null;
    if (post.video?.thumbnailPath) {
      try {
        thumbnailUrl = getPublicUrl(post.video.thumbnailPath);
      } catch {
        thumbnailUrl = null;
      }
    }

    const info: SharedFeedbackInfo = {
      creatorName: post.user?.name || "A creator",
      caption: captionSnippet(post.description),
      reason,
      campaignName: post.campaign?.name ?? "UGC Deal",
      thumbnailUrl,
      isBrandSponsored: isBrandSponsoredCampaign(post.campaign),
    };

    for (const integration of integrations) {
      if (!integration.feedbackChannelId) continue;
      // Defense-in-depth plan gate (the setup route also gates enabling, but the
      // webhook + VA reject paths are SESSIONLESS and a brand can downgrade
      // AFTER setup): auto-feedback via Discord/Slack is a marketed feature of every paid
      // plan, so skip — never mutate the stored channel — when the owning brand
      // has no paid plan. Fail closed: an unresolved owner also skips.
      //
      // ⚠️ 2026-08 — WIDENED FROM MAX-ONLY TO PRO-OR-ABOVE, in lockstep with the
      // setup route (app/api/brand/messaging/[platform]/feedback-channel). Both
      // ends move together on purpose: a send-time gate stricter than the setup
      // gate is a brand that can switch the channel on and then never see a
      // message.
      //
      // ⚠️ 2026-08-15 — WIDENED AGAIN, TO LITE, and again in lockstep. Owner:
      // "give LITE everything except boosted". FREE still skips, and a lapsed
      // MAX trial still resolves to FREE here and skips — that is the half that
      // must never loosen.
      //
      // ⚠️ 2026-08-14 — a USER-level predicate, NOT a plan-name check.
      // Auto-feedback is not one of the trial's three capabilities, so a
      // trial-funded brand resolving to MAX must still skip here. See
      // lib/plan-entitlement.ts.
      const brandUser = integration.campaign?.user;
      const plan = brandUser
        ? effectivePlan(brandUser as EffectivePlanUser)
        : null;
      if (!brandUser || !isSoftwareFeatureEligible(brandUser as EffectivePlanUser)) {
        console.warn(
          `[messaging/feedback] skipping shared feedback for post ${postId} via ${integration.platform}: owning brand of campaign ${integration.campaignId} has no paid plan (plan=${plan ?? "unresolved"})`,
        );
        continue;
      }
      try {
        if (integration.platform === "DISCORD" && integration.botAccessToken) {
          const token = resolveDiscordBotToken(integration.botAccessToken);
          if (!token) throw new Error("Discord bot token unavailable");
          await discord.sendFeedbackMessage(
            token,
            integration.feedbackChannelId,
            info,
          );
        }
        if (integration.platform === "SLACK" && integration.slackBotToken) {
          await slack.sendFeedbackMessage(
            decrypt(integration.slackBotToken),
            integration.feedbackChannelId,
            info,
          );
        }
      } catch (err) {
        console.error(
          `[messaging/feedback] failed to post shared feedback for post ${postId} via ${integration.platform} (decision unaffected):`,
          err,
        );
      }
    }
  } catch (err) {
    console.error(
      `[messaging/feedback] failed to post shared feedback for post ${postId} (decision unaffected):`,
      err,
    );
  }
}
