import { createHash, randomUUID } from "node:crypto";
import { Prisma, type SwelloOperation } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { createNotification } from "@/lib/notification-service";
import { buildFinalCaption } from "@/lib/posts/final-caption";
import { canonicalSwelloRequest, lockSwelloOperationScopeInTx, prepareSwelloOperationInTx, claimSwelloOperationInTx, SwelloJournalRefusal, SWELLO_LEASE_MS } from "./operation-journal";
import { authorizeSwelloSchedule, parseSwelloScheduleAuthorization, SwelloAuthorizationRefusal } from "./authorization";
import { swelloScheduleDispatchConfig, type SwelloConfig } from "./config";
import { SwelloClient } from "./client";
import { classifySwelloMutationError, currentSwelloScheduleGroup, hasSwelloScheduleReceipt, isDeadSwelloSchedule, isSettledSwelloEdit } from "./errors";
import { CREDIT_EFFECTIVE_PLAN_SELECT, loadEffectivePlan } from "@/lib/credits/effective-plan";
import { unpaidTrialOverAt } from "@/lib/trial-gate";
import { isExternalHandoffPlan } from "@/lib/plan/publish-routing";
import { BOOSTED_MIN_LEAD_MS, BOOSTED_PIPELINE_MIN_LEAD_MS } from "@/lib/scheduling/lead-time";
import { getBoostedLimits } from "./capabilities";
import { assertBoostedSlotInTx, BoostedSlotRefusal } from "./boosted-slot-guard";
import { retireDeadSwelloGroupInTx } from "./remote-cancellation";
import { SwelloScheduleRefusal } from "./schedule-snapshot";
import { dispatchSwelloSchedule } from "./dispatcher";
import { swelloRefusalCopy } from "./refusal-copy";
import { easternLabel, isApprovalTooLate, isParkedSwelloEdit, isPendingSwelloEdit } from "./approval-deadline";

const TX = { maxWait: 5_000, timeout: 10_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };
const digest = (value: unknown) => createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
const patchSchema = z.object({ caption: z.string().optional(), scheduled_for: z.string().datetime({ offset: true }).optional() }).strict().refine(value => Object.keys(value).length > 0);
type Patch = z.infer<typeof patchSchema>;
type Scope = { userId: string; scheduledPostId: string };
type Edit = { description?: string; hashtags?: string | null; scheduledAt?: string };
/** Unposted states a Change Time acts on: scheduled, or held for approval. A
 * held post is at Swello too (spec §2.1), and its targets share its status. */
const EDITABLE = ["SCHEDULED", "PENDING_APPROVAL"];
const LIVE_REMOTE = ["scheduled", "queued", "assigned"];
/** Swello locks a post 2h before its jittered time (423). */
const LOCK_MS = 2 * 60 * 60_000;
/** `reason` is a machine code; its creator copy is swelloRefusalCopy(reason)
 * (lib/swello/refusal-copy.ts), or swelloWaitCopy(waitMs) for a
 * MUTATION_PENDING that knows its wait. The message never reaches a creator. */
export class SwelloEditRefusal extends Error {
  constructor(readonly reason: string, readonly waitMs?: number) { super(`Swello edit refused: ${reason}`); }
}
const refuse = (reason: string): never => { throw new SwelloEditRefusal(reason); };
async function assertRescheduleEntitlement(tx: Prisma.TransactionClient, userId: string, patch: Patch) {
  if (!patch.scheduled_for) return;
  const user = await tx.user.findUnique({ where: { id: userId }, select: { ...CREDIT_EFFECTIVE_PLAN_SELECT, adminRole: true } });
  if (!user) return refuse("NOT_FOUND");
  if (user.adminRole !== "ADMIN" && unpaidTrialOverAt(user, new Date(patch.scheduled_for))) return refuse("BOOSTED_BEYOND_TRIAL");
  const plan = await loadEffectivePlan(userId, tx, new Date());
  if (!plan || !isExternalHandoffPlan(plan)) return refuse("PLAN_INELIGIBLE");
}
/** `minLeadMs`: the door checks the owner's full 3 hours; a step after the door
 * (the per-account claim, the parked resend) passes BOOSTED_PIPELINE_MIN_LEAD_MS. */
export function validateSwelloEdit(value: unknown, now = new Date(), minLeadMs = BOOSTED_MIN_LEAD_MS): Patch {
  const patch = patchSchema.parse(value);
  if (patch.scheduled_for) {
    const lead = Date.parse(patch.scheduled_for) - now.getTime();
    if (lead < minLeadMs || lead > 120 * 24 * 60 * 60_000) return refuse("INVALID_SCHEDULE");
  }
  return patch;
}
export { isSettledSwelloEdit };
/** `carried`: patch fields this edit does not change itself, carried from an
 * older unconfirmed or superseded edit (latestSwelloEditIntent). They must
 * show in the readback but prove nothing: Swello may have held them already. */
type Intent = { remotePostId: string; remoteContentId: number; remoteAccountId: number; platform: string; patch: Patch; carried?: string[]; priorScheduledTimes: string[]; priorCaptions?: string[] };
/** Swello caches GET /v1/posts ~5 minutes (owner), plus a minute of margin. A
 * read that starts this long after a write is served from after that write. */
export const SWELLO_FEED_CACHE_MS = 6 * 60_000;
/** A desired-window match alone is not proof: every previously observed time
 * (and caption) is excluded, since a cached feed still shows it. No
 * updated_at/metrics watermark or PATCH envelope is assumed. The proof comes
 * from the edit's own fields; a carried field only has to show.
 * `fresh`: Swello answered this PATCH 2xx and the GET started at least
 * SWELLO_FEED_CACHE_MS after it, so the row is Swello's state after the edit:
 * a re-jitter onto an earlier time, or a caption changed back, then confirms. */
export function evaluateSwelloEditReadback(intent: Intent, row: Record<string, unknown>, fresh = false): "PENDING" | "CONFIRMED" | "TERMINAL" {
  if (!isSameSwelloPost(intent, row)) return "PENDING";
  if (["posted", "cancelled", "failed", "in progress"].includes(String(row.status))) return "TERMINAL";
  if (!["scheduled", "queued", "assigned"].includes(String(row.status))) return "PENDING";
  const ownTime = !!intent.patch.scheduled_for && !intent.carried?.includes("scheduled_for");
  if (intent.patch.caption !== undefined && row.caption !== intent.patch.caption) return "PENDING";
  if (!fresh && !ownTime && intent.patch.caption !== undefined && intent.priorCaptions?.includes(intent.patch.caption)) return "PENDING";
  if (intent.patch.scheduled_for) {
    const actual = typeof row.scheduled_for === "string" ? Date.parse(row.scheduled_for) : NaN;
    const requested = Date.parse(intent.patch.scheduled_for);
    // Jitter is +/-60 minutes, and may cross midnight ET (23:30 -> 00:15).
    if (!Number.isFinite(actual) || Math.abs(actual - requested) > 60 * 60_000 || (!fresh && ownTime && intent.priorScheduledTimes.some(time => Date.parse(time) === actual))) return "PENDING";
  }
  return "CONFIRMED";
}
const isSameSwelloPost = (intent: Intent, row: Record<string, unknown>) =>
  row.id === intent.remotePostId && row.content_id === intent.remoteContentId && row.platform === intent.platform && (row.account_id === undefined || row.account_id === intent.remoteAccountId);
const intentOf = (op: SwelloOperation) => ({ ...(op.requestBody as object), remoteContentId: op.remoteContentId!, remotePostId: op.remotePostId!, remoteAccountId: op.remoteAccountId }) as Intent;

