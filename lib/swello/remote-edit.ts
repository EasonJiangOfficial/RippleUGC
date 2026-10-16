import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { buildFinalCaption } from "@/lib/posts/final-caption";
import { canonicalSwelloRequest, lockSwelloOperationScopeInTx, prepareSwelloOperationInTx, claimSwelloOperationInTx, SwelloJournalRefusal } from "./operation-journal";
import { authorizeSwelloSchedule, parseSwelloScheduleAuthorization, SwelloAuthorizationRefusal } from "./authorization";
import { swelloScheduleDispatchConfig } from "./config";
import { SwelloClient } from "./client";
import { classifySwelloMutationError, currentSwelloScheduleGroup, hasSwelloScheduleReceipt, isDeadSwelloSchedule, isSettledSwelloEdit } from "./errors";
import { CREDIT_EFFECTIVE_PLAN_SELECT, loadEffectivePlan } from "@/lib/credits/effective-plan";
import { unpaidTrialOverAt } from "@/lib/trial-gate";
import { isExternalHandoffPlan } from "@/lib/plan/publish-routing";
import { BOOSTED_MIN_LEAD_MS } from "@/lib/scheduling/lead-time";
import { getBoostedLimits } from "./capabilities";
import { assertBoostedSlotInTx } from "./boosted-slot-guard";
import { retireDeadSwelloGroupInTx } from "./remote-cancellation";
import { SwelloScheduleRefusal } from "./schedule-snapshot";
import { dispatchSwelloSchedule } from "./dispatcher";
import { swelloRefusalCopy } from "./refusal-copy";

const TX = { maxWait: 5_000, timeout: 10_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };
const digest = (value: unknown) => createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
const patchSchema = z.object({ caption: z.string().optional(), scheduled_for: z.string().datetime({ offset: true }).optional() }).strict().refine(value => Object.keys(value).length > 0);
type Patch = z.infer<typeof patchSchema>;
type Scope = { userId: string; scheduledPostId: string };
type Edit = { description?: string; hashtags?: string | null; scheduledAt?: string };
/** `reason` is a machine code; its creator copy is swelloRefusalCopy(reason)
 * (lib/swello/refusal-copy.ts). The message never reaches a creator. */
