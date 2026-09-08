import { createHash } from "node:crypto";
import type { Job } from "bullmq";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { SyncOptions } from "@/lib/providers/types";
import type { AccountRetryData } from "./account-retry";
import { accountRetryQueue } from "./account-retry";

export class SyncRecoveryPaused extends Error {
  constructor() { super("Account recovery paused at an item boundary"); }
}

/** BullMQ updateData does not check the active lease. Fence our immutable
 * snapshot/checkpoint writes with that lease in the SAME Redis operation. */
export async function updateAccountRetryData(job: Job<AccountRetryData>, token: string | undefined, patch: Partial<AccountRetryData>) {
  if (!token) throw new Error("Missing account retry lease");
  const key = `${job.queueQualifiedName}:${job.id}`;
  const client = await accountRetryQueue().client;
  client.defineCommand("rippleAccountRetryCheckpointV1", { numberOfKeys: 2, lua: `
    if redis.call('GET', KEYS[2]) ~= ARGV[1] then return redis.error_reply('Account retry lease lost') end
    local raw = redis.call('HGET', KEYS[1], 'data')
    if not raw then return redis.error_reply('Account retry job missing') end
    local current = cjson.decode(raw)
    local patch = cjson.decode(ARGV[2])
    if patch.prepared and current.prepared and patch.prepared ~= current.prepared then
      return redis.error_reply('Prepared account feed is immutable')
    end
    for k,v in pairs(patch) do
      if k == 'nextItem' then current[k] = math.max(current[k] or 0, v)
      elseif k == 'completed' then current[k] = current[k] or v
      else current[k] = v end
    end
    local updated = cjson.encode(current)
    redis.call('HSET', KEYS[1], 'data', updated)
    return updated
  ` });
  const result = await client.runCommand("rippleAccountRetryCheckpointV1", [key, `${key}:lock`, token, JSON.stringify(patch)]);
  job.data = JSON.parse(String(result)) as AccountRetryData;
}

export function accountRecovery(job: Job<AccountRetryData>, signal: AbortSignal, token: string | undefined,
  checkpoint = updateAccountRetryData): NonNullable<SyncOptions["recovery"]> {
  const withAccount = (persist: (tx: Prisma.TransactionClient) => Promise<void>) => prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "ConnectedAccount" WHERE id = ${job.data.accountId} FOR UPDATE`;
    const account = await tx.connectedAccount.findUnique({ where: { id: job.data.accountId } });
    if (!account || account.userId !== job.data.userId || account.provider !== "POST_FOR_ME" ||
      account.providerAccountId !== job.data.providerAccountId || account.campaignId !== job.data.campaignId ||
      account.platformUserId !== job.data.platformUserId || account.disconnectedAt) throw new Error("Account changed during recovery");
    if (signal.aborted) throw new SyncRecoveryPaused();
    await persist(tx);
  }, { maxWait: 5_000, timeout: 10_000 });
  return {
    runFinal: withAccount,
    prepared: job.data.prepared,
    savePrepared: async prepared => {
      await checkpoint(job, token, { prepared });
    },
    runItem: async (index, platformPostId, _observedAt, persist) => {
      if (index < (job.data.nextItem ?? 0)) return;
      if (signal.aborted) throw new SyncRecoveryPaused();
      const receipt = createHash("sha256").update(JSON.stringify(["pfm-refresh", job.queueQualifiedName, job.id, job.data.cycle, job.data.accountId, index, platformPostId])).digest("hex");
      await withAccount(async tx => {
        // Serialize recovered items and account rebinding, including a stale
        // worker that lost its BullMQ lease but is finishing a DB transaction.
        // Normal refreshes use the same row, so the provider's newer-reading
        // check and its update are protected from interleaving here.
        await tx.$queryRaw`SELECT id FROM "PlatformPost" WHERE "connectedAccountId" = ${job.data.accountId} AND "platformPostId" = ${platformPostId} FOR UPDATE`;
        if (await tx.postViewSnapshot.findUnique({ where: { id: receipt }, select: { id: true } })) return;
        await persist(tx, receipt);
      });
      // A crash here is safe: the metric write and primary-key snapshot receipt
      // committed together. Repeating this item sees the receipt and skips it.
      await checkpoint(job, token, { nextItem: index + 1 });
    },
  };
}
