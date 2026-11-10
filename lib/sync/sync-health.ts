/**
 * Per-account sync health (ConnectedAccount.syncOkAt / syncErrorAt /
 * syncErrorKind / syncFailingSince / syncFailCount).
 *
 * Owner, 2026-11-05: "Please make sure all the information on there is
 * accurate, including: how things sync up; when things sync up". Before this, a
 * failed feed sync wrote nothing to the account: 140 of 144 accounts that
 * exhausted every retry on 2026-11-04 still read as healthy.
 *
 * Written once per REAL sync: the provider call inside syncPostsForAccount
 * (lib/providers/index.ts) and the tracking-only tick's per-account step
 * (lib/sync/public-handle-refresh.ts). Never for a skipped or retired row.
 *
 * BEST-EFFORT, ALWAYS. A health write can never fail or change a sync: each
 * write is an `updateMany` by id inside its own try/catch, and a failure is one
 * short log line. A failure is ONE statement (count + 1, failingSince kept by
 * COALESCE), so two failures at once count 2 and an ok landing in between can
 * never leave failingSince on a healthy row.
 *
 * `syncFailCount` counts consecutive failed ATTEMPTS, not days: the retry
 * worker's re-tries of one deferred sync each count. Any success resets it.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { PfmFeedRetryDeferred } from "@/lib/providers/pfm-feed-retry";
import type { SyncResult } from "@/lib/providers/types";
import { SyncCancelledBeforeMetrics } from "@/lib/providers/sync-cancellation";

export const SYNC_ERROR_KINDS = ["deferred", "auth", "provider", "payload", "not-found", "unknown"] as const;
export type SyncErrorKind = (typeof SYNC_ERROR_KINDS)[number];

/** One account's sync health as the coach page reads it (ISO strings). */
export interface AccountSyncHealth {
  /** The last good sync: syncOkAt, else the newest viewsSyncedAt of its posts. */
  lastSyncedAt: string | null;
  /** Set while failing: the first failure of the current run. */
  failingSince: string | null;
  errorKind: SyncErrorKind | null;
  /** Consecutive failed attempts (retries included); 0 after any success. */
  failCount: number;
}

export type SyncHealthColumns = {
  syncOkAt?: Date | null;
  syncErrorKind?: string | null;
  syncFailingSince?: Date | null;
  syncFailCount?: number | null;
};

export function toAccountSyncHealth(row: SyncHealthColumns, newestViewSyncAt: Date | null): AccountSyncHealth {
  const kind = row.syncErrorKind ?? null;
  // The NEWER of the two: a post refresh (bridge, older writer) can be later
  // than the last recorded sync, and either alone can be missing.
  const okMs = row.syncOkAt?.getTime() ?? -Infinity;
  const viewMs = newestViewSyncAt?.getTime() ?? -Infinity;
  const last = Math.max(okMs, viewMs);
  return {
    lastSyncedAt: Number.isFinite(last) ? new Date(last).toISOString() : null,
    failingSince: row.syncFailingSince?.toISOString() ?? null,
    errorKind: kind === null ? null : (SYNC_ERROR_KINDS as readonly string[]).includes(kind) ? (kind as SyncErrorKind) : "unknown",
    failCount: row.syncFailCount ?? 0,
  };
}

/** After this many failures in a row the tracking-only tick waits {@link SYNC_HEALTH_BACKOFF_MS}. */
export const SYNC_HEALTH_BACKOFF_FAILS = 3;
export const SYNC_HEALTH_BACKOFF_MS = 24 * 60 * 60 * 1000;

const AUTH_MESSAGE =
  /\b(401|403)\b|unauthori[sz]ed|forbidden|re-?auth|reconnect|invalid[_ ](grant|token)|token[^.]{0,40}\b(expired|revoked|invalid)\b/i;

/** "auth" = the student must reconnect; "deferred" = PFM's retry window; else "provider". */
export function classifySyncError(err: unknown): SyncErrorKind {
  if (err instanceof PfmFeedRetryDeferred) return "deferred";
  if (!(err instanceof Error)) return "unknown";
  const e = err as Error & { status?: unknown; response?: { status?: unknown } };
  const status = e.response?.status ?? e.status;
  if (status === 401 || status === 403 || AUTH_MESSAGE.test(e.message)) return "auth";
  return "provider";
}

/**
 * Not the account's failure: our own shutdown or recovery pause, or the row
 * changing under a retry. Recorded as nothing, like a skipped sync.
 */
