import { Worker } from "bullmq";
import { prisma } from "@/lib/prisma";
import { syncPostsForAccount } from "@/lib/providers";
import { PfmFeedRetryDeferred } from "@/lib/providers/pfm-feed-retry";
import { getQueuePrefix, getWorkerConnection } from "@/lib/redis-connection";
import { ACCOUNT_RETRY_QUEUE, MAX_ACCOUNT_RETRIES, enqueueAccountRetry, type AccountRetryData } from "@/lib/refresh/account-retry";

export async function processAccountRefreshRetry(data: AccountRetryData) {
  if (data.attempt < 1 || data.attempt > MAX_ACCOUNT_RETRIES || !Number.isFinite(data.notBefore)) throw new Error("Invalid account retry job");
  if (Date.now() < data.notBefore) throw new Error("Account retry delivered before provider deadline");
  const account = await prisma.connectedAccount.findUnique({ where: { id: data.accountId } });
  if (!account || account.userId !== data.userId || account.provider !== "POST_FOR_ME" ||
      account.providerAccountId !== data.providerAccountId || account.campaignId !== data.campaignId ||
      account.platformUserId !== data.platformUserId || account.disconnectedAt) return { skipped: true };
  try {
    const result = await syncPostsForAccount(account);
    if (result.errors) throw new Error(`Account refresh completed with ${result.errors} errors`);
    return { synced: result.synced };
  } catch (error) {
    if (!(error instanceof PfmFeedRetryDeferred) || data.attempt >= MAX_ACCOUNT_RETRIES) throw error;
    await enqueueAccountRetry({ ...data, attempt: data.attempt + 1, notBefore: error.notBefore });
    return { deferred: true };
  }
}

export function startAccountRefreshRetryWorker() {
  const worker = new Worker<AccountRetryData>(ACCOUNT_RETRY_QUEUE, job => processAccountRefreshRetry(job.data), {
    connection: getWorkerConnection(), prefix: getQueuePrefix(), concurrency: 1,
    limiter: { max: 1, duration: 2000 },
    // A stalled job may already have committed metrics. Report it rather than
    // automatically rerunning a successful account after losing the receipt.
    maxStalledCount: 0,
  });
  worker.on("error", error => console.error("[account-refresh-retry] worker error", error.message));
  worker.on("failed", (_job, error) => console.error("[account-refresh-retry] failed", error.message));
  return worker;
}
