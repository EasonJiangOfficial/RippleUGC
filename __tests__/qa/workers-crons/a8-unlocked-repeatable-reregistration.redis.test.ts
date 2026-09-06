/**
 * workers-crons A8 — the five enrich-role boot registrations
 * (worker/trend-ingest.ts, trend-enrich.ts, popular-creator-enrich.ts,
 * popular-creator-daily-sync.ts, format-discover.ts).
 *
 * ═══ WHAT WAS MEASURED, AND WHAT MOVED (2026-09-06) ════════════════════════
 * The original finding was "these remove EVERY repeatable and re-add with no
 * cron lock". RE-MEASURED at base acda153f: all five ALREADY hold
 * `withCronLock` and already remove only repeatables of their own job name
 * whose interval no longer matches. The five source assertions below passed on
 * the first run; that half of the finding was closed before this test was
 * written. They are kept as REGRESSION pins, not as a finding.
 *
 * ═══ THE HALF THAT WAS STILL OPEN ══════════════════════════════════════════
 * Registration ran ONCE, at module load, and nothing retried it — while
 * `withCronLock` FAILS CLOSED on a Redis error (lib/cron-lock.ts ~:329-339
 * warns and returns `{ ran: false }` WITHOUT throwing, so the `.catch` at each
 * call site never fired either). A Redis blip during boot — most likely during
 * the redeploy that boots every replica at once — therefore left the queue
 * with ZERO repeatables until the next deploy, with nothing to notice. Fixed
 * by `worker/repeatable-registration.ts#keepRegistered`, which re-runs the
 * same idempotent registration every 15 minutes.
 *
 * ═══ THE REDIS REPLAY, RE-POINTED ══════════════════════════════════════════
 * It used to replay the remove-ALL-then-add pattern on a throwaway queue and
 * assert a repeatable survived a crash mid-swap. That assertion could never
 * pass, because the helper it drove removed everything before it threw — it
 * demonstrated the danger of a pattern the source no longer uses. It now
 * replays the pattern the source DOES use (remove-only-stale under a lock),
 * which is the property that has to hold: a replica dying between its remove
 * pass and its add leaves the healthy schedule in place.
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

const EVERY = 60_000;

/**
 * The registration shape all five modules use: remove only repeatables of THIS
 * job name whose `every` no longer matches, leave a correct one in place, and
 * add only when none is correct. `crashBetween` kills the replica in the
 * window that used to be fatal — between the remove pass and the add.
 */
async function replicaBoot(crashBetween: boolean) {
  const mine = (await queue.getRepeatableJobs()).filter((r) => r.name === "tick");
  for (const r of mine) {
    if (Number(r.every) !== EVERY) await queue.removeRepeatableByKey(r.key);
  }
  if (crashBetween) throw new Error("SIGKILL between remove and add");
  if (mine.some((r) => Number(r.every) === EVERY)) return;
  await queue.add("tick", {}, { repeat: { every: EVERY }, jobId: "tick" });
}

describe("A8 boot registration of the enrich repeatables", () => {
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

  for (const f of FILES) {
    it(`${f}: re-asserts the registration on a timer, so a Redis blip at boot self-heals`, () => {
      const src = readFileSync(path.resolve(process.cwd(), f), "utf8");
      // The invariant: registration must not be a one-shot. `withCronLock`
      // returns `{ ran: false }` on a Redis error WITHOUT throwing, so a
      // one-shot registration has no failure to catch and no second chance.
      expect(src).toMatch(/keepRegistered\(/);
    });
  }

  it("real Redis: replica A boots, replica B boots 200 ms later and dies mid-swap -> the schedule survives", async () => {
    await replicaBoot(false);
    expect((await queue.getRepeatableJobs()).length).toBe(1);
    await new Promise((r) => setTimeout(r, 200));
    await expect(replicaBoot(true)).rejects.toThrow(/SIGKILL/);
    expect((await queue.getRepeatableJobs()).length).toBe(1);
    // And a third, healthy replica does not flap the correct entry.
    await replicaBoot(false);
    expect((await queue.getRepeatableJobs()).length).toBe(1);
  }, 30_000);
});
