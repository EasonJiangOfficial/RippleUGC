import { afterAll, expect, it, vi } from "vitest";
import IORedis from "ioredis";
import { testQueueConnection, testPrefix } from "./redis";
const state = vi.hoisted(() => ({ clients: [] as IORedis[], recover: vi.fn(), prefix: "" }));
vi.mock("ioredis", async importOriginal => {
  const actual = await importOriginal<typeof import("ioredis")>();
  return { ...actual, default: class extends actual.default {
    constructor(...args: ConstructorParameters<typeof IORedis>) { super(...args); state.clients.push(this); }
  } };
});
vi.mock("@/lib/redis-namespace", () => ({ getKeyPrefix: () => state.prefix }));
vi.mock("@/lib/redis-connection", async () => ({ getRedisConnection: (await import("./redis")).testQueueConnection }));
vi.mock("@/lib/swello/config", () => ({ swelloScheduleDispatchConfig: () => ({ apiKey: "synthetic" }) }));
vi.mock("@/lib/swello/recover-intents", () => ({ recoverSwelloIntents: state.recover }));
import { runSwelloIntentRecovery } from "@/worker/swello-intent-recovery";
state.prefix = `${testPrefix("swello-cursor")}:`;
const inspect = new IORedis(testQueueConnection());
const key = () => `${state.prefix}swello:intent-recovery:cursor:v1`;
afterAll(async () => {
  await inspect.del(key(), `${state.prefix}lock:cron:swello-intent-recovery`);
  await Promise.all(state.clients.map(client => client.quit()));
});
it("persists cursor between ticks and rejects a stale owner CAS on real Redis", async () => {
  state.recover.mockResolvedValueOnce({ results: [{}], nextAfterId: "first-page" });
  expect(await runSwelloIntentRecovery()).toMatchObject({ result: { status: "ADVANCED" } });
  expect(JSON.parse((await inspect.get(key()))!).afterId).toBe("first-page");
  state.recover.mockImplementationOnce(async input => {
    expect(input).toEqual({ limit: 5, afterId: "first-page" });
    await inspect.set(key(), JSON.stringify({ afterId: "new-owner", generation: "new-generation" }));
    return { results: [{}], nextAfterId: "stale-owner" };
  });
  expect(await runSwelloIntentRecovery()).toMatchObject({ result: { status: "CURSOR_CHANGED" } });
  expect(JSON.parse((await inspect.get(key()))!).afterId).toBe("new-owner");
  state.recover.mockResolvedValueOnce({ results: [], nextAfterId: null });
  await runSwelloIntentRecovery();
  expect(JSON.parse((await inspect.get(key()))!).afterId).toBeNull();
});
