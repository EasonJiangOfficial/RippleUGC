import { Worker, DelayedError, type Job } from "bullmq";
import { prisma } from "@/lib/prisma";
import { syncPostsForAccount } from "@/lib/providers";
import { PfmFeedRetryDeferred } from "@/lib/providers/pfm-feed-retry";
import { assertSyncNotCancelled, syncPreparation, SyncCancelledBeforeMetrics } from "@/lib/providers/sync-cancellation";
import type { SyncOptions } from "@/lib/providers/types";
import { accountRecovery, SyncRecoveryPaused, updateAccountRetryData } from "@/lib/refresh/account-recovery";
import { getQueuePrefix, getWorkerConnection } from "@/lib/redis-connection";
import { ACCOUNT_RETRY_QUEUE, MAX_ACCOUNT_RETRIES, enqueueAccountRetry, type AccountRetryData } from "@/lib/refresh/account-retry";

export async function processAccountRefreshRetry(data: AccountRetryData, options: SyncOptions = {}) {
  if (data.attempt < 1 || data.attempt > MAX_ACCOUNT_RETRIES || !Number.isFinite(data.notBefore)) throw new Error("Invalid account retry job");
  if (Date.now() < data.notBefore) throw new Error("Account retry delivered before provider deadline");
  if (data.completed) return { skipped: true };
  if (data.phase === "writing" && !data.prepared) throw new Error("Account retry interrupted during writes; explicit recovery required");
  const readAccount = () => syncPreparation(() => prisma.connectedAccount.findUnique({ where: { id: data.accountId } }), options.signal);
  const matches = (account: Awaited<ReturnType<typeof readAccount>>) => account && account.userId === data.userId && account.provider === "POST_FOR_ME" &&
      account.providerAccountId === data.providerAccountId && account.campaignId === data.campaignId &&
      account.platformUserId === data.platformUserId && !account.disconnectedAt;
  const account = await readAccount();
  if (!account || !matches(account)) return { skipped: true };
  try {
    const result = await syncPostsForAccount(account, { ...options, beforeMetricsWrite: async () => {
      if (!matches(await readAccount())) throw new Error("Account changed during refresh preparation");
      assertSyncNotCancelled(options.signal);
      await options.beforeMetricsWrite?.();
    } });
    if (result.errors) throw new Error(`Account refresh completed with ${result.errors} errors`);
    return { synced: result.synced };
  } catch (error) {
    if (!(error instanceof PfmFeedRetryDeferred) || data.attempt >= MAX_ACCOUNT_RETRIES) throw error;
    await enqueueAccountRetry({ ...data, attempt: data.attempt + 1, notBefore: error.notBefore });
    return { deferred: true };
  }
}

export async function processAccountRetryJob(job: Job<AccountRetryData>, token: string | undefined, signal: AbortSignal) {
  try {
    const result = await processAccountRefreshRetry(job.data, { signal, recovery: accountRecovery(job, signal, token), beforeMetricsWrite: async () => {
      // Commit the phase before any metric mutation. A stalled recovery may
      // replay preparation, but never a job whose writes may have committed.
      await updateAccountRetryData(job, token, { phase: "writing" });
    } });
    await updateAccountRetryData(job, token, { completed: true });
    return result;
  } catch (error) {
    const cancelled = error instanceof SyncCancelledBeforeMetrics || error instanceof SyncRecoveryPaused;
    // An incomplete immutable persistence attempt can recover safely, but DB
    // failures are bounded. Shutdown pauses do not spend provider retry budget.
    if (!cancelled && (!job.data.prepared || (job.data.recoveryFailures ?? 0) >= MAX_ACCOUNT_RETRIES - 1)) throw error;
    const notBefore = Math.max(job.data.notBefore, Date.now() + 60_000);
    await updateAccountRetryData(job, token, { notBefore, ...(!cancelled ? { recoveryFailures: (job.data.recoveryFailures ?? 0) + 1 } : {}) });
    await job.moveToDelayed(notBefore, token);
    throw new DelayedError();
  }
}

export function startAccountRefreshRetryWorker() {
  const active = new Set<AbortController>();
  const worker = new Worker<AccountRetryData>(ACCOUNT_RETRY_QUEUE, async (job, token) => {
    const controller = new AbortController(); active.add(controller);
    try { return await processAccountRetryJob(job, token, controller.signal); }
    finally { active.delete(controller); }
  }, {
    connection: getWorkerConnection(), prefix: getQueuePrefix(), concurrency: 1,
    limiter: { max: 1, duration: 2000 },
    // Interrupted prepared writes recover through atomic per-item receipts,
    // never by refetching the account or replaying a completed item.
    maxStalledCount: MAX_ACCOUNT_RETRIES,
  });
  worker.on("error", error => console.error("[account-refresh-retry] worker error", error.message));
  worker.on("failed", (_job, error) => console.error("[account-refresh-retry] failed", error.message));
  return Object.assign(worker, { shutdown: async () => {
    // Stop new claims synchronously before aborting preparation. close waits
    // for delayed receipts or the non-cancellable persistence phase to finish.
    const closing = worker.close();
    for (const controller of active) controller.abort();
    await closing;
  } });
}
