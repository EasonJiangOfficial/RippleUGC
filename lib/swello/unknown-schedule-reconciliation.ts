import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { CREDIT_TX_OPTIONS } from "@/lib/credits/tx";
import { createNotification } from "@/lib/notification-service";
import { SwelloClient, type SwelloUnparsedRow } from "./client";
import type { SwelloConfig } from "./config";
import type { SwelloPost } from "./types";
import { parseSwelloScheduleAuthorization } from "./authorization";
import { refundSkippedFacebookCrosspost, refundUnpostedSwelloGroupInTx, swelloAccountLabels } from "./remote-cancellation";
import { confirmedFacebookNotLinked, facebookCrosspostSkipped } from "./confirmation-warning-codes";
import { isDeadSwelloSchedule, isNotLiveSwelloSchedule, isRefusedTrialReelSchedule, SWELLO_RETRY_PREFIX } from "./errors";
import { swelloRefusalCopy, swelloRefusalCopyNoCredits } from "./refusal-copy";
import { writeSettledPostStatus } from "@/lib/planner/publish-creative-phase";
import { recordAlert } from "@/lib/alerts/record";
import { swelloTrialReelRefundKey } from "./billing-allocation";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";

const TX = { ...CREDIT_TX_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };
/** Swello resolves a stuck submission after 10 minutes (GET /v1/capabilities
 * `submissions.stuck_after_minutes`). Absence is only read as "never received"
 * well after that, so an in-flight or still-processing POST is never settled. */
export const SWELLO_UNKNOWN_SETTLE_MS = 30 * 60 * 1000;
const MAX_OPERATIONS = 5;
const MAX_PAGES = 3;
/** Swello jitters each account up to +/-60 minutes around the requested time. */
const JITTER_MS = 61 * 60 * 1000;
export const NOT_RECEIVED = "NOT_RECEIVED";

export type UnknownScheduleVerdict = "received" | "not_received" | "unresolved" | "stale";
export type UnknownScheduleResult = { checked: number; received: number; notReceived: number; unresolved: number; stale: number; plan: Array<{ operationId: string; verdict: UnknownScheduleVerdict; remotePostId?: string }> };

/** What a SCHEDULE attempt with no remote IDs looks like in the feed. */
export type UncertainSchedule = { id: string; firstAttemptAt: Date | null; remoteAccountId: number; requestBody: Prisma.JsonValue; accountMapping: { platform: string } };
/** `unparsed`: rows the strict schema could not read (raw identity fields
 * only). One that could be the operation's post rules out absence. */
export type ScheduleFeed = { rows: SwelloPost[]; complete: boolean; unparsed?: SwelloUnparsedRow[] };
/** `facebookCrosspost`: the row's own word on the Facebook cross-post, when it gives one (K14). */
export type ScheduleEvidence = { verdict: "received"; match: { id: string; content_id: number; scheduledFor?: Date; facebookCrosspost?: boolean } } | { verdict: "not_received" } | { verdict: "unresolved" };

/** UTC date one day before the earliest attempt: covers `since` read as a
 * creation date or as a scheduled date (every attempt precedes its slot). */
export function swelloFeedSince(attempts: Array<Date | null>, now: Date): string {
  const times = attempts.filter((date): date is Date => !!date).map(date => date.getTime());
  return new Date((times.length ? Math.min(...times) : now.getTime()) - 86_400_000).toISOString().slice(0, 10);
}

/** GET /v1/posts with `since`, every row parsed on its own, bounded pages.
 * Rows that already belong to another of our operations are removed. */
export async function readSwelloScheduleFeed(client: SwelloClient, query: { status: "all" | "scheduled"; since: string }, maxPages = MAX_PAGES): Promise<ScheduleFeed> {
  const rows: SwelloPost[] = [];
  const unparsed: NonNullable<ScheduleFeed["unparsed"]> = [];
  const cursors = new Set<string>();
  let cursor: string | undefined, complete = false;
  for (let page = 0; page < maxPages; page++) {
    const result = await client.postsPage({ ...query, limit: 500, ...(cursor ? { cursor } : {}) });
    rows.push(...result.rows);
    unparsed.push(...(result.unparsed ?? []));
    if (!result.hasMore) { complete = true; break; }
    if (!result.nextCursor || cursors.has(result.nextCursor)) break;
    cursors.add(result.nextCursor); cursor = result.nextCursor;
  }
  const known = rows.length ? await prisma.swelloOperation.findMany({ where: { remotePostId: { in: [...new Set(rows.map(row => row.id))] } }, select: { remotePostId: true } }) : [];
  const owned = new Set(known.map(row => row.remotePostId));
  return { rows: rows.filter(row => !owned.has(row.id)), complete, unparsed };
}

