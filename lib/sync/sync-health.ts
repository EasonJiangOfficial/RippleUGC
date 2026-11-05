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
 * short log line. The count is an atomic `{ increment: 1 }`, so two failures of
 * one account at once count 2. `syncFailingSince` is set only while it is null
 * (`where: { id, syncFailingSince: null }`), so it keeps the start of the run.
 */
import { prisma } from "@/lib/prisma";
import { PfmFeedRetryDeferred } from "@/lib/providers/pfm-feed-retry";

export const SYNC_ERROR_KINDS = ["deferred", "auth", "provider", "payload", "not-found", "unknown"] as const;
export type SyncErrorKind = (typeof SYNC_ERROR_KINDS)[number];

/** One account's sync health as the coach page reads it (ISO strings). */
export interface AccountSyncHealth {
  /** The last good sync: syncOkAt, else the newest viewsSyncedAt of its posts. */
  lastSyncedAt: string | null;
  /** Set while failing: the first failure of the current run. */
  failingSince: string | null;
  errorKind: SyncErrorKind | null;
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
  return {
    lastSyncedAt: (row.syncOkAt ?? newestViewSyncAt)?.toISOString() ?? null,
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

/** The tracking-only tick skips the row: 3+ failures in a row, the last under 24 h ago. */
export function healthBackoffActive(
  row: { syncFailCount?: number | null; syncErrorAt?: Date | string | null },
  nowMs: number,
): boolean {
  if ((row.syncFailCount ?? 0) < SYNC_HEALTH_BACKOFF_FAILS || !row.syncErrorAt) return false;
  return new Date(row.syncErrorAt).getTime() + SYNC_HEALTH_BACKOFF_MS > nowMs;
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
    await prisma.connectedAccount.updateMany({
      where: { id: accountId },
      data: { syncErrorAt: at, syncErrorKind: kind, syncFailCount: { increment: 1 } },
    });
    await prisma.connectedAccount.updateMany({
      where: { id: accountId, syncFailingSince: null },
      data: { syncFailingSince: at },
    });
  } catch (err) {
    logWriteFailure(accountId, `failure kind=${kind}`, err);
  }
}
