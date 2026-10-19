import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { SwelloClient } from "./client";
import { swelloConfig } from "./config";
import { isSettledSwelloEdit, isTiedToSwelloSchedule, SwelloError, type SwelloErrorKind } from "./errors";
import { parseSwelloScheduleAuthorization } from "./authorization";
import { canonicalSwelloRequest } from "./operation-journal";
import { swelloReferenceAgrees, type SwelloPost } from "./types";
import { createHash } from "node:crypto";
import { linkSwelloPlatformPostInTx } from "./platform-post-link";
import { enqueueSwelloPublicationEmailInTx, SNAPCHAT_LIVE_CAVEAT } from "./publication-email";
import { platformDisplayName } from "@/lib/platform-display";
import { linkFacebookCrosspostInTx } from "./facebook-crosspost-link";
import { createNotification } from "@/lib/notification-service";
import { swelloRefusalCopy } from "./refusal-copy";
import { swelloFeedSince } from "./unknown-schedule-reconciliation";
import { writeSettledPostStatus } from "@/lib/planner/publish-creative-phase";
import { refundFailedSwelloShareInTx, refundSwelloShareInTx, swelloAccountLabels } from "./remote-cancellation";
import { cancelNotLandedAtSwello, isSnapchatNotLanded, SNAPCHAT_NOT_LANDED, snapchatNotLandedCopy } from "./snapchat-not-landed";
import { getBoostedLimits } from "./capabilities";
import { CREDIT_TX_OPTIONS } from "@/lib/credits/tx";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";

const TX = { maxWait: 1_000, timeout: 3_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };
/** An observation can return credits (K5), so it gets the credit budget. */
const OBSERVATION_TX = { ...CREDIT_TX_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };
/** Targets not out yet. A held one is at Swello too (spec §2.1), so whatever
 * Swello does with it lands like a scheduled one (K4). */
const OPEN_TARGET = ["SCHEDULED", "PUBLISHING", "PENDING_APPROVAL"];
const MIN_POLL_MS = 60_000;
const DEFAULT_BUDGET = { maxOperations: 10, maxRequests: 6, maxDurationMs: 30_000 };
type Budget = typeof DEFAULT_BUDGET;
const digest = (value: unknown) => createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");

export type StatusReadFailureTelemetry = { kind: SwelloErrorKind | "UNEXPECTED"; status: number | null };

/** No provider body, request identity, caption, URL, token, or raw error text. */
export function statusReadFailureTelemetry(error: unknown): StatusReadFailureTelemetry {
  return error instanceof SwelloError
    ? { kind: error.kind, status: error.status }
    : { kind: "UNEXPECTED", status: null };
}

export function facebookCrosspostRetryWhere(scope: { userId: string; accountId: string }) {
  return {
    remoteStatus: "posted" as const,
    accountMapping: { platform: "INSTAGRAM" as const, connectedAccountId: scope.accountId },
    scheduledPost: { userId: scope.userId, targets: { some: { connectedAccountId: scope.accountId, status: "PUBLISHED" as const, igFacebookCrosspost: true, facebookCrosspostPlatformPost: { is: null }, connectedAccount: { boostedFacebookScrapeUrl: { not: null } } } } },
  };
}

/** Only public post paths. Never retain userinfo, fragments, arbitrary paths,
 * redirects, or query credentials from a provider envelope. */
export function safeSwelloPostUrl(raw: string | null, platform: string): string | null {
  if (!raw || raw.length > 2048) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    const host = url.hostname.toLowerCase();
    const allowed = platform === "instagram" ? /^(www\.)?instagram\.com$/.test(host) && /^\/(p|reel|tv)\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)
      : platform === "tiktok" ? /^(www\.)?tiktok\.com$/.test(host) && /^\/@[A-Za-z0-9._-]+\/video\/\d+\/?$/.test(url.pathname)
      : platform === "youtube" ? /^(www\.)?youtube\.com$/.test(host) && (/^\/shorts\/[A-Za-z0-9_-]{11}\/?$/.test(url.pathname) || (url.pathname === "/watch" && /^[A-Za-z0-9_-]{11}$/.test(url.searchParams.get("v") ?? "")))
      // No Spotlight URL has ever been observed (2026-10-19): host only, a
      // plain path, query and fragment dropped below.
      : platform === "snapchat" ? /^(www\.)?snapchat\.com$/.test(host) && /^\/[A-Za-z0-9._~@\/-]{1,512}$/.test(url.pathname)
      : false;
    if (!allowed) return null;
    const video = platform === "youtube" && url.pathname === "/watch" ? url.searchParams.get("v") : null;
    url.search = ""; url.hash = "";
    if (video) url.searchParams.set("v", video);
    return url.toString();
  } catch { return null; }
}

