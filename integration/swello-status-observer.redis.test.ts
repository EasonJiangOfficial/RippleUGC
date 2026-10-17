import { afterAll, expect, it, vi } from "vitest";
import IORedis from "ioredis";
import { testQueueConnection, testPrefix } from "./redis";
const state = vi.hoisted(() => ({ clients: [] as IORedis[], sync: vi.fn(), prefix: "" }));
vi.mock("ioredis", async importOriginal => {
  const actual = await importOriginal<typeof import("ioredis")>();
  return { ...actual, default: class extends actual.default {
    constructor(...args: ConstructorParameters<typeof IORedis>) { super(...args); state.clients.push(this); }
  } };
});
vi.mock("@/lib/redis-namespace", () => ({ getKeyPrefix: () => state.prefix }));
vi.mock("@/lib/swello/config", () => ({ swelloConfig: () => ({ apiKey: "synthetic" }) }));
vi.mock("@/lib/swello/status-sync", () => ({ syncSwelloPostStatuses: state.sync }));
vi.mock("@/lib/swello/platform-post-link", () => ({ reconcileSwelloPlatformPostLinks: async () => 0 }));
vi.mock("@/lib/swello/youtube-link-fallback", () => ({ fillSwelloYouTubeLinks: async () => ({ checked: 0, linked: 0, apiReads: 0 }) }));
import { createSwelloStatusObserver } from "@/worker/swello-status-sync";
state.prefix = `${testPrefix("swello-status")}:`;
const inspect = new IORedis(testQueueConnection());
const key = () => `${state.prefix}lock:cron:swello-status-sync`;
afterAll(async () => {
  await inspect.del(key());
  await Promise.all(state.clients.map(client => client.quit()));
  vi.unstubAllEnvs();
});
it("serializes independent observers on real Redis and releases the lease after shutdown", async () => {
  vi.stubEnv("SWELLO_STATUS_SYNC_ENABLED", "true");
  let finish!: () => void;
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  state.sync.mockImplementationOnce(() => { entered(); return new Promise<void>(resolve => { finish = resolve; }); });
  const first = createSwelloStatusObserver(); const second = createSwelloStatusObserver();
  const pending = first.run(); await started;
  expect(await inspect.get(key())).toBeTruthy();
  expect(await second.run()).toMatchObject({ ran: false });
  expect(state.sync).toHaveBeenCalledTimes(1);
  const shutdown = first.shutdown();
  expect(state.sync.mock.calls[0][0].shouldContinue()).toBe(false);
  finish(); await pending; await shutdown;
  expect(await inspect.get(key())).toBeNull();
  state.sync.mockResolvedValueOnce({ checked: 0 });
  expect(await second.run()).toMatchObject({ ran: true });
  expect(state.sync).toHaveBeenCalledTimes(2);
  await first.run(); expect(state.sync).toHaveBeenCalledTimes(2);
});
