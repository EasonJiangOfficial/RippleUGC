import type { Queue } from "bullmq";
import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { getCapacityRedis, waitForCapacityRedisReady } from "@/lib/capacity/runtime-redis";
import { readCgroupSnapshot, cgroupMetrics, type CgroupSnapshot } from "@/lib/capacity/cgroup";
import { boundedRead, collectEditingBacklog, collectPostgresConnections, redisMemoryMetric } from "@/lib/capacity/runtime-collectors";
import { collectQueuePressure, type QueueObservation } from "@/lib/capacity/queue-pressure";
import { runRuntimeCapacity, type RuntimeStates } from "@/lib/capacity/runtime-run";
import { providerLimit } from "@/lib/capacity/limits";

interface SavedState { deployment?: string; replica?: string; multipleReplicas?: boolean; updatedAt?: number; states: RuntimeStates; cpu?: CgroupSnapshot; queues?: Record<string, QueueObservation>; }
const processEpoch = randomUUID();
const memoryState = new Map<string, SavedState>();
let running = false;
/** Invoke every five minutes in BOTH worker processes under the existing cron
 * lock/heartbeat wrapper. Only housekeeping=true reads shared Redis/PG/queues/
 * editor backlog. Queue instances must be existing worker queues, never newly
 * created just for telemetry. No provider billing API calls or queue mutations.
 */
export async function runResourceCapacity(options: { workerName: string; housekeeping: boolean; queues?: Queue[]; now?: Date }): Promise<{ metrics: number; unknown: number }> {
  if (running) return { metrics: 0, unknown: 0 };
  running = true;
  try {
    const now = (options.now ?? new Date()).getTime();
    const replica = process.env.RAILWAY_REPLICA_ID || hostname();
    const deployment = process.env.RAILWAY_DEPLOYMENT_ID || processEpoch;
    const workerScope = `${options.workerName}:${process.env.RAILWAY_SERVICE_ID || "local"}`;
    const redis = getCapacityRedis();
    // Keep local observations even during an outage. Failed Redis operations
    // still surface through the existing save error/heartbeat after collection.
    await waitForCapacityRedisReady(redis).catch(() => undefined);
    const load = async (scope: string): Promise<SavedState> => {
      try {
        const raw = await boundedRead(redis.get(`capacity:runtime:${scope}`));
        if (raw) {
          const saved = JSON.parse(raw) as SavedState;
          if (saved && typeof saved.states === "object" && saved.states !== null) {
            const local = memoryState.get(scope);
            return local && (local.updatedAt ?? 0) > (saved.updatedAt ?? 0) ? local : saved;
          }
        }
      } catch { /* Preserve local sustained history during Redis outages. */ }
      return memoryState.get(scope) ?? { states: {} };
    };
    const save = async (scope: string, value: SavedState) => {
      value.updatedAt = now;
      memoryState.set(scope, value);
      // State is bounded by configured workers/queues. Do not expire active
      // incidents merely because a process was offline for a long interval.
      await boundedRead(redis.set(`capacity:runtime:${scope}`, JSON.stringify(value)));
    };
    const saved = await load(workerScope);
    const cpu = { ...await readCgroupSnapshot(now) };
    cpu.cpuSource = cpu.cpuSource ? `${deployment}:${replica}:${cpu.cpuSource}` : null;
    // Both production worker services are verified configured for one replica.
    // Keep the incident stable across deploys. Detect unexpected same-deployment
    // scaling and stop claiming a service-wide recovery from one replica alone.
    const multipleReplicas = saved.deployment === deployment &&
      (saved.multipleReplicas === true || Boolean(saved.replica && saved.replica !== replica));
    const metrics = cgroupMetrics(cpu, saved.cpu).map(metric => multipleReplicas
      ? { ...metric, used: null, label: `${metric.label} (multiple replicas need aggregation)` }
      : metric);
    const states = await runRuntimeCapacity(metrics, saved.states, workerScope, now);
    // Collect shared resources even if saving worker history fails; report that
    // infrastructure failure through the caller's heartbeat after collection.
    let saveError: unknown;
    try { await save(workerScope, { states, cpu, deployment, replica, multipleReplicas }); } catch (error) { saveError = error; }
    if (options.housekeeping) {
      const scope = "shared";
      const shared = await load(scope);
      const info = await boundedRead(redis.info("memory")).catch(() => null);
      const redisLimit = providerLimit("redis:memory")?.limit ?? 0;
      const sharedMetrics = [redisMemoryMetric(info, redisLimit), await collectPostgresConnections(), await collectEditingBacklog(now)];
      const queues: Record<string, QueueObservation> = {};
      const configuredQueues = options.queues ?? [];
      // Four bounded readers at a time: a dead queue cannot turn twenty queue
      // checks into hundreds of seconds of serial network waits.
      for (let start = 0; start < configuredQueues.length; start += 4) {
        await Promise.all(configuredQueues.slice(start, start + 4).map(async queue => {
          const sample = await collectQueuePressure(queue, now, shared.queues?.[queue.name]);
          sharedMetrics.push(sample.metric);
          queues[queue.name] = sample.observation;
        }));
      }
      const sharedStates = await runRuntimeCapacity(sharedMetrics, shared.states, scope, now);
      try { await save(scope, { states: sharedStates, queues }); } catch (error) { saveError = error; }
      metrics.push(...sharedMetrics);
    }
    if (saveError) throw saveError;
    return { metrics: metrics.length, unknown: metrics.filter(m => m.used === null || m.limit === null || m.limit <= 0).length };
  } finally { running = false; }
}
