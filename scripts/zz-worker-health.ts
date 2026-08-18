/**
 * READ-ONLY: is the scrape pipeline actually running the deployed code?
 * Reads the Redis heartbeat hash and BullMQ queue depths. No writes.
 *
 *   DOTENV_CONFIG_PATH=.env.local npx tsx scripts/zz-worker-health.ts
 */
import "dotenv/config";
import IORedis from "ioredis";

async function main() {
  const url = process.env.REDIS_URL;
  if (!url) {
    console.log("REDIS_URL not set locally — cannot probe.");
    return;
  }
  const redis = new IORedis(url, { maxRetriesPerRequest: null });
  const now = Date.now();

  try {
    // ── Heartbeats (lib/worker-heartbeat.ts stores them in one hash)
    const hkeys = await redis.keys("*heartbeat*");
    console.log(`heartbeat-ish redis keys: ${JSON.stringify(hkeys)}`);
    for (const key of hkeys) {
      const type = await redis.type(key);
      if (type !== "hash") continue;
      const all = await redis.hgetall(key);
      console.log(`\n=== ${key} (${Object.keys(all).length} entries) ===`);
      for (const [svc, raw] of Object.entries(all)) {
        let stamp: string | null = null;
        try {
          const p = JSON.parse(raw) as Record<string, unknown>;
          stamp = (p.at as string) ?? (p.lastRunAt as string) ?? (p.ts as string) ?? null;
          const ageMin = stamp ? (now - new Date(stamp).getTime()) / 60000 : NaN;
          console.log(
            `  ${svc.padEnd(30)} ${stamp ?? "(no timestamp)"} ` +
              (Number.isFinite(ageMin) ? `(${ageMin.toFixed(1)}m ago)${ageMin > 20 ? "  <-- STALE" : ""}` : ""),
          );
          const extra = Object.entries(p)
            .filter(([k]) => !["at", "lastRunAt", "ts", "service"].includes(k))
            .map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : v}`)
            .join(" ");
          if (extra) console.log(`      ${extra}`);
        } catch {
          const ageMin = (now - new Date(raw).getTime()) / 60000;
          console.log(
            `  ${svc.padEnd(30)} ${raw}` +
              (Number.isFinite(ageMin) ? `  (${ageMin.toFixed(1)}m ago)` : ""),
          );
        }
      }
    }

    // ── BullMQ queue depths
    const metaKeys = await redis.keys("bull:*:meta");
    const queues = metaKeys.map((k) => k.slice(5, -5)).sort();
    console.log(`\n=== BullMQ queues (${queues.length}) ===`);
    for (const q of queues) {
      const [wait, active, delayed, failed, completed, paused] = await Promise.all([
        redis.llen(`bull:${q}:wait`),
        redis.llen(`bull:${q}:active`),
        redis.zcard(`bull:${q}:delayed`),
        redis.zcard(`bull:${q}:failed`),
        redis.zcard(`bull:${q}:completed`),
        redis.exists(`bull:${q}:paused`),
      ]);
      const flags = [
        wait > 50 ? "BACKLOG" : "",
        paused ? "PAUSED" : "",
        failed > 20 ? "FAILING" : "",
      ].filter(Boolean).join(",");
      console.log(
        `  ${q.padEnd(26)} wait=${String(wait).padStart(5)} active=${String(active).padStart(3)} ` +
          `delayed=${String(delayed).padStart(4)} failed=${String(failed).padStart(4)} ` +
          `completed=${String(completed).padStart(5)}${flags ? "   <-- " + flags : ""}`,
      );
    }

    // ── Scrape queue detail: what is sitting in wait, and recent failures
    for (const q of queues.filter((x) => /scrape/i.test(x))) {
      const waitIds = await redis.lrange(`bull:${q}:wait`, 0, 4);
      if (waitIds.length) {
        console.log(`\n  "${q}" oldest waiting jobs:`);
        for (const id of waitIds) {
          const j = await redis.hmget(`bull:${q}:${id}`, "name", "timestamp", "data");
          const when = j[1] ? new Date(Number(j[1])).toISOString() : "?";
          console.log(`    [${when}] ${j[0]}  data=${String(j[2]).slice(0, 100)}`);
        }
      }
      const failIds = await redis.zrevrange(`bull:${q}:failed`, 0, 4);
      if (failIds.length) {
        console.log(`\n  "${q}" most recent failures:`);
        for (const id of failIds) {
          const j = await redis.hmget(`bull:${q}:${id}`, "failedReason", "finishedOn", "data");
          const when = j[1] ? new Date(Number(j[1])).toISOString() : "?";
          console.log(`    [${when}] ${String(j[0]).slice(0, 160)}`);
          console.log(`      data=${String(j[2]).slice(0, 110)}`);
        }
      }
      const doneIds = await redis.zrevrange(`bull:${q}:completed`, 0, 3);
      if (doneIds.length) {
        console.log(`\n  "${q}" most recent COMPLETED:`);
        for (const id of doneIds) {
          const j = await redis.hmget(`bull:${q}:${id}`, "finishedOn", "data");
          const when = j[0] ? new Date(Number(j[0])).toISOString() : "?";
          console.log(`    [${when}] data=${String(j[1]).slice(0, 110)}`);
        }
      }
    }
  } finally {
    redis.disconnect();
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
