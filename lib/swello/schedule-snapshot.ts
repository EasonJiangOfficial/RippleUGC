import { Prisma } from "@prisma/client";
import { CREDIT_EFFECTIVE_PLAN_SELECT, loadEffectivePlan } from "@/lib/credits/effective-plan";
import { unpaidTrialOverAt } from "@/lib/trial-gate";
import { isExternalHandoffPlan } from "@/lib/plan/publish-routing";
import { loadBoostedDealCoverage } from "@/lib/plan/boosted-coverage";
import { isApprovalVideoReady } from "@/lib/posts/approval-ready";
import { evaluateEditGates, editGateRequestsForPost, EDIT_GATE_REQUEST_SELECT } from "@/lib/posts/edit-gates";
import { EDIT_HOLD_REQUEST_SELECT } from "@/lib/posts/editor-hold";
import { lockSwelloOperationScopeInTx } from "./operation-journal";
import { tikTokSoundUrlSchema } from "./tiktok-sound-settings";
import { resolveYouTubeTitle } from "@/lib/planner/youtube-title";
import { isPostVideoOwner } from "./post-video-owner";
import { isRefusedTrialReelSchedule } from "./errors";

export class SwelloScheduleRefusal extends Error {
  constructor(readonly reason: "INVALID_INPUT" | "SCOPE_CHANGED" | "POST_NOT_READY" | "PLAN_INELIGIBLE" | "BOOSTED_DEAL_UNPAID" | "BOOSTED_BEYOND_TRIAL" | "VIDEO_NOT_READY" | "TARGET_NOT_READY" | "UNSUPPORTED_FACEBOOK" | "UNSUPPORTED_SETTINGS") {
    super(`Swello schedule refused: ${reason}`);
  }
}
export const SWELLO_SOURCE_KIND = "ripple-swello-source-v2";

const refuse = (reason: SwelloScheduleRefusal["reason"]): never => { throw new SwelloScheduleRefusal(reason); };
const HELD_OR_SCHEDULED = new Set(["SCHEDULED", "PENDING_APPROVAL"]);

/** Internal immutable source snapshot, NOT a provider payload or authorization
 * to dispatch. No transport, signing, debit or journal writes happen here.
 * The caller must use this same transaction for a future atomic debit + intent.
 * Re-read readiness before later dispatch; a snapshot never grants future access. */
