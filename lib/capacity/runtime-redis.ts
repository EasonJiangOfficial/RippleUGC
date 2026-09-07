import type IORedis from "ioredis";
import { getPublisher } from "@/lib/redis-pubsub";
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
 * The same bounded wait handles reconnects on later telemetry ticks.
 */
export function waitForCapacityRedisReady(redis: IORedis): Promise<void> {
  if (redis.status === "ready") return Promise.resolve();
  return new Promise((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer);
      redis.off("ready", ready);
      redis.off("end", ended);
      if (error) reject(error); else resolve();
    };
    const ready = () => finish();
    const ended = () => finish(new Error("Capacity Redis connection ended before readiness"));
    const timer = setTimeout(() => finish(new Error("Capacity Redis readiness timed out")), 2500);
    redis.once("ready", ready);
    redis.once("end", ended);
    if (redis.status === "wait" || redis.status === "end") {
      void redis.connect().catch(() => finish(new Error("Capacity Redis connection failed")));
    }
    // Covers a connection becoming ready while listeners were being installed.
    if (redis.status === "ready") ready();
  });
}
