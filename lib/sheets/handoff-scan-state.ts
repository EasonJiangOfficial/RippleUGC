import { createHash, randomUUID } from "node:crypto";
import { getCapacityRedis, waitForCapacityRedisReady } from "@/lib/capacity/runtime-redis";

export interface HandoffScanState { afterId: string | null; rejected: boolean }
const EMPTY: HandoffScanState = { afterId: null, rejected: false };
/** Same bounded, offline-queue-disabled connection as worker telemetry. The
 * namespace is inherited from its publisher; sheet identity never appears in logs. */
export async function loadHandoffScan(spreadsheetId: string, tab: string) {
  const redis = getCapacityRedis();
  await waitForCapacityRedisReady(redis);
  const key = `handoff-answer-scan:${createHash("sha256").update(JSON.stringify([spreadsheetId, tab])).digest("hex")}`;
  const raw = await redis.get(key);
  const state: HandoffScanState = raw === null ? EMPTY : JSON.parse(raw);
  if (!state || !(state.afterId === null || typeof state.afterId === "string") || typeof state.rejected !== "boolean") throw new Error("Invalid handoff scan checkpoint");
  return { state, async commit(next: HandoffScanState): Promise<boolean> {
    // A stale or timed-out scan cannot overwrite newer progress or clear an
    // incident. No TTL: restarting a worker must not restart a large sheet.
    const result = await redis.eval(`
      local current = redis.call('GET', KEYS[1])
      if (ARGV[1] == 'missing' and current) or (ARGV[1] == 'present' and current ~= ARGV[2]) then return 0 end
      redis.call('SET', KEYS[1], ARGV[3])
      return 1`, 1, key, raw === null ? "missing" : "present", raw ?? "", JSON.stringify({ ...next, revision: randomUUID() }));
    return result === 1;
  } };
}
