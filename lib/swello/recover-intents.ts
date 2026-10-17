import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { CREDIT_TX_OPTIONS } from "@/lib/credits/tx";
import { swelloScheduleDispatchConfig } from "./config";
import { dispatchSwelloSchedule, type SwelloDispatchResult } from "./dispatcher";
import { SwelloClient } from "./client";
import { SWELLO_RETRY_PREFIX } from "./errors";
import { releaseSwelloRetryInTx } from "./operation-journal";
import { notifySwelloScheduleRefused, readSwelloScheduleFeed, refuseSwelloScheduleInTx, settleUncertainSwelloSchedule, swelloFeedSince, swelloScheduleEvidence } from "./unknown-schedule-reconciliation";
import { resendParkedSwelloEdit, SWELLO_FEED_CACHE_MS } from "./remote-edit";
import { SWELLO_PARKED_EDIT_CODES } from "./approval-deadline";

/** A bounded page of the durable outbox, not another authorization path.
 * Persist nextAfterId between pages so refused old rows cannot starve siblings.
 * Reset it to null after a short page to begin the next sweep. No new media,
 * debit or operation is created; the dispatcher rechecks the whole paid group
 * under locks and CAS-claims only an untouched INTENT before any HTTP. An
 * intent that can never be sent is settled by the dispatcher itself (B9).
 */
export async function recoverSwelloIntents(
  input: { limit?: number; afterId?: string; userId?: string } = {},
  dependencies: Parameters<typeof dispatchSwelloSchedule>[1] = {},
) {
  const limit = input.limit ?? 25;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || input.userId === "" || input.afterId === "") {
    throw new Error("Invalid Swello recovery bounds");
  }
  const results: Array<{ operationId: string; result: SwelloDispatchResult | { status: "ERROR" } }> = [];
  if (!swelloScheduleDispatchConfig()) return { results, nextAfterId: null };
  const rows = await prisma.swelloOperation.findMany({
    where: {
      action: "SCHEDULE", state: "INTENT", authorizationSnapshot: { not: Prisma.AnyNull },
      firstAttemptAt: null, attemptToken: null, leaseExpiresAt: null,
      ...(input.afterId ? { id: { gt: input.afterId } } : {}),
      scheduledPost: { publishTransport: "SWELLO", ...(input.userId ? { userId: input.userId } : {}) },
    },
    select: { id: true, scheduledPost: { select: { userId: true } } },
    orderBy: { id: "asc" }, take: limit,
  });
  for (const row of rows) {
    try {
      results.push({ operationId: row.id, result: await dispatchSwelloSchedule({ operationId: row.id, userId: row.scheduledPost.userId }, dependencies) });
    } catch {
      // One database/provider persistence failure must not strand untouched
      // siblings. The journal alone decides whether a later run may send.
      // Never include provider envelopes, media URLs or secrets in the report.
      results.push({ operationId: row.id, result: { status: "ERROR" } });
    }
  }
  return { results, nextAfterId: rows.length === limit ? rows.at(-1)!.id : null };
}

/** A 429/503 attempt (Swello: not processed) parked until its Retry-After.
 * Resent ONLY after GET /v1/posts?status=scheduled&since shows no such post:
 * a match becomes its receipt; anything unclear waits for the next tick.
 * Absence counts only from a GET that starts SWELLO_FEED_CACHE_MS after the
 * attempt: Swello caches the feed, so an earlier read may predate a 503 that
 * did write, and a resend would be a second real post (no idempotency key). */
