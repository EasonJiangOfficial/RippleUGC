import { beforeEach, afterEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ lock: vi.fn(), sync: vi.fn(), config: vi.fn(), links: vi.fn(), metrics: vi.fn(), importer: vi.fn() }));
const swelloSwitch = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/lib/cron-lock", () => ({ withCronLock: m.lock }));
/**
 * ⛳ MOVED TO THE NEW RULING (2026-09-11). This observer was gated by TWO env
 * flags, `SWELLO_STATUS_SYNC_ENABLED` and `SWELLO_METRICS_SYNC_ENABLED`; the
 * owner replaced all five Swello env toggles with ONE admin kill switch
 * (`SiteSettings.swelloEnabled`). Consequences pinned below:
 *   · "status off, metrics on" (and its mirror) are NO LONGER EXPRESSIBLE, and
 *     that is the point — a half-live box is what made shadow mode need a
 *     five-element exclusion list. The case that pinned metrics-alone now pins
 *     that both halves run together under the one switch.
 *   · the request split is therefore unconditional: 3 for status, the rest of
 *     the 6/tick ceiling for metrics.
 * Every other assertion — lock, budget, shutdown, overlap — is untouched.
 */
vi.mock("@/lib/swello/config", () => ({
  swelloSweepEnabled: async () => swelloSwitch.enabled && m.config() !== null,
}));
vi.mock("@/lib/swello/status-sync", () => ({ syncSwelloPostStatuses: m.sync }));
vi.mock("@/lib/swello/platform-post-link", () => ({ reconcileSwelloPlatformPostLinks: m.links }));
vi.mock("@/lib/swello/metrics-sync", () => ({ syncSwelloMetrics: m.metrics }));
vi.mock("@/lib/swello/metrics-import", () => ({ importSwelloPostMetrics: m.importer }));
import { createSwelloStatusObserver } from "../swello-status-sync";
import { installRetryShutdown } from "../retry-shutdown";
import { EventEmitter } from "node:events";
/**
 * ⛳ THE GATE IS AN AWAITED DATABASE READ NOW, NOT `process.env`.
 *
 * `observer.run()` therefore reaches the mocked scan a few microtasks later
 * than it used to reach it synchronously. Every test below that is about
 * shutdown landing WHILE a scan is in flight now waits for the scan to actually
 * BE in flight first. No assertion changed; the tests just stopped assuming the
 * gate is free.
 */
