/**
 * workers-crons B5 — lib/cron-lock.ts "fail-CLOSED on a Redis error during
 * acquisition" only holds when ioredis REJECTS. The lock client sets
 * maxRetriesPerRequest: 2 but no command timeout, so a Redis that accepts the
 * TCP connection and never answers (docker pause, a half-open connection, a
 * stalled proxy) makes `SET NX` hang forever: the tick neither runs nor skips,
 * no warn line is logged, and every later node-cron tick stacks another hung
 * promise. `getRetryDeadline` (documented "fails OPEN, returns 0") hangs the
 * same way. Measured on the lane with `docker pause` (12 s, HUNG, see ledger);
 * this reproduces it with a loopback blackhole socket. Expected: RED.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import net from "node:net";

let server: net.Server;
let port = 0;
const sockets: net.Socket[] = [];
beforeAll(async () => {
  server = net.createServer((s) => { sockets.push(s); /* accept, never reply */ });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  port = (server.address() as net.AddressInfo).port;
  process.env.REDIS_URL = `redis://127.0.0.1:${port}`;
});
afterAll(async () => { for (const s of sockets) s.destroy(); await new Promise<void>((r) => server.close(() => r())); });

const race = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<"HUNG">((r) => setTimeout(() => r("HUNG"), ms))]);

describe("B5 blackholed Redis", () => {
  it("withCronLock returns {ran:false} (fail-closed) within 10 s instead of hanging", async () => {
    const { withCronLock } = await import("@/lib/cron-lock");
    let bodyRan = false;
    const out = await race(withCronLock("qa-b5-blackhole", 5000, async () => { bodyRan = true; }), 10_000);
    expect(bodyRan).toBe(false);
    expect(out).toEqual({ ran: false });
  }, 20_000);
  it("getRetryDeadline fails OPEN (0) within 10 s instead of hanging", async () => {
    const { getRetryDeadline } = await import("@/lib/cron-lock");
    expect(await race(getRetryDeadline("qa-b5-blackhole"), 10_000)).toBe(0);
  }, 20_000);
});
