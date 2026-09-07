import { Prisma } from "@prisma/client";
import { loadEffectivePlan } from "@/lib/credits/effective-plan";
import { isExternalHandoffPlan } from "@/lib/plan/publish-routing";
import { isApprovalVideoReady } from "@/lib/posts/approval-ready";
import { evaluateEditGates, EDIT_GATE_REQUEST_SELECT } from "@/lib/posts/edit-gates";
import { EDIT_HOLD_REQUEST_SELECT } from "@/lib/posts/editor-hold";
import { lockSwelloOperationScopeInTx } from "./operation-journal";

export class SwelloScheduleRefusal extends Error {
  constructor(readonly reason: "INVALID_INPUT" | "SCOPE_CHANGED" | "POST_NOT_READY" | "PLAN_INELIGIBLE" | "VIDEO_NOT_READY" | "TARGET_NOT_READY" | "UNSUPPORTED_FACEBOOK" | "UNSUPPORTED_SETTINGS") {
    super(`Swello schedule refused: ${reason}`);
  }
}
const refuse = (reason: SwelloScheduleRefusal["reason"]): never => { throw new SwelloScheduleRefusal(reason); };

/** Internal immutable source snapshot, NOT a provider payload or authorization
 * to dispatch. No transport, signing, debit or journal writes happen here.
 * The caller must use this same transaction for a future atomic debit + intent.
 * Re-read readiness before later dispatch; a snapshot never grants future access. */
export async function buildSwelloScheduleSnapshotInTx(
  tx: Prisma.TransactionClient,
  input: { userId: string; scheduledPostId: string },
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
  if (!post.premiumRail || post.status !== "SCHEDULED" || post.publishHandoff || post.publishJobId || post.scheduledAt <= now) return refuse("POST_NOT_READY");
  const plan = await loadEffectivePlan(input.userId, tx, now);
  if (!plan || !isExternalHandoffPlan(plan)) return refuse("PLAN_INELIGIBLE");

  // Parent row locks block concurrent child insertion through foreign keys;
  // explicit child locks also pin existing targets and active editor requests.
  await tx.$queryRaw`SELECT id FROM "PostTarget" WHERE "scheduledPostId"=${post.id} ORDER BY id FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "EditRequest" WHERE "scheduledPostId"=${post.id} ORDER BY id FOR UPDATE`;
  const requests = await tx.editRequest.findMany({ where: { scheduledPostId: post.id }, select: { ...EDIT_HOLD_REQUEST_SELECT, ...EDIT_GATE_REQUEST_SELECT } });
  if (!isApprovalVideoReady({ ...post, plannedEditRequests: requests }) || !evaluateEditGates(post, requests, { now: now.getTime() }).mayPublish) return refuse("VIDEO_NOT_READY");
  await tx.$queryRaw`SELECT id FROM "Video" WHERE id=${post.videoId!} FOR UPDATE`;
  const video = await tx.video.findUnique({ where: { id: post.videoId! } });
  if (!video || video.userId !== input.userId || video.clipsDeletedAt || !video.storagePath || video.sizeBytes <= BigInt(0) || !video.mimeType.startsWith("video/")) return refuse("VIDEO_NOT_READY");
  // No verified wire fields yet for covers, comments or platform-specific
  // privacy/disclosures. Never silently discard a creator's settings.
  if (post.firstComment || video.coverImagePath || video.coverFrameMs !== null || video.coverCrop !== null) return refuse("UNSUPPORTED_SETTINGS");
  const targets = await tx.postTarget.findMany({ where: { scheduledPostId: post.id }, include: { connectedAccount: { select: { platform: true } } }, orderBy: { id: "asc" } });
  if (!targets.length) return refuse("TARGET_NOT_READY");
  if (targets.some(t => t.connectedAccount.platform === "FACEBOOK")) return refuse("UNSUPPORTED_FACEBOOK");
  const snapshots = [];
  for (const target of targets) {
    if (target.status !== "SCHEDULED" || target.providerPostId || target.platformPostId || target.publishedAt) return refuse("TARGET_NOT_READY");
    if (target.connectedAccount.platform !== "INSTAGRAM" || target.igTrialReelType || target.tiktokPrivacyLevel || target.tiktokAllowComment || target.tiktokAllowDuet || target.tiktokAllowStitch || target.tiktokIsBrandOrganic || target.tiktokIsBrandedContent || target.youtubeTitle || target.youtubePrivacy || target.youtubeCategoryId || target.youtubeMadeForKids !== null) return refuse("UNSUPPORTED_SETTINGS");
    const mapping = await tx.swelloAccountMapping.findUnique({ where: { connectedAccountId: target.connectedAccountId }, select: { id: true } });
    if (!mapping) return refuse("TARGET_NOT_READY");
    const current = await lockSwelloOperationScopeInTx(tx, post.id, mapping.id, input.userId);
    if (current.platform !== target.connectedAccount.platform) return refuse("SCOPE_CHANGED");
    snapshots.push(Object.freeze({ targetId: target.id, connectedAccountId: target.connectedAccountId, accountMappingId: current.id, remoteAccountId: current.remoteAccountId, platform: current.platform }));
  }
  return Object.freeze({
    kind: "ripple-swello-source-v1" as const,
    userId: input.userId, scheduledPostId: post.id, campaignId: post.campaignId,
    effectivePlan: plan, postUpdatedAt: post.updatedAt.toISOString(), scheduledAt: post.scheduledAt.toISOString(),
    description: post.description, hashtags: post.hashtags,
    video: Object.freeze({ id: video.id, storagePath: video.storagePath, sizeBytes: video.sizeBytes.toString(), mimeType: video.mimeType }),
    targets: Object.freeze(snapshots),
  });
}