const candidateSelect = {
  id: true, version: true, scheduledPostId: true, accountMappingId: true, clientReference: true,
  remoteAccountId: true, remoteContentId: true, remotePostId: true, firstAttemptAt: true,
  scheduledPost: { select: { userId: true, campaignId: true, scheduledAt: true } },
  accountMapping: { select: { platform: true, creatorMappingId: true, connectedAccountId: true } },
} as const;
type Candidate = Prisma.SwelloOperationGetPayload<{ select: typeof candidateSelect }>;

/** `staleAfterHours` null: no Snapchat row in this batch is past its time, so
 * the not-landed rule (snapchat-not-landed.ts) has nothing to settle. */
async function persistObservation(candidate: Candidate, observation: SwelloPost | null, checkedAt: Date, observedAt: Date, providerCooldown = false, staleAfterHours: number | null = null) {
  return prisma.$transaction(async tx => {
    const uid = candidate.scheduledPost.userId, cid = candidate.scheduledPost.campaignId;
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${uid} FOR UPDATE`;
    if (cid) await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${cid} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${candidate.scheduledPostId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "PostTarget" WHERE "scheduledPostId"=${candidate.scheduledPostId} ORDER BY id FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE "scheduledPostId"=${candidate.scheduledPostId} ORDER BY id FOR UPDATE`;
    const op = await tx.swelloOperation.findUnique({ where: { id: candidate.id } });
    // Rate limiting is provider-wide, not observation identity proof. Keep its
    // deadline even if another writer advanced this operation's version while
    // HTTP was in flight. Only bookkeeping changes; stale facts stay untouched.
    if (providerCooldown && op && op.scheduledPostId === candidate.scheduledPostId && op.action === "SCHEDULE") {
      if (!op.statusCheckedAt || op.statusCheckedAt < checkedAt) await tx.swelloOperation.update({ where: { id: op.id }, data: { statusCheckedAt: checkedAt, version: { increment: 1 } } });
      return op.version === candidate.version ? "unresolved" as const : "stale" as const;
    }
    if (!op || op.scheduledPostId !== candidate.scheduledPostId || op.accountMappingId !== candidate.accountMappingId || op.version !== candidate.version || op.state !== "RECEIPT_CONFIRMED" || op.action !== "SCHEDULE" || op.remoteAccountId !== candidate.remoteAccountId || op.remoteContentId !== candidate.remoteContentId || op.remotePostId !== candidate.remotePostId || op.clientReference !== candidate.clientReference) return "stale" as const;
    // Rotation is local bookkeeping, not a provider updated_since watermark.
    // It also rotates invalid/unavailable rows so they cannot starve siblings.
    const rotate = async () => {
      await tx.swelloOperation.update({ where: { id: op.id }, data: { statusCheckedAt: checkedAt, version: { increment: 1 } } });
      return "unresolved" as const;
    };
    if (!observation) return rotate();
    const post = await tx.scheduledPost.findUnique({ where: { id: candidate.scheduledPostId } });
    const campaign = cid ? await tx.campaign.findUnique({ where: { id: cid }, select: { userId: true } }) : null;
    if (!post || post.userId !== uid || post.campaignId !== cid || campaign?.userId !== uid || post.publishTransport !== "SWELLO" || post.publishJobId || post.publishHandoff || post.status === "CANCELLED") return rotate();
    // A denied post is watched for one fact only (K3): an account that went
    // out before its cancellation reached the posting partner.
    const denied = post.status === "REJECTED";
    if (denied && observation.status !== "posted") return rotate();
    const stamp = parseSwelloScheduleAuthorization(op.authorizationSnapshot);
    if (!stamp || stamp.source.userId !== uid || stamp.source.campaignId !== cid || stamp.source.scheduledPostId !== post.id || !stamp.operationIds.includes(op.id) || stamp.operationHashes[op.id] !== op.requestHash || digest(op.requestBody) !== op.requestHash) return rotate();
    const source = stamp.source.targets.find(row => row.accountMappingId === op.accountMappingId);
    const targets = await tx.postTarget.findMany({ where: { scheduledPostId: post.id } });
    if (!source || targets.length !== stamp.source.targets.length || targets.some(target => !stamp.source.targets.some(row => row.targetId === target.id && row.connectedAccountId === target.connectedAccountId))) return rotate();
    const target = targets.find(row => row.id === source.targetId)!;
    if ((target.providerPostId && target.providerPostId !== op.remotePostId) || (target.platformPostId && target.providerPostId !== op.remotePostId)) return rotate();
    if (source.connectedAccountId !== candidate.accountMapping.connectedAccountId || source.remoteAccountId !== op.remoteAccountId || source.platform !== candidate.accountMapping.platform) return rotate();
    await tx.$queryRaw`SELECT id FROM "SwelloCreatorMapping" WHERE id=${candidate.accountMapping.creatorMappingId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "ConnectedAccount" WHERE id=${source.connectedAccountId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "SwelloAccountMapping" WHERE id=${op.accountMappingId} FOR UPDATE`;
    const mapping = await tx.swelloAccountMapping.findUnique({ where: { id: op.accountMappingId }, include: { creatorMapping: true, connectedAccount: true } });
    if (!mapping || mapping.creatorMappingId !== candidate.accountMapping.creatorMappingId || mapping.connectedAccountId !== source.connectedAccountId || mapping.remoteAccountId !== op.remoteAccountId || mapping.platform !== source.platform || mapping.creatorMapping.creatorUserId !== uid || mapping.creatorMapping.campaignId !== cid || mapping.connectedAccount?.userId !== uid || mapping.connectedAccount.platform !== source.platform || mapping.connectedAccount.provider !== "PARTNER" || mapping.connectedAccount.providerAccountId !== String(op.remoteAccountId) || mapping.connectedAccount.platformUserId !== `partner:swello:${op.remoteAccountId}`) return rotate();
    // Edits and cancels of THIS schedule (or naming none: fail closed). Rows of
    // an older revision on the same account are history.
    const cancels = (await tx.swelloOperation.findMany({ where: { scheduledPostId: post.id, accountMappingId: op.accountMappingId, action: { not: "SCHEDULE" } } }))
      .filter(row => isTiedToSwelloSchedule(row, op.id) || !(row.requestBody && typeof row.requestBody === "object" && "scheduleOperationId" in row.requestBody));
    if (cancels.some(row => row.action === "PATCH"
      ? !isSettledSwelloEdit(row) && !["posted", "failed", "cancelled"].includes(observation.status)
      : row.action !== "CANCEL" || !["CANCEL_LOCKED", "CANCEL_UNCHANGED"].includes(row.state))) return rotate();
    // A terminal local result is stronger than an older remote read. Pending
    // cancellation likewise never becomes publication or a money decision.
    if (target.status === "CANCELLED" || (target.status === "PUBLISHED" && observation.status !== "posted") || (op.remoteStatus === "posted" && observation.status !== "posted")) return rotate();
    if (observation.status === "posted" && !observation.posted_at) return rotate();
    // The first terminal posted_at is binding. Swello revises posted_at on later
    // reads of the same verified post id; that is not a conflict, and refusing it
    // also refused the late URL, so the target never linked (Folk, 2026-10-04).
    const firstPostedAt = op.remoteStatus === "posted" && observation.status === "posted" ? op.remotePostedAt : null;
    const publishedAt = firstPostedAt ?? (observation.posted_at ? new Date(observation.posted_at) : null);
    if (publishedAt && ((!firstPostedAt && publishedAt > observedAt) || (op.remotePostedAt && op.remotePostedAt.getTime() !== publishedAt.getTime()) || (target.publishedAt && target.publishedAt.getTime() !== publishedAt.getTime()))) return rotate();
    const url = safeSwelloPostUrl(observation.url, observation.platform);
    // Swello's documented failure_reason (or "cancelled" when Swello itself
    // cancelled it): kept as the operation's code, never free text.
    const failureCode = observation.status === "failed" || observation.status === "cancelled"
      ? (typeof observation.failure_reason === "string" && /^[a-z0-9_]{1,64}$/.test(observation.failure_reason) ? observation.failure_reason.toUpperCase() : observation.status === "cancelled" ? "CANCELLED" : null)
      : null;
    // Owner 2026-10-19: "if the post doesnt land on snaphcat refund the
    // credits". Swello leaves late Snapchat posts queued for days, so a stale
    // window past its time settles it here as not landed.
    const notLanded = staleAfterHours !== null && source.platform === "SNAPCHAT" && OPEN_TARGET.includes(target.status) && isSnapchatNotLanded(observation, post.scheduledAt, observedAt, staleAfterHours);
    await tx.swelloOperation.update({ where: { id: op.id }, data: {
      remoteStatus: observation.status, ...(url ? { remoteUrl: url } : {}),
      ...(publishedAt ? { remotePostedAt: publishedAt } : {}),
      // A not-landed settlement keeps its code: our DELETE's "cancelled" is
      // the echo of that settlement, not a new reason.
      ...(failureCode ? (op.refusalCode === SNAPCHAT_NOT_LANDED ? {} : { refusalCode: failureCode }) : notLanded ? { refusalCode: SNAPCHAT_NOT_LANDED } : {}),
      // Preserve the first terminal observation to bound missing-link retries.
      remoteObservedAt: op.remoteStatus === "posted" && op.remoteObservedAt ? op.remoteObservedAt : observedAt,
      statusCheckedAt: checkedAt, version: { increment: 1 },
    } });
    let notice: StatusNotice | undefined;
    // A held post that went out anyway (its deadline cancel met the lock, or
    // never ran) is published like any other (K4); a denied one too (K3).
    // Staff are told either way, once: the target leaves its status here.
    const wentOut = observation.status === "posted" && ([...OPEN_TARGET, "FAILED"].includes(target.status) || (denied && target.status === "REJECTED"));
    if (wentOut) {
      await tx.postTarget.update({ where: { id: target.id }, data: { status: "PUBLISHED", publishedAt, providerPostId: op.remotePostId } });
      // Settled FAILED with its share returned, then Swello posted it anyway:
      // published, and the refund stands (nothing re-charges a share).
      if (target.status === "FAILED" && await tx.creditLedgerEntry.findUnique({ where: { idempotencyKey: `swello:share:${op.id}` }, select: { id: true } })) {
        const label = (await swelloAccountLabels(tx, [op.accountMappingId])).get(op.accountMappingId)!;
        await tx.postLog.create({ data: { scheduledPostId: post.id, level: "WARN", message: `Boosted posting: ${label} went out after all, after its credits were returned. They stay returned.` } });
      }
      notice = { kind: "posted", userId: uid, postId: post.id, operationId: op.id, platform: source.platform, ...(denied ? { denied } : target.status === "PENDING_APPROVAL" ? { unapproved: true } : {}) };
    } else if (OPEN_TARGET.includes(target.status) && (observation.status === "failed" || observation.status === "cancelled")) {
      // A Swello-side cancel we did not ask for (ours rotates above) or a
      // failed post: the target will not go out, its share comes back once
      // (credits pay for posts that go out), and the creator is told.
      await tx.postTarget.update({ where: { id: target.id }, data: { status: "FAILED" } });
      const refundedCredits = await refundFailedSwelloShareInTx(tx, op);
      notice = { kind: "failed", userId: uid, postId: post.id, operationId: op.id, platform: source.platform, code: failureCode, refundedCredits };
    } else if (notLanded) {
      await tx.postTarget.update({ where: { id: target.id }, data: { status: "FAILED" } });
      const share = await refundSwelloShareInTx(tx, op, label => `Boosted post: ${label} did not post on Snapchat`);
      const blocked = !share || share.money.blocked;
      // "The credits are back" only when they are: refunded now or before. An
      // exempt or unfunded post, or a stamp from when Snapchat was free, held
      // nothing for it (a 0 share).
      const back = !blocked && !!await tx.creditLedgerEntry.findUnique({ where: { idempotencyKey: `swello:share:${op.id}` }, select: { id: true } });
      const copy = snapchatNotLandedCopy(back, blocked);
      await tx.postLog.create({ data: { scheduledPostId: post.id, level: blocked ? "WARN" : "INFO", message: copy } });
      const label = share?.label ?? (await swelloAccountLabels(tx, [op.accountMappingId])).get(op.accountMappingId)!;
      notice = { kind: "failed", userId: uid, postId: post.id, operationId: op.id, platform: source.platform, code: SNAPCHAT_NOT_LANDED, refundedCredits: share?.money.refunded ?? 0, body: copy, cancel: op.remoteContentId ? { remoteContentId: op.remoteContentId, label } : undefined };
    }
    const freshTargets = await tx.postTarget.findMany({ where: { scheduledPostId: post.id }, select: { status: true } });
    const terminal = freshTargets.every(row => ["PUBLISHED", "FAILED", "CANCELLED"].includes(row.status));
    if (terminal && post.status !== "PUBLISHED") {
      const published = freshTargets.filter(row => row.status === "PUBLISHED").length;
      const status = published === freshTargets.length ? "PUBLISHED" : published > 0 ? "PARTIALLY_PUBLISHED" : "FAILED";
      // All-cancelled is owned exclusively by the cancellation/refund flow.
      if (freshTargets.some(row => row.status !== "CANCELLED")) await writeSettledPostStatus(tx, post.id, status);
    }
    if (observation.status === "posted") {
      await linkSwelloPlatformPostInTx(tx, op.id, op.version + 1);
      if (source.platform === "INSTAGRAM" && source.facebookCrosspost === true) {
        await linkFacebookCrosspostInTx(tx, { targetId: target.id, connectedAccountId: source.connectedAccountId, facebook: observation.facebook });
      }
      if (wentOut) {
        await enqueueSwelloPublicationEmailInTx(tx, { operationId: op.id, postId: post.id, targetId: target.id, userId: uid }, safeSwelloPostUrl);
      }
    }
    return { outcome: "applied" as const, notice };
  }, OBSERVATION_TX);
}