/** The live (newest-revision) group. A group whose every sibling is dead
 * (refused with nothing at Swello, or cancelled there) has no remote post to
 * PATCH: it comes back with `dead` for the reschedule path (B2). A group with
 * SOME dead siblings is edited on its live accounts only; `off` names the dead
 * ones, which stay off the post (their credits were settled at refusal). A
 * sibling still unresolved (intent, attempting, unknown, awaiting
 * confirmation) refuses GROUP_NOT_CONFIRMED. */
async function groupInTx(tx: Prisma.TransactionClient, scope: Scope, sending: boolean) {
  const initial = await tx.scheduledPost.findUnique({ where: { id: scope.scheduledPostId } });
  if (!initial || initial.userId !== scope.userId || !initial.campaignId) return refuse("NOT_FOUND");
  await tx.$queryRaw`SELECT id FROM "User" WHERE id=${scope.userId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${initial.campaignId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${initial.id} FOR UPDATE`;
  const post = await tx.scheduledPost.findUniqueOrThrow({ where: { id: initial.id } });
  const campaign = await tx.campaign.findUnique({ where: { id: initial.campaignId } });
  if (post.userId !== scope.userId || post.campaignId !== initial.campaignId || campaign?.userId !== scope.userId) return refuse("NOT_FOUND");
  if (post.publishTransport !== "SWELLO" || post.publishJobId || post.publishHandoff) return refuse("NOT_SWELLO");
  const all = await tx.swelloOperation.findMany({ where: { scheduledPostId: post.id }, orderBy: { id: "asc" } });
  const { revision, group: schedules, tied } = currentSwelloScheduleGroup(all);
  const off = new Set(schedules.filter(op => isDeadSwelloSchedule(op, all)).map(op => op.id));
  const dead = schedules.length > 0 && off.size === schedules.length;
  const live = schedules.filter(op => !off.has(op.id));
  const stamp = parseSwelloScheduleAuthorization(schedules[0]?.authorizationSnapshot);
  if (!stamp || stamp.source.userId !== scope.userId || stamp.source.campaignId !== post.campaignId || stamp.source.scheduledPostId !== post.id || schedules.length !== stamp.expectedOperationCount || schedules.length !== stamp.operationIds.length || new Set(live.map(op => op.remoteContentId)).size !== live.length) return refuse("INVALID_GROUP");
  for (const op of schedules) {
    const source = stamp.source.targets.find(target => target.accountMappingId === op.accountMappingId);
    if (!source || !stamp.operationIds.includes(op.id) || stamp.operationHashes[op.id] !== op.requestHash || digest(op.requestBody) !== op.requestHash || canonicalSwelloRequest(op.authorizationSnapshot) !== canonicalSwelloRequest(stamp)) return refuse(dead ? "INVALID_GROUP" : "GROUP_NOT_CONFIRMED");
    if (off.has(op.id)) {
      // Same rows, same place in the order as the live path below (before the
      // slot lock), without its entitlement checks: retirement re-validates,
      // and a refused account may well be unschedulable now.
      const identity = await tx.swelloAccountMapping.findUnique({ where: { id: op.accountMappingId }, select: { creatorMappingId: true, connectedAccountId: true } });
      if (!identity) return refuse("INVALID_GROUP");
      await tx.$queryRaw`SELECT id FROM "SwelloCreatorMapping" WHERE id=${identity.creatorMappingId} FOR UPDATE`;
      if (identity.connectedAccountId) await tx.$queryRaw`SELECT id FROM "ConnectedAccount" WHERE id=${identity.connectedAccountId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "SwelloAccountMapping" WHERE id=${op.accountMappingId} FOR UPDATE`;
      continue;
    }
    // A validated POST receipt with remote IDs is editable (B4).
    if (!hasSwelloScheduleReceipt(op)) return refuse("GROUP_NOT_CONFIRMED");
    const mapping = await lockSwelloOperationScopeInTx(tx, post.id, op.accountMappingId, scope.userId);
    if (mapping.remoteAccountId !== op.remoteAccountId || mapping.connectedAccountId !== source.connectedAccountId || mapping.platform !== source.platform) return refuse("TARGET_CHANGED");
  }
  await tx.$queryRaw`SELECT id FROM "PostTarget" WHERE "scheduledPostId"=${post.id} ORDER BY id FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE "scheduledPostId"=${post.id} ORDER BY id FOR UPDATE`;
  const targets = await tx.postTarget.findMany({ where: { scheduledPostId: post.id } });
  if (targets.length !== schedules.length || targets.some(target => !stamp.source.targets.some(source => source.targetId === target.id && source.connectedAccountId === target.connectedAccountId))) return refuse("TARGET_CHANGED");
  const offTargets = new Set(schedules.filter(op => off.has(op.id)).map(op => stamp.source.targets.find(source => source.accountMappingId === op.accountMappingId)?.targetId));
  if (dead) {
    if (["PUBLISHED", "PARTIALLY_PUBLISHED", "PUBLISHING"].includes(post.status) || targets.some(target => target.status === "PUBLISHED" || target.publishedAt || target.providerPostId || target.platformPostId)) return refuse("TERMINAL");
    return { post, campaign, all, schedules, tied, stamp, targets, revision, dead, off, offTargets };
  }
  // A held post at Swello is edited like a scheduled one and STAYS held
  // (owner, 2026-10-16). Published, publishing, cancelled or failed refuse.
  // A dead sibling's target (FAILED, or CANCELLED) stays as it is.
  if (sending && (!EDITABLE.includes(post.status) || targets.some(target => !offTargets.has(target.id) && (target.status !== post.status || target.publishedAt || target.providerPostId || target.platformPostId)) || live.some(op => op.remoteStatus && !LIVE_REMOTE.includes(op.remoteStatus)))) return refuse("TERMINAL");
  if (tied.some(op => op.action === "CANCEL")) return refuse("CANCELLATION_REQUESTED");
  return { post, campaign, all, schedules, tied, stamp, targets, revision, dead, off, offTargets };
}
type Group = Awaited<ReturnType<typeof groupInTx>>;
/** The accounts an edit acts on: every target whose schedule is not dead. */
const liveAccountIds = (group: Group) => group.targets.filter(target => !group.offTargets.has(target.id)).map(target => target.connectedAccountId);
/** A dead sibling's account, for "@handle on TikTok stays off this post". */
export type SwelloOffAccount = { platform: string; username: string | null };
async function offAccountsInTx(tx: Prisma.TransactionClient, group: Group): Promise<SwelloOffAccount[]> {
  if (group.dead || !group.off.size) return [];
  const ids = group.schedules.filter(op => group.off.has(op.id)).map(op => group.stamp.source.targets.find(source => source.accountMappingId === op.accountMappingId)!.connectedAccountId);
  const accounts = await tx.connectedAccount.findMany({ where: { id: { in: ids } }, select: { id: true, platform: true, username: true } });
  return ids.map(id => accounts.find(account => account.id === id)).filter((account): account is NonNullable<typeof account> => !!account).map(account => ({ platform: account.platform, username: account.username }));
}

// ─── A newer edit supersedes an older one (owner, 2026-10-17) ────────────
// "im trying to change details but it's giving me this error": an earlier
// edit Swello had answered (RECEIPT_PENDING, its GET cached ~5 min) refused
// every later edit, and one lost in transit (UNKNOWN) refused them forever.

