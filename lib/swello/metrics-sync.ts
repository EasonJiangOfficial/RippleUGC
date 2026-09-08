import { prisma } from "@/lib/prisma";
import { SwelloClient } from "./client";
import { swelloConfig } from "./config";
import { SwelloError } from "./errors";
import { readSwelloMetrics } from "./metrics-read";
import type { SwelloPost } from "./types";

export type MetricsImporter = (input: { operationId: string; userId: string; observation: SwelloPost; metricsAsOf: string | null; expectedVersion?: number }) => Promise<{ status: "APPLIED" | "STALE" | "REFUSED" }>;
export async function syncSwelloMetrics(
  dependencies: { importMetrics: MetricsImporter; fetch?: typeof fetch; shouldContinue?: () => boolean },
  budget: { maxOperations: number; maxRequests: number; maxDurationMs: number },
) {
  const result = { checked: 0, applied: 0, requests: 0, capped: false };
  const enabled = () => process.env.SWELLO_METRICS_SYNC_ENABLED === "true" && dependencies.shouldContinue?.() !== false && swelloConfig() !== null;
  if (!enabled()) return result;
  if (!Number.isInteger(budget.maxOperations) || budget.maxOperations < 1 || budget.maxOperations > 10 || !Number.isInteger(budget.maxRequests) || budget.maxRequests < 1 || budget.maxRequests > 6 || !Number.isInteger(budget.maxDurationMs) || budget.maxDurationMs < 1 || budget.maxDurationMs > 10000) throw new Error("Invalid metrics scan budget");
  const deadline = Date.now() + budget.maxDurationMs;
  const cooldown = () => prisma.swelloOperation.findFirst({ where: { action: "SCHEDULE", statusCheckedAt: { gt: new Date() } }, select: { id: true } });
  if (await cooldown()) return result;
  const candidates = await prisma.swelloOperation.findMany({
    where: {
      action: "SCHEDULE", state: "RECEIPT_CONFIRMED", remoteStatus: "posted", remotePostId: { not: null }, remoteContentId: { not: null },
      OR: [{ statusCheckedAt: null }, { statusCheckedAt: { lte: new Date(Date.now() - 3600000) } }],
      accountMapping: { platform: { in: ["INSTAGRAM", "TIKTOK", "YOUTUBE"] }, connectedAccount: { disconnectedAt: null } },
      scheduledPost: { targets: { some: { platformPost: { is: { viewsFrozen: false, excludeFromEarnings: false, markedIrrelevantAt: null, manualEarningsOverride: null } } } } },
    },
    select: { id: true, version: true, clientReference: true, remotePostId: true, remoteContentId: true, remoteAccountId: true, scheduledPost: { select: { userId: true } }, accountMapping: { select: { platform: true } } },
    orderBy: [{ statusCheckedAt: { sort: "asc", nulls: "first" } }, { id: "asc" }], take: budget.maxOperations + 1,
  });
  result.capped = candidates.length > budget.maxOperations;
  for (const candidate of candidates.slice(0, budget.maxOperations)) {
    if (!enabled() || Date.now() >= deadline || result.requests >= budget.maxRequests || await cooldown()) { result.capped = true; break; }
    const checkedAt = new Date();
    let observation: SwelloPost | null = null, metricsAsOf: string | null = null;
    try {
      const config = swelloConfig();
      if (!config || !enabled()) break;
      const read = await readSwelloMetrics({
        client: new SwelloClient({ ...config, timeoutMs: Math.max(1, Math.min(5000, deadline - Date.now())) }, dependencies),
        identity: { clientReference: candidate.clientReference, remotePostId: candidate.remotePostId!, remoteAccountId: candidate.remoteAccountId, remoteContentId: candidate.remoteContentId!, platform: candidate.accountMapping.platform },
        deadline, maxRequests: budget.maxRequests - result.requests, shouldContinue: enabled,
        onRequest: () => { result.requests++; },
      });
      observation = read.observation; metricsAsOf = read.metricsAsOf;
      if (!read.complete) result.capped = true;
    } catch (error) {
      if (!(error instanceof SwelloError)) throw error;
      if (error.status === 429 || error.retryAfterMs !== null) {
        const delay = error.retryAfterMs !== null && Number.isFinite(error.retryAfterMs) ? Math.max(0, error.retryAfterMs) : 300000;
        const until = new Date(Math.min(8640000000000000, Date.now() + delay));
        // Backoff is provider-wide, not an observation of this version. A
        // concurrent link/status update must not erase the rate-limit signal.
        await prisma.swelloOperation.updateMany({ where: { id: candidate.id, action: "SCHEDULE", OR: [{ statusCheckedAt: null }, { statusCheckedAt: { lte: until } }] }, data: { statusCheckedAt: until, version: { increment: 1 } } });
        result.checked++; result.capped = true;
        return result;
      }
      throw error;
    }
    if (observation && enabled() && Date.now() < deadline) {
      const imported = await dependencies.importMetrics({ operationId: candidate.id, userId: candidate.scheduledPost.userId, expectedVersion: candidate.version, observation, metricsAsOf });
      if (imported.status === "APPLIED") result.applied++;
    }
    // CAS retains newer identity/state and a longer provider cooldown. A crash
    // after metric commit only retries the writer's deterministic receipt.
    await prisma.swelloOperation.updateMany({ where: { id: candidate.id, version: candidate.version, OR: [{ statusCheckedAt: null }, { statusCheckedAt: { lte: checkedAt } }] }, data: { statusCheckedAt: checkedAt, version: { increment: 1 } } });
    result.checked++;
  }
  return result;
}