export async function retryParkedSwelloSchedules(
  input: { limit?: number } = {},
  dependencies: { fetch?: typeof fetch; now?: () => Date } = {},
) {
  const results: Array<{ operationId: string; result: SwelloDispatchResult | { status: "RECEIVED" | "UNRESOLVED" | "STALE" | "ERROR" } }> = [];
  const config = swelloScheduleDispatchConfig();
  if (!config) return { results };
  const clock = dependencies.now ?? (() => new Date());
  const parked = await prisma.swelloOperation.findMany({
    where: { action: "SCHEDULE", state: "UNKNOWN", refusalCode: { startsWith: SWELLO_RETRY_PREFIX }, remoteContentId: null, remotePostId: null, leaseExpiresAt: { lte: clock() }, scheduledPost: { publishTransport: "SWELLO" } },
    select: { id: true, version: true, state: true, clientReference: true, remoteAccountId: true, firstAttemptAt: true, requestBody: true, accountMapping: { select: { platform: true } }, scheduledPost: { select: { userId: true } } },
    orderBy: [{ leaseExpiresAt: "asc" }, { id: "asc" }], take: input.limit ?? 5,
  });
  if (!parked.length) return { results };
  let feed;
  const readAt = clock().getTime();
  try {
    feed = await readSwelloScheduleFeed(new SwelloClient({ ...config, timeoutMs: 10_000 }, { fetch: dependencies.fetch }), { status: "scheduled", since: swelloFeedSince(parked.map(op => op.firstAttemptAt), clock()) });
  } catch {
    return { results: parked.map(op => ({ operationId: op.id, result: { status: "UNRESOLVED" as const } })) };
  }
  for (const op of parked) {
    try {
      const evidence = swelloScheduleEvidence(op, feed);
      if (evidence.verdict === "received") {
        const applied = await settleUncertainSwelloSchedule(op, evidence, clock);
        results.push({ operationId: op.id, result: { status: applied === "received" ? "RECEIVED" : "STALE" } });
        continue;
      }
      // ponytail: an op inside the window keeps its place at the head of the
      // page for at most SWELLO_FEED_CACHE_MS; a query filter would also delay
      // adopting a row the feed already shows.
      if (evidence.verdict === "unresolved" || !op.firstAttemptAt || readAt < op.firstAttemptAt.getTime() + SWELLO_FEED_CACHE_MS) { results.push({ operationId: op.id, result: { status: "UNRESOLVED" } }); continue; }
      const released = await prisma.$transaction(tx => releaseSwelloRetryInTx(tx, op.id, op.version, clock()), { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
      if (!released) { results.push({ operationId: op.id, result: { status: "STALE" } }); continue; }
      results.push({ operationId: op.id, result: await dispatchSwelloSchedule({ operationId: op.id, userId: op.scheduledPost.userId }, { fetch: dependencies.fetch, now: dependencies.now }) });
    } catch {
      results.push({ operationId: op.id, result: { status: "ERROR" } });
    }
  }
  return { results };
}

/** A Change Time PATCH Swello answered 429/503 is parked (REFUSED, its code,
 * leaseExpiresAt = Retry-After) so the copy "Ripple sends it again in a few
 * minutes" is true. Same tick as the parked schedules; each due edit goes
 * through resendParkedSwelloEdit (remote-edit.ts): resent at most once per
 * due tick after a known-ID GET shows it has not landed, only while it is the
 * newest edit of its account, the post is still editable and Swello's 2h lock
 * is ahead; otherwise settled, with one notice when the change was lost. */
export async function retryParkedSwelloEdits(
  input: { limit?: number } = {},
  dependencies: { fetch?: typeof fetch; now?: () => Date } = {},
) {
  const results: Array<{ operationId: string; result: { status: string; reason?: string } }> = [];
  if (!swelloScheduleDispatchConfig()) return { results };
  const clock = dependencies.now ?? (() => new Date());
  const parked = await prisma.swelloOperation.findMany({
    where: { action: "PATCH", state: "REFUSED", refusalCode: { in: [...SWELLO_PARKED_EDIT_CODES] }, leaseExpiresAt: { lte: clock() } },
    select: { id: true, scheduledPostId: true, scheduledPost: { select: { userId: true } } },
    orderBy: [{ leaseExpiresAt: "asc" }, { id: "asc" }], take: input.limit ?? 5,
  });
  for (const op of parked) {
    try {
      results.push({ operationId: op.id, result: await resendParkedSwelloEdit({ userId: op.scheduledPost.userId, scheduledPostId: op.scheduledPostId }, op.id, dependencies) });
    } catch (error) {
      // One edit must not strand its siblings: rotate it behind them.
      console.error("[swello.parked_edit] resend failed; next tick retries", JSON.stringify({ operationId: op.id, error: error instanceof Error ? error.name : "unknown" }));
      await prisma.swelloOperation.updateMany({ where: { id: op.id, state: "REFUSED", leaseExpiresAt: { not: null } }, data: { leaseExpiresAt: new Date(clock().getTime() + 2 * 60_000), version: { increment: 1 } } }).catch(() => undefined);
      results.push({ operationId: op.id, result: { status: "ERROR" } });
    }
  }
  return { results };
}

/** Swello's minimum lead: a warning can no longer be confirmed under it. */
export const SWELLO_CONFIRM_MIN_LEAD_MS = 2 * 60 * 60 * 1000;

/** A 409 needs_confirmation the creator never confirmed while its slot could
 * still take it: REFUSED (CONFIRMATION_EXPIRED), target FAILED, the creator
 * told, and an unposted group refunded (B11). Nothing was ever sent. */
export async function settleUnconfirmableSwelloWarnings(input: { limit?: number } = {}, dependencies: { now?: () => Date } = {}) {
  const clock = dependencies.now ?? (() => new Date());
  const rows = await prisma.swelloOperation.findMany({
    where: { action: "SCHEDULE", state: "CONFIRMATION_REQUIRED", remoteContentId: null, remotePostId: null },
    select: { id: true, version: true, scheduledPostId: true, requestBody: true, scheduledPost: { select: { userId: true } } },
    orderBy: { id: "asc" }, take: input.limit ?? 25,
  });
  const settled: string[] = [];
  for (const row of rows) {
    const body = row.requestBody as Record<string, unknown> | null;
    const scheduled = typeof body?.scheduled_for === "string" ? Date.parse(body.scheduled_for) : NaN;
    if (Number.isFinite(scheduled) && scheduled - clock().getTime() >= SWELLO_CONFIRM_MIN_LEAD_MS) continue;
    const done = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${row.scheduledPostId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "PostTarget" WHERE "scheduledPostId"=${row.scheduledPostId} ORDER BY id FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE "scheduledPostId"=${row.scheduledPostId} ORDER BY id FOR UPDATE`;
      const current = await tx.swelloOperation.findUnique({ where: { id: row.id } });
      if (!current || current.state !== "CONFIRMATION_REQUIRED" || current.version !== row.version || current.remoteContentId !== null || current.remotePostId !== null) return null;
      return refuseSwelloScheduleInTx(tx, current, { refusalCode: "CONFIRMATION_EXPIRED", level: "WARN", message: "Boosted posting: this post needed your confirmation and was not confirmed before its slot. It was taken off the schedule. Nothing was posted." });
    }, { ...CREDIT_TX_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    if (!done) continue;
    settled.push(row.id);
    await notifySwelloScheduleRefused({ userId: row.scheduledPost.userId, scheduledPostId: row.scheduledPostId, operationId: row.id, code: "CONFIRMATION_EXPIRED", refundedCredits: done.refundedCredits });
  }
  return { settled };
}