/** An edit with no answer (UNKNOWN, or ATTEMPTING) may still reach Swello
 * this long after its attempt (the PATCH times out at 10s). Until then a newer
 * edit waits; after it, the newer edit supersedes it, so an edit lost in
 * transit never locks the post. */
export const SWELLO_EDIT_SETTLE_MS = 2 * 60_000;

/** How long `op` still holds a newer edit off (0 = supersede it now). Never an
 * unclaimed INTENT (its claim needs the post lock the newer edit holds, and
 * then finds it settled), an answered RECEIPT_PENDING (the newer PATCH lands
 * after it at Swello), a parked 429/503 (not processed), or a settled edit.
 * The attempt is the latest claim (a parked resend re-claims): its lease end
 * minus the lease. */
export function swelloEditWaitMs(op: Pick<SwelloOperation, "state" | "firstAttemptAt" | "leaseExpiresAt" | "createdAt">, now: Date): number {
  if (op.state !== "ATTEMPTING" && op.state !== "UNKNOWN") return 0;
  const attemptAt = op.leaseExpiresAt ? op.leaseExpiresAt.getTime() - SWELLO_LEASE_MS : (op.firstAttemptAt ?? op.createdAt).getTime();
  return Math.max(0, attemptAt + SWELLO_EDIT_SETTLE_MS - now.getTime());
}

const editFields = (value: unknown): Edit => {
  const edit = (value && typeof value === "object" ? value : {}) as Edit;
  return { ...(edit.description !== undefined ? { description: edit.description } : {}), ...(edit.hashtags !== undefined ? { hashtags: edit.hashtags } : {}), ...(edit.scheduledAt !== undefined ? { scheduledAt: edit.scheduledAt } : {}) };
};

/** The creator's FULL latest intent, so last-writer-wins at Swello
 * ends there whether or not an older edit landed. Merge source: the post row
 * holds description, hashtags and scheduledAt as of the last edit EVERY
 * account confirmed (reconcileRemoteSwelloEdit writes it only then); a newer
 * edit lives only in its PATCH rows' `requestBody.edit`. So: the post row,
 * overlaid with the `edit` of each newer revision still unconfirmed, parked or
 * superseded (oldest first), overlaid with this edit. A revision Swello
 * refused (the creator was told) carries nothing. */
export function latestSwelloEditIntent(previous: ReadonlyArray<Pick<SwelloOperation, "action" | "revision" | "state" | "refusalCode" | "leaseExpiresAt" | "requestBody">>, edit: Edit): Edit {
  const revisions = [...new Set(previous.map(op => op.revision))].sort((a, b) => a - b);
  const ops = (revision: number) => previous.filter(op => op.revision === revision);
  const confirmed = Math.max(0, ...revisions.filter(revision => ops(revision).every(op => op.state === "RECEIPT_CONFIRMED")));
  const carried = revisions.filter(revision => revision > confirmed && ops(revision).some(op => isPendingSwelloEdit(op) || op.refusalCode === "SUPERSEDED"));
  return Object.assign({}, ...carried.map(revision => editFields((ops(revision)[0].requestBody as Prisma.JsonObject | null)?.edit)), editFields(edit));
}

const captionFields = (value: unknown): Edit => { const { description, hashtags } = editFields(value); return { ...(description !== undefined ? { description } : {}), ...(hashtags !== undefined ? { hashtags } : {}) }; };
/** The caption fields an account holds from a caption PATCH it confirmed: what
 * it was sent (`sent`). A row journalled before `sent` existed sent every
 * account the group's `edit` (the post row filled the rest). */
const heldCaptionOf = (op: Pick<SwelloOperation, "requestBody">): Edit => {
  const body = op.requestBody as Prisma.JsonObject | null;
  return body?.sent && typeof body.sent === "object" ? captionFields(body.sent) : captionFields(body?.edit);
};
type CaptionOp = Pick<SwelloOperation, "action" | "accountMappingId" | "revision" | "state" | "refusalCode" | "leaseExpiresAt" | "requestBody">;
/** The caption fields ONE account is sent. A revision it confirmed while another
 * account refused never reaches the post row (written only when every account
 * confirms), so building its caption from the post row would revert it at
 * Swello. So: what the account holds (its newest confirmed caption PATCH, else
 * the post row), overlaid with each newer revision's own change (`change`) still
 * unconfirmed, parked or superseded somewhere, overlaid with this edit. A
 * revision refused everywhere it is not confirmed carries nothing. */
export function swelloAccountCaptionIntent(previous: readonly CaptionOp[], edit: Edit, accountMappingId: string): Edit {
  const held = previous.filter(op => op.accountMappingId === accountMappingId && op.state === "RECEIPT_CONFIRMED" && patchOf(op).caption !== undefined).sort((a, b) => b.revision - a.revision)[0];
  const since = held?.revision ?? 0;
  const revisions = [...new Set(previous.map(op => op.revision))].filter(revision => revision > since).sort((a, b) => a - b);
  const inFlight = revisions.filter(revision => previous.some(op => op.revision === revision && (isPendingSwelloEdit(op) || op.refusalCode === "SUPERSEDED")));
  // `change` is the creator's own change; a row without it has only the merged `edit`.
  const changeOf = (revision: number) => { const body = previous.find(op => op.revision === revision)!.requestBody as Prisma.JsonObject | null; return captionFields(body?.change ?? body?.edit); };
  return Object.assign(held ? heldCaptionOf(held) : {}, ...inFlight.map(changeOf), captionFields(edit));
}

/** The PATCH fields an edit changes itself. Its `carried` fields were checked
 * when the older edit was saved: no new 3h lead or entitlement check (a caption
 * fix minutes after a move to "3h from now" must not be refused for lead). */
const withoutCarried = (patch: Patch, carried: unknown): Patch => Object.fromEntries(Object.entries(patch).filter(([key]) => !(Array.isArray(carried) && carried.includes(key)))) as Patch;
const ownPatchOf = (op: Pick<SwelloOperation, "requestBody">): Patch => withoutCarried(patchOf(op), (op.requestBody as Prisma.JsonObject | null)?.carried);

type AccountEditOp = Pick<SwelloOperation, "action" | "revision" | "state" | "refusalCode" | "leaseExpiresAt" | "requestBody">;
/** What ONE account is sent: this edit's own fields (`own`), plus each older
 * field that account still lacks. It lacks the fields of its own edits after
 * the last one it confirmed that are still pending, parked or superseded (each
 * PATCH carried what its account lacked then, so that covers older edits too).
 * A field an account already confirmed is never sent again: Swello re-jitters
 * every scheduled_for it receives and re-runs its lock and lead checks, so a
 * caption fix must not move an already confirmed time. */
export function swelloAccountPatch(full: Patch, own: readonly string[], accountOps: readonly AccountEditOp[]): { patch: Patch; carried: string[] } {
  const confirmed = Math.max(0, ...accountOps.filter(op => op.state === "RECEIPT_CONFIRMED").map(op => op.revision));
  const owed = new Set(accountOps.filter(op => op.revision > confirmed && (isPendingSwelloEdit(op) || op.refusalCode === "SUPERSEDED")).flatMap(op => Object.keys(patchOf(op))));
  const patch = Object.fromEntries(Object.entries(full).filter(([key]) => own.includes(key) || owed.has(key))) as Patch;
  return { patch, carried: Object.keys(patch).filter(key => !own.includes(key)) };
}

/** No provider I/O in a transaction. No replay or replacement of a live
 * group. A dead group (B2) is rescheduled instead: its credits are refunded,
 * the post re-opened at the new time, and a NEW authorization revision is
 * charged and sent (refund-then-recharge). */