/** Documented fields only (platform, account_id, requested/jittered time,
 * posted_at, content_id), never the undocumented client_reference filter. One
 * exact row is receipt; none in a complete feed is absence; anything a row
 * cannot rule out (no account_id, no time) leaves it unresolved. */
export function swelloScheduleEvidence(op: UncertainSchedule, feed: ScheduleFeed): ScheduleEvidence {
  const body = op.requestBody && typeof op.requestBody === "object" && !Array.isArray(op.requestBody) ? op.requestBody as Record<string, unknown> : {};
  const requested = typeof body.scheduled_for === "string" ? Date.parse(body.scheduled_for) : NaN;
  if (!Number.isFinite(requested) || !op.firstAttemptAt) return { verdict: "unresolved" };
  const platform = op.accountMapping.platform.toLowerCase();
  const exact: Array<{ id: string; content_id: number; scheduledFor?: Date; facebookCrosspost?: boolean }> = [];
  // A row Ripple could not read is this post unless its own platform, account
  // or time says otherwise (K6: a 'processing' row read as absence was
  // refunded and could be sent twice). The same time rule as a readable row,
  // so one unreadable row of someone else's post never blocks every send on
  // its platform. Unsupported platforms never match.
  const time = (value: unknown) => typeof value === "string" ? Date.parse(value) : NaN;
  let ambiguous = (feed.unparsed ?? []).filter(row => {
    if (typeof row.platform === "string" && row.platform.toLowerCase() !== platform) return false;
    if (Number.isInteger(row.account_id) && row.account_id !== op.remoteAccountId) return false;
    const posted = time(row.posted_at), requestedFor = time(row.requested_for), scheduledFor = time(row.scheduled_for);
    if (Number.isFinite(posted) && posted < op.firstAttemptAt!.getTime() - 60_000) return false;
    return Number.isFinite(requestedFor) ? requestedFor === requested : !Number.isFinite(scheduledFor) || Math.abs(scheduledFor - requested) <= JITTER_MS;
  }).length;
  for (const row of feed.rows) {
    const extra = row as Record<string, unknown>;
    if (row.platform !== platform || (row.account_id !== undefined && row.account_id !== op.remoteAccountId)) continue;
    const posted = row.posted_at ? Date.parse(row.posted_at) : NaN;
    if (Number.isFinite(posted) && posted < op.firstAttemptAt.getTime() - 60_000) continue;
    const requestedFor = typeof extra.requested_for === "string" ? Date.parse(extra.requested_for) : NaN;
    const scheduledFor = typeof extra.scheduled_for === "string" ? Date.parse(extra.scheduled_for) : NaN;
    if (Number.isFinite(requestedFor) ? requestedFor !== requested : Number.isFinite(scheduledFor) && Math.abs(scheduledFor - requested) > JITTER_MS) continue;
    if (row.account_id === undefined || typeof row.content_id !== "number" || (!Number.isFinite(requestedFor) && !Number.isFinite(scheduledFor))) { ambiguous++; continue; }
    exact.push({ id: row.id, content_id: row.content_id, ...(Number.isFinite(scheduledFor) ? { scheduledFor: new Date(scheduledFor) } : {}), ...(typeof extra.facebook_crosspost === "boolean" ? { facebookCrosspost: extra.facebook_crosspost } : {}) });
  }
  if (exact.length === 1 && ambiguous === 0) return { verdict: "received", match: exact[0] };
  if (exact.length === 0 && ambiguous === 0 && feed.complete) return { verdict: "not_received" };
  return { verdict: "unresolved" };
}

