/**
 * lib/alerts/throttle.ts against a REAL ioredis client and a REAL loopback
 * redis-server: the in-memory mock in throttle.test.ts copies ioredis's
 * offline-queue guard, and this file proves the copy matches the library.
 *
 * Opt-in, like heartbeat-monitor.real-redis.test.ts:
 *   redis-server --port 6397 --save "" --appendonly no --daemonize yes
 *   THROTTLE_LOCAL_REDIS_PROOF=1 npx vitest run lib/alerts/__tests__/throttle.real-redis.test.ts
 */
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import type { RedisOptions } from "ioredis";

const state = vi.hoisted(() => ({
  clients: [] as { disconnect(): void; status: string; stream?: { destroy(): void } }[],
}));
vi.mock("ioredis", async (original) => {
  const { default: Redis } = await original<typeof import("ioredis")>();
  return {
    default: class extends Redis {
      constructor(options: RedisOptions) {
        super(options);
        state.clients.push(this as never);
      }
    },
  };
});

import { shouldRecordAlert, __resetThrottleClientForTests, THROTTLE_REDIS_TIMEOUT_MS } from "../throttle";

const enabled = process.env.THROTTLE_LOCAL_REDIS_PROOF === "1";
const localUrl = "redis://127.0.0.1:6397";
/** Nothing listens here: a refused connect. */
const deadUrl = "redis://127.0.0.1:6398";
const originalEnv = {
  REDIS_URL: process.env.REDIS_URL,
  VERCEL_ENV: process.env.VERCEL_ENV,
  RAILWAY_ENVIRONMENT_NAME: process.env.RAILWAY_ENVIRONMENT_NAME,
};
const run = `${Date.now()}`;

beforeAll(() => {
  if (!enabled) return;
  process.env.REDIS_URL = localUrl;
  process.env.VERCEL_ENV = "development";
  process.env.RAILWAY_ENVIRONMENT_NAME = "test";
});
afterEach(() => {
  __resetThrottleClientForTests();
});
afterAll(() => {
  for (const client of state.clients) client.disconnect();
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

it.skipIf(!enabled)("a cold client's first call is counted, with no 'Stream isn't writeable' error", async () => {
  process.env.REDIS_URL = localUrl;
  const consoleErr = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(await shouldRecordAlert(`cold-${run}`)).toEqual({ proceed: true, pendingIncrement: 0 });
    expect((await shouldRecordAlert(`cold-${run}`)).proceed).toBe(false);
    expect(consoleErr).not.toHaveBeenCalled();
  } finally {
    consoleErr.mockRestore();
  }
});

it.skipIf(!enabled)("a socket destroyed under a ready client waits for the reconnect", async () => {
  process.env.REDIS_URL = localUrl;
  const consoleErr = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await shouldRecordAlert(`warm-${run}`);
    const client = state.clients.at(-1)!;
    expect(client.status).toBe("ready");
    client.stream!.destroy();
    expect(await shouldRecordAlert(`thaw-${run}`)).toEqual({ proceed: true, pendingIncrement: 0 });
    expect((await shouldRecordAlert(`thaw-${run}`)).proceed).toBe(false);
    expect(consoleErr).not.toHaveBeenCalled();
  } finally {
    consoleErr.mockRestore();
  }
});

it.skipIf(!enabled)("a refused connect fails open within the bound and logs once", async () => {
  process.env.REDIS_URL = deadUrl;
  const consoleErr = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const started = Date.now();
    expect(await shouldRecordAlert(`dead-${run}`)).toEqual({ proceed: true, pendingIncrement: 0 });
    expect(Date.now() - started).toBeLessThanOrEqual(THROTTLE_REDIS_TIMEOUT_MS + 250);
    expect(consoleErr).toHaveBeenCalledTimes(1);
    expect(String(consoleErr.mock.calls[0]?.[0])).not.toContain("Stream isn't writeable");
  } finally {
    consoleErr.mockRestore();
    process.env.REDIS_URL = localUrl;
  }
});
