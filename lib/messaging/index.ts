import { isLegacyPublishTransport } from "@/lib/swello/publish-transport";
/**
 * Provider-agnostic messaging dispatcher for Auto Feedback (pre-publish brand
 * approval).
 *
 * This is the FOUNDATION's notify abstraction. It owns the platform-agnostic
 * orchestration — resolving the brand-master campaign, resolving the
 * PER-CREATOR destination channel (R1), creating ApprovalRecord rows, and the
 * atomic-claim approve/reject side effects (enqueue / SSE / notification edit).
 * The actual Discord/Slack SENDING is delegated to `./discord` and `./slack`,
 * which ship as STUBS in the foundation and are filled in by later workstreams.
 *
 * Consumers (the post-create routing, the approve/reject API, the on-site
 * queue, and eventually the Discord/Slack webhooks) import THIS module's
 * `notifyApprovalRequest` / `handleApprovalDecision` — they never call the
 * providers directly. That keeps channel resolution + the atomic claim in ONE
 * place no matter which surface triggered the decision.
 *
 * R1 (per-creator channel): a brand connects ONE guild/workspace per
 * (brand-master) campaign (CampaignMessaging) and maps each creator → a
 * distinct channel (CreatorApprovalChannel). `notifyApprovalRequest` resolves
 * the channel as:
 *     CreatorApprovalChannel(messagingId, post.userId)
 *       ?? CampaignMessaging.channelId / slackChannelId   (fallback — R-edge)
 *       ?? skip that platform                              (post still holds;
 *                                                           on-site is backstop)
 * A creator's video is NEVER routed to another creator's channel.
 */
import { prisma } from "@/lib/prisma";
import { isApprovalVideoReady, APPROVAL_VIDEO_NOT_READY } from "@/lib/posts/approval-ready";
import { EDIT_HOLD_REQUEST_SELECT, NO_OPEN_PAID_EDIT_REQUEST_WHERE } from "@/lib/posts/editor-hold";
import { publishPostEvent } from "@/lib/redis-pubsub";
import { decrypt } from "@/lib/encrypt";
import { postQueue, type PublishJobData } from "@/lib/queue";
import {
  isPostingPaused,
  POSTING_PAUSED_MESSAGE,
} from "@/lib/posting/maintenance";
import {
  MANAGED_FULFILMENT_SELECT,
  isVaManagedFulfilmentActive,
  type ManagedFulfilmentUser,
} from "@/lib/va/managed-creator";
import {
  resolvePublishDestination,
  SHEET_HANDOFF_CLAIM_DATA,
} from "@/lib/scheduling/destination";
import {
  isScheduleCreditsRefusedError,
  recordScheduledPostPublishable,
} from "@/lib/scheduling/hooks";
import { loadEffectivePlan } from "@/lib/credits/effective-plan";
import { writeScheduledPostToHandoffSheet } from "@/lib/sheets/handoff-writer";
import { createSignedDownloadUrl } from "@/lib/storage";
import { sendApprovalDecisionEmail } from "@/lib/email/approval-decision";
import * as discord from "./discord";
import * as slack from "./slack";
import { normalizeRejectReason } from "./decision";

/**
 * The atomic approval claim matched no row — a concurrent approval won the
 * FOR UPDATE lock, or the post had already left PENDING_APPROVAL. Thrown from
 * INSIDE the charge transaction so the debit rolls back with it, then caught
 * immediately outside and mapped to the ordinary "already {status}" answer.
 */
class ApprovalClaimLostError extends Error {
  constructor() {
    super("approval claim lost");
    this.name = "ApprovalClaimLostError";
  }
}
import { resolveMessagingSourceCampaignId } from "./source-campaign";
import { postSharedRejectionFeedback } from "./feedback";
import type { ApprovalPostInfo } from "./discord";
import { FACEBOOK_CROSSPOST_TARGET_SELECT, facebookCrosspostUnits, premiumApproveCreditsForPlatforms } from "@/lib/plan/premium-rail";

// Re-export for the existing import sites (the resolver moved to its own
// module so ./feedback.ts can use it without importing this barrel back).
export { resolveMessagingSourceCampaignId } from "./source-campaign";

/** Signed-URL TTL for the video link in a bot message (24h). */
const VIDEO_URL_TTL_SECONDS = 24 * 60 * 60;
/** Buffer applied when an approval lands after the post's scheduled time. */
const APPROVAL_PUBLISH_BUFFER_MS = 5 * 60 * 1000;

/**
 * Pre-publish hold for an approval that arrived through the ANONYMOUS PUBLIC
 * REVIEW LINK — 30 minutes, six times the authenticated buffer above.
 *
 * Link approvals are anonymous and publication is irreversible, so they get an
 * undo window that authenticated approvals do not need. An authenticated
 * approver is a known brand member who can be asked what happened; a link
 * approver is by design unidentifiable, and the act releases a creator's video
 * to a live social account where no database rollback can retract it. The hold
 * buys the brand a real window to notice and cancel (see
 * `lib/review-link/cancel.ts`).
 *
 * Unlike APPROVAL_PUBLISH_BUFFER_MS — which only applies when the scheduled
 * time has ALREADY passed — this acts as a FLOOR on the publish time: a link
 * approval never publishes sooner than 30 minutes from now, even if the post
 * was scheduled for two minutes' time. A post scheduled further out than the
 * hold keeps its own later time; the hold only ever delays, never advances.
 */
export const LINK_APPROVAL_PUBLISH_BUFFER_MS = 30 * 60 * 1000;

/** Minimal post shape `notifyApprovalRequest` needs. */
export interface PostForNotification {
  readonly id: string;
  /** The CREATOR's userId — used to resolve their per-creator channel (R1). */
  readonly userId: string;
  readonly description: string;
  readonly scheduledAt: Date;
  /** Nullable for draft rows; notify is only called on real scheduled posts. */
  readonly videoId: string | null;
  readonly status: string;
  readonly campaign: { readonly id: string; readonly name: string } | null;
  readonly user?: { readonly name: string | null; readonly email: string } | null;
}

export interface NotifyResult {
  /** Platforms that received the message. */
  sent: string[];
  /** Platforms skipped (no config / no resolved channel). */
  skipped: string[];
  /** Platforms that threw (e.g. the provider is still a foundation stub). */
  failed: string[];
}

/**
 * Resolve the destination channel id for a creator on a given workspace
 * connection (R1). Returns the per-creator mapped channel, else the
 * connection's fallback channel, else null (skip — post still holds for
 * on-site approval). Pure-ish: one indexed lookup; O(1) per post.
 */
async function resolveCreatorChannelId(
  integration: {
    id: string;
    platform: "DISCORD" | "SLACK";
    channelId: string | null;
    slackChannelId: string | null;
  },
  creatorUserId: string,
): Promise<string | null> {
  const mapping = await prisma.creatorApprovalChannel.findUnique({
    where: {
      campaignMessagingId_creatorUserId: {
        campaignMessagingId: integration.id,
        creatorUserId,
      },
    },
    select: { channelId: true },
  });
  if (mapping?.channelId) return mapping.channelId;
  const fallback =
    integration.platform === "DISCORD"
      ? integration.channelId
      : integration.slackChannelId;
  return fallback ?? null;
}