const NOT_A_FAILURE_MESSAGES = new Set([
  "Account recovery paused at an item boundary", // SyncRecoveryPaused (lib/refresh/account-recovery.ts)
  "Account changed during refresh preparation", // worker/account-refresh-retry.ts
  "Account changed during recovery", // lib/refresh/account-recovery.ts
]);
export function isNotASyncFailure(err: unknown): boolean {
  return err instanceof SyncCancelledBeforeMetrics || (err instanceof Error && NOT_A_FAILURE_MESSAGES.has(err.message));
}

/**
 * Run one real feed sync and record its outcome exactly once. The result or
 * error passes through unchanged; the write never throws.
 *
 * - A throw is a failure (unless {@link isNotASyncFailure}).
 * - `skipped` (the provider never contacted the platform) records nothing.
 * - `synced 0` with `errors > 0` is a failure ("provider"): every item's write
 *   failed, so nothing was brought up to date. Some synced + some errors is ok.
 */
export async function withSyncHealth<T extends SyncResult>(accountId: string, run: () => Promise<T>): Promise<T> {
  let result: T;
  try {
    result = await run();
  } catch (err) {
    if (!isNotASyncFailure(err)) await recordSyncFailure(accountId, classifySyncError(err));
    throw err;
  }
  if (result.skipped) return result;
  if (result.synced === 0 && result.errors > 0) await recordSyncFailure(accountId, "provider");
  else await recordSyncOk(accountId);
  return result;
}

/** The tracking-only tick skips the row: 3+ failures in a row, the last under 24 h ago. */
/** A provider hiccup (anything but `payload`) waits 15 min, doubling, at most 2 h. */
export const SYNC_HEALTH_TRANSIENT_BACKOFF_BASE_MS = 15 * 60 * 1000;
export const SYNC_HEALTH_TRANSIENT_BACKOFF_MAX_MS = 2 * 60 * 60 * 1000;

/**
 * How long the tick waits after the latest failure. A dead or wrong handle
 * (`payload`, e.g. @quadhustles) waits a full day after its 3rd failure in a row.
 * Anything else is the provider having a bad moment, so it waits
 * 15 min × 2^(failures − 3), capped at 2 h: the 24 h rule also caught those and
 * held @meer.builds Instagram to about one try a day (2026-11-07).
 */
export function healthBackoffMs(failCount: number, kind: string | null | undefined): number {
  if (failCount < SYNC_HEALTH_BACKOFF_FAILS) return 0;
  if (kind === "payload") return SYNC_HEALTH_BACKOFF_MS;
  return Math.min(
    SYNC_HEALTH_TRANSIENT_BACKOFF_MAX_MS,
    SYNC_HEALTH_TRANSIENT_BACKOFF_BASE_MS * 2 ** (failCount - SYNC_HEALTH_BACKOFF_FAILS),
  );
}

export function healthBackoffActive(
  row: { syncFailCount?: number | null; syncErrorAt?: Date | string | null; syncErrorKind?: string | null },
  nowMs: number,
): boolean {
  const waitMs = healthBackoffMs(row.syncFailCount ?? 0, row.syncErrorKind);
  if (!waitMs || !row.syncErrorAt) return false;
  return new Date(row.syncErrorAt).getTime() + waitMs > nowMs;
}

function logWriteFailure(accountId: string, what: string, err: unknown) {
  // The error's name and a short message only: never the query arguments.
  const detail = err instanceof Error ? `${err.name}: ${err.message.slice(0, 160)}` : "unknown error";
  console.warn(`[sync-health] account=${accountId} ${what} not recorded (${detail})`);
}

export async function recordSyncOk(accountId: string, at: Date = new Date()): Promise<void> {
  try {
    await prisma.connectedAccount.updateMany({
      where: { id: accountId },
      data: { syncOkAt: at, syncErrorAt: null, syncErrorKind: null, syncFailingSince: null, syncFailCount: 0 },
    });
  } catch (err) {
    logWriteFailure(accountId, "ok", err);
  }
}

export async function recordSyncFailure(
  accountId: string,
  kind: SyncErrorKind,
  at: Date = new Date(),
): Promise<void> {
  try {
    await prisma.$executeRaw(syncFailureStatement(accountId, kind, at));
  } catch (err) {
    logWriteFailure(accountId, `failure kind=${kind}`, err);
  }
}

/**
 * The failure write as one statement. `at` is cast through timestamptz to the
 * column's UTC timestamp(3), whatever type the driver binds a Date as.
 */
export function syncFailureStatement(accountId: string, kind: SyncErrorKind, at: Date): Prisma.Sql {
  const ts = Prisma.sql`(${at.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
  return Prisma.sql`UPDATE "ConnectedAccount" SET
    "syncErrorAt" = ${ts},
    "syncErrorKind" = ${kind},
    "syncFailCount" = "syncFailCount" + 1,
    "syncFailingSince" = COALESCE("syncFailingSince", ${ts})
    WHERE "id" = ${accountId}`;
}
