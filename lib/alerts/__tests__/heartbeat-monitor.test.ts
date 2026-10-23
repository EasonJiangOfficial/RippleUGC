import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ scan: vi.fn(), write: vi.fn(), record: vi.fn(), resolve: vi.fn() }));
vi.mock("../heartbeat-staleness", () => ({ checkHeartbeatStaleness: mocks.scan }));
vi.mock("@/lib/worker-heartbeat", () => ({ writeHeartbeat: mocks.write }));
vi.mock("../record", () => ({ recordAlert: mocks.record, resolveAlert: mocks.resolve }));
vi.mock("../operational-probes", () => ({ runOperationalProbes: async () => ({ cron: { expected: 59, failed: 0, pending: 0 }, storage: { status: "ok", reason: "readable" } }) }));
import { heartbeatMonitorService, runHeartbeatMonitor } from "../heartbeat-monitor";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.write.mockResolvedValue(undefined);
  mocks.scan.mockResolvedValue({ scanned: 10, staleCount: 0, absentServices: [], erroringServices: [] });
});

describe("independent heartbeat monitors", () => {
  it("runs on the Inspiration role without Scheduler or publish roles", () => {
    expect(heartbeatMonitorService(new Set(["scrape", "enrich"]))).toBe("heartbeat-monitor-inspiration");
    expect(heartbeatMonitorService(new Set(["publish", "housekeeping"]))).toBe("heartbeat-monitor-scheduler");
    expect(heartbeatMonitorService(new Set(["publish"]))).toBeNull();
  });
  it("records a completed quiet scan, but never marks an in-flight scan healthy", async () => {
    let finish!: (value: unknown) => void;
    mocks.scan.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const pending = runHeartbeatMonitor("heartbeat-monitor-inspiration");
    expect(mocks.write).not.toHaveBeenCalled();
    finish({ scanned: 10, staleCount: 0, absentServices: [], erroringServices: [] });
    await pending;
    expect(mocks.write).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ service: "heartbeat-monitor-inspiration", status: "ok" }));
  });
  it("reports absent Scheduler services from Inspiration and keeps incident identity shared", async () => {
    mocks.scan.mockResolvedValue({ scanned: 1, staleCount: 1, absentServices: ["posting-bot"], erroringServices: [] });
    await runHeartbeatMonitor("heartbeat-monitor-inspiration");
    expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({ entityId: "__absent__", context: { absentServices: ["posting-bot"] } }));
    expect(mocks.resolve).not.toHaveBeenCalled();
  });
  it("only resolves the absent incident after the entire expected roster returns", async () => {
    await runHeartbeatMonitor("heartbeat-monitor-scheduler");
    expect(mocks.resolve).toHaveBeenCalledWith(expect.objectContaining({ entityId: "__absent__" }));
  });
  it("propagates a failed scan and stamps error, including when the error stamp also fails", async () => {
    const failure = new Error("Redis unavailable");
    mocks.scan.mockRejectedValue(failure);
    mocks.write.mockRejectedValue(new Error("also unavailable"));
    await expect(runHeartbeatMonitor("heartbeat-monitor-inspiration")).rejects.toBe(failure);
    expect(mocks.write).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "error" }));
    expect(mocks.resolve).not.toHaveBeenCalled();
  });
});