/** GET-only resolution of a SCHEDULE attempt whose POST outcome is uncertain
 * (UNKNOWN, or ATTEMPTING with a long-expired lease) and that holds no remote
 * IDs. A since-bounded feed matched on documented fields is the evidence:
 *   one matching post -> RECEIPT_PENDING with its IDs (the receipt pass confirms);
 *   no post, settled  -> REFUSED/NOT_RECEIVED, the target FAILED, the creator
 *                        told, and an unposted group refunded.
 * Never POSTs, never re-sends. Anything else stays unresolved. */
export async function reconcileUnknownSwelloSchedules(
  config: SwelloConfig,
  options: { shouldContinue?: () => boolean; dryRun?: boolean; operationIds?: string[]; now?: () => Date; fetch?: typeof fetch } = {},
): Promise<UnknownScheduleResult> {
  const clock = options.now ?? (() => new Date());
  const go = () => options.shouldContinue?.() !== false;
  const result: UnknownScheduleResult = { checked: 0, received: 0, notReceived: 0, unresolved: 0, stale: 0, plan: [] };
  const settledBefore = new Date(clock().getTime() - SWELLO_UNKNOWN_SETTLE_MS);
  const candidates = await prisma.swelloOperation.findMany({
    where: {
      action: "SCHEDULE", remoteContentId: null, remotePostId: null, firstAttemptAt: { lte: settledBefore },
      AND: [
        { OR: [{ state: "UNKNOWN" }, { state: "ATTEMPTING", leaseExpiresAt: { lte: settledBefore } }] },
        // A parked 429/503 belongs to the checked retry pass (recover-intents).
        { OR: [{ refusalCode: null }, { NOT: { refusalCode: { startsWith: SWELLO_RETRY_PREFIX } } }] },
      ],
      ...(options.operationIds ? { id: { in: options.operationIds } } : {}),
    },
    select: { id: true, version: true, state: true, clientReference: true, remoteAccountId: true, firstAttemptAt: true, requestBody: true, accountMapping: { select: { platform: true } } },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }], take: MAX_OPERATIONS,
  });
  if (!candidates.length || !go()) return result;
  let feed: ScheduleFeed | null = null;
  try {
    feed = await readSwelloScheduleFeed(new SwelloClient({ ...config, timeoutMs: 10_000 }, { fetch: options.fetch }), { status: "all", since: swelloFeedSince(candidates.map(op => op.firstAttemptAt), clock()) });
  } catch {
    feed = null; // a failed read is never evidence of absence
  }
  for (const op of candidates) {
    if (!go()) break;
    const evidence: ScheduleEvidence = feed ? swelloScheduleEvidence(op, feed) : { verdict: "unresolved" };
    const match = evidence.verdict === "received" ? evidence.match : undefined;
    result.checked++;
    if (options.dryRun || evidence.verdict === "unresolved") {
      result.plan.push({ operationId: op.id, verdict: evidence.verdict, ...(match ? { remotePostId: match.id } : {}) });
      result[evidence.verdict === "not_received" ? "notReceived" : evidence.verdict]++;
      if (!options.dryRun) await keepUnresolved(op, clock());
      continue;
    }
    const applied = await settleUncertainSwelloSchedule(op, evidence, clock);
    result.plan.push({ operationId: op.id, verdict: applied, ...(match ? { remotePostId: match.id } : {}) });
    result[applied === "not_received" ? "notReceived" : applied]++;
  }
  return result;
}

/** An attempt the feed could not settle goes to the back of the oldest-first
 * page, so five that never settle cannot starve every newer one; once its slot
 * (plus Swello's jitter) has passed, a person is told: nothing else will
 * refund, notify or resend it (K6). */
async function keepUnresolved(op: { id: string; version: number; requestBody: Prisma.JsonValue }, now: Date) {
  await prisma.swelloOperation.updateMany({ where: { id: op.id, version: op.version }, data: { updatedAt: now } });
  const body = op.requestBody && typeof op.requestBody === "object" && !Array.isArray(op.requestBody) ? op.requestBody as Record<string, unknown> : {};
  const slot = typeof body.scheduled_for === "string" ? Date.parse(body.scheduled_for) : NaN;
  // recordAlert never throws, and keeps one open row per operation.
  if (Number.isFinite(slot) && now.getTime() > slot + JITTER_MS) await recordAlert({ severity: "ERROR", source: ALERT_SOURCES.SWELLO_RECONCILIATION, code: ALERT_CODES.BOOSTED_SEND_UNRESOLVED, message: "A Boosted send whose answer was lost is still unresolved after its posting time. Check the post at the posting partner.", entityType: "SwelloOperation", entityId: op.id });
}

