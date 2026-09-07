/**
 * workers-crons B1–B4, B6, B7 — lib/cron-lock.ts against the LANE's real Redis
 * (REDIS_URL from scripts/qa/infra/env.sh; keys land under `dev:lock:cron:`).
 * Run: scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/workers-crons/b-cron-lock.redis.test.ts
 *
 * Two concurrent withCronLock calls in one process hold DISTINCT per-call
 * tokens (cron-lock.ts newLockToken), so the Redis-side contention is the same
 * as two replicas'. The two-PROCESS run is the scratchpad script
 * b1-two-process.mts (see the ledger, K2).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import IORedis from "ioredis";
import { getKeyPrefix } from "@/lib/redis-namespace";
import { closeCronLock, getRetryDeadline, setRetryDeadline, withCronLock } from "@/lib/cron-lock";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const u = new URL(process.env.REDIS_URL ?? "redis://127.0.0.1:6379");
let raw: IORedis;
const key = (name: string) => `${getKeyPrefix()}lock:cron:${name}`;

beforeAll(async () => {
  raw = new IORedis({ host: u.hostname, port: Number(u.port) });
  await raw.ping();
  const stale = await raw.keys(`${getKeyPrefix()}lock:cron:qa-b*`);
  if (stale.length) await raw.del(...stale);
});
afterAll(async () => {
  await closeCronLock();
  await raw.quit();
});

describe("B1 contention: exactly one winner per tick", () => {
  it("20 ticks across 5 lock names, two contenders each, 20 winners total", async () => {
    let winners = 0;
    for (let round = 0; round < 4; round++) {
      for (const n of ["qa-b1-a", "qa-b1-b", "qa-b1-c", "qa-b1-d", "qa-b1-e"]) {
        const fn = async () => { await sleep(40); return n; };
        const [x, y] = await Promise.all([withCronLock(n, 5000, fn), withCronLock(n, 5000, fn)]);
        expect(Number(x.ran) + Number(y.ran)).toBe(1);
        winners += Number(x.ran) + Number(y.ran);
        expect(await raw.exists(key(n))).toBe(0); // released after the tick
      }
    }
    expect(winners).toBe(20);
  });
});

describe("B2 token release: an outrun holder cannot delete the new owner's lock", () => {
  it("W1 outlives its TTL with renewal dead; W2 acquires; W1's release is a no-op", async () => {
    const name = "qa-b2";
    // Kill the renewal heartbeat for W1 only: stub setInterval to a no-op.
    const spy = vi.spyOn(globalThis, "setInterval").mockImplementation((() => 0) as never);
    const w1 = withCronLock(name, 1500, async () => { await sleep(2600); return "w1"; });
    await sleep(200);
    spy.mockRestore();
    const w1Token = await raw.get(key(name));
    expect(w1Token).toBeTruthy();
    await sleep(1600); // TTL 1500 elapsed, no renewal -> key expired
    expect(await raw.exists(key(name))).toBe(0);
    let w2Token: string | null = null;
    const w2 = withCronLock(name, 5000, async () => { w2Token = await raw.get(key(name)); await sleep(1500); return "w2"; });
    await sleep(100);
    expect(w2Token).toBeTruthy();
    expect(w2Token).not.toBe(w1Token);
    const r1 = await w1; // W1 finishes at ~2.6 s and runs RELEASE_SCRIPT with its own token
    expect(r1.ran).toBe(true);
    expect(await raw.get(key(name))).toBe(w2Token); // W2's lock survived W1's release
    const r2 = await w2;
    expect(r2.ran).toBe(true);
    expect(await raw.exists(key(name))).toBe(0); // W2's own release deleted it
  });
});

describe("B3 renewal heartbeat keeps a long tick locked", () => {
  it("ttl 3000, fn 6 s: PTTL never drops below 1 s; key gone after return", async () => {
    const name = "qa-b3";
    const samples: number[] = [];
    const p = withCronLock(name, 3000, async () => { await sleep(6000); });
    await sleep(150);
    while (samples.length < 22) { samples.push(await raw.pttl(key(name))); await sleep(250); }
    await p;
    expect(Math.min(...samples)).toBeGreaterThan(1000);
    expect(Math.max(...samples)).toBeLessThanOrEqual(3000);
    expect(await raw.exists(key(name))).toBe(0);
  });
});

describe("B4 renewal stops itself when the token no longer matches", () => {
  it("DEL by hand mid-fn, W2 acquires; W1's interval never extends W2's lock", async () => {
    const name = "qa-b4";
    const w1 = withCronLock(name, 3000, async () => { await sleep(4500); });
    await sleep(300);
    await raw.del(key(name)); // operator DEL
    const w2 = withCronLock(name, 3000, async () => { await sleep(300); });
    await sleep(50);
    const t0 = await raw.pttl(key(name));
    await sleep(1150); // W1's renew interval (1000 ms) fires in here; W2's fn already returned
    // W2 released at ~350 ms; if W1's stale renewal had PEXPIRE'd the key it would still exist
    expect(await raw.exists(key(name))).toBe(0);
    expect(t0).toBeGreaterThan(2500);
    await Promise.all([w1, w2]);
    expect(await raw.exists(key(name))).toBe(0);
  });
});

describe("B6 invalid ttlMs throws (never a silent fail-closed)", () => {
  for (const ttl of [0, -1, NaN, Infinity]) {
    it(`ttlMs=${ttl} rejects with the config error`, async () => {
      await expect(withCronLock("qa-b6", ttl, async () => 1)).rejects.toThrow(/invalid ttlMs/);
      expect(await raw.exists(key("qa-b6"))).toBe(0);
    });
  }
});

describe("B7 deadline keyspace survives a lock release of the same name", () => {
  it("setRetryDeadline(x) then lock+release x: the deadline is intact", async () => {
    const name = "qa-b7";
    const until = Date.now() + 60_000;
    await setRetryDeadline(name, until);
    const r = await withCronLock(name, 2000, async () => "ok");
    expect(r.ran).toBe(true);
    expect(await getRetryDeadline(name)).toBe(until);
    expect(await raw.ttl(`${getKeyPrefix()}deadline:cron:${name}`)).toBeGreaterThan(0);
    await raw.del(`${getKeyPrefix()}deadline:cron:${name}`);
  });
});
