import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
const m = vi.hoisted(() => ({ ready: vi.fn(), get: vi.fn(), set: vi.fn(), info: vi.fn(), sample: vi.fn(), cpu: vi.fn(), run: vi.fn(), pg: vi.fn(), edits: vi.fn(), queue: vi.fn() }));
vi.mock("@/lib/capacity/runtime-redis", () => ({ getCapacityRedis: () => ({ get: m.get, set: m.set, info: m.info }), waitForCapacityRedisReady: m.ready }));
vi.mock("@/lib/capacity/cgroup", () => ({ readCgroupSnapshot: m.sample, cgroupMetrics: m.cpu }));
vi.mock("@/lib/capacity/runtime-run", () => ({ runRuntimeCapacity: m.run }));
vi.mock("@/lib/capacity/runtime-collectors", () => ({ boundedRead: (p: Promise<unknown>) => p, collectPostgresConnections: m.pg, collectEditingBacklog: m.edits, redisMemoryMetric: () => ({ id: "redis", used: 80, limit: 100 }) }));
vi.mock("@/lib/capacity/queue-pressure", () => ({ collectQueuePressure: m.queue }));
import { runResourceCapacity } from "../resource-capacity";
beforeEach(() => {
  vi.clearAllMocks(); m.ready.mockResolvedValue(undefined); m.get.mockResolvedValue(null); m.set.mockResolvedValue("OK"); m.info.mockResolvedValue("info");
  m.sample.mockResolvedValue({ at: 300_000, cpuSource: "/cpu", cpuCores: 1, cpuUsec: 1, memoryBytes: 80, memoryLimit: 100 });
  m.cpu.mockReturnValue([{ id: "cpu", used: null, limit: 1 }, { id: "memory", used: 80, limit: 100 }]);
  m.run.mockReset().mockResolvedValue({}); m.pg.mockResolvedValue({ id: "pg", used: 70, limit: 100 }); m.edits.mockResolvedValue({ id: "edits", used: 0, limit: 240 });
});
afterEach(() => vi.unstubAllEnvs());
describe("worker capacity ownership", () => {
  it("keeps one service incident across redeploy while refusing mixed CPU counter domains", async () => {
    vi.stubEnv("RAILWAY_SERVICE_ID", "service-proof");
    vi.stubEnv("RAILWAY_DEPLOYMENT_ID", "new-deploy");
    vi.stubEnv("RAILWAY_REPLICA_ID", "new-replica");
    m.get.mockResolvedValue(JSON.stringify({ states: { memory: { pressure: "crit" } }, deployment: "old-deploy", replica: "old-replica", cpu: { cpuSource: "old-deploy:old-replica:/cpu" } }));
    await runResourceCapacity({ workerName: "rolling", housekeeping: false });
    expect(m.run.mock.calls[0][2]).toBe("rolling:service-proof");
    expect(m.run.mock.calls[0][1].memory.pressure).toBe("crit");
    expect(m.cpu.mock.calls[0][0].cpuSource).toBe("new-deploy:new-replica:/cpu");
  });
  it("unexpected same-deployment scaling is unknown, never recovery based on one healthy replica", async () => {
    vi.stubEnv("RAILWAY_DEPLOYMENT_ID", "same-deploy");
    vi.stubEnv("RAILWAY_REPLICA_ID", "second-replica");
    m.get.mockResolvedValue(JSON.stringify({ states: {}, deployment: "same-deploy", replica: "first-replica" }));
    await runResourceCapacity({ workerName: "scale-proof", housekeeping: false });
    expect(m.run.mock.calls[0][0].every((metric: { used: number | null }) => metric.used === null)).toBe(true);
    const persisted = JSON.parse(m.set.mock.calls[0][1]);
    expect(persisted.multipleReplicas).toBe(true);
  });
  it("both workers sample cgroups, only housekeeping reads shared resources", async () => {
    await runResourceCapacity({ workerName: "inspiration", housekeeping: false });
    expect(m.sample).toHaveBeenCalledOnce(); expect(m.info).not.toHaveBeenCalled(); expect(m.pg).not.toHaveBeenCalled();
    expect(m.run).toHaveBeenCalledOnce();
    await runResourceCapacity({ workerName: "scheduler", housekeeping: true });
    expect(m.info).toHaveBeenCalledOnce(); expect(m.pg).toHaveBeenCalledOnce(); expect(m.edits).toHaveBeenCalledOnce();
    expect(m.run.mock.calls.at(-1)?.[2]).toBe("shared");
  });
  it("loads saved history before evaluating, then persists the next history", async () => {
    const saved = { states: { cpu: { lastAt: 1 } }, cpu: { cpuSource: "old-deployment" } };
    m.get.mockResolvedValue(JSON.stringify(saved));
    await runResourceCapacity({ workerName: "saved-history", housekeeping: false });
    expect(m.cpu.mock.calls[0][1]).toEqual(saved.cpu);
    expect(m.run.mock.calls[0][1]).toEqual(saved.states);
    expect(m.set).toHaveBeenCalledWith(expect.stringContaining("capacity:runtime:"), expect.any(String));
  });
  it("keeps newer local history when Redis reads an old value but rejects writes", async () => {
    m.get.mockResolvedValue(JSON.stringify({ updatedAt: 1, states: { memory: { lastAt: 1 } } }));
    m.set.mockRejectedValue(new Error("READONLY"));
    m.run.mockImplementation((_metrics, state, _scope, now) => ({ memory: { lastAt: now, warn: (state.memory?.warn ?? 0) + 1 } }));
    for (const now of [300_000, 600_000, 900_000]) {
      await expect(runResourceCapacity({ workerName: "stale-read-proof", housekeeping: false, now: new Date(now) })).rejects.toThrow("READONLY");
    }
    expect(m.run.mock.calls[2][1].memory).toMatchObject({ lastAt: 600_000, warn: 2 });
  });
  it("state persistence failure is reported to the heartbeat while shared reads still run", async () => {
    m.set.mockRejectedValue(new Error("redis offline"));
    await expect(runResourceCapacity({ workerName: "failure", housekeeping: true })).rejects.toThrow("redis offline");
    expect(m.pg).toHaveBeenCalledOnce();
  });
});


it("waits for initial readiness before GET or SET without skipping local sampling on outage", async () => {
  let release!: () => void;
  m.ready.mockReturnValue(new Promise<void>(resolve => { release = resolve; }));
  const run = runResourceCapacity({ workerName: "cold-start", housekeeping: false });
  await Promise.resolve();
  expect(m.get).not.toHaveBeenCalled(); expect(m.set).not.toHaveBeenCalled();
  release(); await run;
  expect(m.get).toHaveBeenCalled(); expect(m.set).toHaveBeenCalled();
  m.ready.mockRejectedValue(new Error("readiness timed out"));
  m.get.mockRejectedValue(new Error("offline")); m.set.mockRejectedValue(new Error("offline"));
  await expect(runResourceCapacity({ workerName: "outage", housekeeping: false })).rejects.toThrow("offline");
  expect(m.sample).toHaveBeenCalledTimes(2);
});