export async function editRemoteSwelloPost(scope: Scope, edit: Edit, dependencies: { fetch?: typeof fetch } = {}) {
  const config = swelloScheduleDispatchConfig();
  if (!config) return { status: "DISABLED", results: [] };
  // Swello's posting window and spacing (incident 2026-10-04). Limits are read
  // before the transaction; BOOSTED_SLOT_LOCK is taken inside it once the
  // group is locked and the reschedule is otherwise allowed.
  const slotLimits = edit.scheduledAt !== undefined ? await getBoostedLimits() : null;
  const prepared = await prisma.$transaction(async tx => {
    const group = await groupInTx(tx, scope, true);
    const previous = group.tied.filter(op => op.action === "PATCH").sort((a, b) => a.revision - b.revision);
    // The full latest intent; each account is sent the part it lacks (a dead
    // group is re-sent from the post row as a new revision).
    const intent = group.dead ? edit : latestSwelloEditIntent(previous, edit);
    // The caption fields an intent resolves to (the post row fills the rest).
    const captionOf = (values: Edit) => ({ description: values.description !== undefined ? values.description : group.post.description, hashtags: values.hashtags !== undefined ? values.hashtags : group.post.hashtags });
    const fullOf = (values: Edit) => patchSchema.parse({
      ...(values.description !== undefined || values.hashtags !== undefined ? { caption: buildFinalCaption(captionOf(values).description, captionOf(values).hashtags, group.campaign!.defaultHashtags) } : {}),
      ...(values.scheduledAt !== undefined ? { scheduled_for: values.scheduledAt } : {}),
    });
    const full = fullOf(intent);
    // What ONE account is sent: its own confirmed caption fields are never
    // reverted by the post row (swelloAccountCaptionIntent).
    const accountIntent = (accountMappingId: string): Edit => ({ ...(intent.scheduledAt !== undefined ? { scheduledAt: intent.scheduledAt } : {}), ...swelloAccountCaptionIntent(previous, edit, accountMappingId) });
    const carried = Object.keys(full).filter(key => key === "caption" ? edit.description === undefined && edit.hashtags === undefined : edit.scheduledAt === undefined);
    const own = Object.keys(full).filter(key => !carried.includes(key));
    // `patch`: what this edit changes itself, checked as before; `full` is sent.
    const patch = validateSwelloEdit(withoutCarried(full, carried));
    await assertRescheduleEntitlement(tx, scope.userId, patch);
    if (slotLimits && patch.scheduled_for) await assertBoostedSlotInTx(tx, { connectedAccountIds: group.dead ? group.targets.map(target => target.connectedAccountId) : liveAccountIds(group), scheduledAt: new Date(patch.scheduled_for), excludePostId: group.post.id, limits: slotLimits });
    if (group.dead) return { reschedule: await reopenDeadGroupInTx(tx, scope, group, full, edit) };
    const offAccounts = await offAccountsInTx(tx, group);
    // PATCH revisions are unique per account across every schedule revision.
    const revision = Math.max(0, ...group.all.filter(op => op.action === "PATCH").map(op => op.revision));
    const latest = previous.filter(op => op.revision === revision);
    // The same edit replays its intent, unless Swello refused it for a reason
    // a resend can clear (400/401/404/429/503): then it is a fresh attempt
    // (B3), and a parked 429/503 of it is superseded. LOCKED replays.
    // Each account was sent its own part of `full` (swelloAccountPatch).
    const replays = (op: SwelloOperation) => { const sent = patchOf(op), mine = fullOf(accountIntent(op.accountMappingId)); return own.every(key => key in sent) && canonicalSwelloRequest(sent) === canonicalSwelloRequest(Object.fromEntries(Object.keys(sent).map(key => [key, mine[key as keyof Patch]]))); };
    if (latest.length && !latest.some(op => op.state === "REFUSED" && op.refusalCode !== "LOCKED") && latest.every(replays)) return { ids: latest.map(op => op.id), offAccounts };
    // Only an edit that may still be on its way holds this one off, for a
    // known wait (swelloEditWaitMs).
    const wait = Math.max(0, ...previous.map(op => swelloEditWaitMs(op, new Date())));
    if (wait > 0) throw new SwelloEditRefusal("MUTATION_PENDING", wait);
    // Every older edit still pending is superseded here, under the post and
    // operation locks: its claim, late receipt, readback or resend CASes on its
    // state or version and finds it settled. Its fields ride on the new PATCH.
    for (const op of previous.filter(isPendingSwelloEdit)) await tx.swelloOperation.update({ where: { id: op.id }, data: { state: "REFUSED", refusalCode: "SUPERSEDED", leaseExpiresAt: null, version: { increment: 1 } } });
    const result: string[] = [];
    // A dead sibling (refused, or cancelled) stays off the post: no PATCH,
    // no charge, no refund (it was settled when it died).
    for (const schedule of group.schedules.filter(op => !group.off.has(op.id))) {
      const source = group.stamp.source.targets.find(target => target.accountMappingId === schedule.accountMappingId)!;
      const priorScheduledTimes = [schedule.remoteScheduledFor, ...previous.filter(op => op.accountMappingId === schedule.accountMappingId).map(op => op.remoteScheduledFor)].filter((date): date is Date => !!date).map(date => date.toISOString());
      if (!priorScheduledTimes.length) return refuse("MISSING_SCHEDULE_PROOF");
      if (Date.parse(priorScheduledTimes[priorScheduledTimes.length - 1]) - Date.now() <= LOCK_MS) return refuse("LOCKED");
      const priorCaptions = [(schedule.requestBody as Prisma.JsonObject).caption, ...previous.filter(op => op.accountMappingId === schedule.accountMappingId).map(op => ((op.requestBody as Prisma.JsonObject).patch as Prisma.JsonObject)?.caption)].filter((caption): caption is string => typeof caption === "string");
      // `edit` stays the full intent: the post row takes it once every account confirms.
      // `sent` records the caption fields this account then holds, for the next edit.
      const mine = accountIntent(schedule.accountMappingId);
      const sent = swelloAccountPatch(fullOf(mine), own, previous.filter(op => op.accountMappingId === schedule.accountMappingId));
      const op = await prepareSwelloOperationInTx(tx, { ...scope, accountMappingId: schedule.accountMappingId, action: "PATCH", revision: revision + 1, requestBody: { patch: sent.patch, ...(sent.carried.length ? { carried: sent.carried } : {}), ...(sent.patch.caption !== undefined ? { sent: JSON.parse(JSON.stringify(captionOf(mine))) } : {}), priorScheduledTimes, priorCaptions, platform: source.platform.toLowerCase(), scheduleOperationId: schedule.id, edit: JSON.parse(JSON.stringify(intent)), change: JSON.parse(JSON.stringify(editFields(edit))) } });
      result.push(op.id);
    }
    return { ids: result, offAccounts };
  }, TX);
  if (prepared.reschedule !== undefined) return resendRescheduledGroup(scope, prepared.reschedule, dependencies);
  const ids = prepared.ids!;
  const results: Array<{ operationId: string; status: string; reason?: string }> = [];
  for (const id of ids) {
    try {
    const claimed = await prisma.$transaction(async tx => {
      const group = await groupInTx(tx, scope, true);
      const op = group.all.find(row => row.id === id && row.action === "PATCH");
      if (!op || digest(op.requestBody) !== op.requestHash) return refuse("INVALID_INTENT");
      if (op.state !== "INTENT") return null;
      // Past the door: the door checked the full 3h when it journalled this
      // edit; each later account's claim allows the seconds the earlier
      // accounts' calls took (K9: a 17:01 move at 14:00:20 split the post).
      const patch = validateSwelloEdit(ownPatchOf(op), new Date(), BOOSTED_PIPELINE_MIN_LEAD_MS);
      await assertRescheduleEntitlement(tx, scope.userId, patch);
      return claimSwelloOperationInTx(tx, op.id, scope.userId, new Date(), { version: op.version, requestHash: op.requestHash, action: "PATCH" });
    }, TX);
    if (claimed) await sendClaimedEdit(claimed, dependencies);
    results.push(await reconcileRemoteSwelloEdit(scope, id, dependencies));
    } catch (error) {
      const candidateReason = error instanceof SwelloEditRefusal ? error.reason : "SCOPE_CHANGED";
      const reason = ["NOT_FOUND", "NOT_SWELLO", "TARGET_CHANGED", "TERMINAL", "CANCELLATION_REQUESTED", "INVALID_INTENT", "BOOSTED_BEYOND_TRIAL", "PLAN_INELIGIBLE", "LOCKED", "SCOPE_CHANGED"].includes(candidateReason) ? candidateReason : "UNAVAILABLE";
      // Earlier remote effects cannot roll back. Stop further writes and report
      // each remaining durable state; an unsent INTENT is never called attempted.
      for (const remainingId of ids.slice(ids.indexOf(id))) {
        const remaining = await prisma.swelloOperation.findUniqueOrThrow({ where: { id: remainingId } });
        results.push({ operationId: remainingId, status: remaining.state, reason });
      }
      break;
    }
  }
  return { status: "RESULTS", results, ...(prepared.offAccounts?.length ? { offAccounts: prepared.offAccounts } : {}) };
}

