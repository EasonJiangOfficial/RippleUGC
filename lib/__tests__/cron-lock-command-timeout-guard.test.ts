/**
 * Regression guard: the cron-lock Redis client MUST carry a `commandTimeout`.
 *
 * `withCronLock` promises to fail CLOSED on a Redis error — but that branch is
 * a `catch`, so it only runs on a REJECTION. `maxRetriesPerRequest: 2` does not
 * produce one against a Redis that accepts the TCP connection and then never
 * answers (`docker pause`, a half-open socket, a stalled proxy): ioredis never
 * notices the connection is gone, so nothing is retried and `SET NX` never
 * settles. The tick then neither runs nor skips, logs nothing, and every later
 * node-cron tick stacks another hung promise. `getRetryDeadline`, documented as
 * failing OPEN with 0, hangs identically.
 *
 * `commandTimeout` is the only option that terminates that command, and it is
 * armed in ioredis's `sendCommand` before the writable check, so it also covers
 * a command parked in the offline queue on a connection that never reaches
 * `ready` — which IS the blackhole case.
 *
 * Asserted as a CEILING, not an exact value: lowering it later is fine, losing
 * it is not. The end-to-end behaviour (a real blackholed socket) is proven by
 * __tests__/qa/workers-crons/b5-blackholed-redis-hangs-acquire.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { ctorOptions, IORedisMock } = vi.hoisted(() => {
  const ctorOptions: Record<string, unknown>[] = [];
  class IORedisMock {
    constructor(options: Record<string, unknown>) {
      ctorOptions.push(options);
    }
    on() {
      return this;
    }
    async connect() {}
    async get() {
      return null;
    }
    async set() {
      return "OK";
    }
    async eval() {
      return 1;
    }
    async quit() {
      return "OK";
    }
    disconnect() {}
  }
  return { ctorOptions, IORedisMock };
});

vi.mock("ioredis", () => ({ default: IORedisMock }));

beforeEach(() => {
  ctorOptions.length = 0;
  vi.resetModules();
});

/** Force the lazy client to be constructed, then hand back its options. */
async function lockClientOptions(): Promise<Record<string, unknown>> {
  const { getRetryDeadline } = await import("@/lib/cron-lock");
  await getRetryDeadline("guard");
  expect(ctorOptions).toHaveLength(1);
  return ctorOptions[0];
}

describe("cron-lock Redis client — command timeout", () => {
  it("sets a positive, finite commandTimeout", async () => {
    const opts = await lockClientOptions();
    expect(typeof opts.commandTimeout).toBe("number");
    expect(Number.isFinite(opts.commandTimeout as number)).toBe(true);
    expect(opts.commandTimeout as number).toBeGreaterThan(0);
  });

  it("keeps it low enough that a hung acquire cannot outlive a cron tick", async () => {
    // A CEILING, not an exact number. Anything above ~10s and the hung
    // command outlives the fastest cron interval, which is the stacking this
    // guard exists to stop.
    const opts = await lockClientOptions();
    expect(opts.commandTimeout as number).toBeLessThanOrEqual(10_000);
  });

  it("does NOT drop the bounded retry count — the two cover different outages", async () => {
    // maxRetriesPerRequest bounds retries ACROSS reconnects (a Redis that is
    // visibly down); commandTimeout bounds a single command on a connection
    // that looks alive. Neither replaces the other.
    const opts = await lockClientOptions();
    expect(opts.maxRetriesPerRequest).toBe(2);
  });
});
