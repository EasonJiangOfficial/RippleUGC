import { prisma } from "@/lib/prisma";
import { SwelloClient } from "./client";
import { swelloSweepConfig, swelloSweepEnabled } from "./config";
import { SwelloError } from "./errors";
import { readSwelloMetrics } from "./metrics-read";
import type { SwelloPost } from "./types";

/** Why one metrics candidate produced no measurement. Nothing here is a value:
 * an unconfirmed or absent counter stays UNKNOWN and is never written as a
 * measured zero. `lib/swello/metrics-policy.ts` already decides that — it
 * refuses an unparsable/absent `metrics_as_of`, a missing `stats` object, and
 * an all-null counter set, while a literal 0 from a timestamped envelope is a
 * real measured zero. These codes name which of those happened instead of
 * leaving an unresolved candidate indistinguishable from "nothing to do". */
export type SwelloMetricsSyncReason =
  | "APPLIED"
  | "STALE"
  | "REFUSED"
  | "NO_MATCH"
  | "SCAN_INCOMPLETE"
  | "MEASUREMENT_TIME_ABSENT"
  | "STATS_ABSENT"
  | "STATS_UNKNOWN"
  | "PROVIDER_COOLDOWN"
  | "STOPPED";

/** Shape-only classification. It never substitutes a value for an absent one. */
function classifyMetricsObservation(observation: SwelloPost, metricsAsOf: string | null): SwelloMetricsSyncReason | null {
  if (metricsAsOf === null) return "MEASUREMENT_TIME_ABSENT";
  const stats = observation.stats;
  if (!stats) return "STATS_ABSENT";
  if (stats.views === null && stats.likes === null && stats.comments === null) return "STATS_UNKNOWN";
  return null;
}

export type MetricsImporter = (input: { operationId: string; userId: string; observation: SwelloPost; metricsAsOf: string | null; expectedVersion?: number }) => Promise<{ status: "APPLIED" | "STALE" | "REFUSED" }>;
export async function syncSwelloMetrics(
  dependencies: { importMetrics: MetricsImporter; fetch?: typeof fetch; shouldContinue?: () => boolean | Promise<boolean> },
  budget: { maxOperations: number; maxRequests: number; maxDurationMs: number },
) {
  const result = { checked: 0, applied: 0, requests: 0, capped: false };
  // ⛳ ONE ADMIN KILL SWITCH, NOT `SWELLO_METRICS_SYNC_ENABLED` (owner
  // 2026-09-11). Cached read — a read-only sweep, same reasoning as status-sync.
  const enabled = async () => (await dependencies.shouldContinue?.()) !== false && (await swelloSweepEnabled());
  if (!(await enabled())) return result;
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
    if (!(await enabled()) || Date.now() >= deadline || result.requests >= budget.maxRequests || await cooldown()) { result.capped = true; break; }
    const checkedAt = new Date();
    let observation: SwelloPost | null = null, metricsAsOf: string | null = null;
    // NO_MATCH is a claim about the FEED. It is the right default only for a
    // scan that finished and looked; the branches below take it back for a scan
    // that was cut short and for a tick that was stopped before it saw anything.
    let reason: SwelloMetricsSyncReason = "NO_MATCH";
    try {
      const config = await swelloSweepConfig();
      if (!config) break;
      const read = await readSwelloMetrics({
        client: new SwelloClient({ ...config, timeoutMs: Math.max(1, Math.min(5000, deadline - Date.now())) }, dependencies),
        identity: { clientReference: candidate.clientReference, remotePostId: candidate.remotePostId!, remoteAccountId: candidate.remoteAccountId, remoteContentId: candidate.remoteContentId!, platform: candidate.accountMapping.platform },
        deadline, maxRequests: budget.maxRequests - result.requests, shouldContinue: enabled,
        onRequest: () => { result.requests++; },
      });
      observation = read.observation; metricsAsOf = read.metricsAsOf;
      if (!read.complete) { result.capped = true; reason = "SCAN_INCOMPLETE"; }
    } catch (error) {
      if (!(error instanceof SwelloError)) throw error;
      if (error.status === 429 || error.retryAfterMs !== null) {
        const delay = error.retryAfterMs !== null && Number.isFinite(error.retryAfterMs) ? Math.max(0, error.retryAfterMs) : 300000;
        const until = new Date(Math.min(8640000000000000, Date.now() + delay));
        // Backoff is provider-wide, not an observation of this version. A
        // concurrent link/status update must not erase the rate-limit signal.
        await prisma.swelloOperation.updateMany({ where: { id: candidate.id, action: "SCHEDULE", OR: [{ statusCheckedAt: null }, { statusCheckedAt: { lte: until } }] }, data: { statusCheckedAt: until, syncReason: "METRICS:PROVIDER_COOLDOWN", version: { increment: 1 } } });
        result.checked++; result.capped = true;
        return result;
      }
      throw error;
    }
    // Switched off, or out of time. Whatever the read did or did not find, this
    // tick made no observation — and "the post is not in the feed" is not the
    // fact to write down about a tick that stopped before it could look.
    const stopped = !(await enabled()) || Date.now() >= deadline;
    if (observation && !stopped) {
      // The unknown/zero verdict belongs to metrics-policy; we only report it.
      const shape = classifyMetricsObservation(observation, metricsAsOf);
      const imported = await dependencies.importMetrics({ operationId: candidate.id, userId: candidate.scheduledPost.userId, expectedVersion: candidate.version, observation, metricsAsOf });
      if (imported.status === "APPLIED") result.applied++;
      // A REFUSAL keeps the SHAPE reason: "refused" alone hides whether the
      // provider sent an unknown counter or we lost a CAS race. That is what
      // this comment always said, and what the code did was the opposite —
      // `shape ?? imported.status` let the shape win over STALE too, so a lost
      // CAS race (a fact about US) was filed as a provider shape problem (a
      // fact about THEM). STALE is now reported as STALE.
      reason = imported.status === "APPLIED" ? "APPLIED"
        : imported.status === "REFUSED" ? shape ?? "REFUSED"
        : "STALE";
    } else if (stopped) reason = "STOPPED";
    // CAS retains newer identity/state and a longer provider cooldown. A crash
    // after metric commit only retries the writer's deterministic receipt.
    await prisma.swelloOperation.updateMany({ where: { id: candidate.id, version: candidate.version, OR: [{ statusCheckedAt: null }, { statusCheckedAt: { lte: checkedAt } }] }, data: { statusCheckedAt: checkedAt, syncReason: `METRICS:${reason}`, version: { increment: 1 } } });
    result.checked++;
  }
  return result;
}