export async function buildSwelloScheduleSnapshotInTx(
  tx: Prisma.TransactionClient,
  /** `revision`: the group being authorized. Omitted (a claim), the newest. */
  input: { userId: string; scheduledPostId: string; revision?: number },
  now = new Date(),
) {
  if (!input.userId || !input.scheduledPostId || !Number.isFinite(now.getTime())) return refuse("INVALID_INPUT");
  const initial = await tx.scheduledPost.findUnique({ where: { id: input.scheduledPostId }, select: { userId: true, campaignId: true } });
  if (!initial || initial.userId !== input.userId || !initial.campaignId) return refuse("SCOPE_CHANGED");
  await tx.$queryRaw`SELECT id FROM "User" WHERE id=${input.userId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${initial.campaignId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${input.scheduledPostId} FOR UPDATE`;
  const post = await tx.scheduledPost.findUnique({ where: { id: input.scheduledPostId } });
  if (!post || post.userId !== input.userId || post.campaignId !== initial.campaignId) return refuse("SCOPE_CHANGED");
  // A held (PENDING_APPROVAL) post is scheduled with Swello too: approval is the
  // posting gate, never the send (owner, 2026-10-16, spec §2.1).
  if (!post.premiumRail || !HELD_OR_SCHEDULED.has(post.status) || post.publishHandoff || post.publishJobId || post.scheduledAt <= now) return refuse("POST_NOT_READY");
  // Match the creator API's boosted scheduling rule, evaluated against the
  // locked current user at the intended posting time, not just today's plan.
  const user = await tx.user.findUnique({ where: { id: input.userId }, select: { ...CREDIT_EFFECTIVE_PLAN_SELECT, adminRole: true } });
  if (!user) return refuse("SCOPE_CHANGED");
  const plan = await loadEffectivePlan(input.userId, tx, now);
  if (!plan || !isExternalHandoffPlan(plan)) return refuse("PLAN_INELIGIBLE");
  // ⛳ PER-DEAL COVERAGE, NOT JUST THE TIER (owner, 2026-10-19). A PRO/MAX plan
  // is not enough: the deal must be one of the plan's included deals or a paid
  // one whose renewal went through, inside the ceiling. Every send path
  // (authorization, dispatcher claim, recovery, Drive retry, reschedule,
  // remote edit) builds this snapshot, so this is the one choke point: a post
  // not yet at Swello never goes out on an uncovered deal. The plan reason
  // keeps PLAN_INELIGIBLE; an unpaid renewal has its own code and sentence
  // (its way out is a top-up, not an upgrade).
  const coverage = await loadBoostedDealCoverage(post.campaignId, now, tx);
  if (!coverage.covered) return refuse(coverage.reason === "UNPAID" ? "BOOSTED_DEAL_UNPAID" : "PLAN_INELIGIBLE");
  if (user.adminRole !== "ADMIN" && unpaidTrialOverAt(user, post.scheduledAt)) return refuse("BOOSTED_BEYOND_TRIAL");

  // Parent row locks block concurrent child insertion through foreign keys;
  // explicit child locks also pin existing targets and active editor requests.
  await tx.$queryRaw`SELECT id FROM "PostTarget" WHERE "scheduledPostId"=${post.id} ORDER BY id FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "EditRequest" WHERE "scheduledPostId"=${post.id} ORDER BY id FOR UPDATE`;
  const requests = await tx.editRequest.findMany({ where: { scheduledPostId: post.id }, select: { ...EDIT_HOLD_REQUEST_SELECT, ...EDIT_GATE_REQUEST_SELECT }, orderBy: { id: "asc" } });
  const batchEditRequest = post.batchEditRequestId
    ? await tx.editRequest.findUnique({ where: { id: post.batchEditRequestId }, select: { ...EDIT_HOLD_REQUEST_SELECT, ...EDIT_GATE_REQUEST_SELECT } })
    : null;
  if (!isApprovalVideoReady({ ...post, plannedEditRequests: requests, batchEditRequest }) ||
      !evaluateEditGates(post, editGateRequestsForPost({ plannedEditRequests: requests, batchEditRequest }), { now: now.getTime() }).mayPublish) return refuse("VIDEO_NOT_READY");
  await tx.$queryRaw`SELECT id FROM "Video" WHERE id=${post.videoId!} FOR UPDATE`;
  const video = await tx.video.findUnique({ where: { id: post.videoId! } });
  if (!video || !isPostVideoOwner(video, post, input.userId) || video.clipsDeletedAt || !video.storagePath || video.sizeBytes <= BigInt(0) || !video.mimeType.startsWith("video/")) return refuse("VIDEO_NOT_READY");
  // Covers and Trial Reels are disabled for Boosted; ignore retained native
  // preferences. Still refuse other requested features Swello cannot honor.
  if (post.firstComment) return refuse("UNSUPPORTED_SETTINGS");
  const targets = await tx.postTarget.findMany({ where: { scheduledPostId: post.id }, include: { connectedAccount: { select: { platform: true } } }, orderBy: { id: "asc" } });
  if (!targets.length) return refuse("TARGET_NOT_READY");
  if (targets.some(t => t.connectedAccount.platform === "FACEBOOK")) return refuse("UNSUPPORTED_FACEBOOK");
  // Trial reels only: this revision's schedule rows, read so a refused trial
  // reel strands no sibling (D6). Never read for any other post, so nothing
  // else about the snapshot (or its hash) changes.
  const trialReels = targets.some(t => t.swelloTrialReel === true);
  const schedules = trialReels ? await tx.swelloOperation.findMany({ where: { scheduledPostId: post.id, action: "SCHEDULE" }, select: { accountMappingId: true, revision: true, action: true, state: true, refusalCode: true, remoteContentId: true, remotePostId: true, firstAttemptAt: true } }) : [];
  const revision = input.revision ?? Math.max(0, ...schedules.map(op => op.revision));
  const snapshots = [];
  for (const target of targets) {
    const platform = target.connectedAccount.platform;
    const trialReel = platform === "INSTAGRAM" && target.swelloTrialReel === true;
    // Targets move with their post: all held, or all scheduled. A trial reel
    // refused with nothing sent is FAILED but stays in the source (checked
    // against its own refused row below), so its siblings still send.
    if (target.providerPostId || target.platformPostId || target.publishedAt || (target.status !== post.status && !(trialReel && target.status === "FAILED"))) return refuse("TARGET_NOT_READY");
    if (platform !== "INSTAGRAM" && target.igTrialReelType) return refuse("UNSUPPORTED_SETTINGS");
    if (platform !== "INSTAGRAM" && target.swelloTrialReel != null) return refuse("UNSUPPORTED_SETTINGS");
    const swelloTikTok = platform === "TIKTOK" && target.swelloUseAccountDefaults === true;
    if (target.tiktokSoundUrl != null && (!swelloTikTok || !tikTokSoundUrlSchema.safeParse(target.tiktokSoundUrl).success)) return refuse("UNSUPPORTED_SETTINGS");
    const swelloYouTube = platform === "YOUTUBE" && target.swelloUseAccountDefaults === true;
    const swelloInstagram = platform === "INSTAGRAM" && typeof target.igFacebookCrosspost === "boolean";
    if (typeof target.igFacebookCrosspost === "boolean" && !swelloInstagram) return refuse("UNSUPPORTED_SETTINGS");
    if (swelloYouTube && target.youtubeTitle != null && target.youtubeTitle.length > 100) return refuse("UNSUPPORTED_SETTINGS");
    // A blank boosted title follows the caption (else the filename). This case
    // was refused before, so no existing stamp contains it and every hash holds.
    const title = swelloYouTube
      ? (target.youtubeTitle?.trim() ? target.youtubeTitle : resolveYouTubeTitle({ caption: post.description, videoName: video.filename }) || "Untitled")
      : platform === "YOUTUBE" && target.youtubeTitle !== null ? target.youtubeTitle : undefined;
    // Only explicit consent supersedes saved native interaction/privacy choices.
    // Commercial disclosure requirements are never discarded by this mode.
    // Snapchat (Spotlight, free) takes no settings at all (D1/D2).
    if ((!swelloTikTok && !["INSTAGRAM", "YOUTUBE", "SNAPCHAT"].includes(platform)) || (target.swelloUseAccountDefaults === true && !swelloTikTok && !swelloYouTube) || (!swelloTikTok && (target.tiktokAllowComment || target.tiktokAllowDuet || target.tiktokAllowStitch)) || target.tiktokIsBrandOrganic || target.tiktokIsBrandedContent || (!swelloYouTube && target.youtubeCategoryId)) return refuse("UNSUPPORTED_SETTINGS");
    // Public privacy and not-for-kids are fixed on Swello. They need no wire
    // fields, but an explicit conflicting choice must never be discarded.
    if (!swelloTikTok && target.tiktokPrivacyLevel !== null) return refuse("UNSUPPORTED_SETTINGS");
    if ((target.youtubeTitle !== null || target.youtubePrivacy !== null || target.youtubeMadeForKids !== null) && platform !== "YOUTUBE") return refuse("UNSUPPORTED_SETTINGS");
    if ((!swelloYouTube && target.youtubePrivacy !== null && target.youtubePrivacy !== "public") || target.youtubeMadeForKids === true || (swelloYouTube && target.youtubeMadeForKids !== false)) return refuse("UNSUPPORTED_SETTINGS");
    const mapping = await tx.swelloAccountMapping.findUnique({ where: { connectedAccountId: target.connectedAccountId }, select: { id: true } });
    if (!mapping) return refuse("TARGET_NOT_READY");
    const current = await lockSwelloOperationScopeInTx(tx, post.id, mapping.id, input.userId);
    if (current.platform !== target.connectedAccount.platform) return refuse("SCOPE_CHANGED");
    // A Facebook stamp (often the deal default) must not block the Instagram
    // post when the Page link drops before authorization: degrade this target
    // to Instagram-only. Derived from locked reads only, so a claim-time rebuild
    // reaches the same hash; the wire and billing both read facebookCrosspost.
    const facebookDowngraded = swelloInstagram && target.igFacebookCrosspost === true && current.facebookLinked !== true;
    // Trial reel (D5/D6/D8). With no row in this revision yet (authorizing it),
    // the LOCKED mapping decides: not eligible marks it refused (priced 0,
    // refused before any send, never downgraded to a grid reel). Once rows
    // exist, they decide, whatever eligibility reads now, so every rebuild of
    // the paid source hashes the same: a live target is sent as a trial reel
    // (Swello has the last word), a FAILED one only with its own refused row.
    const rows = trialReel ? schedules.filter(op => op.revision === revision && op.accountMappingId === current.id) : [];
    const refusedRow = rows.find(isRefusedTrialReelSchedule);
    if (trialReel && target.status === "FAILED" && !refusedRow) return refuse("TARGET_NOT_READY");
    const trialReelRefused = trialReel && (rows.length ? !!refusedRow && !refusedRow.firstAttemptAt : current.trialReelEligible !== true);
    snapshots.push(Object.freeze({ targetId: target.id, connectedAccountId: target.connectedAccountId, accountMappingId: current.id, remoteAccountId: current.remoteAccountId, platform: current.platform, ...(swelloInstagram ? { facebookCrosspost: target.igFacebookCrosspost! && !facebookDowngraded } : {}), ...(facebookDowngraded ? { facebookDowngraded: true as const } : {}), ...(trialReel ? { trialReel: true as const } : {}), ...(trialReelRefused ? { trialReelRefused: true as const } : {}), ...(swelloTikTok || swelloYouTube ? { swelloUseAccountDefaults: true } : {}), ...(swelloTikTok && target.tiktokSoundUrl != null ? { soundUrl: target.tiktokSoundUrl } : {}), ...(title !== undefined ? { title } : {}) }));
  }
  return Object.freeze({
    // Canonical publishing facts, not the row's generic edit clock. Link mint/
    // rotation, planner order, and display-only edits must not revoke a paid
    // intent. All readiness gates above still run on every locked read, including
    // the editor holds (job clocks, open requests, an unaccepted cut). creativePhase
    // is a planner label (owner, 2026-10-13) and is neither a gate nor a source fact.
    kind: SWELLO_SOURCE_KIND,
    userId: input.userId, scheduledPostId: post.id, campaignId: post.campaignId,
    effectivePlan: plan, scheduledAt: post.scheduledAt.toISOString(),
    description: post.description, hashtags: post.hashtags,
    // NO approval facts. Approval is the posting gate, not a Swello source fact:
    // approving, denying or toggling "Require approval" must never revoke a
    // paid intent or a pending confirmation (spec §2.2/§2.8). Removed
    // 2026-10-16; a stamp minted before then rebuilds to a different hash, so
    // an unsent INTENT of that era is settled at its lead time like any other.
    editing: Object.freeze({
      editedVideoId: post.editedVideoId,
      editClaimDueAt: post.editClaimDueAt?.toISOString() ?? null,
      editDeliveryDueAt: post.editDeliveryDueAt?.toISOString() ?? null,
      requests: Object.freeze(requests.map(request => Object.freeze({ id: request.id, status: request.status, autoEdit: request.autoEdit }))),
    }),
    video: Object.freeze({ id: video.id, storagePath: video.storagePath, sizeBytes: video.sizeBytes.toString(), mimeType: video.mimeType }),
    targets: Object.freeze(snapshots),
  });
}
