/**
 * READ-ONLY: inspect the node-cron distributed lock keys and their TTLs.
 * A lock with TTL -1 (no expiry) whose holder died is held FOREVER and
 * silently starves its cron. SELECT/TTL only — no writes.
 *
 *   DOTENV_CONFIG_PATH=.env.local npx tsx scripts/zz-cronlock-probe.ts
 */
import "dotenv/config";
import IORedis from "ioredis";

async function main() {
  const url = process.env.REDIS_URL;
  if (!url) {
    console.log("REDIS_URL not set locally.");
    return;
  }
  const redis = new IORedis(url, { maxRetriesPerRequest: null });
  try {
    // Cast a wide net — we do not know the exact prefix.
    const patterns = ["*lock*", "*cron*"];
    const seen = new Set<string>();
    for (const p of patterns) {
      for (const k of await redis.keys(p)) seen.add(k);
    }
    const keys = [...seen].sort();
    console.log(`\nlock/cron-ish keys: ${keys.length}`);
    for (const k of keys) {
      const [ttl, type] = await Promise.all([redis.ttl(k), redis.type(k)]);
      let val = "";
      if (type === "string") val = (await redis.get(k))?.slice(0, 90) ?? "";
      const flag =
        ttl === -1
          ? "   <-- NO EXPIRY (held forever if the holder died)"
          : ttl > 3600
            ? `   <-- long TTL (${(ttl / 60).toFixed(1)} min)`
            : "";
      console.log(
        `  ${k.padEnd(52)} type=${type.padEnd(6)} ttl=${String(ttl).padStart(7)}s${flag}`,
      );
      if (val) console.log(`      value=${val}`);
    }
    if (keys.length === 0) {
      console.log(
        "  (none — so a held lock is NOT the cause; the tick is failing before it starts,\n" +
          "   or the cron is not registered on this service's roles)",
      );
    }
  } finally {
    redis.disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
