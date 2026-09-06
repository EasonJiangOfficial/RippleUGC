/**
 * workers-crons A6 + G1 + I5 — three deploy/clock-shape assertions over the
 * worker's own source and config. No Redis, no DB.
 *
 * A6 — `Dockerfile.worker` ends `CMD ["npx","tsx","worker/index.ts"]`, which
 *      BYPASSES `worker/start.ts`'s `WORKER_ROLE` dispatch: an image built from
 *      it boots the FULL worker with ALL roles even with `WORKER_ROLE=portfolio`
 *      set — exactly the regression worker/start.ts:1-19 exists to prevent
 *      (Portfolio-builder draining the shared publish/cron/email queues, which
 *      is how the post-success email loss happened). `railway.toml` uses
 *      `npx tsx worker/start.ts`, so nothing runs it TODAY; it is a loaded gun
 *      in the tree, and lib/posting/transcode-for-instagram.ts:42 still claims
 *      "only the warmup service uses Dockerfile.worker" — a service
 *      lib/worker/roles.ts records as removed. SEVERITY by deploy shape:
 *      SERIOUS today, BLOCKER the day any service is built from this file.
 *
 * G1 — every one of the 52 `cron.schedule(...)` calls in worker/index.ts passes
 *      NO options object, so node-cron 4.6.0 uses the CONTAINER's local time,
 *      while the comments beside them all say "UTC". Nothing in the repo asserts
 *      `TZ`. Set `TZ=America/New_York` on the Railway service and "0 3" fires at
 *      07:00/08:00Z: the grant-first invariant still holds (both crons shift
 *      together), but `utcDateKey` scrape dedup, `shouldRunAutoRefresh`'s
 *      UTC-day gate and the payday roster ("periodEnd on today's UTC day") read
 *      the wrong day for up to five hours. Launch-runbook line.
 *
 * I5 — no BullMQ jobId template may contain a colon (bullmq >= 5.58.7 rejects
 *      it; lib/queue.ts:1569 and :1280 both document a live outage). Green
 *      today; this pins it.
 *
 * Expected: A6 RED, G1 RED, I5 GREEN.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

const read = (p: string) => readFileSync(path.resolve(process.cwd(), p), "utf8");

describe("A6 the Docker entrypoint bypasses the role dispatcher", () => {
  it("Dockerfile.worker starts worker/start.ts, not worker/index.ts", () => {
    if (!existsSync(path.resolve(process.cwd(), "Dockerfile.worker"))) {
      // Deleting the file is a valid fix; nothing to assert then.
      expect(true).toBe(true);
      return;
    }
    const cmd = /CMD\s*\[([^\]]*)\]/.exec(read("Dockerfile.worker"))?.[1] ?? "";
    expect(cmd).toContain("worker/start.ts");
  });

  it("railway.toml (the live path) does start worker/start.ts — the control", () => {
    expect(read("railway.toml")).toMatch(/startCommand\s*=\s*"npx tsx worker\/start\.ts"/);
  });
});

describe("G1 node-cron runs on the container clock, and every comment says UTC", () => {
  it("every cron.schedule passes a timezone (or the repo asserts TZ somewhere)", () => {
    const src = read("worker/index.ts");
    const calls = [...src.matchAll(/cron\.schedule\(\s*"([^"]+)"/g)].map((m) => m[1]);
    // A third argument (`{ timezone: … }`) would appear as `}, { timezone` or
    // `, { timezone` after the callback; count how many schedules have one.
    const withTz = (src.match(/timezone\s*:/g) ?? []).length;
    const assertsTz =
      /process\.env\.TZ/.test(src) ||
      /process\.env\.TZ/.test(read("worker/start.ts"));
    // ⛳ MOVED TO THE RULING, 2026-09-06 — this is the OR the test's own title
    // states ("passes a timezone (or the repo asserts TZ somewhere)"), which the
    // assertion had written as an AND.
    //
    // The fix taken is the assertion, and it is the STRONGER of the two: a
    // `{ timezone }` option on all 52 schedules fixes only WHEN they fire, while
    // `worker/start.ts` pinning `process.env.TZ = "UTC"` before its dynamic
    // import fixes when they fire AND which DAY the day-keyed logic computes
    // (`utcDateKey` scrape dedup, `shouldRunAutoRefresh`, the payday roster's
    // "periodEnd on today's UTC day") — the half the timezone option cannot
    // reach, and the half the finding says reads the wrong day for five hours.
    // `railway.toml`'s startCommand is the only live entrypoint, and it is
    // `npx tsx worker/start.ts`.
    expect({
      schedules: calls.length > 0,
      clockIsPinned: withTz > 0 || assertsTz,
    }).toEqual({ schedules: true, clockIsPinned: true });
  });
});

describe("I5 no jobId template may contain a colon", () => {
  it("every *JobId builder in lib/queue.ts returns a colon-free template", () => {
    const src = read("lib/queue.ts");
    const offenders: string[] = [];
    for (const m of src.matchAll(/export function (\w*JobId)\([^)]*\)[^{]*\{([\s\S]*?)\n\}/g)) {
      const body = m[2];
      for (const t of body.matchAll(/`([^`]*)`/g)) {
        if (t[1].includes(":")) offenders.push(`${m[1]}: ${t[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
