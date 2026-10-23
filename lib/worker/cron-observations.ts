import Redis from "ioredis";
import { getKeyPrefix } from "@/lib/redis-namespace";
import { CRON_REGISTRY, type CronJobName } from "./cron-registry";
import type { CronEvent } from "./cron-observation-context";

const KEY = "worker:cron-observations:v1";
let client: Redis | undefined;
function redis(): Redis {
  if (!client) {
    const url = process.env.REDIS_URL || "redis://127.0.0.1:6379";
    if (process.env.NODE_ENV === "test" && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) {
      throw new Error("Cron observation tests require loopback Redis");
    }
    client = new Redis(url, {
      keyPrefix: getKeyPrefix(), commandTimeout: 5_000, maxRetriesPerRequest: 1, lazyConnect: true,
    });
    client.on("error", () => {});
  }
  return client;
}

export async function closeCronObservations(): Promise<void> {
  client?.disconnect();
  client = undefined;
}

// Separate event fields prevent a losing replica's lock skip from refreshing
// completion. Monotone timestamps also survive reordered asynchronous writes.
const WRITE_EVENT = `
local old = tonumber(redis.call('HGET', KEYS[1], ARGV[1]))
local current = tonumber(ARGV[2])
if not old or (ARGV[3] == 'registered' and current < old) or (ARGV[3] ~= 'registered' and current > old) then
  redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
end
if ARGV[3] == 'registered' then
  local enabledKey = ARGV[4] .. ':enabled'
  local enabled = tonumber(redis.call('HGET', KEYS[1], enabledKey)) or 0
  local disabled = tonumber(redis.call('HGET', KEYS[1], ARGV[4] .. ':disabled')) or 0
  if enabled == 0 or disabled > enabled then redis.call('HSET', KEYS[1], enabledKey, ARGV[2]) end
end
redis.call('HSETNX', KEYS[1], '__firstObserved', ARGV[2])
redis.call('EXPIRE', KEYS[1], 1209600)
return 1`;

export async function writeCronObservation(job: CronJobName, event: CronEvent, at = Date.now()): Promise<void> {
  await redis().eval(WRITE_EVENT, 1, KEY, `${job}:${event}`, String(at), event, job);
}

export type CronObservation = Partial<Record<CronEvent, number>>;
export interface CronObservationSnapshot { firstObserved: number; jobs: Partial<Record<CronJobName, CronObservation>> }
export async function readCronObservations(now = Date.now()): Promise<CronObservationSnapshot> {
  await redis().hsetnx(KEY, "__firstObserved", String(now));
  await redis().expire(KEY, 14 * 24 * 60 * 60);
  const values = await redis().hgetall(KEY);
  const jobs: CronObservationSnapshot["jobs"] = {};
  for (const name of Object.keys(CRON_REGISTRY) as CronJobName[]) {
    const observation: CronObservation = {};
    for (const event of ["registered", "enabled", "disabled", "attempt", "started", "returned", "threw", "lock-held", "lock-error"] as const) {
      const value = Number(values[`${name}:${event}`]);
      if (Number.isFinite(value) && value > 0) observation[event] = value;
    }
    jobs[name] = observation;
  }
  return { firstObserved: Number(values.__firstObserved) || now, jobs };
}

export type CronObservationState = "disabled" | "pending" | "missing-registration" | "missing-execution" | "stale-completion" | "threw" | "lock-error" | "running" | "lock-held" | "returned";
export function evaluateCronObservation(job: CronJobName, snapshot: CronObservationSnapshot, now: number): CronObservationState {
  const value = snapshot.jobs[job] || {};
  const gap = CRON_REGISTRY[job].maxGapMs;
  if ((value.disabled || 0) > (value.enabled || 0)) return "disabled";
  if (!value.registered) return now - snapshot.firstObserved > 10 * 60_000 ? "missing-registration" : "pending";
  const activeSince = Math.max(value.registered, value.enabled || 0);
  if (!value.attempt || value.attempt < activeSince) return now - activeSince > gap ? "missing-execution" : "pending";
  const current = (event: CronEvent) => (value[event] || 0) >= activeSince ? value[event] || 0 : 0;
  const returned = current("returned");
  // Millisecond ties across replicas are not proof of recovery. Keep the
  // observed failure until a strictly later completion/start disproves it.
  if (current("threw") > 0 && current("threw") >= returned) return "threw";
  if (current("lock-error") > 0 && current("lock-error") >= Math.max(returned, current("started"))) return "lock-error";
  if (now - (returned || activeSince) > gap) return "stale-completion";
  if (current("started") > returned) return "running";
  if (current("lock-held") > returned) return "lock-held";
  return returned ? "returned" : "pending";
}
