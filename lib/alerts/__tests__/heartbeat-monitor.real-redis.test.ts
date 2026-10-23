import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import type { RedisOptions } from "ioredis";

const state = vi.hoisted(() => ({ alerts: [] as Record<string, unknown>[], clients: [] as { disconnect(): void }[] }));
vi.mock("ioredis", async (original) => {
  const { default: Redis } = await original<typeof import("ioredis")>();
  return { default: class extends Redis {
    constructor(options: RedisOptions) { super(options); state.clients.push(this); }
  } };
});
vi.mock("@/lib/site-settings", () => ({ getSiteSettings: async () => ({ autoRefreshEnabled: true, inspirationAutoRefresh: true }) }));
vi.mock("../operational-probes", () => ({ runOperationalProbes: async () => ({ cron: { expected: 59, failed: 0, pending: 0 }, storage: { status: "ok", reason: "readable" } }) }));
vi.mock("@/lib/prisma", () => ({ prisma: { systemAlert: { findMany: async () => state.alerts.filter(a => !a.resolved).map(a => ({ entityId: a.entityId })) } } }));
vi.mock("../record", () => ({
  recordAlert: async (alert: Record<string, unknown>) => { state.alerts.push(alert); },
  resolveAlert: async (query: Record<string, unknown>) => {
    let count = 0;
    for (const alert of state.alerts) if (alert.entityId === query.entityId && !alert.resolved) { alert.resolved = true; count++; }
    return count;
  },
}));

const enabled = process.env.HEARTBEAT_LOCAL_REDIS_PROOF === "1";
const localUrl = "redis://127.0.0.1:6396";
const require = createRequire(import.meta.url);
const originalEnv = { REDIS_URL: process.env.REDIS_URL, VERCEL_ENV: process.env.VERCEL_ENV, RAILWAY_ENVIRONMENT_NAME: process.env.RAILWAY_ENVIRONMENT_NAME };
beforeAll(() => {
  if (!enabled) return;
  process.env.REDIS_URL = localUrl;
  process.env.VERCEL_ENV = "development";
  process.env.RAILWAY_ENVIRONMENT_NAME = "test";
});
afterAll(() => {
  for (const client of state.clients) client.disconnect();
  vi.useRealTimers();
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

it.skipIf(!enabled)("a separate Inspiration process detects stopped Scheduler and then observes its restart", async () => {
  const { writeHeartbeat, STALE_THRESHOLDS, readAllHeartbeats } = await import("@/lib/worker-heartbeat");
  const { HEARTBEAT_OWNER } = await import("@/lib/worker/roles");
  const { runHeartbeatMonitor } = await import("../heartbeat-monitor");
  const now = Date.now();
  // A real separate Node process writes the Scheduler snapshot and exits.
  // Age the snapshot rather than waiting 45 minutes or stopping any live worker.
  const scheduler = (at: number) => {
    const child = spawnSync(process.execPath, ["--require", require.resolve("tsx/cjs"), "-e", `
      const {writeHeartbeat}=require('./lib/worker-heartbeat');
      const {HEARTBEAT_OWNER}=require('./lib/worker/roles');
      (async()=>{for(const [service,role] of Object.entries(HEARTBEAT_OWNER)) {
        if(role==='housekeeping'||role==='publish') await writeHeartbeat({service,status:'ok',lastRunAt:new Date(${at}).toISOString()});
      }process.exit(0)})().catch(()=>process.exit(1));
    `], { cwd: process.cwd(), env: { ...process.env, REDIS_URL: localUrl }, timeout: 10_000, encoding: "utf8" });
    expect(child.status).toBe(0);
    expect(child.signal).toBeNull();
  };
  scheduler(now - 46 * 60_000);
  for (const service of Object.keys(STALE_THRESHOLDS) as (keyof typeof STALE_THRESHOLDS)[]) {
    if (["housekeeping", "publish"].includes(HEARTBEAT_OWNER[service])) continue;
    await writeHeartbeat({ service, status: "ok", lastRunAt: new Date(now).toISOString() });
  }
  await runHeartbeatMonitor("heartbeat-monitor-inspiration");
  expect(state.alerts).toContainEqual(expect.objectContaining({ entityId: "heartbeat-monitor-scheduler", severity: "CRITICAL" }));
  expect((await readAllHeartbeats()).services["heartbeat-monitor-inspiration"].status).toBe("ok");
  scheduler(Date.now());
  await runHeartbeatMonitor("heartbeat-monitor-inspiration");
  expect(state.alerts.find(a => a.entityId === "heartbeat-monitor-scheduler")?.resolved).toBe(true);
}, 20_000);

it.skipIf(!enabled)("the session-free Vercel route observes both stopped worker processes", async () => {
  state.alerts.length = 0;
  const previousSecret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "synthetic-observer-local-redis-secret";
  try {
    for (const roles of [["publish", "housekeeping", "warmup"], ["scrape", "enrich"]]) {
      const child = spawnSync(process.execPath, ["--require", require.resolve("tsx/cjs"), "-e", `
        const {writeHeartbeat}=require('./lib/worker-heartbeat');
        const {HEARTBEAT_OWNER}=require('./lib/worker/roles');
        (async()=>{for(const [service,role] of Object.entries(HEARTBEAT_OWNER)) {
          if(${JSON.stringify(roles)}.includes(role)) await writeHeartbeat({service,status:'ok',lastRunAt:new Date(Date.now()-30*3600000).toISOString()});
        }process.exit(0)})().catch(()=>process.exit(1));
      `], { cwd: process.cwd(), env: { ...process.env, REDIS_URL: localUrl }, timeout: 10_000, encoding: "utf8" });
      expect(child.status).toBe(0);
    }
    const { GET } = await import("@/app/api/cron/worker-observer/route");
    const { NextRequest } = await import("next/server");
    const response = await GET(new NextRequest("http://localhost/api/cron/worker-observer", { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } }));
    expect(response.status).toBe(503);
    expect(state.alerts).toContainEqual(expect.objectContaining({ entityId: "heartbeat-monitor-scheduler", severity: "CRITICAL" }));
    expect(state.alerts).toContainEqual(expect.objectContaining({ entityId: "heartbeat-monitor-inspiration", severity: "CRITICAL" }));
    const { readAllHeartbeats } = await import("@/lib/worker-heartbeat");
    expect((await readAllHeartbeats()).services["heartbeat-monitor-vercel"]).toMatchObject({ status: "ok", stale: false });
    const { closeCronLock } = await import("@/lib/cron-lock");
    await closeCronLock();
  } finally {
    if (previousSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previousSecret;
  }
}, 20_000);
