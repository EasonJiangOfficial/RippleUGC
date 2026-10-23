/**
 * workers-crons D7 — clip-retention-sweep (worker/index.ts "0 * * * *") writes an
 * `error` heartbeat when it throws but files NO recordAlert (compare escrow-
 * disburse / escrow-reconcile / stripe-connect, which do), and
 * lib/alerts/heartbeat-staleness.ts filters on `stale` ONLY. A sweep that throws
 * every hour therefore keeps a FRESH heartbeat with status "error": no alert
 * row is ever written and the admin panel shows a recent run while S3 retention
 * has silently stopped. Lane Redis + lane DB. Expected: RED.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import IORedis from "ioredis";
import { prisma } from "@/lib/prisma";
import { getKeyPrefix } from "@/lib/redis-namespace";
import { writeHeartbeat } from "@/lib/worker-heartbeat";
import { checkHeartbeatStaleness } from "@/lib/alerts/heartbeat-staleness";

const u = new URL(process.env.REDIS_URL ?? "redis://127.0.0.1:6379");
let raw: IORedis;
beforeAll(async () => { raw = new IORedis({ host: u.hostname, port: Number(u.port) }); });
afterAll(async () => {
  await raw.hdel(`${getKeyPrefix()}worker:heartbeats`, "clip-retention-sweep");
  // `recordAlert` is fingerprint-deduped on (source, code, entityType,
  // entityId), so the row this test drives is the SAME row on every later run
  // — a second run would see `newAlertRows: 0` and fail for the wrong reason.
  // The assertion counts rows, so the test has to own its rows.
  await prisma.systemAlert.deleteMany({ where: { entityId: "clip-retention-sweep" } });
  await raw.quit();
  await prisma.$disconnect();
});

describe("D7 an error heartbeat that stays fresh is invisible to the alert feed", () => {
  it("source: the clip-retention-sweep cron block has no recordAlert (escrow-disburse does)", () => {
    const src = readFileSync(path.resolve(process.cwd(), "worker/index.ts"), "utf8");
    const block = (name: string) => { const i = src.indexOf(`safeWithCronLock("${name}"`); const j = src.indexOf("cron.schedule(", i + 1); return src.slice(i, j === -1 ? undefined : j); };
    expect(block("escrow-disburse")).toMatch(/recordAlert\(/);
    expect(block("clip-retention-sweep")).toMatch(/recordAlert\(/);
  });

  it("behaviour: status=error, lastRunAt=now -> not stale, no SystemAlert row for the service", async () => {
    const before = await prisma.systemAlert.count({ where: { OR: [{ entityId: "clip-retention-sweep" }, { message: { contains: "clip-retention-sweep" } }] } });
    await writeHeartbeat({ service: "clip-retention-sweep", status: "error", lastRunAt: new Date().toISOString(), message: "AccessDenied: qa revoked the S3 key", lastDurationMs: 12 });
    const report = await checkHeartbeatStaleness();
    const staleNames = (report as { stale?: unknown[] }).stale ?? [];
    const after = await prisma.systemAlert.count({ where: { OR: [{ entityId: "clip-retention-sweep" }, { message: { contains: "clip-retention-sweep" } }] } });
    // Invariant: a cron reporting `error` on every tick must produce an alert row.
    expect({ flaggedStale: JSON.stringify(staleNames).includes("clip-retention-sweep"), newAlertRows: after - before }).toEqual({ flaggedStale: false, newAlertRows: 1 });
  }, 30_000);
});
