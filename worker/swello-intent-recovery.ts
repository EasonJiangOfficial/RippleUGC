import { randomUUID } from "node:crypto";
import IORedis from "ioredis";
import { withCronLock } from "@/lib/cron-lock";
import { getRedisConnection } from "@/lib/redis-connection";
import { getKeyPrefix } from "@/lib/redis-namespace";
import { swelloScheduleDispatchConfig } from "@/lib/swello/config";
import { recoverSwelloIntents, retryParkedSwelloEdits, retryParkedSwelloSchedules, settleUnconfirmableSwelloWarnings } from "@/lib/swello/recover-intents";

const PAGE_SIZE = 5;
let client: IORedis | undefined;
const redis = () => client ??= new IORedis({ ...getRedisConnection(), maxRetriesPerRequest: 1, commandTimeout: 5_000 });
const SAVE_CURSOR = `
local previous = redis.call('GET', KEYS[1])
if (previous or '') ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2])
return 1`;

/** One small durable page per repeat tick. Lock renewal prevents normal overlap;
 * generation CAS prevents a stale lock owner from overwriting newer progress.
 * A crash before saving repeats the page, but operation CAS never repeats HTTP.
 * Cursor loss starts another sweep safely. This does not reconcile UNKNOWNs.
 */
export async function runSwelloIntentRecovery() {
  if (!swelloScheduleDispatchConfig()) return { ran: false };
  return withCronLock("swello-intent-recovery", 120_000, async () => {
    // A runtime switch flip while waiting for the lock must still fail closed.
    if (!swelloScheduleDispatchConfig()) return { status: "DISABLED" as const };
    const connection = redis();
    const key = `${getKeyPrefix()}swello:intent-recovery:cursor:v1`;
    const previous = await connection.get(key);
    let afterId: string | undefined;
    if (previous !== null) {
      const value: unknown = JSON.parse(previous);
      if (!value || typeof value !== "object" || !("afterId" in value) || !("generation" in value) ||
          typeof value.generation !== "string" || !(value.afterId === null || typeof value.afterId === "string")) {
        throw new Error("Invalid Swello recovery cursor");
      }
      afterId = value.afterId ?? undefined;
    }
    const page = await recoverSwelloIntents({ limit: PAGE_SIZE, afterId });
    const saved = await connection.eval(SAVE_CURSOR, 1, key, previous ?? "", JSON.stringify({ afterId: page.nextAfterId, generation: randomUUID() }));
    // Same tick, independent passes: a parked 429/503 schedule or Change Time
    // resent only after its GET check (B3), and warnings that can no longer be
    // confirmed settled (B11). A failing pass is logged; the tick goes on.
    const failed = (pass: string, err: unknown) => console.error(`[swello.intent_recovery] ${pass} failed; the tick continues`, err);
    const retried = await retryParkedSwelloSchedules({ limit: PAGE_SIZE }).catch(err => { failed("parked schedule retry", err); return { results: [] }; });
    const edits = await retryParkedSwelloEdits({ limit: PAGE_SIZE }).catch(err => { failed("parked edit retry", err); return { results: [] }; });
    const expired = await settleUnconfirmableSwelloWarnings({ limit: 25 }).catch(err => { failed("unconfirmable warning settle", err); return { settled: [] }; });
    return { status: saved === 1 ? "ADVANCED" as const : "CURSOR_CHANGED" as const, examined: page.results.length, retried: retried.results.length, retriedEdits: edits.results.length, expiredConfirmations: expired.settled.length };
  });
}
