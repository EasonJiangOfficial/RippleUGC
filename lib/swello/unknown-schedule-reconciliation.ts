import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { SwelloClient } from "./client";
import type { SwelloConfig } from "./config";
import { parseSwelloScheduleAuthorization } from "./authorization";

const TX = { maxWait: 1_000, timeout: 3_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };
/** Swello resolves a stuck submission after 10 minutes (GET /v1/capabilities
 * `submissions.stuck_after_minutes`). Absence is only read as "never received"
 * well after that, so an in-flight or still-processing POST is never settled. */
export const SWELLO_UNKNOWN_SETTLE_MS = 30 * 60 * 1000;
const MAX_OPERATIONS = 5;
export const NOT_RECEIVED = "NOT_RECEIVED";

export type UnknownScheduleVerdict = "received" | "not_received" | "unresolved" | "stale";
export type UnknownScheduleResult = { checked: number; received: number; notReceived: number; unresolved: number; stale: number; plan: Array<{ operationId: string; verdict: UnknownScheduleVerdict; remotePostId?: string }> };

/** GET-only resolution of a SCHEDULE attempt whose POST outcome is uncertain
 * (UNKNOWN, or ATTEMPTING with a long-expired lease) and that holds no remote
 * IDs. The exact client_reference feed is the evidence:
 *   one matching post -> RECEIPT_PENDING with its IDs (the receipt pass confirms);
 *   no post, settled  -> REFUSED/NOT_RECEIVED and the target FAILED.
 * Never POSTs, never re-sends, never refunds. Anything else stays unresolved. */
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
      OR: [{ state: "UNKNOWN" }, { state: "ATTEMPTING", leaseExpiresAt: { lte: settledBefore } }],
      ...(options.operationIds ? { id: { in: options.operationIds } } : {}),
    },
    select: { id: true, version: true, state: true, clientReference: true, remoteAccountId: true, accountMapping: { select: { platform: true } } },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }], take: MAX_OPERATIONS,
  });
  for (const op of candidates) {
    if (!go()) break;
    let verdict: UnknownScheduleVerdict = "unresolved";
    let match: { id: string; content_id: number } | undefined;
    try {
      const client = new SwelloClient({ ...config, timeoutMs: 10_000 }, { fetch: options.fetch });
      const page = await client.posts({ client_reference: op.clientReference, status: "all", limit: 500 });
      const rows = page.data.posts;
      const exact = (row: typeof rows[number]) => row.account_id === op.remoteAccountId && row.platform.toUpperCase() === op.accountMapping.platform &&
        typeof row.content_id === "number" && (!("client_reference" in row) || row.client_reference === op.clientReference);
      if (page.data.has_more) verdict = "unresolved";
      else if (rows.length === 0) verdict = "not_received";
      else if (rows.length === 1 && exact(rows[0])) { verdict = "received"; match = { id: rows[0].id, content_id: rows[0].content_id! }; }
    } catch {
      verdict = "unresolved"; // a failed read is never evidence of absence
    }
    result.checked++;
    if (!go()) break;
    if (options.dryRun || verdict === "unresolved") {
      result.plan.push({ operationId: op.id, verdict, ...(match ? { remotePostId: match.id } : {}) });
      result[verdict === "not_received" ? "notReceived" : verdict]++;
      continue;
    }
    const applied = await prisma.$transaction(async tx => {
      const row = await tx.swelloOperation.findUnique({ where: { id: op.id }, select: { scheduledPostId: true } });
      if (!row) return "stale" as const;
      // Same lock order as status-sync: post, targets, then operations.
      await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${row.scheduledPostId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "PostTarget" WHERE "scheduledPostId"=${row.scheduledPostId} ORDER BY id FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE "scheduledPostId"=${row.scheduledPostId} ORDER BY id FOR UPDATE`;
      const current = await tx.swelloOperation.findUnique({ where: { id: op.id } });
      if (!current || current.version !== op.version || current.state !== op.state || current.remoteContentId !== null || current.remotePostId !== null || current.clientReference !== op.clientReference) return "stale" as const;
      const now = clock();
      if (verdict === "received") {
        await tx.swelloOperation.update({ where: { id: current.id }, data: { state: "RECEIPT_PENDING", remoteContentId: match!.content_id, remotePostId: match!.id, receiptObservedAt: now, version: { increment: 1 } } });
        await tx.postLog.create({ data: { scheduledPostId: current.scheduledPostId, level: "INFO", message: `Boosted posting: Swello did receive this post (${match!.id}); tracking it now.` } });
        return "received" as const;
      }
      await refuseSwelloScheduleInTx(tx, current, { refusalCode: NOT_RECEIVED, level: "ERROR", message: `Boosted posting: Swello never received this post for one account (Swello account ${current.remoteAccountId}). It was not sent again. Reschedule it to try again.` });
      return "not_received" as const;
    }, TX);
    result.plan.push({ operationId: op.id, verdict: applied, ...(match ? { remotePostId: match.id } : {}) });
    result[applied === "not_received" ? "notReceived" : applied]++;
  }
  return result;
}

/**
 * Settle one SCHEDULE operation that Swello will never hold, inside the caller's
 * transaction (which must already hold the post, target and operation locks):
 * the operation becomes REFUSED with `refusalCode`, its target FAILED, the post
 * rolls up once every target is terminal (all-cancelled stays with the
 * cancellation flow), and the post gets one PostLog. Never sends, never
 * refunds. Shared by NOT_RECEIVED reconciliation and the dispatcher's
 * send-time slot refusal.
 */
export async function refuseSwelloScheduleInTx(
  tx: Prisma.TransactionClient,
  current: { id: string; scheduledPostId: string; accountMappingId: string; authorizationSnapshot: Prisma.JsonValue },
  outcome: { refusalCode: string; level: "ERROR" | "WARN"; message: string },
): Promise<void> {
  await tx.swelloOperation.update({ where: { id: current.id }, data: { state: "REFUSED", refusalCode: outcome.refusalCode, version: { increment: 1 } } });
  const stamp = parseSwelloScheduleAuthorization(current.authorizationSnapshot);
  const targetId = stamp?.source.targets.find(t => t.accountMappingId === current.accountMappingId)?.targetId;
  const target = targetId ? await tx.postTarget.findUnique({ where: { id: targetId }, select: { id: true, status: true, scheduledPostId: true } }) : null;
  if (target && target.scheduledPostId === current.scheduledPostId && ["SCHEDULED", "PUBLISHING"].includes(target.status)) {
    await tx.postTarget.update({ where: { id: target.id }, data: { status: "FAILED" } });
  }
  const post = await tx.scheduledPost.findUnique({ where: { id: current.scheduledPostId }, select: { status: true } });
  const targets = await tx.postTarget.findMany({ where: { scheduledPostId: current.scheduledPostId }, select: { status: true } });
  if (post && targets.length && post.status !== "PUBLISHED" && targets.every(t => ["PUBLISHED", "FAILED", "CANCELLED"].includes(t.status)) && targets.some(t => t.status !== "CANCELLED")) {
    const published = targets.filter(t => t.status === "PUBLISHED").length;
    await tx.scheduledPost.update({ where: { id: current.scheduledPostId }, data: { status: published === targets.length ? "PUBLISHED" : published > 0 ? "PARTIALLY_PUBLISHED" : "FAILED" } });
  }
  await tx.postLog.create({ data: { scheduledPostId: current.scheduledPostId, level: outcome.level, message: outcome.message } });
}
