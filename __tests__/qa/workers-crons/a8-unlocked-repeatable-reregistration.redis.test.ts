/**
 * workers-crons A8 — five enrich-role boot IIFEs remove EVERY repeatable on
 * their queue and re-add, with no cron lock (worker/trend-ingest.ts,
 * trend-enrich.ts, popular-creator-enrich.ts, popular-creator-daily-sync.ts,
 * format-discover.ts). drive-watch-register (worker/index.ts ~:6001) got the
 * lock + remove-only-stale fix; these did not. Two replicas booting 200 ms
 * apart, the second dying between remove and add, leave the queue with ZERO
 * repeatables and nothing alerts. Source assertions + a real-Redis replay of
 * the exact pattern on a throwaway queue. Expected: RED.
 */
import { afterAll, describe, expect, it } from "vitest";
import { Queue } from "bullmq";
import { readFileSync } from "node:fs";
import path from "node:path";
import { getRedisConnection, getQueuePrefix } from "@/lib/redis-connection";

const FILES = ["worker/trend-ingest.ts", "worker/trend-enrich.ts", "worker/popular-creator-enrich.ts", "worker/popular-creator-daily-sync.ts", "worker/format-discover.ts"];
const NAME = `qa-a8-${Date.now().toString(36)}`;
const queue = new Queue(NAME, { connection: getRedisConnection(), prefix: getQueuePrefix() });
afterAll(async () => { await queue.obliterate({ force: true }).catch(() => {}); await queue.close(); });

async function replicaBoot(crashBetween: boolean) {
  const repeatables = await queue.getRepeatableJobs();
  for (const r of repeatables) await queue.removeRepeatableByKey(r.key);
  if (crashBetween) throw new Error("SIGKILL between remove and add");
  await queue.add("tick", {}, { repeat: { every: 60_000 }, jobId: "tick" });
}

describe("A8 remove-ALL-then-add without a lock", () => {
  for (const f of FILES) {
    it(`${f}: registers under a cron lock and removes only stale repeatables`, () => {
      const src = readFileSync(path.resolve(process.cwd(), f), "utf8");
      const i = src.indexOf("getRepeatableJobs()");
      const window = src.slice(i, i + 600);
      expect(i).toBeGreaterThan(-1);
      expect(window).toMatch(/removeRepeatableByKey/);
      expect(src).toMatch(/withCronLock|safeWithCronLock/);
    });
  }
  it("real Redis: replica A boots, replica B boots 200 ms later and dies mid-swap -> zero repeatables", async () => {
    await replicaBoot(false);
    expect((await queue.getRepeatableJobs()).length).toBe(1);
    await new Promise((r) => setTimeout(r, 200));
    await expect(replicaBoot(true)).rejects.toThrow(/SIGKILL/);
    expect((await queue.getRepeatableJobs()).length).toBe(1);
  }, 30_000);
});