/** Apply received / not_received evidence to one uncertain attempt under the
 * post, target and operation locks, CAS on the version read before HTTP. */
export async function settleUncertainSwelloSchedule(
  op: { id: string; version: number; state: string; clientReference: string },
  evidence: Exclude<ScheduleEvidence, { verdict: "unresolved" }>,
  clock: () => Date = () => new Date(),
): Promise<"received" | "not_received" | "stale"> {
  const applied = await prisma.$transaction(async tx => {
    const row = await tx.swelloOperation.findUnique({ where: { id: op.id }, select: { scheduledPostId: true } });
    if (!row) return { verdict: "stale" as const };
    // Same lock order as status-sync: post, targets, then operations.
    await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${row.scheduledPostId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "PostTarget" WHERE "scheduledPostId"=${row.scheduledPostId} ORDER BY id FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE "scheduledPostId"=${row.scheduledPostId} ORDER BY id FOR UPDATE`;
    const current = await tx.swelloOperation.findUnique({ where: { id: op.id } });
    if (!current || current.version !== op.version || current.state !== op.state || current.remoteContentId !== null || current.remotePostId !== null || current.clientReference !== op.clientReference) return { verdict: "stale" as const };
    // The slideout's Activity Log shows these lines: the account by name,
    // never "Swello" or a remote id (D4).
    const account = (await swelloAccountLabels(tx, [current.accountMappingId])).get(current.accountMappingId);
    if (evidence.verdict === "received") {
      // K14: adopting the post adopts its Facebook evidence. The row's own word,
      // or (silent) a confirmed facebook_not_linked: the forced resend landed.
      // A skip the send reply already recorded stays owed unless the row says
      // Facebook went. Owed is written with the receipt, so it survives a crash.
      const attempt = await tx.swelloConfirmationAttempt.findUnique({ where: { operationId: current.id }, select: { warningEvidence: true } });
      const word = evidence.match.facebookCrosspost;
      const owed = word !== true && (current.facebookSkip === "OWED" || facebookCrosspostSkipped(word, confirmedFacebookNotLinked(attempt?.warningEvidence)));
      // The jittered time is the edit path's schedule proof (remote-edit).
      await tx.swelloOperation.update({ where: { id: current.id }, data: { state: "RECEIPT_PENDING", remoteContentId: evidence.match.content_id, remotePostId: evidence.match.id, receiptObservedAt: clock(), ...(evidence.match.scheduledFor ? { remoteScheduledFor: evidence.match.scheduledFor } : {}), ...(owed ? { facebookSkip: "OWED" } : current.facebookSkip ? { facebookSkip: null } : {}), version: { increment: 1 } } });
      await tx.postLog.create({ data: { scheduledPostId: current.scheduledPostId, level: "INFO", message: `Boosted posting: the posting partner did receive this post for ${account}; tracking it now.` } });
      const userId = owed ? (await tx.scheduledPost.findUnique({ where: { id: current.scheduledPostId }, select: { userId: true } }))?.userId : undefined;
      return { verdict: "received" as const, facebook: userId ? { userId, remotePostId: evidence.match.id } : null };
    }
    const settled = await refuseSwelloScheduleInTx(tx, current, { refusalCode: NOT_RECEIVED, level: "ERROR", message: `Boosted posting: the posting partner never received this post for ${account}. It was not sent again. Reschedule it to try again.` });
    return { verdict: "not_received" as const, notice: { scheduledPostId: current.scheduledPostId, ...settled } };
  }, TX);
  if (applied.verdict === "not_received") await notifySwelloScheduleRefused({ operationId: op.id, code: NOT_RECEIVED, ...applied.notice });
  // After commit, like every K14 refund. It never throws; a miss stays owed
  // for the next receipt-reconciliation tick (refundOwedFacebookCrossposts).
  if (applied.verdict === "received" && applied.facebook) await refundSkippedFacebookCrosspost({ operationId: op.id, ...applied.facebook });
  return applied.verdict;
}

/**
 * Settle one SCHEDULE operation that Swello will never hold, inside the caller's
 * transaction (which must already hold the post, target and operation locks):
 * the operation becomes REFUSED with `refusalCode`, its target FAILED, the post
 * rolls up once every target is terminal (all-cancelled stays with the
 * cancellation flow), and the post gets one PostLog. Never sends. The refused
 * account's credit share is returned in this same transaction, even while its
 * siblings stay live (refundUnpostedSwelloGroupInTx), so a crash anywhere in
 * it rolls back the refund with the state, and a retry does both once.
 * Shared by NOT_RECEIVED reconciliation, the dispatcher's send-time slot
 * refusal and documented Swello errors, and settled skipped intents.
 * The caller sends `notifySwelloScheduleRefused` after commit.
 */
export async function refuseSwelloScheduleInTx(
  tx: Prisma.TransactionClient,
  current: { id: string; scheduledPostId: string; accountMappingId: string; authorizationSnapshot: Prisma.JsonValue },
  outcome: { refusalCode: string; level: "ERROR" | "WARN"; message: string },
): Promise<{ userId: string | null; refundedCredits: number }> {
  await tx.swelloOperation.update({ where: { id: current.id }, data: { state: "REFUSED", refusalCode: outcome.refusalCode, version: { increment: 1 } } });
  const stamp = parseSwelloScheduleAuthorization(current.authorizationSnapshot);
  const targetId = stamp?.source.targets.find(t => t.accountMappingId === current.accountMappingId)?.targetId;
  const target = targetId ? await tx.postTarget.findUnique({ where: { id: targetId }, select: { id: true, status: true, scheduledPostId: true } }) : null;
  if (target && target.scheduledPostId === current.scheduledPostId && ["SCHEDULED", "PUBLISHING", "PENDING_APPROVAL"].includes(target.status)) {
    await tx.postTarget.update({ where: { id: target.id }, data: { status: "FAILED" } });
  }
  const post = await tx.scheduledPost.findUnique({ where: { id: current.scheduledPostId }, select: { status: true, userId: true } });
  const targets = await tx.postTarget.findMany({ where: { scheduledPostId: current.scheduledPostId }, select: { status: true } });
  if (post && targets.length && post.status !== "PUBLISHED" && targets.every(t => ["PUBLISHED", "FAILED", "CANCELLED"].includes(t.status)) && targets.some(t => t.status !== "CANCELLED")) {
    const published = targets.filter(t => t.status === "PUBLISHED").length;
    await writeSettledPostStatus(tx, current.scheduledPostId, published === targets.length ? "PUBLISHED" : published > 0 ? "PARTIALLY_PUBLISHED" : "FAILED");
  }
  await tx.postLog.create({ data: { scheduledPostId: current.scheduledPostId, level: outcome.level, message: outcome.message } });
  const refundedCredits = await refundUnpostedSwelloGroupInTx(tx, current.scheduledPostId);
  return { userId: post?.userId ?? null, refundedCredits };
}

/** The creator's notice for refused sends (in-app + email): ONE per post and
 * revision, however many of its accounts are refused (the cause, then each
 * SIBLING_REFUSED). A later refusal in the same revision rewrites that one
 * notice in place with the whole story: no second row, no second email. The
 * PostLog keeps one line per operation.
 * Built after commit from committed facts only: REFUSED is terminal and a
 * refund is permanent, so a later read only ever sees more, and the rewrite
 * after a dedupe re-reads so it never shows less than the winner wrote.
 * Credits come from the ledger (`swello:share:<op>`), so `refundedCredits` is
 * ignored. Best effort: a failed notification never undoes the settlement. */
export async function notifySwelloScheduleRefused(input: { userId: string | null; scheduledPostId: string; operationId: string; code: string; refundedCredits?: number; detail?: string }) {
  const userId = input.userId;
  if (!userId) return;
  try {
    const notice = await refusalNotice(input);
    if (!notice) return;
    const sent = await createNotification({ userId, type: "POST_FAILED", title: notice.title, body: notice.body, linkUrl: `/posts/${input.scheduledPostId}`, dedupeKey: notice.dedupeKey });
    if (!sent.deduped) return;
    const fresh = await refusalNotice(input);
    if (fresh) await prisma.notification.updateMany({ where: { dedupeKey: fresh.dedupeKey, userId }, data: { title: fresh.title, body: fresh.body } });
  } catch { /* best effort */ }
}

const SIBLING_COPY = swelloRefusalCopy("SIBLING_REFUSED");

/** The one notice for this operation's revision, from committed facts. */
async function refusalNotice(input: { scheduledPostId: string; operationId: string; detail?: string }) {
  const all = await prisma.swelloOperation.findMany({ where: { scheduledPostId: input.scheduledPostId }, orderBy: { id: "asc" } });
  const op = all.find(row => row.id === input.operationId);
  if (!op) return null;
  const group = all.filter(row => row.action === "SCHEDULE" && row.revision === op.revision);
  const refused = group.filter(row => row.state === "REFUSED" && row.remoteContentId === null && row.remotePostId === null);
  if (!refused.length) return null;
  // A pre-funded post's trial reel refused at authorization gets its unit back
  // under the post+revision key (authorization.ts), not a per-op share key.
  const trialKey = swelloTrialReelRefundKey(input.scheduledPostId, op.revision);
  const returned = await prisma.creditLedgerEntry.findMany({ where: { idempotencyKey: { in: [...refused.map(row => `swello:share:${row.id}`), trialKey] } }, select: { amountCredits: true, idempotencyKey: true } });
  const credits = returned.reduce((sum, row) => sum + row.amountCredits.toNumber(), 0);
  // A row with no refund on the ledger never says its credits came back
  // (a trial reel refused at authorization on an unfunded save was never charged, D5).
  const refunded = new Set(returned.map(row => row.idempotencyKey));
  const back = (row: (typeof refused)[number]) => refunded.has(`swello:share:${row.id}`) || (refunded.has(trialKey) && isRefusedTrialReelSchedule(row));
  const sentences = [...new Set(refused.map(row => row.id === op.id && input.detail ? input.detail : back(row) ? swelloRefusalCopy(row.refusalCode) : swelloRefusalCopyNoCredits(row.refusalCode)))];
  const reasons = (sentences.length > 1 ? sentences.filter(sentence => sentence !== SIBLING_COPY) : sentences).join(" ");
  const dedupeKey = `swello-refused:${input.scheduledPostId}:r${op.revision}`;
  // Live = at the partner or in flight. Anything else left in the revision is
  // dead, or stranded for good by a refused sibling (authorized-claim). A
  // refused trial reel strands nobody (D6): its unclaimed siblings still go.
  const siblingsStillGo = refused.every(isRefusedTrialReelSchedule);
  if (!group.some(row => !isDeadSwelloSchedule(row, all) && (!isNotLiveSwelloSchedule(row) || (siblingsStillGo && row.state === "INTENT")))) {
    // A deal whose Boosted posting is paused (owner 2026-10-19) is not fixed by
    // a new time; the body names the real ways out.
    const paused = refused.some(row => row.refusalCode?.startsWith("BOOSTED_DEAL_"));
    return { dedupeKey, title: paused ? "Boosted posting is paused on this UGC deal" : "Choose a new time for your Boosted post", body: `${reasons} Nothing was posted.${credits > 0 ? ` Your ${credits} credits were returned.` : ""}` };
  }
  const labels = await swelloAccountLabels(prisma, refused.map(row => row.accountMappingId));
  const one = refused.length === 1;
  const names = new Intl.ListFormat("en", { type: "conjunction" }).format(refused.map(row => labels.get(row.accountMappingId)!));
  return { dedupeKey, title: "Part of your Boosted post was not scheduled", body: `${names} ${one ? "was" : "were"} not scheduled. ${reasons}${credits > 0 ? ` ${one ? "Its" : "Their"} ${credits} credits came back.` : ""}` };
}