type StatusNotice = { kind: "posted" | "failed"; userId: string; postId: string; operationId: string; platform: string; code?: string | null; refundedCredits?: number; unapproved?: boolean; denied?: boolean; body?: string; cancel?: { remoteContentId: number; label: string } };

/** After commit, once per operation and outcome. Best effort. The posted
 * email stays with the publication outbox, so this one is in-app only. */
async function sendStatusNotice(notice: StatusNotice) {
  const platform = platformDisplayName(notice.platform);
  await createNotification(notice.kind === "posted"
    ? { userId: notice.userId, type: "POST_PUBLISHED", title: `Your Boosted post is live on ${platform}`, body: `Your Boosted post went out on ${platform}.${notice.platform === "SNAPCHAT" ? ` ${SNAPCHAT_LIVE_CAVEAT}` : ""}`, linkUrl: `/posts/${notice.postId}`, dedupeKey: `swello-posted:${notice.operationId}`, skipEmail: true }
    : { userId: notice.userId, type: "POST_FAILED", title: `Your Boosted post did not go out on ${platform}`, body: notice.body ?? `${swelloRefusalCopy(notice.code ?? "PLATFORM_REJECTED")}${notice.refundedCredits ? ` Its ${notice.refundedCredits} credits came back.` : ""}`, linkUrl: `/posts/${notice.postId}`, dedupeKey: `swello-failed:${notice.operationId}` },
  ).catch(() => undefined);
  // Once per operation: the target leaves its status in that one write.
  // recordAlert never throws (lib/alerts/record.ts).
  if (notice.unapproved) await recordAlert({ severity: "ERROR", source: ALERT_SOURCES.SWELLO_STATUS_SYNC, code: ALERT_CODES.BOOSTED_UNAPPROVED_POST_WENT_OUT, message: `An unapproved Boosted post went out on ${platform}`, entityType: "ScheduledPost", entityId: notice.postId, context: { operationId: notice.operationId } });
  if (notice.denied) await recordAlert({ severity: "ERROR", source: ALERT_SOURCES.SWELLO_STATUS_SYNC, code: ALERT_CODES.BOOSTED_DENIED_POST_WENT_OUT, message: `A denied Boosted post went out on ${platform}: its cancellation reached the posting partner too late. Take it down by hand.`, entityType: "ScheduledPost", entityId: notice.postId, context: { operationId: notice.operationId, platform: notice.platform } });
}

