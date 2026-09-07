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