export class SwelloEditRefusal extends Error {
  constructor(readonly reason: string) { super(`Swello edit refused: ${reason}`); }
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
export function validateSwelloEdit(value: unknown, now = new Date()): Patch {
  const patch = patchSchema.parse(value);
  if (patch.scheduled_for) {
    const lead = Date.parse(patch.scheduled_for) - now.getTime();
    if (lead < BOOSTED_MIN_LEAD_MS || lead > 120 * 24 * 60 * 60_000) return refuse("INVALID_SCHEDULE");
  }
  return patch;
}
export { isSettledSwelloEdit };
type Intent = { remotePostId: string; remoteContentId: number; remoteAccountId: number; platform: string; patch: Patch; priorScheduledTimes: string[]; priorCaptions?: string[] };
const easternDate = (date: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
/** A desired-window match alone is not proof: every previously observed time
 * is excluded. No updated_at/metrics watermark or PATCH envelope is assumed. */
export function evaluateSwelloEditReadback(intent: Intent, row: Record<string, unknown>): "PENDING" | "CONFIRMED" | "TERMINAL" {
  if (row.id !== intent.remotePostId || row.content_id !== intent.remoteContentId || row.platform !== intent.platform || (row.account_id !== undefined && row.account_id !== intent.remoteAccountId)) return "PENDING";
  if (["posted", "cancelled", "failed", "in progress"].includes(String(row.status))) return "TERMINAL";
  if (!["scheduled", "queued", "assigned"].includes(String(row.status))) return "PENDING";
  if (intent.patch.caption !== undefined && row.caption !== intent.patch.caption) return "PENDING";
  if (!intent.patch.scheduled_for && intent.patch.caption !== undefined && intent.priorCaptions?.includes(intent.patch.caption)) return "PENDING";
  if (intent.patch.scheduled_for) {
    const actual = typeof row.scheduled_for === "string" ? Date.parse(row.scheduled_for) : NaN;
    const requested = Date.parse(intent.patch.scheduled_for);
    if (!Number.isFinite(actual) || Math.abs(actual - requested) > 60 * 60_000 || easternDate(new Date(actual)) !== easternDate(new Date(requested)) || intent.priorScheduledTimes.some(time => Date.parse(time) === actual)) return "PENDING";
  }
  return "CONFIRMED";
}

/** The live (newest-revision) group. A group whose every sibling is dead
 * (refused with nothing at Swello, or cancelled there) has no remote post to
 * PATCH: it comes back with `dead` for the reschedule path (B2). */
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
  const dead = schedules.length > 0 && schedules.every(op => isDeadSwelloSchedule(op, all));
  const stamp = parseSwelloScheduleAuthorization(schedules[0]?.authorizationSnapshot);
  if (!stamp || stamp.source.userId !== scope.userId || stamp.source.campaignId !== post.campaignId || stamp.source.scheduledPostId !== post.id || schedules.length !== stamp.expectedOperationCount || schedules.length !== stamp.operationIds.length || (!dead && new Set(schedules.map(op => op.remoteContentId)).size !== schedules.length)) return refuse("INVALID_GROUP");
  for (const op of schedules) {
    const source = stamp.source.targets.find(target => target.accountMappingId === op.accountMappingId);
    if (!source || !stamp.operationIds.includes(op.id) || stamp.operationHashes[op.id] !== op.requestHash || digest(op.requestBody) !== op.requestHash || canonicalSwelloRequest(op.authorizationSnapshot) !== canonicalSwelloRequest(stamp)) return refuse(dead ? "INVALID_GROUP" : "GROUP_NOT_CONFIRMED");
    if (dead) {
      // Same rows, same place in the order as the live path below (before the
      // slot lock), without its entitlement checks: retirement re-validates.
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
  if (dead) {
    if (["PUBLISHED", "PARTIALLY_PUBLISHED", "PUBLISHING"].includes(post.status) || targets.some(target => target.status === "PUBLISHED" || target.publishedAt || target.providerPostId || target.platformPostId)) return refuse("TERMINAL");
    return { post, campaign, all, schedules, tied, stamp, targets, revision, dead };
  }
  if (sending && (post.status !== "SCHEDULED" || targets.some(target => target.status !== "SCHEDULED" || target.publishedAt || target.providerPostId || target.platformPostId) || schedules.some(op => op.remoteStatus && !["scheduled", "queued", "assigned"].includes(op.remoteStatus)))) return refuse("TERMINAL");
  if (tied.some(op => op.action === "CANCEL")) return refuse("CANCELLATION_REQUESTED");
  return { post, campaign, all, schedules, tied, stamp, targets, revision, dead };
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
    const patch = validateSwelloEdit({
      ...(edit.description !== undefined || edit.hashtags !== undefined ? { caption: buildFinalCaption(edit.description !== undefined ? edit.description : group.post.description, edit.hashtags !== undefined ? edit.hashtags : group.post.hashtags, group.campaign!.defaultHashtags) } : {}),
      ...(edit.scheduledAt !== undefined ? { scheduled_for: edit.scheduledAt } : {}),
    });
    await assertRescheduleEntitlement(tx, scope.userId, patch);
    if (slotLimits && patch.scheduled_for) await assertBoostedSlotInTx(tx, { connectedAccountIds: group.targets.map(target => target.connectedAccountId), scheduledAt: new Date(patch.scheduled_for), excludePostId: group.post.id, limits: slotLimits });
    if (group.dead) return { reschedule: await reopenDeadGroupInTx(tx, scope, group, patch, edit) };
    const previous = group.tied.filter(op => op.action === "PATCH").sort((a, b) => a.revision - b.revision);
    // PATCH revisions are unique per account across every schedule revision.
    const revision = Math.max(0, ...group.all.filter(op => op.action === "PATCH").map(op => op.revision));
    const latest = previous.filter(op => op.revision === revision);
    // The same edit replays its intent, unless Swello refused it for a reason
    // a resend can clear (400/401/404/429/503): then it is a fresh attempt
    // (B3). LOCKED stays locked for that slot, so it replays.
    if (latest.length && !latest.some(op => op.state === "REFUSED" && op.refusalCode !== "LOCKED") && latest.every(op => canonicalSwelloRequest((op.requestBody as Prisma.JsonObject).patch) === canonicalSwelloRequest(patch))) return { ids: latest.map(op => op.id) };
    if (previous.some(op => !isSettledSwelloEdit(op))) return refuse("MUTATION_PENDING");
    const result: string[] = [];
    for (const schedule of group.schedules) {
      const source = group.stamp.source.targets.find(target => target.accountMappingId === schedule.accountMappingId)!;
      const priorScheduledTimes = [schedule.remoteScheduledFor, ...previous.filter(op => op.accountMappingId === schedule.accountMappingId).map(op => op.remoteScheduledFor)].filter((date): date is Date => !!date).map(date => date.toISOString());
      if (!priorScheduledTimes.length) return refuse("MISSING_SCHEDULE_PROOF");
      if (Date.parse(priorScheduledTimes[priorScheduledTimes.length - 1]) - Date.now() <= 2 * 60 * 60_000) return refuse("LOCKED");
      const priorCaptions = [(schedule.requestBody as Prisma.JsonObject).caption, ...previous.filter(op => op.accountMappingId === schedule.accountMappingId).map(op => ((op.requestBody as Prisma.JsonObject).patch as Prisma.JsonObject)?.caption)].filter((caption): caption is string => typeof caption === "string");
      const op = await prepareSwelloOperationInTx(tx, { ...scope, accountMappingId: schedule.accountMappingId, action: "PATCH", revision: revision + 1, requestBody: { patch, priorScheduledTimes, priorCaptions, platform: source.platform.toLowerCase(), scheduleOperationId: schedule.id, edit: JSON.parse(JSON.stringify(edit)) } });
      result.push(op.id);
    }
    return { ids: result };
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
      const patch = validateSwelloEdit((op.requestBody as Prisma.JsonObject).patch);
      await assertRescheduleEntitlement(tx, scope.userId, patch);
      return claimSwelloOperationInTx(tx, op.id, scope.userId, new Date(), { version: op.version, requestHash: op.requestHash, action: "PATCH" });
    }, TX);
    if (claimed) {
      // The durable claim is deliberately never reset, even if killed before HTTP.
      let state = "UNKNOWN", refusalCode: string | null = null;
      try {
        const sendConfig = swelloScheduleDispatchConfig();
        if (!sendConfig) throw new Error("Disabled before send");
        await new SwelloClient({ ...sendConfig, timeoutMs: 10_000 }, dependencies).patch(claimed.remoteContentId!, patchSchema.parse((claimed.requestBody as Prisma.JsonObject).patch));
        state = "RECEIPT_PENDING";
      } catch (error) {
        // Documented outcomes settle the edit so a later edit or cancel is
        // allowed (B3): 423 locked, a 400/401/404 or needs_confirmation (no
        // change made), and 429/503 (not processed; the creator may resend).
        // Only timeouts and transport loss stay UNKNOWN for the readback.
        const verdict = classifySwelloMutationError(error);
        if (verdict.kind === "LOCKED") { state = "REFUSED"; refusalCode = "LOCKED"; }
        else if (verdict.kind === "REFUSED" || verdict.kind === "RETRYABLE") { state = "REFUSED"; refusalCode = verdict.code; }
        else if (verdict.kind === "CONFIRMATION_REQUIRED") { state = "REFUSED"; refusalCode = "NEEDS_CONFIRMATION"; }
      }
      await prisma.swelloOperation.updateMany({ where: { id, state: "ATTEMPTING", version: claimed.version, attemptToken: claimed.attemptToken, requestHash: claimed.requestHash }, data: { state, refusalCode, version: { increment: 1 } } });
    }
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
  return { status: "RESULTS", results };
}

/** Inside the edit transaction (locks held): retire the dead group and refund
 * it, then re-open the post at the new time. Returns the next revision. */
async function reopenDeadGroupInTx(tx: Prisma.TransactionClient, scope: Scope, group: Awaited<ReturnType<typeof groupInTx>>, patch: Patch, edit: Edit) {
  if (!patch.scheduled_for) return refuse("RESCHEDULE_REQUIRED");
  await retireDeadSwelloGroupInTx(tx, scope);
  // A held post stays held: approval is the posting gate, not the schedule.
  const status = group.post.status === "PENDING_APPROVAL" ? "PENDING_APPROVAL" : "SCHEDULED";
  await tx.scheduledPost.update({ where: { id: scope.scheduledPostId }, data: { scheduledAt: new Date(patch.scheduled_for), status, ...(edit.description !== undefined ? { description: edit.description } : {}), ...(edit.hashtags !== undefined ? { hashtags: edit.hashtags } : {}) } });
  await tx.postTarget.updateMany({ where: { scheduledPostId: scope.scheduledPostId, providerPostId: null, platformPostId: null, publishedAt: null }, data: { status } });
  await tx.postLog.create({ data: { scheduledPostId: scope.scheduledPostId, level: "INFO", message: "Boosted posting: rescheduled after Swello did not take it. Credits were returned and it is being sent to Swello again at the new time." } });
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
      await tx.postLog.create({ data: { scheduledPostId: scope.scheduledPostId, level: "WARN", message: `Boosted posting: the new time is saved, but it could not be sent to Swello (${error.reason}). ${swelloRefusalCopy(error.reason)}` } });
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
  const intent = { ...(candidate.requestBody as object), remoteContentId: candidate.remoteContentId!, remotePostId: candidate.remotePostId!, remoteAccountId: candidate.remoteAccountId } as Intent;
  let observation: Record<string, unknown> | null = null;
  const seen = new Set<string>(), cursors = new Set<string>();
  let cursor: string | undefined, invalid = false;
  try {
    const client = new SwelloClient({ ...config, timeoutMs: 5_000 }, dependencies);
    for (let pageNumber = 0; pageNumber < 3; pageNumber++) {
      if (!active()) break;
      const page = await client.posts({ status: "all", limit: 500, ...(cursor ? { cursor } : {}) });
      for (const row of page.data.posts) {
        if (seen.has(row.id)) invalid = true;
        seen.add(row.id);
        if (row.id === candidate.remotePostId) observation = row;
      }
      if (observation || !page.data.has_more) break;
      if (!page.data.next_cursor || cursors.has(page.data.next_cursor)) { invalid = true; break; }
      cursor = page.data.next_cursor; cursors.add(cursor);
    }
  } catch { observation = null; invalid = true; }
  return prisma.$transaction(async tx => {
    const group = await groupInTx(tx, scope, false);
    const op = group.all.find(row => row.id === id);
    if (!active() || !op || op.version !== candidate.version || op.attemptToken !== candidate.attemptToken || op.requestHash !== candidate.requestHash || op.remotePostId !== candidate.remotePostId || op.remoteContentId !== candidate.remoteContentId) return { operationId: id, status: "STALE" };
    const target = group.targets.find(row => row.id === group.stamp.source.targets.find(source => source.accountMappingId === op.accountMappingId)?.targetId);
    const schedule = group.schedules.find(row => row.accountMappingId === op.accountMappingId)!;
    const localTerminal = !target || target.status !== "SCHEDULED" || !!target.publishedAt || !!target.providerPostId || (schedule.remoteStatus && !["scheduled", "queued", "assigned"].includes(schedule.remoteStatus));
    const proof = !invalid && observation ? evaluateSwelloEditReadback(intent, observation) : "PENDING";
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
