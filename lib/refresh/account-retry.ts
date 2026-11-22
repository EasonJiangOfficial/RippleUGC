import { failFastQueue } from "@/lib/redis-fail-fast";
import { createHash } from "node:crypto";
import { Queue } from "bullmq";
import type { ConnectedAccount } from "@prisma/client";
import { getQueuePrefix, getRedisConnection } from "@/lib/redis-connection";

export const ACCOUNT_RETRY_QUEUE = "failed-account-refresh";
export const MAX_ACCOUNT_RETRIES = 3;
export interface AccountRetryData {
  accountId: string; userId: string; providerAccountId: string;
  campaignId: string | null; platformUserId: string; cycle: string;
  attempt: number; notBefore: number;
  phase?: "reading" | "writing";
  prepared?: string;
  nextItem?: number;
  completed?: boolean;
  recoveryFailures?: number;
}
let queue: Queue<AccountRetryData> | undefined;
export function accountRetryQueue() {
  return queue ??= failFastQueue(new Queue<AccountRetryData>(ACCOUNT_RETRY_QUEUE, {
    connection: getRedisConnection(), prefix: getQueuePrefix(),
    defaultJobOptions: { attempts: 1, removeOnComplete: { age: 7 * 86400 }, removeOnFail: { age: 7 * 86400 } },
  }));
}
export async function enqueueAccountRetry(data: AccountRetryData): Promise<void> {
  if (!Number.isInteger(data.attempt) || data.attempt < 1 || data.attempt > MAX_ACCOUNT_RETRIES || !Number.isFinite(data.notBefore)) {
    throw new Error("Invalid account refresh retry");
  }
  const jobId = createHash("sha256").update(JSON.stringify([data.accountId, data.userId, data.providerAccountId, data.cycle, data.attempt])).digest("hex");
  await accountRetryQueue().add(ACCOUNT_RETRY_QUEUE, data, {
    jobId, delay: Math.max(0, data.notBefore - Date.now()),
  });
}
export async function deferFailedAccount(account: ConnectedAccount, notBefore: number, cycle: string): Promise<void> {
  if (account.provider !== "POST_FOR_ME" || !account.providerAccountId || account.disconnectedAt) return;
  await enqueueAccountRetry({
    accountId: account.id, userId: account.userId, providerAccountId: account.providerAccountId,
    campaignId: account.campaignId, platformUserId: account.platformUserId,
    cycle, attempt: 1, notBefore,
  });
}
