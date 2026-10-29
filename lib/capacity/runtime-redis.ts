import type IORedis from "ioredis";
import { getPublisher } from "@/lib/redis-pubsub";
import { waitForRedisReady } from "@/lib/redis-ready";
let client: IORedis | undefined;
/** Telemetry gets its own bounded connection. Never enqueue stale state writes
 * behind an outage on the application's unlimited-retry pub/sub connection. */
export function getCapacityRedis(): IORedis {
  if (!client) {
    client = getPublisher().duplicate({
      lazyConnect: false,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      commandTimeout: 2500,
    });
    client.on("error", () => {}); // caller reports failed reads/writes via heartbeat
  }
  return client;
}


/** An eager ioredis connection is not ready synchronously. Wait for readiness
 * before issuing commands, without putting any command into the offline queue.
 * The same bounded wait handles reconnects on later telemetry ticks. The wait
 * itself is the shared lib/redis-ready.ts, which the alert throttle uses too.
 */
export function waitForCapacityRedisReady(redis: IORedis): Promise<void> {
  return waitForRedisReady(redis, { timeoutMs: 2500, label: "Capacity Redis" });
}
