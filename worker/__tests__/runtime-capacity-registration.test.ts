import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { STALE_THRESHOLDS } from "@/lib/worker-heartbeat";
import { HEARTBEAT_OWNER } from "@/lib/worker/roles";

const source = readFileSync("worker/index.ts", "utf8");
const block = source.slice(source.indexOf("const runtimeCapacityWorker ="), source.indexOf("// ─── Provider capacity check"));
const queueNames = ["postQueue", "emailOutboxQueue", "scrapeQueue", "transcribeQueue", "videoMirrorQueue", "matchQueue", "filmstripQueue", "coverStillQueue", "lessonTranscodeQueue", "driveWatchQueue", "stripeConnectPayoutQueue", "wiseBatchPayoutQueue"];

function register(role: string, fail = false) {
  let tick!: () => void;
  let pending!: Promise<unknown>;
  const cron = { schedule: vi.fn((_schedule, fn) => { tick = fn; }) };
  const lock = vi.fn((_key, _ttl, fn) => { pending = Promise.resolve().then(fn); return pending; });
  const runner = vi.fn(async () => { if (fail) throw new Error("collector unavailable"); return { metrics: 14, unknown: 1 }; });
  const heartbeat = vi.fn(async () => {});
  const queues = queueNames.map(name => ({ name }));
  new Function("roles", "process", "cron", "safeWithCronLock", "runResourceCapacity", "heartbeat", ...queueNames, block)(
    new Set([role]), { env: { RAILWAY_SERVICE_ID: "same-service" } }, cron, lock, runner, heartbeat, ...queues,
  );
  return { cron, lock, runner, heartbeat, queues, run: () => { tick(); return pending; } };
}

it.each(["housekeeping", "enrich"])("registers and runs one service-locked sample for %s", async role => {
  const r = register(role);
  expect(r.cron.schedule).toHaveBeenCalledOnce();
  expect(r.cron.schedule.mock.calls[0][0]).toBe("*/5 * * * *");
  await r.run();
  expect(r.lock).toHaveBeenCalledWith("runtime-capacity:same-service", 300_000, expect.any(Function));
  expect(r.runner).toHaveBeenCalledWith({ workerName: role === "housekeeping" ? "scheduler" : "inspiration", housekeeping: role === "housekeeping", queues: r.queues });
  const service = role === "housekeeping" ? "runtime-capacity-scheduler" : "runtime-capacity-inspiration";
  expect(r.heartbeat).toHaveBeenCalledWith(service, "ok", "14 metrics / 1 unknown", expect.any(Number));
  expect(HEARTBEAT_OWNER[service]).toBe(role);
  expect(STALE_THRESHOLDS[service]).toBe(900_000);
});

it("reports sampling failure and rejects through the existing cron wrapper", async () => {
  const r = register("housekeeping", true);
  await expect(r.run()).rejects.toThrow("collector unavailable");
  expect(r.heartbeat).toHaveBeenCalledWith("runtime-capacity-scheduler", "error", "Runtime capacity sampling failed", expect.any(Number));
});