const flush = async (until: () => boolean, ticks = 50) => {
  for (let i = 0; i < ticks && !until(); i++) await Promise.resolve();
};
beforeEach(() => {
  vi.clearAllMocks(); swelloSwitch.enabled = true;
  m.config.mockReturnValue({ apiKey: "synthetic" });
  m.lock.mockImplementation(async (_name, _ttl, callback) => ({ ran: true, result: await callback() }));
  m.sync.mockResolvedValue({ checked: 1, applied: 1 });
  m.links.mockResolvedValue(0);
  m.metrics.mockResolvedValue({ requests: 1, applied: 1 });
});
afterEach(() => vi.unstubAllEnvs());
it("disabled and missing key make no lock or scan calls", async () => {
  const observer = createSwelloStatusObserver();
  swelloSwitch.enabled = false; await observer.run();
  swelloSwitch.enabled = true; m.config.mockReturnValue(null); await observer.run();
  expect(m.lock).not.toHaveBeenCalled(); expect(m.sync).not.toHaveBeenCalled(); expect(m.links).not.toHaveBeenCalled();
});
it("runs only under the renewable distributed lease with an explicit bounded budget", async () => {
  await createSwelloStatusObserver().run();
  expect(m.lock).toHaveBeenCalledWith("swello-status-sync", 120_000, expect.any(Function));
  expect(m.sync).toHaveBeenCalledWith({ shouldContinue: expect.any(Function) }, { maxOperations: 10, maxRequests: 3, maxDurationMs: expect.any(Number) });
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
  await flush(() => m.sync.mock.calls.length > 0);
  await observer.run(); expect(m.lock).toHaveBeenCalledTimes(1);
  let closed = false;
  const shutdown = observer.shutdown().then(() => { closed = true; });
  await Promise.resolve(); expect(closed).toBe(false);
  expect(await m.sync.mock.calls[0][0].shouldContinue()).toBe(false);
  await observer.run(); expect(m.lock).toHaveBeenCalledTimes(1);
  finish(); await first; await shutdown; expect(closed).toBe(true);
});
it("shutdown while waiting for the lock prevents the eventual callback from scanning", async () => {
  let acquired: (() => void) | undefined;
  m.lock.mockImplementation(async (_name, _ttl, callback) => {
    await new Promise<void>(resolve => { acquired = resolve; });
    return callback();
  });
  const observer = createSwelloStatusObserver(); const pending = observer.run();
  await flush(() => acquired !== undefined);
  const shutdown = observer.shutdown(); acquired!();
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
  await flush(() => m.sync.mock.calls.length > 0);
  const host = Object.assign(new EventEmitter(), { pid: 123, kill: vi.fn() });
  installRetryShutdown({ close: () => new Promise<void>(resolve => { finishRetry = resolve; }) }, host);
  installRetryShutdown({ close: () => observer.shutdown() }, host);
  host.emit("SIGTERM");
  expect(await m.sync.mock.calls[0][0].shouldContinue()).toBe(false);
  finishRetry(); await Promise.resolve();
  expect(host.kill).not.toHaveBeenCalled();
  finishScan(); await scan; await flush(() => host.kill.mock.calls.length > 0);
  expect(host.kill).toHaveBeenCalledExactlyOnceWith(123, "SIGTERM");
});
it("local linkage shares the deadline and cannot start HTTP after shutdown", async () => {
  let finish: (() => void) | undefined;
  m.links.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
  const observer = createSwelloStatusObserver(); const run = observer.run();
  await flush(() => finish !== undefined);
  const stop = observer.shutdown(); finish!(); await run; await stop;
  expect(m.sync).not.toHaveBeenCalled();
});
it("exhausted local budget starts no HTTP scan", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1000);
  m.links.mockImplementation(async () => { now.mockReturnValue(11000); return 0; });
  await createSwelloStatusObserver().run();
  expect(m.sync).not.toHaveBeenCalled(); now.mockRestore();
});
it("shares six requests and reserves metrics time across both lanes", async () => {
  m.sync.mockResolvedValue({ requests: 2 });
  await createSwelloStatusObserver().run();
  expect(m.sync.mock.calls[0][1]).toMatchObject({ maxRequests: 3 });
  expect(m.sync.mock.calls[0][1].maxDurationMs).toBeLessThanOrEqual(5000);
  expect(m.metrics.mock.calls[0][1]).toMatchObject({ maxRequests: 4 });
  expect(m.metrics.mock.calls[0][0].importMetrics).toBe(m.importer);
});
// ⛳ MOVED TO THE NEW RULING: "metrics alone, status off" was a two-flag state
// and there is one switch now, so the thing worth pinning is the inverse — the
// two halves are one decision and neither can run while the other is off.
it("runs both lanes under the one switch, and neither once it is off", async () => {
  await createSwelloStatusObserver().run();
  expect(m.sync).toHaveBeenCalledOnce();
  expect(m.metrics).toHaveBeenCalledOnce();
  vi.clearAllMocks();
  m.lock.mockImplementation(async (_name: string, _ttl: number, callback: () => unknown) => ({ ran: true, result: await callback() }));
  swelloSwitch.enabled = false;
  await createSwelloStatusObserver().run();
  expect(m.sync).not.toHaveBeenCalled();
  expect(m.metrics).not.toHaveBeenCalled();
});
it("shutdown during status polling blocks metrics", async () => {
  let finish: ((value: unknown) => void) | undefined;
  m.sync.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const observer = createSwelloStatusObserver(); const run = observer.run();
  await flush(() => finish !== undefined);
  const stop = observer.shutdown(); finish!({ requests: 1 }); await run; await stop;
  expect(m.metrics).not.toHaveBeenCalled();
});