const PLATFORM_NAME: Record<string, string> = { instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube", facebook: "Facebook", snapchat: "Snapchat" };
const platformName = (platform: string) => PLATFORM_NAME[platform.toLowerCase()] ?? platform;

/** "@a on TikTok stays off this post" / "@a on TikTok and @b on YouTube stay off this post". */
export function swelloOffAccountsCopy(off: readonly SwelloOffAccount[]): string {
  const names = off.map(account => `${account.username ? `@${account.username}` : "One account"} on ${platformName(account.platform)}`);
  return `${names.join(" and ")} ${names.length > 1 ? "stay" : "stays"} off this post`;
}

/** One PATCH for a claimed edit, then its documented outcome under the
 * claim's CAS. The durable claim is deliberately never reset, even if killed
 * before HTTP: an expired lease is only ever read back, never resent. */
async function sendClaimedEdit(claimed: SwelloOperation, dependencies: { fetch?: typeof fetch }, now: () => Date = () => new Date()) {
  let state = "UNKNOWN", refusalCode: string | null = null, parkedUntil: Date | null = null;
  try {
    const sendConfig = swelloScheduleDispatchConfig();
    if (!sendConfig) throw new Error("Disabled before send");
    await new SwelloClient({ ...sendConfig, timeoutMs: 10_000 }, { fetch: dependencies.fetch }).patch(claimed.remoteContentId!, patchSchema.parse((claimed.requestBody as Prisma.JsonObject).patch));
    state = "RECEIPT_PENDING";
  } catch (error) {
    // Documented outcomes settle the edit so a later edit or cancel is
    // allowed (B3): 423 locked, a 400/401/404 or needs_confirmation (no
    // change made). 429/503 (not processed) are settled AND parked until
    // Retry-After, so the resend pass sends them again (resendParkedSwelloEdit).
    // Only timeouts and transport loss stay UNKNOWN for the readback.
    const verdict = classifySwelloMutationError(error);
    if (verdict.kind === "LOCKED") { state = "REFUSED"; refusalCode = "LOCKED"; }
    else if (verdict.kind === "RETRYABLE") { state = "REFUSED"; refusalCode = verdict.code; parkedUntil = new Date(now().getTime() + verdict.retryAfterMs); }
    else if (verdict.kind === "REFUSED") { state = "REFUSED"; refusalCode = verdict.code; }
    else if (verdict.kind === "CONFIRMATION_REQUIRED") { state = "REFUSED"; refusalCode = "NEEDS_CONFIRMATION"; }
  }
  await prisma.swelloOperation.updateMany({ where: { id: claimed.id, state: "ATTEMPTING", version: claimed.version, attemptToken: claimed.attemptToken, requestHash: claimed.requestHash }, data: { state, refusalCode, ...(parkedUntil ? { leaseExpiresAt: parkedUntil } : {}), version: { increment: 1 } } });
}

/** Inside the edit transaction (locks held): retire the dead group and refund
 * it, then re-open the post at the new time. Returns the next revision. */
async function reopenDeadGroupInTx(tx: Prisma.TransactionClient, scope: Scope, group: Group, patch: Patch, edit: Edit) {
  if (!patch.scheduled_for) return refuse("RESCHEDULE_REQUIRED");
  // A dead group's targets are all FAILED or CANCELLED. One already re-opened
  // means a concurrent new time re-opened it first (its revision is not
  // authorized yet, so the group still reads dead): this one joins that
  // revision and must not log the reschedule a second time.
  const reopenedAlready = group.targets.some(target => target.status === "SCHEDULED" || target.status === "PENDING_APPROVAL");
  await retireDeadSwelloGroupInTx(tx, scope);
  // A held post stays held: approval is the posting gate, not the schedule.
  const status = group.post.status === "PENDING_APPROVAL" ? "PENDING_APPROVAL" : "SCHEDULED";
  await tx.scheduledPost.update({ where: { id: scope.scheduledPostId }, data: { scheduledAt: new Date(patch.scheduled_for), status, ...(edit.description !== undefined ? { description: edit.description } : {}), ...(edit.hashtags !== undefined ? { hashtags: edit.hashtags } : {}) } });
  await tx.postTarget.updateMany({ where: { scheduledPostId: scope.scheduledPostId, providerPostId: null, platformPostId: null, publishedAt: null }, data: { status } });
  if (!reopenedAlready) await tx.postLog.create({ data: { scheduledPostId: scope.scheduledPostId, level: "INFO", message: "Boosted posting: rescheduled after the posting partner did not take it. Credits were returned and it is being sent to the posting partner again at the new time." } });
  return group.revision + 1;
}

/** Recharge and send the new revision (B2). If it cannot be authorized,
 * nothing was charged or sent: the post goes back to FAILED and says why. */
async function resendRescheduledGroup(scope: Scope, revision: number, dependencies: { fetch?: typeof fetch }) {
  let authorized;
  try {
    authorized = await authorizeSwelloSchedule({ ...scope, revision, transport: "SWELLO" });
  } catch (error) {
    if (!(error instanceof SwelloAuthorizationRefusal || error instanceof SwelloScheduleRefusal || error instanceof SwelloJournalRefusal)) throw error;
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${scope.scheduledPostId} FOR UPDATE`;
      await tx.scheduledPost.updateMany({ where: { id: scope.scheduledPostId, publishTransport: "SWELLO", status: { in: ["SCHEDULED", "PENDING_APPROVAL"] } }, data: { status: "FAILED" } });
      await tx.postTarget.updateMany({ where: { scheduledPostId: scope.scheduledPostId, status: { in: ["SCHEDULED", "PENDING_APPROVAL"] }, providerPostId: null }, data: { status: "FAILED" } });
      await tx.postLog.create({ data: { scheduledPostId: scope.scheduledPostId, level: "WARN", message: `Boosted posting: the new time is saved, but it could not be sent to the posting partner. ${swelloRefusalCopy(error.reason)}` } });
    }, TX);
    return refuse(error.reason);
  }
  const results: Array<{ operationId: string; status: string; reason?: string }> = [];
  for (const operationId of authorized.operationIds) {
    try {
      await dispatchSwelloSchedule({ operationId, userId: scope.userId }, { fetch: dependencies.fetch });
    } catch {
      // The durable attempt may have committed: never retry this target here.
    }
    const op = await prisma.swelloOperation.findUnique({ where: { id: operationId }, select: { state: true, refusalCode: true } });
    results.push({ operationId, status: op?.state ?? "UNKNOWN", ...(op?.state === "REFUSED" && op.refusalCode ? { reason: op.refusalCode } : {}) });
  }
  return { status: "RESULTS", rescheduled: true, groupId: authorized.groupId, results };
}

/** Bounded known-ID read: at most 3 pages of GET /v1/posts?status=all.
 * `invalid` when the feed could not be read or paged consistently. */
async function readSwelloPostRow(config: SwelloConfig, remotePostId: string | null, dependencies: { fetch?: typeof fetch }, active: () => boolean = () => true) {
  let observation: Record<string, unknown> | null = null;
  const seen = new Set<string>(), cursors = new Set<string>();
  let cursor: string | undefined, invalid = false;
  try {
    const client = new SwelloClient({ ...config, timeoutMs: 5_000 }, { fetch: dependencies.fetch });
    for (let pageNumber = 0; pageNumber < 3; pageNumber++) {
      if (!active()) break;
      const page = await client.posts({ status: "all", limit: 500, ...(cursor ? { cursor } : {}) });
      for (const row of page.data.posts) {
        if (seen.has(row.id)) invalid = true;
        seen.add(row.id);
        if (row.id === remotePostId) observation = row;
      }
      if (observation || !page.data.has_more) break;
      if (!page.data.next_cursor || cursors.has(page.data.next_cursor)) { invalid = true; break; }
      cursor = page.data.next_cursor; cursors.add(cursor);
    }
  } catch { observation = null; invalid = true; }
  return { observation, invalid };
}

/** Bounded known-ID GET only. Calling this again never invokes PATCH. */
export async function reconcileRemoteSwelloEdit(scope: Scope, id: string, dependencies: { fetch?: typeof fetch; shouldContinue?: () => boolean } = {}) {
  const active = () => dependencies.shouldContinue?.() !== false;
  if (!active()) return { operationId: id, status: "PENDING" };
  const candidate = await prisma.$transaction(async tx => {
    const group = await groupInTx(tx, scope, false);
    const op = group.all.find(row => row.id === id && row.action === "PATCH");
    if (!op || digest(op.requestBody) !== op.requestHash) return refuse("INVALID_INTENT");
    // An edit of a superseded revision can no longer change anything live.
    if (!group.tied.some(row => row.id === id) && !isSettledSwelloEdit(op)) {
      await tx.swelloOperation.update({ where: { id }, data: { state: "REFUSED", refusalCode: "SUPERSEDED", version: { increment: 1 } } });
      return { ...op, state: "REFUSED", refusalCode: "SUPERSEDED" };
    }
    return op;
  }, TX);
  if (isSettledSwelloEdit(candidate) || !candidate.firstAttemptAt || (candidate.state === "ATTEMPTING" && candidate.leaseExpiresAt && candidate.leaseExpiresAt > new Date())) return { operationId: id, status: candidate.state, ...(candidate.state === "REFUSED" && candidate.refusalCode ? { reason: candidate.refusalCode } : {}) };
  const config = swelloScheduleDispatchConfig();
  if (!config) return { operationId: id, status: candidate.state };
  const intent = intentOf(candidate);
  // Swello answered 2xx (RECEIPT_PENDING) and this GET starts past its cache
  // window after the PATCH (sent inside its claim lease): the row is fresh.
  const attemptEnd = candidate.leaseExpiresAt?.getTime() ?? candidate.firstAttemptAt.getTime() + SWELLO_LEASE_MS;
  const fresh = candidate.state === "RECEIPT_PENDING" && Date.now() >= attemptEnd + SWELLO_FEED_CACHE_MS;
  const { observation, invalid } = await readSwelloPostRow(config, candidate.remotePostId, dependencies, active);
  return prisma.$transaction(async tx => {
    const group = await groupInTx(tx, scope, false);
    const op = group.all.find(row => row.id === id);
    if (!active() || !op || op.version !== candidate.version || op.attemptToken !== candidate.attemptToken || op.requestHash !== candidate.requestHash || op.remotePostId !== candidate.remotePostId || op.remoteContentId !== candidate.remoteContentId) return { operationId: id, status: "STALE" };
    const target = group.targets.find(row => row.id === group.stamp.source.targets.find(source => source.accountMappingId === op.accountMappingId)?.targetId);
    const schedule = group.schedules.find(row => row.accountMappingId === op.accountMappingId)!;
    // Held (PENDING_APPROVAL) is as editable as SCHEDULED: its readback confirms.
    const localTerminal = !target || !EDITABLE.includes(target.status) || !!target.publishedAt || !!target.providerPostId || (schedule.remoteStatus && !LIVE_REMOTE.includes(schedule.remoteStatus));
    const proof = !invalid && observation ? evaluateSwelloEditReadback(intent, observation, fresh) : "PENDING";
    // Do not label a race as a no-write refusal. A terminal publication wins,
    // while the edit's uncertain history remains available for inspection.
    if (localTerminal || proof !== "CONFIRMED") {
      await tx.swelloOperation.update({ where: { id }, data: { updatedAt: new Date(), version: { increment: 1 } } });
      return { operationId: id, status: op.state };
    }
    await tx.swelloOperation.update({ where: { id }, data: { state: "RECEIPT_CONFIRMED", receiptObservedAt: new Date(), receiptConfirmedAt: new Date(), ...(intent.patch.scheduled_for ? { remoteScheduledFor: new Date(String(observation!.scheduled_for)) } : {}), version: { increment: 1 } } });
    // The immutable original schedule request remains untouched. Actual jitter
    // lives on PATCH receipts; only a completely confirmed group updates UI intent.
    const siblings = group.all.filter(row => row.action === "PATCH" && row.revision === op.revision);
    if (siblings.every(row => row.id === id || row.state === "RECEIPT_CONFIRMED")) {
      const edit = (op.requestBody as Prisma.JsonObject).edit as Edit;
      await tx.scheduledPost.update({ where: { id: scope.scheduledPostId }, data: { ...(edit.description !== undefined ? { description: edit.description } : {}), ...(edit.hashtags !== undefined ? { hashtags: edit.hashtags } : {}), ...(edit.scheduledAt ? { scheduledAt: new Date(edit.scheduledAt) } : {}) } });
    }
    return { operationId: id, status: "RECEIPT_CONFIRMED" };
  }, TX);
}

// ─── A parked Change Time (Swello answered 429/503) ──────────────────────
// Owner, 2026-10-16: the creator was told "Ripple tries again in a few
// minutes" and nothing ever did. The parked PATCH is now resent by the 2-minute
// intent-recovery tick (recover-intents.ts retryParkedSwelloEdits), or given
// up with ONE honest notice that the post keeps its old time.

/** A parked edit is resent at most this long after its first attempt. With
 * Swello's Retry-After and the 2-minute tick that bounds it to ~15 sends. */
export const SWELLO_PARKED_EDIT_WINDOW_MS = 30 * 60_000;
type Lost = { time: boolean; caption: boolean };
type ParkedCheck =
  | { kind: "WAIT" }
  | { kind: "STALE" }
  | { kind: "CLOSED"; version: number }
  | { kind: "SUPERSEDED"; version: number; lost: Lost; reason?: string }
  | { kind: "MISSED"; version: number; lost: Lost; reason?: string }
  | { kind: "SEND"; version: number; group: Group; op: SwelloOperation; patch: Patch };
const patchOf = (op: Pick<SwelloOperation, "requestBody">) => ((op.requestBody as Prisma.JsonObject | null)?.patch ?? {}) as Patch;
const lostOf = (patch: Patch, newer?: Patch): Lost => ({ time: !!patch.scheduled_for && !newer?.scheduled_for, caption: patch.caption !== undefined && newer?.caption === undefined });

/** Under the edit's own locks: may this parked edit still be sent now? */
async function checkParkedEditInTx(tx: Prisma.TransactionClient, scope: Scope, id: string, now: Date, expectedVersion?: number): Promise<ParkedCheck> {
  const current = await tx.swelloOperation.findUnique({ where: { id } });
  if (!current || !isParkedSwelloEdit(current) || current.scheduledPostId !== scope.scheduledPostId || (expectedVersion !== undefined && current.version !== expectedVersion)) return { kind: "STALE" };
  let group: Group;
  try { group = await groupInTx(tx, scope, false); }
  catch (error) {
    // Off Swello, or being cancelled: nothing is left to change.
    if (error instanceof SwelloEditRefusal && ["NOT_FOUND", "NOT_SWELLO", "CANCELLATION_REQUESTED"].includes(error.reason)) return { kind: "CLOSED", version: current.version };
    throw error;
  }
  const op = group.all.find(row => row.id === id);
  if (!op || op.action !== "PATCH" || digest(op.requestBody) !== op.requestHash || !isParkedSwelloEdit(op) || op.version !== current.version) return { kind: "STALE" };
  if (op.leaseExpiresAt! > now) return { kind: "WAIT" };
  const version = op.version, patch = patchOf(op);
  // A newer edit of this account wins: a stale edit is never resent.
  const newer = group.all.filter(row => row.action === "PATCH" && row.accountMappingId === op.accountMappingId && row.revision > op.revision).sort((a, b) => b.revision - a.revision)[0];
  if (newer) return { kind: "SUPERSEDED", version, lost: lostOf(patch, patchOf(newer)) };
  // Its schedule was replaced by a new revision (a reschedule): moot.
  if (!group.tied.some(row => row.id === id) || group.dead) return { kind: "CLOSED", version };
  const body = op.requestBody as { priorScheduledTimes?: unknown; scheduleOperationId?: unknown };
  const schedule = group.schedules.find(row => row.id === body.scheduleOperationId);
  const target = group.targets.find(row => row.id === group.stamp.source.targets.find(source => source.accountMappingId === op.accountMappingId)?.targetId);
  if (!schedule || !target || !EDITABLE.includes(group.post.status) || target.status !== group.post.status || target.publishedAt || target.providerPostId || target.platformPostId || (schedule.remoteStatus && !LIVE_REMOTE.includes(schedule.remoteStatus))) return { kind: "CLOSED", version };
  const lost = lostOf(patch);
  // A held post past its approval deadline is about to be taken off Swello:
  // an edit now would only hold up that cancel (approval-deadline.ts).
  if (group.post.status === "PENDING_APPROVAL" && isApprovalTooLate(group.post, group.all, now)) return { kind: "MISSED", version, lost };
  const priors = Array.isArray(body.priorScheduledTimes) ? body.priorScheduledTimes.filter((time): time is string => typeof time === "string") : [];
  const prior = priors.length ? Date.parse(priors[priors.length - 1]) : NaN;
  if (!op.firstAttemptAt || now.getTime() - op.firstAttemptAt.getTime() >= SWELLO_PARKED_EDIT_WINDOW_MS || !Number.isFinite(prior) || prior - now.getTime() <= LOCK_MS) return { kind: "MISSED", version, lost };
  // A resend is past the door: the pipeline grace, as for a parked POST.
  try { validateSwelloEdit(ownPatchOf(op), now, BOOSTED_PIPELINE_MIN_LEAD_MS); } catch { return { kind: "MISSED", version, lost, reason: "INVALID_SCHEDULE" }; }
  return { kind: "SEND", version, group, op, patch };
}

/**
 * Resend ONE parked edit, exactly once per due tick:
 *   1. under locks, it is still parked, due, the newest edit of its account,
 *      the post still editable (a held one inside its approval deadline), and
 *      Swello's 2h lock (and Ripple's 3h lead for a new time) still ahead;
 *   2. a known-ID GET shows the edit has not landed (if it has, that becomes
 *      its receipt: never a second write);
 *   3. the same checks again under locks, then a CAS claim, then the PATCH.
 * Anything that rules a send out settles it: closed (the post went out,
 * failed, was cancelled or rescheduled) silently; superseded or missed with
 * one notice naming what the post keeps, when the creator's change was lost.
 */
export async function resendParkedSwelloEdit(scope: Scope, id: string, dependencies: { fetch?: typeof fetch; now?: () => Date } = {}): Promise<{ operationId: string; status: string; reason?: string }> {
  const clock = dependencies.now ?? (() => new Date());
  const config = swelloScheduleDispatchConfig();
  if (!config) return { operationId: id, status: "DISABLED" };
  const first = await prisma.$transaction(tx => checkParkedEditInTx(tx, scope, id, clock()), TX).catch(async (error: unknown) => {
    // A group that cannot be read cannot be sent; once the window is over it
    // is still settled and the creator told, never left parked for good.
    const row = await prisma.swelloOperation.findUnique({ where: { id } });
    if (row && isParkedSwelloEdit(row) && (!row.firstAttemptAt || clock().getTime() - row.firstAttemptAt.getTime() >= SWELLO_PARKED_EDIT_WINDOW_MS)) return { kind: "MISSED" as const, version: row.version, lost: lostOf(patchOf(row)) };
    throw error;
  });
  if (first.kind !== "SEND") return settleParkedEdit(scope, id, first);
  const version = first.version;
  // Swello says 429/503 were not processed, but a duplicate write is real.
  const { observation, invalid } = await readSwelloPostRow(config, first.op.remotePostId, dependencies);
  const intent = intentOf(first.op);
  if (invalid || !observation || !isSameSwelloPost(intent, observation)) return { operationId: id, status: "UNRESOLVED" };
  const proof = evaluateSwelloEditReadback(intent, observation);
  if (proof === "TERMINAL") return settleParkedEdit(scope, id, { kind: "CLOSED", version });
  if (proof === "CONFIRMED") {
    // It landed after all: read it back as its receipt. Unless a newer edit
    // of this account was journalled since: then what the GET shows may be
    // that newer edit, and this one is superseded.
    const adopted = await prisma.$transaction(async (tx): Promise<ParkedCheck | { kind: "ADOPTED" }> => {
      const group = await groupInTx(tx, scope, false);
      const op = group.all.find(row => row.id === id);
      if (!op || op.version !== version || !isParkedSwelloEdit(op)) return { kind: "STALE" };
      const newer = group.all.filter(row => row.action === "PATCH" && row.accountMappingId === op.accountMappingId && row.revision > op.revision).sort((a, b) => b.revision - a.revision)[0];
      if (newer) return { kind: "SUPERSEDED", version, lost: lostOf(patchOf(op), patchOf(newer)) };
      await tx.swelloOperation.update({ where: { id }, data: { state: "RECEIPT_PENDING", refusalCode: null, leaseExpiresAt: null, version: { increment: 1 } } });
      return { kind: "ADOPTED" };
    }, TX);
    return adopted.kind === "ADOPTED" ? reconcileRemoteSwelloEdit(scope, id, dependencies) : settleParkedEdit(scope, id, adopted);
  }
  const limits = ownPatchOf(first.op).scheduled_for ? await getBoostedLimits() : null;
  const claim = await prisma.$transaction(async (tx): Promise<ParkedCheck | { kind: "CLAIMED"; row: SwelloOperation }> => {
    const check = await checkParkedEditInTx(tx, scope, id, clock(), version);
    if (check.kind !== "SEND") return check;
    try {
      const own = ownPatchOf(check.op);
      await assertRescheduleEntitlement(tx, scope.userId, own);
      if (limits && own.scheduled_for) await assertBoostedSlotInTx(tx, { connectedAccountIds: liveAccountIds(check.group), scheduledAt: new Date(own.scheduled_for), excludePostId: check.group.post.id, limits, now: clock() });
    } catch (error) {
      if (error instanceof SwelloEditRefusal) return { kind: "MISSED", version: check.version, lost: lostOf(check.patch), reason: error.reason };
      if (error instanceof BoostedSlotRefusal) return { kind: "MISSED", version: check.version, lost: lostOf(check.patch), reason: error.code };
      throw error;
    }
    // Keeps firstAttemptAt: the window counts from the creator's own attempt.
    const claimed = await tx.swelloOperation.updateMany({ where: { id, state: "REFUSED", version: check.version }, data: { state: "ATTEMPTING", refusalCode: null, attemptToken: randomUUID(), leaseExpiresAt: new Date(clock().getTime() + 30_000), version: { increment: 1 } } });
    if (claimed.count !== 1) return { kind: "STALE" };
    return { kind: "CLAIMED", row: await tx.swelloOperation.findUniqueOrThrow({ where: { id } }) };
  }, TX);
  if (claim.kind !== "CLAIMED") return settleParkedEdit(scope, id, claim);
  await sendClaimedEdit(claim.row, dependencies, clock);
  const outcome = await reconcileRemoteSwelloEdit(scope, id, dependencies);
  const after = await prisma.swelloOperation.findUnique({ where: { id } });
  // Refused for good (locked, a 400, a warning): the creator is not here to
  // read a response, so they are told once. A second 429/503 parks it again.
  if (after?.state === "REFUSED" && !isParkedSwelloEdit(after)) await notifyEditNotMade(scope, after, "MISSED", lostOf(patchOf(after)), after.refusalCode ?? undefined);
  return outcome;
}

/** Unpark a parked edit that will not be sent (CAS on its version). */
async function settleParkedEdit(scope: Scope, id: string, check: ParkedCheck): Promise<{ operationId: string; status: string; reason?: string }> {
  if (check.kind === "WAIT" || check.kind === "STALE" || check.kind === "SEND") return { operationId: id, status: check.kind };
  const settled = await prisma.swelloOperation.updateMany({
    where: { id, state: "REFUSED", version: check.version, leaseExpiresAt: { not: null } },
    data: { leaseExpiresAt: null, ...(check.kind === "SUPERSEDED" ? { refusalCode: "SUPERSEDED" } : {}), version: { increment: 1 } },
  });
  if (settled.count !== 1) return { operationId: id, status: "STALE" };
  const reason = check.kind === "CLOSED" ? undefined : check.reason;
  if (check.kind !== "CLOSED" && (check.lost.time || check.lost.caption)) {
    const op = await prisma.swelloOperation.findUnique({ where: { id } });
    if (op) await notifyEditNotMade(scope, op, check.kind, check.lost, reason);
  }
  return { operationId: id, status: check.kind, ...(reason ? { reason } : {}) };
}

/** ONE notice per parked edit that will not be made, naming what the post
 * keeps (its time in ET, and/or its caption). A missed edit is per account,
 * since each account has its own Swello time; a superseded one is per edit
 * revision (the newer edit covers every account). Best effort. */
async function notifyEditNotMade(scope: Scope, op: Pick<SwelloOperation, "id" | "revision" | "requestBody">, kind: "MISSED" | "SUPERSEDED", lost: Lost, reason?: string) {
  if (!lost.time && !lost.caption) return;
  try {
    const post = await prisma.scheduledPost.findUnique({ where: { id: scope.scheduledPostId }, select: { scheduledAt: true } });
    if (!post) return;
    const body = op.requestBody as { platform?: unknown; priorScheduledTimes?: unknown } | null;
    const priors = Array.isArray(body?.priorScheduledTimes) ? body.priorScheduledTimes.filter((time): time is string => typeof time === "string" && Number.isFinite(Date.parse(time))) : [];
    const platform = typeof body?.platform === "string" ? platformName(body.platform) : "this account";
    // What Swello still holds: this account's own (jittered) time when missed.
    const time = kind === "MISSED" && priors.length ? new Date(priors[priors.length - 1]) : post.scheduledAt;
    const kept = [lost.time ? `time, ${easternLabel(time)}` : null, lost.caption ? "caption" : null].filter(Boolean).join(" and its ");
    const text = kind === "SUPERSEDED"
      ? `The posting partner was too busy to take your earlier change, and your newer change replaced it, so it was not made. This post keeps its ${kept}.`
      : `The posting partner was too busy to take your change on ${platform} in time, so it was not made there. On ${platform} this post keeps its ${kept}.${reason ? ` ${swelloRefusalCopy(reason)}` : ""}`;
    const sent = await createNotification({
      userId: scope.userId,
      type: "POST_NEEDS_RESCHEDULE",
      title: "Your Boosted post change was not made",
      body: text,
      linkUrl: `/posts/${scope.scheduledPostId}`,
      dedupeKey: kind === "SUPERSEDED" ? `swello-edit-not-made:${scope.scheduledPostId}:${op.revision}` : `swello-edit-not-made:${op.id}`,
    });
    if (!sent.deduped) await prisma.postLog.create({ data: { scheduledPostId: scope.scheduledPostId, level: "WARN", message: `Boosted posting: a change was not made. ${text}` } });
  } catch {
    // Best effort by contract: the edit is already settled.
  }
}

/** A Change Time journalled before `olderThan` and never claimed was never
 * sent (the claim precedes any HTTP and is durable). Close it so it no longer
 * blocks a cancel. Under the post lock, so a claim cannot race it. */
export async function closeUnsentSwelloEdit(scope: Scope, id: string, olderThan: Date): Promise<boolean> {
  return prisma.$transaction(async tx => {
    const post = await tx.scheduledPost.findUnique({ where: { id: scope.scheduledPostId }, select: { userId: true, campaignId: true } });
    if (!post || post.userId !== scope.userId) return false;
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${scope.userId} FOR UPDATE`;
    if (post.campaignId) await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${post.campaignId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${scope.scheduledPostId} FOR UPDATE`;
    const closed = await tx.swelloOperation.updateMany({ where: { id, scheduledPostId: scope.scheduledPostId, action: "PATCH", state: "INTENT", firstAttemptAt: null, attemptToken: null, createdAt: { lte: olderThan } }, data: { state: "REFUSED", refusalCode: "NOT_SENT", version: { increment: 1 } } });
    return closed.count === 1;
  }, TX);
}