/** A since-bounded feed row is this candidate's when its globally unique id,
 * content and platform match; account_id and an echoed client_reference are
 * optional but must not contradict (the receipt pass applies the same rule).
 * Foreign rows are skipped, never a reason to distrust the read (B10). */
export function matchesSwelloCandidate(candidate: { remotePostId: string | null; remoteContentId: number | null; remoteAccountId: number; clientReference: string; accountMapping: { platform: string } }, row: SwelloPost): boolean {
  return row.id === candidate.remotePostId && row.content_id === candidate.remoteContentId && row.platform.toUpperCase() === candidate.accountMapping.platform && (row.account_id === undefined || row.account_id === candidate.remoteAccountId) && swelloReferenceAgrees(row.client_reference, candidate.clientReference);
}

/** Bounded since-bounded feed polling; no shared changed-feed watermark needed.
 * One remote write only: the best-effort DELETE of a Snapchat post settled as
 * not landed (snapchat-not-landed.ts), after its refund commits. No metrics or
 * earnings mutation. Confirmed publication
 * queues a per-operation email in the same transaction; it never sends here.
 * Existing PlatformPost identity links may be attached without changing facts. */
export async function syncSwelloPostStatuses(dependencies: { fetch?: typeof fetch; shouldContinue?: () => boolean } = {}, budget: Budget = DEFAULT_BUDGET, facebookAccountScope?: { userId: string; accountId: string }, operationIds?: string[]) {
  const result = { checked: 0, applied: 0, unresolved: 0, stale: 0, requests: 0, capped: false, readFailures: [] as StatusReadFailureTelemetry[] };
  if (process.env.SWELLO_STATUS_SYNC_ENABLED !== "true" || dependencies.shouldContinue?.() === false) return result;
  const config = swelloConfig();
  if (!config) return result;
  if (!Number.isInteger(budget.maxOperations) || budget.maxOperations < 1 || budget.maxOperations > 10 || !Number.isInteger(budget.maxRequests) || budget.maxRequests < 1 || budget.maxRequests > 6 || !Number.isInteger(budget.maxDurationMs) || budget.maxDurationMs < 1 || budget.maxDurationMs > 30_000) throw new Error("Invalid status sync budget");
  const deadline = Date.now() + budget.maxDurationMs;
  const candidates = await prisma.$transaction(async tx => {
    // A future checkedAt is a durable provider-wide Retry-After deadline, not
    // normal fairness rotation (which is always <= now). Check it before every
    // batch, including after restart, so untouched siblings cannot bypass it.
    if (await tx.swelloOperation.findFirst({ where: { action: "SCHEDULE", statusCheckedAt: { gt: new Date() } }, select: { id: true } })) return [];
    return tx.swelloOperation.findMany({ where: {
    action: "SCHEDULE", state: "RECEIPT_CONFIRMED", firstAttemptAt: { not: null }, remoteContentId: { not: null }, remotePostId: { not: null },
    ...(facebookAccountScope ? facebookCrosspostRetryWhere(facebookAccountScope) : {}),
    // Operator backfill only: posted rows whose missing-URL window already closed.
    ...(operationIds ? { id: { in: operationIds }, remoteStatus: "posted", remoteUrl: null } : {}),
    AND: [
      { OR: [{ statusCheckedAt: null }, { statusCheckedAt: { lte: new Date(Date.now() - MIN_POLL_MS) } }] },
      ...(facebookAccountScope || operationIds ? [] : [{ OR: [
        { remoteStatus: null },
        { remoteStatus: { notIn: ["posted", "failed", "cancelled"] } },
        { remoteStatus: "posted", remoteUrl: null, remoteObservedAt: { gte: new Date(Date.now() - 86_400_000) } },
      ] }]),
    ],
    }, select: candidateSelect, orderBy: [{ statusCheckedAt: { sort: "asc", nulls: "first" } }, { id: "asc" }], take: budget.maxOperations + 1 });
  }, TX);
  result.capped = candidates.length > budget.maxOperations;
  const batch = candidates.slice(0, budget.maxOperations);
  if (!batch.length) return result;
  // ONE since-bounded feed serves the whole batch; each row is parsed on its
  // own and matched by its globally unique id (B10). No client_reference.
  const found = new Map<string, SwelloPost>(), conflicting = new Set<string>();
  let checkedAt = new Date(), providerCooldown = false, cursor: string | undefined;
  const cursors = new Set<string>();
  const since = swelloFeedSince(batch.map(candidate => candidate.firstAttemptAt), new Date());
  try {
    while (Date.now() < deadline && result.requests < budget.maxRequests) {
      const pageConfig = swelloConfig();
      if (process.env.SWELLO_STATUS_SYNC_ENABLED !== "true" || !pageConfig || dependencies.shouldContinue?.() === false) { result.capped = true; break; }
      const client = new SwelloClient({ ...pageConfig, timeoutMs: Math.max(1, Math.min(5_000, deadline - Date.now())) }, dependencies);
      result.requests++;
      const page = await client.postsPage({ status: "all", since, limit: 500, ...(cursor ? { cursor } : {}) });
      for (const row of page.rows) {
        const candidate = batch.find(op => op.remotePostId === row.id);
        if (!candidate) continue;
        if (!matchesSwelloCandidate(candidate, row) || found.has(row.id)) conflicting.add(row.id);
        else found.set(row.id, row);
      }
      if (!page.hasMore || batch.every(op => found.has(op.remotePostId!) || conflicting.has(op.remotePostId!))) break;
      if (!page.nextCursor || cursors.has(page.nextCursor)) break;
      cursors.add(page.nextCursor); cursor = page.nextCursor;
      if (result.requests >= budget.maxRequests) result.capped = true;
    }
  } catch (error) {
    const failure = statusReadFailureTelemetry(error);
    result.readFailures.push(failure);
    console.warn(`[swello-status-sync] provider read failed: kind=${failure.kind} status=${failure.status ?? "none"}`);
    result.capped = true;
    if (error instanceof SwelloError && (error.status === 429 || error.retryAfterMs !== null)) {
      providerCooldown = true;
      const delay = error.retryAfterMs !== null && Number.isFinite(error.retryAfterMs) ? Math.max(0, error.retryAfterMs) : 300_000;
      checkedAt = new Date(Math.min(8_640_000_000_000_000, Date.now() + delay));
    }
  }
  // Swello's stale window, read only when a Snapchat row is already past its time.
  const now = new Date();
  const snapchatOverdue = batch.some(candidate => {
    const match = candidate.accountMapping.platform === "SNAPCHAT" && !conflicting.has(candidate.remotePostId!) ? found.get(candidate.remotePostId!) : undefined;
    // Ripple's time when the feed row carries no scheduled_for, as persistObservation does.
    return match ? isSnapchatNotLanded(match, candidate.scheduledPost.scheduledAt, now, 0) : false;
  });
  const staleAfterHours = snapchatOverdue ? (await getBoostedLimits({ fetch: dependencies.fetch })).staleAfterHours ?? 24 : null;
  let cooldownStored = false;
  for (const candidate of batch) {
    // The off switch and a shutdown stop the writes too, not only later pages.
    if (process.env.SWELLO_STATUS_SYNC_ENABLED !== "true" || dependencies.shouldContinue?.() === false) { result.capped = true; break; }
    const id = candidate.remotePostId!;
    const match = !conflicting.has(id) ? found.get(id) ?? null : null;
    // A provider-wide cooldown is stored once; the batch query honors it.
    if (providerCooldown && !match) {
      if (cooldownStored) continue;
      cooldownStored = true;
    }
    result.checked++;
    const persisted = await persistObservation(candidate, match, match ? new Date() : checkedAt, new Date(), providerCooldown && !match, staleAfterHours);
    if (typeof persisted === "string") { result[persisted]++; continue; }
    result.applied++;
    if (persisted.notice) await sendStatusNotice(persisted.notice);
    if (persisted.notice?.cancel) await cancelNotLandedAtSwello({ scheduledPostId: persisted.notice.postId, ...persisted.notice.cancel }, dependencies);
  }
  return result;
}
