import { beforeEach, afterEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ lock: vi.fn(), sync: vi.fn(), config: vi.fn(), links: vi.fn(), metrics: vi.fn(), importer: vi.fn(), youtube: vi.fn() }));
vi.mock("@/lib/cron-lock", () => ({ withCronLock: m.lock }));
vi.mock("@/lib/swello/config", () => ({ swelloConfig: m.config }));
vi.mock("@/lib/swello/status-sync", () => ({ syncSwelloPostStatuses: m.sync }));
vi.mock("@/lib/swello/platform-post-link", () => ({ reconcileSwelloPlatformPostLinks: m.links }));
vi.mock("@/lib/swello/youtube-link-fallback", () => ({ fillSwelloYouTubeLinks: m.youtube }));
vi.mock("@/lib/swello/metrics-sync", () => ({ syncSwelloMetrics: m.metrics }));
vi.mock("@/lib/swello/metrics-import", () => ({ importSwelloPostMetrics: m.importer }));
import { createSwelloStatusObserver } from "../swello-status-sync";
import { installRetryShutdown } from "../retry-shutdown";
import { EventEmitter } from "node:events";
beforeEach(() => {
  vi.clearAllMocks(); vi.stubEnv("SWELLO_STATUS_SYNC_ENABLED", "true"); vi.stubEnv("SWELLO_METRICS_SYNC_ENABLED", "false");
  m.config.mockReturnValue({ apiKey: "synthetic" });
  m.lock.mockImplementation(async (_name, _ttl, callback) => ({ ran: true, result: await callback() }));
  m.sync.mockResolvedValue({ checked: 1, applied: 1 });
  m.links.mockResolvedValue(0);
  m.youtube.mockResolvedValue({ checked: 0, linked: 0, apiReads: 0 });
  m.metrics.mockResolvedValue({ requests: 1, applied: 1 });
});
afterEach(() => vi.unstubAllEnvs());
it("disabled and missing key make no lock or scan calls", async () => {
  const observer = createSwelloStatusObserver();
  vi.stubEnv("SWELLO_STATUS_SYNC_ENABLED", "false"); await observer.run();
  vi.stubEnv("SWELLO_STATUS_SYNC_ENABLED", "true"); m.config.mockReturnValue(null); await observer.run();
  expect(m.lock).not.toHaveBeenCalled(); expect(m.sync).not.toHaveBeenCalled(); expect(m.links).not.toHaveBeenCalled();
});
it("runs only under the renewable distributed lease with an explicit bounded budget", async () => {
  await createSwelloStatusObserver().run();
  expect(m.lock).toHaveBeenCalledWith("swello-status-sync", 120_000, expect.any(Function));
  expect(m.sync).toHaveBeenCalledWith({ shouldContinue: expect.any(Function) }, { maxOperations: 10, maxRequests: 6, maxDurationMs: expect.any(Number) });
  expect(m.sync.mock.calls[0][1].maxDurationMs).toBeLessThanOrEqual(10_000);
});
it("cannot scan without the distributed lease", async () => {
  m.lock.mockResolvedValue({ ran: false }); await createSwelloStatusObserver().run();
  expect(m.sync).not.toHaveBeenCalled();
});
it("does not overlap locally and shutdown waits for the active scan while preventing new sends", async () => {
  let finish!: () => void;
  m.sync.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
  const observer = createSwelloStatusObserver();
  const first = observer.run();
  await Promise.resolve();
  await observer.run(); expect(m.lock).toHaveBeenCalledTimes(1);
  let closed = false;
  const shutdown = observer.shutdown().then(() => { closed = true; });
  await Promise.resolve(); expect(closed).toBe(false);
  expect(m.sync.mock.calls[0][0].shouldContinue()).toBe(false);
  await observer.run(); expect(m.lock).toHaveBeenCalledTimes(1);
  finish(); await first; await shutdown; expect(closed).toBe(true);
});
it("shutdown while waiting for the lock prevents the eventual callback from scanning", async () => {
  let acquired!: () => void;
  m.lock.mockImplementation(async (_name, _ttl, callback) => {
    await new Promise<void>(resolve => { acquired = resolve; });
    return callback();
  });
  const observer = createSwelloStatusObserver(); const pending = observer.run();
  const shutdown = observer.shutdown(); acquired();
  await pending; await shutdown; expect(m.sync).not.toHaveBeenCalled();
});
it("scan failure releases local ownership so a later tick can recover", async () => {
  m.sync.mockRejectedValueOnce(new Error("synthetic failure"));
  const observer = createSwelloStatusObserver();
  await expect(observer.run()).rejects.toThrow("synthetic failure");
  await observer.run(); expect(m.sync).toHaveBeenCalledTimes(2);
});
it("shared-role shutdown waits for both owners without delivering the signal twice", async () => {
  let finishScan!: () => void;
  let finishRetry!: () => void;
  m.sync.mockImplementation(() => new Promise<void>(resolve => { finishScan = resolve; }));
  const observer = createSwelloStatusObserver(); const scan = observer.run();
  await Promise.resolve();
  const host = Object.assign(new EventEmitter(), { pid: 123, kill: vi.fn() });
  installRetryShutdown({ close: () => new Promise<void>(resolve => { finishRetry = resolve; }) }, host);
  installRetryShutdown({ close: () => observer.shutdown() }, host);
  host.emit("SIGTERM");
  expect(m.sync.mock.calls[0][0].shouldContinue()).toBe(false);
  finishRetry(); await Promise.resolve();
  expect(host.kill).not.toHaveBeenCalled();
  finishScan(); await scan; await Promise.resolve(); await Promise.resolve();
  expect(host.kill).toHaveBeenCalledExactlyOnceWith(123, "SIGTERM");
});
it("local linkage shares the deadline and cannot start HTTP after shutdown", async () => {
  let finish!: () => void;
  m.links.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
  const observer = createSwelloStatusObserver(); const run = observer.run();
  const stop = observer.shutdown(); finish(); await run; await stop;
  expect(m.sync).not.toHaveBeenCalled();
});
it("exhausted local budget starts no HTTP scan", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1000);
  m.links.mockImplementation(async () => { now.mockReturnValue(11000); return 0; });
  await createSwelloStatusObserver().run();
  expect(m.sync).not.toHaveBeenCalled(); now.mockRestore();
});
it("shares six requests and reserves metrics time when both lanes are enabled", async () => {
  vi.stubEnv("SWELLO_METRICS_SYNC_ENABLED", "true"); m.sync.mockResolvedValue({ requests: 2 });
  await createSwelloStatusObserver().run();
  expect(m.sync.mock.calls[0][1]).toMatchObject({ maxRequests: 3 });
  expect(m.sync.mock.calls[0][1].maxDurationMs).toBeLessThanOrEqual(5000);
  expect(m.metrics.mock.calls[0][1]).toMatchObject({ maxRequests: 4 });
  expect(m.metrics.mock.calls[0][0].importMetrics).toBe(m.importer);
});
it("can run metrics alone without enabling scheduling status polling", async () => {
  vi.stubEnv("SWELLO_STATUS_SYNC_ENABLED", "false"); vi.stubEnv("SWELLO_METRICS_SYNC_ENABLED", "true");
  await createSwelloStatusObserver().run(); expect(m.sync).not.toHaveBeenCalled();
  expect(m.metrics.mock.calls[0][1].maxRequests).toBe(6);
});
it("shutdown during status polling blocks metrics", async () => {
  vi.stubEnv("SWELLO_METRICS_SYNC_ENABLED", "true"); let finish!: (value: unknown) => void;
  m.sync.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const observer = createSwelloStatusObserver(); const run = observer.run(); await Promise.resolve();
  const stop = observer.shutdown(); finish({ requests: 1 }); await run; await stop;
  expect(m.metrics).not.toHaveBeenCalled();
});
it("fills missing YouTube links only after status sync, inside the tick deadline", async () => {
  const order: string[] = [];
  m.sync.mockImplementation(async () => { order.push("status"); return { requests: 1 }; });
  m.youtube.mockImplementation(async () => { order.push("youtube"); return { checked: 1, linked: 1, apiReads: 0 }; });
  const start = Date.now();
  await createSwelloStatusObserver().run();
  expect(order).toEqual(["status", "youtube"]);
  expect(m.youtube.mock.calls[0][0].deadline).toBeLessThanOrEqual(start + 10_000 + 50);
  expect(m.youtube.mock.calls[0][0].shouldContinue()).toBe(true);
});
it("skips the YouTube link fill when status polling is off", async () => {
  vi.stubEnv("SWELLO_STATUS_SYNC_ENABLED", "false"); vi.stubEnv("SWELLO_METRICS_SYNC_ENABLED", "true");
  await createSwelloStatusObserver().run(); expect(m.youtube).not.toHaveBeenCalled();
});