/**
 * Notify the brand that a creator's post is awaiting approval, on every
 * messaging platform connected to the brand-master campaign. Resolves the
 * PER-CREATOR channel (R1), builds a signed video link (D7), dispatches to the
 * configured provider, and records an ApprovalRecord (stamped with the RESOLVED
 * channel) for each platform that sent.
 *
 * Fire-and-forget from the caller's perspective: it NEVER throws. A provider
 * that is still a foundation stub lands under `failed[]` and the post simply
 * stays at PENDING_APPROVAL (decidable on-site). This is the single entry point
 * the post-create routing calls; the Discord/Slack send specifics are filled in
 * by later workstreams behind the `discord`/`slack` provider modules.
 */
export async function notifyApprovalRequest(
  post: PostForNotification,
): Promise<NotifyResult> {
  const result: NotifyResult = { sent: [], skipped: [], failed: [] };

  if (!post.campaign) {
    result.skipped.push("No campaign linked");
    return result;
  }

  const sourceCampaignId =
    (await resolveMessagingSourceCampaignId(post.campaign.id)) ?? post.campaign.id;

  const integrations = await prisma.campaignMessaging.findMany({
    where: { campaignId: sourceCampaignId },
  });

  if (integrations.length === 0) {
    result.skipped.push("No messaging integrations configured");
    return result;
  }

  // Signed video link (24h). Null videoId (draft) falls back to the in-app
  // post page so the message always has SOMETHING to link to.
  const video = post.videoId
    ? await prisma.video.findUnique({ where: { id: post.videoId } })
    : null;
  let videoUrl = "";
  if (video) {
    try {
      videoUrl = await createSignedDownloadUrl(video.storagePath, VIDEO_URL_TTL_SECONDS);
    } catch (err) {
      console.warn("[messaging] Failed to create signed video URL:", err);
    }
  }

  const baseUrl = process.env.NEXTAUTH_URL ?? "http://localhost:3000";
  const submittedBy = post.user?.name || post.user?.email || "Unknown";

  // ⛳ WHAT APPROVING WILL COST THE CREATOR — READ HERE, NOT ASKED OF THE CALLER
  // (2026-08-16). Pressing Approve in a mapped Discord/Slack channel CHARGES the
  // creator (`handleApprovalDecision`, below), and that channel is the widest
  // approve surface in the product — anyone in it can click. The four in-app
  // surfaces have warned since the charge moved to approval; the bots did not.
  //
  // Resolved from the ROW rather than threaded through `PostForNotification` on
  // purpose. An optional field means a caller can omit it, and omitting it is
  // indistinguishable from a free post — the price would silently vanish the
  // next time someone adds a second notify site. One indexed read on a path that
  // already issues five is not the cost worth optimising against that.
  //
  // `premiumApproveCredits` is the SAME function the brand queue, the VA queue
  // and the planner call, so no two surfaces can quote different numbers.
  // Failure is non-fatal: notify must never throw (a held post has to stay
  // decidable on-site), so a lost read degrades to today's behaviour — no line —
  // rather than to a wrong price.
  let approveCredits: number | null = null;
  try {
    const row = await prisma.scheduledPost.findUnique({
      where: { id: post.id },
      select: { premiumRail: true, campaign: { select: { boostedFacebookCrosspost: true } }, targets: { select: FACEBOOK_CROSSPOST_TARGET_SELECT } },
    });
    if (row?.premiumRail) {
      approveCredits = premiumApproveCreditsForPlatforms(row.targets.map((t) => t.connectedAccount.platform), facebookCrosspostUnits(row.targets, row.campaign?.boostedFacebookCrosspost === true));
    }
  } catch (err) {
    console.warn("[messaging] Failed to price the approval (no cost shown):", err);
  }

  const postInfo: ApprovalPostInfo = {
    id: post.id,
    description: post.description,
    scheduledAt: post.scheduledAt,
    videoUrl: videoUrl || `${baseUrl}/posts/${post.id}`,
    campaignName: post.campaign.name,
    submittedBy,
    approveCredits,
  };

  for (const integration of integrations) {
    try {
      if (integration.platform === "DISCORD") {
        if (!integration.botAccessToken || !integration.guildId) {
          result.skipped.push("Discord (not fully connected)");
          continue;
        }
        const channelId = await resolveCreatorChannelId(
          integration,
          post.userId,
        );
        if (!channelId) {
          // R-edge: no per-creator mapping AND no fallback channel — skip this
          // platform; the post still holds at PENDING_APPROVAL (on-site backstop).
          result.skipped.push("Discord (no channel mapped for creator)");
          continue;
        }
        const botToken = decrypt(integration.botAccessToken);
        const messageId = await discord.sendApprovalMessage(
          {
            botAccessToken: botToken,
            channelId,
            guildId: integration.guildId,
            mentionUserIds: integration.mentionUserIds,
            mentionRoleIds: integration.mentionRoleIds,
          },
          postInfo,
        );
        await prisma.approvalRecord.create({
          data: {
            scheduledPostId: post.id,
            platform: "DISCORD",
            messageId,
            channelId, // RESOLVED per-creator channel — never another creator's.
          },
        });
        result.sent.push("Discord");
      }

      if (integration.platform === "SLACK") {
        if (!integration.slackBotToken) {
          result.skipped.push("Slack (not fully connected)");
          continue;
        }
        const channelId = await resolveCreatorChannelId(
          integration,
          post.userId,
        );
        if (!channelId) {
          result.skipped.push("Slack (no channel mapped for creator)");
          continue;
        }
        const botToken = decrypt(integration.slackBotToken);
        const messageTs = await slack.sendApprovalMessage(
          {
            slackBotToken: botToken,
            slackChannelId: channelId,
            mentionUserIds: integration.mentionUserIds,
          },
          postInfo,
        );
        await prisma.approvalRecord.create({
          data: {
            scheduledPostId: post.id,
            platform: "SLACK",
            messageId: messageTs,
            channelId,
          },
        });
        result.sent.push("Slack");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(
        `[messaging] Failed to notify via ${integration.platform}:`,
        err,
      );
      result.failed.push(`${integration.platform}: ${msg}`);
    }
  }

  return result;
}

const TRANSPORT_DECISION_REFUSAL = "This post cannot be changed through this approval action.";
/** lib/swello/transport-selection.ts's marker, spelled here so a test that
 * mocks that module still loads this one. */
const SWELLO_PENDING_TRANSPORT = "SWELLO_PENDING";
class ApprovalTransportRefusal extends Error {}

/**
 * What a decision did. `success`/`error` are unchanged for every caller.
 *
 * B8 (boosted outcome, for every approval door's response):
 *   code        a refusal the UI branches on: BOOSTED_APPROVAL_TOO_LATE (the
 *               approval deadline passed and the post was, or is about to be,
 *               taken off Swello's schedule), BOOSTED_MIN_LEAD_TIME (a post not
 *               yet at Swello is under 3 hours from its slot; `earliestAt`
 *               says when), or a Swello cancellation reason on a denial.
 *   swello      the boosted posting outcome:
 *                 AT_SWELLO       already scheduled there; approval sent nothing
 *                 RECEIPT_PENDING / PENDING_CONFIRMATION / REFUSED / BLOCKED /
 *                 DISABLED / ERROR   the submit this approval made (a post that
 *                                    was not at Swello yet)
 *                 CANCELLED       a denial took it off Swello and refunded it
 *                 CANCEL_PENDING  a denial sent the cancellation; not all proven
 *                 NOT_SENT        a denial of a post that never reached Swello
 *   scheduleWarning  a sentence for the creator when the outcome is not a
 *               plain success (never a raw code).
 */
export interface DecisionResult {
  success: boolean;
  error?: string;
  code?: string;
  earliestAt?: string;
  swello?: string;
  scheduleWarning?: string;
}

/**
 * The origin of a platform interaction (Codex defense-in-depth: channel
 * binding). A webhook decision carries WHERE the button was clicked so the
 * dispatcher can confirm it matches the channel the approval was actually sent
 * to. The signature is already verified upstream — this guards the orthogonal
 * risk that a legitimately-signed interaction from channel/workspace B acts on a
 * post whose approval was routed to channel A (a different creator's channel, or
 * a stale/forwarded message).
 *
 * `channelId` is the binding key (the one field ApprovalRecord persists per
 * record). `guildId` (Discord) / `teamId` (Slack) are carried for logging and
 * future workspace-level binding; ApprovalRecord does not yet store them, so
 * they are NOT used to reject today — only logged on a channel mismatch.
 */
export interface InteractionOrigin {
  /** Discord `channel_id` / Slack `channel.id` — the binding key. */
  readonly channelId?: string;
  /** Discord `guild_id` (workspace). Logged on mismatch; not yet stored. */
  readonly guildId?: string;
  /** Slack `team.id` (workspace). Logged on mismatch; not yet stored. */
  readonly teamId?: string;
}

/**
 * Verify that a platform interaction's origin channel matches the channel the
 * post's PENDING approval was actually routed to (Codex defense-in-depth).
 *
 * Looks up the post's PENDING ApprovalRecord for the deciding platform and
 * compares its stored `channelId` (the resolved per-creator channel the message
 * was sent to) against the interaction's `origin.channelId`. Match ⇒ ok. Any
 * mismatch — or no pending record at all for that platform/channel — ⇒ NOT ok,
 * so the caller refuses the decision.
 *
 * Why scope on channelId in the WHERE (not just compare after fetch): a post can
 * legitimately have more than one pending record per platform is not expected
 * (one channel per creator per platform), but constraining the query to the
 * record FOR THIS CHANNEL means a genuine click in channel A always finds its
 * own record, while a click forwarded into channel B finds none → refused.
 */
async function verifyChannelBinding(
  postId: string,
  platform: "DISCORD" | "SLACK",
  origin: InteractionOrigin,
): Promise<{ ok: boolean; expectedChannelId?: string | null }> {
  // The record this interaction CLAIMS to be acting on: same post, same
  // platform, still PENDING, AND sent to the interaction's origin channel.
  const matching = await prisma.approvalRecord.findFirst({
    where: {
      scheduledPostId: postId,
      platform,
      status: "PENDING",
      channelId: origin.channelId,
    },
    select: { id: true, channelId: true },
  });
  if (matching) return { ok: true, expectedChannelId: matching.channelId };

  // No record for THIS channel. Surface what the post's pending record WAS sent
  // to (if any) purely for the mismatch log — never to relax the check.
  const expected = await prisma.approvalRecord.findFirst({
    where: { scheduledPostId: postId, platform, status: "PENDING" },
    select: { channelId: true },
  });
  return { ok: false, expectedChannelId: expected?.channelId ?? null };
}

/**
 * Per-decision options threaded by the deciding surface (Codex: keep the
 * positional arg list stable — origin stays 6th, everything new rides here).
 */
export interface DecisionOptions {
  /**
   * The brand's reject feedback (REJECTED only; ignored on APPROVED). The
   * winner's atomic claim persists it onto ScheduledPost.rejectionReason —
   * the single source of truth the post GET payload + creator UI read — and
   * it is quoted in the decision email + the edited platform messages.
   * Normalized here (trim / empty→null / clamp) so every surface stores the
   * same shape.
   */
  readonly reason?: string | null;
  /**
   * True when the decision came from the approval-timeout auto-action
   * (CampaignMessaging.approvalTimeoutAction AUTO_APPROVE / AUTO_REJECT)
   * rather than a human click — switches the creator email to the
   * "automatically …" wording. No enforcement path exists yet; this is the
   * hook for it.
   */
  readonly automatic?: boolean;
  /**
   * True when the decision arrived through the ANONYMOUS PUBLIC REVIEW LINK
   * rather than from a logged-in brand member. OPTIONAL + back-compatible:
   * every existing caller omits it and behaves EXACTLY as before (verified by
   * the byte-identical-authenticated-path test in
   * `lib/review-link/__tests__/publish-hold.test.ts`).
   *
   * On APPROVED it swaps the 5-minute passed-due buffer for the 30-minute
   * floor (see LINK_APPROVAL_PUBLISH_BUFFER_MS) so the brand has an undo
   * window before the post goes live irreversibly.
   */
  readonly viaPublicLink?: boolean;
}

/**
 * Apply an approve/reject decision to a held post. The SINGLE core shared by
 * every decision surface (on-site approve/reject, and the Discord/Slack
 * webhooks — buttons and reject-reason modals alike).
 *
 * Concurrency: the PENDING_APPROVAL → SCHEDULED/REJECTED transition is an
 * atomic compare-and-set via `updateMany(where: { status: PENDING_APPROVAL })`.
 * Only the caller whose update returns `count === 1` enqueues a BullMQ job,
 * publishes the SSE event, and runs the rest of the side effects. All other
 * concurrent approvers/rejectors get `success: false` (the caller maps that to
 * a 409). This is the crux of the team-member / webhook-retry concurrency
 * safety — exactly one publish, exactly one notification, exactly one
 * decision email.
 *
 * On APPROVED → SCHEDULED + publishJobId, enqueue `publish-post` (5-min buffer
 * if the scheduled time already passed), flip PostTargets → SCHEDULED, SSE.
 * On REJECTED → REJECTED (+ rejectionReason in the SAME atomic claim, so a
 * losing concurrent rejecter can never overwrite the winner's reason), flip
 * PostTargets → REJECTED, SSE.
 *
 * Winner-only side effects: stamp ApprovalRecords, enqueue the creator's
 * decision email (best-effort — an email failure NEVER fails the decision;
 * delivery itself is decoupled via the outbox worker), and edit every
 * platform message.
 */
export async function handleApprovalDecision(
  postId: string,
  // The surface that made the decision. A specific platform (DISCORD/SLACK)
  // comes from that platform's webhook and stamps ONLY its own pending record.
  // `null` is the ON-SITE decision (the brand clicked approve/reject in the
  // app): it has no single platform, so it must resolve + stamp EVERY pending
  // ApprovalRecord for the post regardless of platform — otherwise a record
  // created for the OTHER channel (e.g. SLACK while the route hardcoded
  // DISCORD) stays PENDING forever. After an on-site decision, no pending
  // ApprovalRecord for the post remains.
  platform: "DISCORD" | "SLACK" | null,
  decision: "APPROVED" | "REJECTED",
  decidedBy: string,
  decidedByName: string,
  // Defense-in-depth (Codex): the ORIGIN of a platform interaction (where the
  // button was clicked). OPTIONAL + back-compatible — on-site callers and
  // existing tests omit it and behave exactly as before. When a platform
  // webhook passes it, we VERIFY the interaction's channel matches the channel
  // the approval was actually routed to (see verifyChannelBinding). A mismatch
  // (signed-but-wrong-channel) is refused BEFORE any state change.
  origin?: InteractionOrigin,
  // Reject reason + automatic-decision flag (see DecisionOptions). OPTIONAL +
  // back-compatible — existing callers/tests omit it and behave as before.
  opts?: DecisionOptions,
): Promise<DecisionResult> {
  // Normalize ONCE at the boundary; every persistence/render site below uses
  // this value. REJECTED-only — an approve carries no reason.
  const reason =
    decision === "REJECTED" ? normalizeRejectReason(opts?.reason) : null;

  const post = await prisma.scheduledPost.findUnique({
    where: { id: postId },
    select: {
      id: true,
      status: true,
      publishTransport: true,
      scheduledAt: true,
      // Ultra-managed dispatch detection (see the APPROVED branch): the creator's
      // ROSTER MEMBERSHIP alone decides whether the approval routes through the
      // dispatch choke point — see lib/va/managed-creator.ts for why this is a
      // membership question and NOT the plan question spec Q17 might suggest.
      // TRAP C1: userId must be selected so dispatch can resolve the
      // VA/campaign roster.
      userId: true,
      campaignId: true,
      videoId: true,
      creativePhase: true,
      editedVideoId: true,
      editClaimDueAt: true,
      editDeliveryDueAt: true,
      plannedEditRequests: { select: EDIT_HOLD_REQUEST_SELECT },
      batchEditRequest: { select: EDIT_HOLD_REQUEST_SELECT },
      // The creator's per-post fulfilment rail (2026-08-08). Read here because
      // the approval re-resolves the publish destination from this row and has
      // no `ScheduleIntent` to carry the choice — see the
      // `resolvePublishDestination` call in the APPROVED branch.
      premiumRail: true,
      user: { select: MANAGED_FULFILMENT_SELECT },
    },
  });

  if (!post) return { success: false, error: "Post not found" };
  // Spec §2.2 (owner, 2026-10-16): a held Boosted post is ALREADY scheduled
  // with Swello (or about to be: SWELLO_PENDING). Its approval is only the
  // posting gate, so it is decided here, never refused for its transport.
  const heldAtSwello = post.publishTransport === "SWELLO" || post.publishTransport === SWELLO_PENDING_TRANSPORT;
  if (!isLegacyPublishTransport(post) && !heldAtSwello) return { success: false, error: TRANSPORT_DECISION_REFUSAL };
  if (post.status !== "PENDING_APPROVAL") {
    return { success: false, error: `Post is already ${post.status}` };
  }
  if (decision === "APPROVED" && !isApprovalVideoReady(post)) {
    return { success: false, error: APPROVAL_VIDEO_NOT_READY };
  }
  // Channel binding (Codex defense-in-depth). Only enforced for a platform-
  // scoped webhook decision that carried an origin channel. On-site decisions
  // (platform === null) and callers that pass no origin skip this — they are
  // not channel-bound. The signature is already verified upstream; this is the
  // separate guarantee that THIS channel is the one the approval was sent to.
  if (platform && origin?.channelId) {
    const binding = await verifyChannelBinding(postId, platform, origin);
    if (!binding.ok) {
      console.warn(
        `[messaging] channel-binding mismatch for post ${postId} on ${platform}: ` +
          `interaction channel=${origin.channelId} ` +
          `(guild=${origin.guildId ?? "-"} team=${origin.teamId ?? "-"}) ` +
          `did not match the approval record's channel=${binding.expectedChannelId ?? "<none>"}; ` +
          `decision NOT applied.`,
      );
      return {
        success: false,
        error: "Approval channel mismatch: this decision is not authorized for this post.",
      };
    }
  }

  // ⛔ TOMBSTONE (2026-08-26). A VA-managed creator's approvals used to route
  // through `dispatchUltraPost` (lib/ultra/dispatch), a second choke point that
  // owned its own atomic PENDING_APPROVAL → SCHEDULED claim, grid time, publish
  // enqueue and reminders. The whole `lib/ultra` tree is GONE — owner ruling,
  // "ultra tier shouldn't exist anywhere" — and it must not come back, so
  // every approval now takes the ONE path below.
  //
  // ⚠️ DO NOT write that directory as a glob here. `lib/ultra/` followed by two
  // asterisks spells a block-comment OPENER inside this line comment, and the
  // publish-enqueue sentinel next door strips block comments first — it read
  // this file as one comment from here to line ~940 and stopped seeing the
  // `postQueue.add("publish-post", …)` below at all.
  //
  // Nothing about the destination or the charge is lost with it: the block
  // below resolves `resolvePublishDestination` and charges the premium rail for
  // EVERY approval, managed or not, which is the seam that actually decides
  // whether a human publishes the post.

  let boostedOutcome: Pick<DecisionResult, "swello" | "scheduleWarning"> = {};
  if (heldAtSwello) {
    const held = await decideHeldSwelloPost(post, decision, reason);
    if (!held.success) return held;
    boostedOutcome = { ...(held.swello ? { swello: held.swello } : {}), ...(held.scheduleWarning ? { scheduleWarning: held.scheduleWarning } : {}) };
    publishPostEvent(postId, { status: decision === "APPROVED" ? "SCHEDULED" : "REJECTED" });
  } else if (decision === "APPROVED") {
    const timeUntilScheduled = post.scheduledAt.getTime() - Date.now();
    const jobId = `post-${postId}-${Date.now()}`;
    const scheduledTimePassed = timeUntilScheduled <= 0;

    // ── Pre-publish hold ────────────────────────────────────────────────────
    // AUTHENTICATED (the default, opts.viaPublicLink falsy): unchanged — the
    // 5-minute buffer applies ONLY when the scheduled time already passed.
    // This branch is byte-identical to the pre-existing behaviour.
    //
    // PUBLIC LINK: the 30-minute hold is a FLOOR, not just a passed-due
    // fallback, so an anonymous approval always leaves a real undo window even
    // when the post was scheduled to publish imminently. A post scheduled
    // FURTHER out than the hold keeps its own later time — the hold only
    // delays, never advances, so a link approval can never make a post publish
    // earlier than the creator scheduled it.
    const viaPublicLink = opts?.viaPublicLink === true;
    let publishDelayMs: number;
    let newScheduledAt: Date | null;
    if (viaPublicLink) {
      publishDelayMs = Math.max(timeUntilScheduled, LINK_APPROVAL_PUBLISH_BUFFER_MS);
      newScheduledAt =
        timeUntilScheduled < LINK_APPROVAL_PUBLISH_BUFFER_MS
          ? new Date(Date.now() + LINK_APPROVAL_PUBLISH_BUFFER_MS)
          : null;
    } else {
      publishDelayMs = scheduledTimePassed
        ? APPROVAL_PUBLISH_BUFFER_MS
        : timeUntilScheduled;
      newScheduledAt = scheduledTimePassed
        ? new Date(Date.now() + APPROVAL_PUBLISH_BUFFER_MS)
        : null;
    }

    // POSTING MAINTENANCE MODE: refuse an APPROVE before the atomic
    // PENDING_APPROVAL → SCHEDULED claim. The post stays PENDING_APPROVAL and
    // fully decidable — nothing is cancelled, rejected or lost — so the brand
    // simply approves again once posting is back on. Every caller surfaces
    // `error` to the user (the approve routes map it to a 4xx `{error}`), so
    // this is a legible refusal, not a silent no-op. REJECT is unaffected.
    //
    // ⚠️ RESTORED IN THE V2 MERGE. The merge took the branch side of this
    // function, which predates the maintenance switch, so a brand approve
    // minted a publish job while posting was paused. Pinned by
    // lib/posting/__tests__/maintenance.test.ts.
    if (isPostingPaused()) {
      return { success: false, error: POSTING_PAUSED_MESSAGE };
    }

    // ⛳ V2 DESTINATION SEAM (spec Q4) — BYPASS SITE 4 of 4, CLOSED.
    //
    // This block minted a `publish-post` job for ANY approved post, without ever
    // consulting `resolvePublishDestination`. A PRO/MAX post that spec Q4 routes
    // to the staff Sheet therefore auto-published the moment a brand approved
    // it, silently — and the worker's handoff lock could not catch it, because
    // this path never wrote `publishHandoff` at all.
    //
    // Resolved BEFORE the claim so the marker rides INSIDE the atomic
    // PENDING_APPROVAL → SCHEDULED write: the row is never observable as
    // SCHEDULED-with-neither-rail, which is the window the recovery sweep would
    // use to drag it onto the publish queue.
    //
    // `hasTargets` is not asked for — see PublishDestinationIntent. `hasVideo`
    // comes from the row we already read.
    //
    // ⛳ ONE PLAN READ FOR BOTH ANSWERS (Codex gpt-5.6, 2026-08, HIGH). The
    // destination and the charge are the same decision seen from two sides, so
    // they are computed from ONE snapshot rather than each reloading the plan.
    // Threading it is what makes "went to the partner" and "paid for the
    // partner" impossible to disagree, even across a mid-approval plan change.
    //
    // ⚠️ AND IT IS ONLY READ WHEN IT CAN CHANGE AN ANSWER. `resolvePublishRouting`
    // returns AUTO_PUBLISH on its FIRST line for any post that did not opt in,
    // and `resolvePublishDestination` returns PUBLISH_QUEUE for any row with no
    // video — so for every other post both the rail and its price are the
    // default no matter what the plan says. Reading it anyway would put a user
    // query (and, below, the whole credit path) on every approval in the product
    // to re-derive a constant.
    const railMatters = Boolean(post.videoId) && post.premiumRail === true;
    // ⛔ A stored boosted row is never released (boosted posting ended
    // 2026-10-21): it must not go out, and never on the creator's own accounts.
    if (railMatters) return { success: false, error: "Boosted posting has ended" };
    const approvalPlan = railMatters ? await loadEffectivePlan(post.userId) : null;
    const railIntent = {
      origin: "BRAND_APPROVAL",
      userId: post.userId,
      hasVideo: Boolean(post.videoId),
      willPublish: true,
      // ⛳ THE RAIL, FROM THE ROW. Since 2026-08-08 the partner rail is a
      // per-post CHOICE and this path holds no `ScheduleIntent`. Omitting it
      // would approve an opted-in post onto the free API rail after the
      // creator paid credits for the partner one.
      premiumRail: post.premiumRail,
      // ⛳ THE CAMPAIGN GATE (2026-08-12) — `resolvePublishDestination`
      // re-derives `campaignBoosted` fresh from this id. Without it a
      // campaign un-boosted between schedule and approval would still be
      // handed off here.
      campaignId: post.campaignId,
      ...(approvalPlan ? { plan: approvalPlan } : {}),
    } as const;

    const handOffToSheet =
      (await resolvePublishDestination(railIntent)) === "EXTERNAL_SHEET";

    // ⛳ AND THIS IS WHERE IT IS PAID FOR.
    //
    // A held post is NOT charged at creation any more — it had no rail then, and
    // `resolvePublishDestination` says exactly that by returning PUBLISH_QUEUE
    // for every `willPublish: false` intent. THIS call is the moment the rail is
    // chosen and persisted, so it is the moment the premium price falls due.
    //
    // BEFORE the claim, deliberately: a refusal throws and the post is left
    // exactly as unpublishable as it already was — still PENDING_APPROVAL, no
    // job, no Sheet row, re-approvable once the creator tops up.
    //
    // It cannot double-charge: `scheduledPostChargeKey` is a function of the post
    // id, so a post that DID pay at creation (an unheld one later sent back for
    // approval) replay-acks here instead of paying twice.
    //
    // `origin` is the SEAM's name, not the row's birth origin, which this handler
    // does not know — the publish seam ignores origin entirely (its docblock,
    // point 1) and it reaches only the ledger memo. `campaignId`/`hasTargets` are
    // likewise supplied only to satisfy `ScheduleIntent`.
    //
    // ⛳ THE `railMatters` GUARD IS NOT AN OPTIMISATION. The seam's own rail gate
    // (`isPremiumRailIntent` → `resolvePublishRouting`) is GUARANTEED to answer
    // "free" for a post that did not opt in — that is the function's first line —
    // so skipping it changes no outcome, it only keeps the credit path off every
    // approval in the product. ⛔ IF THE API RAIL EVER COSTS CREDITS THIS GUARD
    // BECOMES A FREE RAIL: delete it and let the seam decide.
    // ⛳ THE CHARGE AND THE CLAIM COMMIT TOGETHER (2026-08-12).
    //
    // Two things moved into this transaction, and each closes a hole:
    //
    //   · THE PLATFORM COUNT. The charge is priced per platform, and the seam
    //     reads that count itself when the caller has none to give (this path
    //     holds no `ScheduleIntent`). Read outside a transaction it was not
    //     fenced to the delivery: a retarget committing between the count and
    //     the claim meant N platforms handed to the partner at an (N−1)-platform
    //     price. The `FOR UPDATE` below takes the same row lock the retarget
    //     path takes, so one lands entirely before the other.
    //   · THE ROLLBACK. A refusal used to leave the post un-claimed because the
    //     charge ran first; now it leaves it un-claimed because the whole
    //     transaction unwinds. Same guarantee, obtained structurally.
    //
    // `handOffToSheet` — the destination resolved above — is PASSED to the
    // charge rather than re-derived by it. That is what makes "handed to the
    // partner" and "billed for the partner" the same fact: this path and the
    // seam used to each read `Campaign.fulfilment` independently, so a campaign
    // un-boosted in between routed one way and billed the other.
    //
    // ⛳ AND, LIKE THE CHARGE ITSELF, THE TRANSACTION IS SCOPED BY `railMatters`.
    // A post that never opted in cannot be billed, so wrapping EVERY approval in
    // the product in a locked transaction would buy nothing and put a row lock
    // on the hottest path here. Free approvals keep the bare atomic claim they
    // have always used, byte for byte.
    // POSTING MAINTENANCE MODE: refuse an APPROVE before the atomic
    // PENDING_APPROVAL → SCHEDULED claim. The post stays PENDING_APPROVAL and
    // fully decidable — nothing is cancelled, rejected or lost — so the brand
    // simply approves again once posting is back on. Every caller surfaces
    // `error` to the user (the approve routes map it to a 4xx `{error}`), so
    // this is a legible refusal, not a silent no-op. REJECT is unaffected.
    //
    // It sits BEFORE the claim on purpose: refusing after the claim would have
    // already flipped the row to SCHEDULED (and, on the boosted rail, already
    // taken the credit debit). Pinned by lib/posting/__tests__/maintenance.ts.
    if (isPostingPaused()) {
      return { success: false, error: POSTING_PAUSED_MESSAGE };
    }

    // Atomic claim: only the winner transitions PENDING_APPROVAL → SCHEDULED.
    // rejectionReason is cleared so feedback from a PREVIOUS reject → re-queue
    // cycle can't linger on a now-approved post.
    const claimPost = (db: Pick<typeof prisma, "scheduledPost">, deferTransport = false) =>
      db.scheduledPost.updateMany({
        // ⛳ THE VIDEO IS PINNED — see the anchor note on `data` below. Strictly
        // stronger than a status-only claim: a cut swapped between the read
        // above and this write makes the claim match 0 rows, so the approval is
        // REFUSED rather than releasing (and anchoring) a video the brand never
        // saw. Mirrors lib/review-link/actions.ts's stamp precondition.
        where: {
          id: postId, status: "PENDING_APPROVAL", publishTransport: null, videoId: post.videoId,
          creativePhase: post.creativePhase,
          editedVideoId: post.editedVideoId,
          editClaimDueAt: post.editClaimDueAt,
          editDeliveryDueAt: post.editDeliveryDueAt,
          ...NO_OPEN_PAID_EDIT_REQUEST_WHERE,
        },
        data: {
          status: "SCHEDULED",
          rejectionReason: null,
          // ⛳ WHICH CUT THIS DECISION WAS ABOUT, in the SAME atomic statement.
          // Without it the row leaves here SCHEDULED, with a live publishJobId
          // and a NULL anchor — and NULL is what defeats every guard that stops
          // an unreviewed cut from publishing: `supersedesPriorDecision` (PATCH
          // /api/posts/[id]) re-holds only when this is non-null, and G3
          // (lib/posts/edit-gates.ts) blocks only when it names a DIFFERENT
          // video. The creator could swap the video afterwards and the original
          // delayed job published a cut no reviewer had ever seen.
          //
          // NOT `reviewDecidedVia` / `reviewDecidedAt`. Those two are the PUBLIC
          // LINK's provenance: the link path stamps them BEFORE calling this
          // handler and rolls them back keyed on the exact `reviewDecidedAt` it
          // wrote (lib/review-link/actions.ts), so overwriting either from here
          // would strand a PUBLIC_LINK stamp on a failed decision — the
          // confidentiality bug that rollback exists to prevent. The schema's
          // own contract is that `reviewDecidedVia` is NULL for an
          // authenticated decision. Only the anchor is missing, so only the
          // anchor is added.
          reviewDecidedVideoId: post.videoId,
          ...(newScheduledAt ? { scheduledAt: newScheduledAt } : {}),
          ...(deferTransport ? {} : handOffToSheet ? SHEET_HANDOFF_CLAIM_DATA : { publishJobId: jobId }),
        },
      });
    const claim = await (railMatters
      ? prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${post.userId} FOR UPDATE`;
          if (post.campaignId) await tx.$queryRaw`SELECT "id" FROM "Campaign" WHERE "id" = ${post.campaignId} FOR UPDATE`;
          await tx.$queryRaw`SELECT "id" FROM "ScheduledPost" WHERE "id" = ${postId} FOR UPDATE`;
          const currentOwner = await tx.scheduledPost.findUnique({ where: { id: postId }, select: { publishTransport: true, premiumRail: true, targets: { where: explicitSwelloIntentWhere, select: { swelloUseAccountDefaults: true, igFacebookCrosspost: true }, take: 1 } } });
          if (!currentOwner) throw new ApprovalClaimLostError();
          if (!isLegacyPublishTransport(currentOwner)) throw new ApprovalTransportRefusal();
          // ⛔ BOOSTED POSTING HAS ENDED (owner 2026-10-21). A stored boosted row
          // or explicit Swello intent is refused, never selected for Swello and
          // never released onto the creator's own accounts.
          if (currentOwner.premiumRail || currentOwner.targets?.some(hasExplicitSwelloIntent)) throw new ApprovalTransportRefusal();
          await recordScheduledPostPublishable(
            {
              ...railIntent,
              origin: "CREATOR_API",
              campaignId: post.campaignId,
              hasTargets: true,
              tx,
            },
            postId,
            handOffToSheet ? "EXTERNAL_SHEET" : "PUBLISH_QUEUE",
          );
          const claimed = await claimPost(tx);
          // ⛳ THE CLAIM MUST DECIDE THE CHARGE, NOT FOLLOW IT.
          // `updateMany` matching zero rows is NOT an error, so without this
          // throw the transaction COMMITS the debit above and then reports
          // "already SCHEDULED" — the creator pays for a post nobody released.
          // Reachable two ways: a concurrent approval that won the FOR UPDATE
          // lock first, and an approval arriving for a post that had already
          // left PENDING_APPROVAL (rejected, cancelled, approved elsewhere).
          // Throwing rolls the debit back with the claim — the same rule the
          // release-from-hold seam follows: a refusal leaves no charge behind.
          if (claimed.count === 0) throw new ApprovalClaimLostError();
          return { count: claimed.count, refusal: null as null | string };
        })
      : claimPost(prisma).then((claimed) => ({
          count: claimed.count,
          refusal: null as null | string,
        }))
    )
      .catch((err: unknown) => {
        // The claim lost its race (or the post was no longer pending). The
        // debit rolled back with it; fall through to the same "already X"
        // answer an unclaimed post has always produced.
        if (err instanceof ApprovalTransportRefusal) return { count: 0, refusal: TRANSPORT_DECISION_REFUSAL };
        if (err instanceof ApprovalClaimLostError) {
          return { count: 0, refusal: null as null | string };
        }
        if (isScheduleCreditsRefusedError(err)) {
          // The creator's balance, not the brand's problem — but the brand is who
          // is looking at the button, so they get the sentence that says why the
          // approval did not take and that it can be retried.
          console.warn(
            `[messaging] approval of ${postId} refused for credits (${err.reason}); post stays PENDING_APPROVAL`,
          );
          return { count: 0, refusal: err.message };
        }
        throw err;
      });

    if (claim.refusal) return { success: false, error: claim.refusal };

    if (claim.count === 0) {
      const fresh = await prisma.scheduledPost.findUnique({
        where: { id: postId },
        select: { status: true, publishTransport: true },
      });
      return {
        success: false,
        error: fresh && !isLegacyPublishTransport(fresh) ? TRANSPORT_DECISION_REFUSAL : `Post is already ${fresh?.status ?? "not pending approval"}`,
      };
    }

    // Winner only: enqueue exactly once. A passed-due post gets the 5-min
    // buffer (never a negative delay).
    //
    // SECURITY/RELIABILITY (Codex F3): the claim already flipped the row to
    // SCHEDULED + stored publishJobId. If postQueue.add throws (Redis down,
    // transient enqueue failure), the post would be left SCHEDULED with a
    // publishJobId that has NO backing BullMQ job — and the brand could never
    // retry approve (a second /approve 409s because status !== PENDING_APPROVAL,
    // and the worker has nothing to pick up → the post is STUCK, never
    // published). Wrap the enqueue: on failure, atomically roll the row back to
    // PENDING_APPROVAL and clear publishJobId so the brand can simply retry
    // approve. The happy path stays atomic — the row is only released once, and
    // only AFTER the job is safely enqueued.
    if (handOffToSheet) {
      // The row is already marked and jobless; put it in front of staff.
      //
      // ⛔ NO ROLLBACK ON FAILURE, and that is deliberate — the exact opposite
      // of the enqueue branch below. Rolling back to PENDING_APPROVAL here
      // would be unsound: a failed `values:append` is not proof that nothing was
      // appended, so a re-approve could append a SECOND row for a post staff are
      // already holding, and a human would post it twice. The marked-but-unwritten
      // row is instead owned by `recoverPendingSheetHandoffs`
      // (lib/sheets/handoff-recovery.ts), which retries idempotently and alerts
      // on what it cannot place. The approval itself DID commit, so this returns
      // success.
      const written = await writeScheduledPostToHandoffSheet(postId);
      if (!written.ok) {
        console.error(
          `[messaging] staff-Sheet handoff failed for approved post ${postId} ` +
            `(${written.kind}): ${written.error} — row stays SHEET_PENDING; the ` +
            `handoff recovery sweep owns it from here.`,
        );
      }
    } else {
      try {
        await postQueue.add(
          "publish-post",
          { scheduledPostId: postId } satisfies PublishJobData,
          { delay: publishDelayMs, jobId },
        );
      } catch (err) {
        // Roll back ONLY the row we just claimed (guard on the jobId we minted so
        // we never clobber a concurrent winner — there is none here since the
        // claim was atomic, but the guard keeps the reset strictly scoped).
        await prisma.scheduledPost.updateMany({
          where: { id: postId, status: "SCHEDULED", publishJobId: jobId, publishTransport: null },
          data: { status: "PENDING_APPROVAL", publishJobId: null },
        });
        console.error(
          `[messaging] enqueue failed for ${postId}; reset to PENDING_APPROVAL (retryable):`,
          err,
        );
        return {
          success: false,
          error: "Failed to schedule the post for publishing. Please retry.",
        };
      }
    }

    await prisma.postTarget.updateMany({
      where: { scheduledPostId: postId, status: "PENDING_APPROVAL", scheduledPost: { publishTransport: null } },
      data: { status: "SCHEDULED" },
    });

    publishPostEvent(postId, { status: "SCHEDULED" });
  } else {
    // (A held Boosted post at Swello was decided above; this is the legacy row.)
    // Reason rides INSIDE the atomic claim: only the winner writes it, and a
    // losing concurrent rejecter (claim count 0) can never overwrite it. A
    // reasonless reject explicitly nulls it so a stale reason from a previous
    // cycle never masquerades as this decision's feedback.
    const claim = await prisma.scheduledPost.updateMany({
      // `videoId` pinned, and the anchor stamped, for the same two reasons as
      // the APPROVED claim above — here it is what makes "Resubmit for review"
      // refusable. Owner 2026-07-31: "I just hit resubmit without doing
      // anything and it worked". `resubmitGateFor` compares the attached video
      // against this column; a NULL anchor made that comparison vacuous and let
      // the identical denied cut go straight back into the reviewer's queue.
      where: { id: postId, status: "PENDING_APPROVAL", publishTransport: null, videoId: post.videoId },
      data: {
        status: "REJECTED",
        rejectionReason: reason,
        reviewDecidedVideoId: post.videoId,
      },
    });

    if (claim.count === 0) {
      const fresh = await prisma.scheduledPost.findUnique({
        where: { id: postId },
        select: { status: true, publishTransport: true },
      });
      return {
        success: false,
        error: fresh && !isLegacyPublishTransport(fresh) ? TRANSPORT_DECISION_REFUSAL : `Post is already ${fresh?.status ?? "not pending approval"}`,
      };
    }

    await prisma.postTarget.updateMany({
      where: { scheduledPostId: postId, status: "PENDING_APPROVAL", scheduledPost: { publishTransport: null } },
      data: { status: "REJECTED" },
    });

    publishPostEvent(postId, { status: "REJECTED" });
  }

  // Below runs ONLY for the winner of the atomic claim.

  // Stamp the pending ApprovalRecord(s) with the decision (best-effort — an
  // on-site approval may have no Discord/Slack record at all).
  //
  // ON-SITE (platform === null): stamp EVERY pending record for the post, no
  // matter which platform created it. The on-site brand decided the post as a
  // whole, so a record for a channel the brand DIDN'T click in (e.g. a SLACK
  // record while the brand approved in-app) must still be marked decided — it
  // can never be acted on again. Leaving it PENDING would strand it forever.
  //
  // Platform-scoped (DISCORD/SLACK webhook): stamp only that platform's pending
  // record; the other platforms are independently updated by updateAllApproval-
  // Messages and their own webhook stamps if/when they fire.
  const decidedAt = new Date();
  const decisionStamp = {
    status: decision,
    decidedBy,
    decidedByName,
    decidedAt,
  };
  await prisma.approvalRecord.updateMany({
    where: {
      scheduledPostId: postId,
      scheduledPost: { publishTransport: heldAtSwello ? { in: ["SWELLO_PENDING", "SWELLO"] } : null },
      status: "PENDING",
      ...(platform ? { platform } : {}),
    },
    data: decisionStamp,
  });

  // Email the creator about the decision — winner-only, so exactly once per
  // transition (a double click / replayed webhook loses the claim above and
  // never reaches this). Best-effort: enqueueing into the outbox can fail
  // (DB hiccup) but the DECISION itself already happened and must stand —
  // log and continue. Actual delivery is the outbox worker's job.
  try {
    await sendApprovalDecisionEmail({
      postId,
      decision,
      reason,
      decidedByName,
      automatic: opts?.automatic ?? false,
      decidedAt,
    });
  } catch (err) {
    console.error(
      `[messaging] failed to enqueue ${decision} decision email for post ${postId} (decision still applied):`,
      err,
    );
  }

  // Edit every platform message for this post (clear buttons, append decision
  // + the quoted reject reason when present).
  await updateAllApprovalMessages(postId, decision, decidedByName, reason);

  // Shared community feedback (winner-only, REASONED rejects only). When the
  // brand configured a shared feedback channel on its messaging connection,
  // mirror the feedback there as a learning resource for every creator on the
  // campaign. Best-effort by contract: postSharedRejectionFeedback NEVER
  // throws — a send failure is logged inside it and can never affect the
  // decision that already happened. A reasonless reject posts nothing.
  if (decision === "REJECTED" && reason) {
    await postSharedRejectionFeedback(postId, reason);
  }

  return { success: true, ...boostedOutcome };
}

/** Decide a HELD Boosted post (SWELLO / SWELLO_PENDING), locally only. */
async function decideHeldSwelloPost(
  post: { id: string; userId: string; campaignId: string | null; videoId: string | null; creativePhase: string; editedVideoId: string | null; editClaimDueAt: Date | null; editDeliveryDueAt: Date | null },
  decision: "APPROVED" | "REJECTED",
  reason: string | null,
): Promise<DecisionResult> {
  // ⛔ BOOSTED POSTING HAS ENDED (owner 2026-10-21: "turn off boosted posting
  // across the board for everyone, swello is disconinuiign services"). A held
  // Swello post is never released or sent again, and Swello is never called:
  //   APPROVE  refused, so it can never go out (nor to the creator's own accounts);
  //   DENY     recorded locally; the row keeps its transport, so it stays fenced.
  const postId = post.id;
  if (decision === "APPROVED") return { success: false, error: "Boosted posting has ended" };
  const denied = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "ScheduledPost" WHERE "id" = ${postId} FOR UPDATE`;
    const claimed = await tx.scheduledPost.updateMany({
      where: { id: postId, status: "PENDING_APPROVAL", publishTransport: { in: ["SWELLO", SWELLO_PENDING_TRANSPORT] }, videoId: post.videoId },
      data: { status: "REJECTED", rejectionReason: reason, reviewDecidedVideoId: post.videoId },
    });
    if (claimed.count !== 1) return false;
    await tx.postTarget.updateMany({ where: { scheduledPostId: postId, status: "PENDING_APPROVAL" }, data: { status: "REJECTED" } });
    return true;
  });
  if (denied) return { success: true };
  const fresh = await prisma.scheduledPost.findUnique({ where: { id: postId }, select: { status: true } });
  return { success: false, error: `Post is already ${fresh?.status ?? "not pending approval"}` };
}

/**
 * Edit all Discord/Slack messages for a post after a decision. Best-effort —
 * a disconnected/rotated token or a still-stubbed provider never blocks the
 * decision; each platform edit is independently try/caught.
 */
async function updateAllApprovalMessages(
  postId: string,
  status: "APPROVED" | "REJECTED",
  decidedByName: string,
  reason: string | null = null,
): Promise<void> {
  const records = await prisma.approvalRecord.findMany({
    where: { scheduledPostId: postId },
  });
  if (records.length === 0) return;

  const post = await prisma.scheduledPost.findUnique({
    where: { id: postId },
    select: { campaignId: true },
  });

  let integrations: Awaited<
    ReturnType<typeof prisma.campaignMessaging.findMany>
  > = [];
  if (post?.campaignId) {
    const sourceId =
      (await resolveMessagingSourceCampaignId(post.campaignId)) ??
      post.campaignId;
    integrations = await prisma.campaignMessaging.findMany({
      where: { campaignId: sourceId },
    });
  }

  for (const record of records) {
    try {
      if (record.platform === "DISCORD") {
        const integration = integrations.find(
          (i) => i.platform === "DISCORD" && i.botAccessToken,
        );
        if (integration?.botAccessToken) {
          await discord.updateApprovalMessage(
            decrypt(integration.botAccessToken),
            record.channelId,
            record.messageId,
            status,
            decidedByName,
            reason,
          );
        }
      }
      if (record.platform === "SLACK") {
        const integration = integrations.find(
          (i) => i.platform === "SLACK" && i.slackBotToken,
        );
        if (integration?.slackBotToken) {
          await slack.updateApprovalMessage(
            decrypt(integration.slackBotToken),
            record.channelId,
            record.messageId,
            status,
            decidedByName,
            reason,
          );
        }
      }
    } catch (err) {
      console.error(
        `[messaging] Failed to update ${record.platform} message:`,
        err,
      );
    }
  }
}

// ─── Slack reject-reason modal ───────────────────────────────────────────────

export interface OpenSlackRejectModalResult {
  /** True when views.open succeeded — the modal is on screen. */
  readonly opened: boolean;
  /** Why it didn't open (already decided / not connected / API failure). */
  readonly error?: string;
}

/**
 * Open the Slack reject-reason modal for a held post. Resolves the brand's
 * Slack bot token (AES-256-GCM — decrypted via lib/encrypt) off the post's
 * messaging-source campaign and calls views.open with the button's trigger_id
 * (Slack expires it 3 s after the click — call this FIRST, before anything
 * slow).
 *
 * `originChannelId` (the channel the Reject button was clicked in) is stored
 * in the modal's private_metadata so the view_submission — which carries no
 * channel of its own — can still be channel-bound by handleApprovalDecision.
 *
 * NEVER throws. Any failure (post already decided, Slack not connected,
 * undecryptable token, expired trigger_id, API error) returns
 * `{ opened: false }` so the webhook route can FALL BACK to the pre-modal
 * behavior — an immediate reasonless rejection — and a Reject click never
 * silently does nothing.
 */
export async function openSlackRejectModal(
  postId: string,
  triggerId: string | undefined,
  originChannelId: string | undefined,
): Promise<OpenSlackRejectModalResult> {
  try {
    if (!triggerId) {
      return { opened: false, error: "interaction carried no trigger_id" };
    }

    const post = await prisma.scheduledPost.findUnique({
      where: { id: postId },
      select: { id: true, status: true, campaignId: true },
    });
    if (!post) return { opened: false, error: "Post not found" };
    if (post.status !== "PENDING_APPROVAL") {
      return { opened: false, error: `Post is already ${post.status}` };
    }
    if (!post.campaignId) {
      return { opened: false, error: "Post has no campaign" };
    }

    const sourceId =
      (await resolveMessagingSourceCampaignId(post.campaignId)) ??
      post.campaignId;
    const integration = await prisma.campaignMessaging.findUnique({
      where: {
        campaignId_platform: { campaignId: sourceId, platform: "SLACK" },
      },
      select: { slackBotToken: true },
    });
    if (!integration?.slackBotToken) {
      return { opened: false, error: "Slack is not connected for this campaign" };
    }

    const botToken = decrypt(integration.slackBotToken);
    await slack.openRejectReasonModal(botToken, triggerId, {
      postId,
      ...(originChannelId ? { channelId: originChannelId } : {}),
    });
    return { opened: true };
  } catch (err) {
    return {
      opened: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
import { explicitSwelloIntentWhere, hasExplicitSwelloIntent } from "@/lib/swello/instagram-settings";
